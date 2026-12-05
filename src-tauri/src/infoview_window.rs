use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSPasteboard, NSPasteboardTypeString};
use objc2_foundation::NSString;
use serde_json::{json, Value};
use tauri::{
    webview::NewWindowResponse, AppHandle, Emitter, EventTarget, Manager, State, Theme, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};
use tokio::sync::{oneshot, watch};

use super::Result;

const INFOVIEW: &str = "infoview";

#[derive(Clone, Copy, Default)]
struct WindowEpoch {
    latest: u32,
    open: Option<u32>,
}

#[derive(Default)]
pub struct InfoviewWindowState(watch::Sender<WindowEpoch>);

#[derive(Default)]
pub struct TestTheme(pub std::sync::Mutex<Option<Theme>>);

pub fn require_main_window(label: &str) -> Result<()> {
    if label == "main" {
        Ok(())
    } else {
        Err("This command is only available in the main window.".into())
    }
}

async fn on_main_thread(
    app: &AppHandle,
    operation: impl FnOnce(&AppHandle) -> Result<()> + Send + 'static,
) -> Result<()> {
    let handle = app.clone();
    let (reply, result) = oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = reply.send(operation(&handle));
    })
    .map_err(|error| error.to_string())?;
    result.await.map_err(|error| error.to_string())?
}

async fn wait_for_destruction(
    state: &InfoviewWindowState,
    done: impl Fn(Option<u32>) -> bool,
) -> Result<()> {
    let mut changes = state.0.subscribe();
    tokio::time::timeout(
        Duration::from_secs(2),
        changes.wait_for(|epoch| done(epoch.open)),
    )
    .await
    .map_err(|_| "The previous InfoView window is still closing.".to_string())?
    .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn open_infoview_window(
    window: WebviewWindow,
    epoch: u32,
    state: State<'_, InfoviewWindowState>,
) -> Result<()> {
    require_main_window(window.label())?;
    wait_for_destruction(&state, |open| open.is_none()).await?;
    on_main_thread(window.app_handle(), move |app| {
        let state = app.state::<InfoviewWindowState>();
        let current = *state.0.borrow();
        if epoch <= current.latest || current.open.is_some() {
            return Err("The InfoView window request is no longer active.".into());
        }
        let main = app
            .get_webview_window("main")
            .ok_or("The main window has closed.")?;
        let asset = format!("infoview.html?epoch={epoch}");
        let renderer_url = main
            .url()
            .map_err(|error| error.to_string())?
            .join(&asset)
            .map_err(|error| error.to_string())?;
        let first_navigation = AtomicBool::new(true);
        let theme = *app
            .state::<TestTheme>()
            .0
            .lock()
            .map_err(|error| error.to_string())?;
        state.0.send_replace(WindowEpoch {
            latest: epoch,
            open: Some(epoch),
        });
        let created = WebviewWindowBuilder::new(app, INFOVIEW, WebviewUrl::App(asset.into()))
            // The epoch owns a single renderer. A link or reload cannot replace it.
            .on_navigation(move |url| {
                (*url == renderer_url && first_navigation.swap(false, Ordering::Relaxed))
                    || crate::widget_runtime::allows_child_navigation(url)
            })
            .on_new_window(|_url, _features| NewWindowResponse::Deny)
            .title("Lean InfoView")
            .inner_size(460.0, 640.0)
            .min_inner_size(320.0, 360.0)
            .theme(theme)
            .visible(false)
            .build();
        if let Err(error) = created {
            state.0.send_modify(|window| window.open = None);
            return Err(error.to_string());
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn close_infoview_window(
    window: WebviewWindow,
    epoch: u32,
    state: State<'_, InfoviewWindowState>,
) -> Result<()> {
    require_main_window(window.label())?;
    on_main_thread(window.app_handle(), move |app| {
        let state = app.state::<InfoviewWindowState>();
        state
            .0
            .send_modify(|window| window.latest = window.latest.max(epoch));
        if state.0.borrow().open == Some(epoch) {
            destroy_infoview(app).map_err(|error| error.to_string())?;
        }
        Ok(())
    })
    .await?;
    wait_for_destruction(&state, |open| open != Some(epoch)).await
}

pub fn destroy_infoview(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(INFOVIEW) {
        window.destroy()?;
    }
    Ok(())
}

pub fn close_focused_infoview(app: &AppHandle) -> tauri::Result<bool> {
    if let Some(window) = app.get_webview_window(INFOVIEW) {
        if window.is_focused()? {
            window.destroy()?;
            return Ok(true);
        }
    }
    Ok(false)
}

// RunEvent::WindowEvent arrives after Tauri releases the window label.
pub fn window_destroyed(app: &AppHandle, label: &str) {
    match label {
        INFOVIEW => {
            let state = app.state::<InfoviewWindowState>();
            let mut closed = None;
            state.0.send_modify(|window| closed = window.open.take());
            if let Some(epoch) = closed {
                let _ = app.emit_to(EventTarget::window("main"), "infoview-window-closed", epoch);
            }
        }
        "main" => {
            let _ = destroy_infoview(app);
        }
        _ => {}
    }
}

fn focus(window: &WebviewWindow) -> Result<()> {
    window
        .unminimize()
        .and_then(|_| window.show())
        .and_then(|_| window.set_focus())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn focus_main_window(window: WebviewWindow) -> Result<()> {
    require_main_window(window.label())?;
    focus(&window)
}

#[tauri::command]
pub async fn copy_infoview_text(window: WebviewWindow, text: String) -> Result<()> {
    require_main_window(window.label())?;
    if text.len() > 1024 * 1024 {
        return Err("The clipboard text exceeds the 1 MiB size limit.".into());
    }
    let timeout = Duration::from_secs(2);
    let deadline = Instant::now() + timeout;
    let app = window.app_handle().clone();
    tokio::time::timeout(
        timeout,
        on_main_thread(&app, move |_| {
            let mtm = MainThreadMarker::new().ok_or("The pasteboard is unavailable.")?;
            if Instant::now() >= deadline
                || !NSApplication::sharedApplication(mtm).isActive()
                || !window.is_focused().map_err(|error| error.to_string())?
            {
                return Err("Copy requires the active Iron Lean workbench window.".into());
            }
            let pasteboard = NSPasteboard::generalPasteboard();
            pasteboard.clearContents();
            // SAFETY: AppKit exports this immutable pasteboard type constant.
            if pasteboard.setString_forType(&NSString::from_str(&text), unsafe {
                NSPasteboardTypeString
            }) {
                Ok(())
            } else {
                Err("Could not write to the macOS clipboard.".into())
            }
        }),
    )
    .await
    .map_err(|_| "Copy to Clipboard timed out.".to_owned())?
}

#[tauri::command]
pub fn focus_infoview_window(
    window: WebviewWindow,
    epoch: u32,
    state: State<InfoviewWindowState>,
) -> Result<()> {
    require_main_window(window.label())?;
    require_current_window(&state, epoch)?;
    let detached = window
        .app_handle()
        .get_webview_window(INFOVIEW)
        .ok_or("The detached InfoView has closed.")?;
    focus(&detached)
}

fn require_current_window(state: &InfoviewWindowState, epoch: u32) -> Result<()> {
    if state.0.borrow().open != Some(epoch) {
        return Err("The detached InfoView has closed.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn send_to_infoview_window(
    window: WebviewWindow,
    epoch: u32,
    packet: Value,
    state: State<InfoviewWindowState>,
) -> Result<()> {
    require_main_window(window.label())?;
    require_current_window(&state, epoch)?;
    window
        .app_handle()
        .emit_to(
            EventTarget::window(INFOVIEW),
            "infoview-to-detached",
            json!({ "epoch": epoch, "packet": packet }),
        )
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn infoview_bridge_message(
    window: WebviewWindow,
    epoch: u32,
    packet: Value,
    state: State<InfoviewWindowState>,
) -> Result<()> {
    if window.label() != INFOVIEW {
        return Err("This command is only available in the detached InfoView.".into());
    }
    require_current_window(&state, epoch)?;
    window
        .app_handle()
        .emit_to(
            EventTarget::window("main"),
            "infoview-from-detached",
            json!({ "epoch": epoch, "packet": packet }),
        )
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::require_main_window;

    #[test]
    fn only_the_main_window_can_invoke_workbench_commands() {
        assert!(require_main_window("main").is_ok());
        assert!(require_main_window("infoview").is_err());
        assert!(require_main_window("other").is_err());
    }
}
