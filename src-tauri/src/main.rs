mod infoview_window;
mod module_name;

use infoview_window::{
    close_focused_infoview, close_infoview_window, destroy_infoview, focus_infoview_window,
    focus_main_window, infoview_bridge_message, open_infoview_window, require_main_window,
    send_to_infoview_window, window_destroyed, InfoviewWindowState, TestTheme,
};
use iron_lean::{
    effective_toolchain, extended_path, find_elan_in, ipc_message, lake_command,
    lake_reported_fallback,
    preferences::Preferences,
    probe_lean_short_version,
    project_toolchain::{
        installed_project_toolchains, published_project_toolchains, PublishedToolchain,
        MAX_RELEASE_CATALOG_BYTES,
    },
    startup_log::read_startup_log,
    validate_server_options,
    workspace::{
        Configuration, FileChange, FileOutcome, ProjectToolchainChange, ProjectToolchainSnapshot,
        ReadOnlyRoot, Snapshot, Workspace, CONFIGURATION_FILES,
    },
    LeanInput, ServerLifecycle, Toolchain,
};
use lsp_server::Message;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    env,
    io::BufReader,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{
    ipc::Channel,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Emitter, EventTarget, Manager, State, Url, WebviewWindow,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    id: u32,
    path: PathBuf,
    root_uri: String,
    files: Vec<String>,
    folders: Vec<String>,
}

fn preferences_store(app: &AppHandle) -> Result<Preferences> {
    let path = if cfg!(feature = "e2e") {
        env::var_os("IRON_LEAN_PREFS_HOME").map(PathBuf::from)
    } else {
        None
    };
    let directory = match path {
        Some(path) => path,
        None => app
            .path()
            .app_config_dir()
            .map_err(|error| error.to_string())?,
    };
    Ok(Preferences::new(directory.join("preferences.json")))
}

#[tauri::command]
fn load_preferences(window: WebviewWindow, app: AppHandle) -> Result<Option<String>> {
    require_main_window(window.label())?;
    preferences_store(&app)?
        .load()
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn save_preferences(
    window: WebviewWindow,
    app: AppHandle,
    record: String,
    expected: Option<String>,
    reset: bool,
) -> Result<()> {
    require_main_window(window.label())?;
    preferences_store(&app)?
        .save(&record, expected.as_deref(), reset)
        .map_err(|error| error.to_string())
}

#[derive(Default)]
struct Projects {
    next_id: u32,
    active: Option<(u32, Workspace)>,
    candidate: Option<(u32, Workspace)>,
}

impl Projects {
    fn active(&self, id: u32) -> Result<&Workspace> {
        self.active
            .as_ref()
            .filter(|(current, _)| *current == id)
            .map(|(_, workspace)| workspace)
            .ok_or_else(|| "The project is no longer active.".into())
    }
}

#[derive(Default)]
struct Workspaces(Arc<Mutex<Projects>>);

#[tauri::command]
async fn prepare_workspace(
    window: WebviewWindow,
    path: Option<PathBuf>,
    workspaces: State<'_, Workspaces>,
) -> Result<Option<Project>> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let selected = match path {
            Some(path) if cfg!(feature = "e2e") => Some(path),
            Some(_) => return Err("Use the native folder picker to open a project.".into()),
            None => rfd::FileDialog::new()
                .set_title("Open Lean Project")
                .pick_folder(),
        };
        let Some(path) = selected else {
            return Ok(None);
        };
        let workspace = Workspace::open(&path).map_err(|error| error.to_string())?;
        let root = workspace.root();
        let root_uri = Url::from_directory_path(root).map_err(|()| "Invalid project URI")?;
        let path = root.to_path_buf();
        workspace.declared().map_err(|error| error.to_string())?;
        let files = workspace.files().map_err(|error| error.to_string())?;
        let folders = workspace.folders().map_err(|error| error.to_string())?;
        let mut state = workspaces.lock().map_err(|error| error.to_string())?;
        state.next_id += 1;
        let id = state.next_id;
        state.candidate = Some((id, workspace));
        Ok(Some(Project {
            id,
            path,
            root_uri: root_uri.into(),
            files,
            folders,
        }))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn commit_workspace(
    window: WebviewWindow,
    id: u32,
    previous: Option<u32>,
    workspaces: State<Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    let mut state = workspaces.0.lock().map_err(|error| error.to_string())?;
    let candidate = state
        .candidate
        .as_ref()
        .filter(|(current, _)| {
            *current == id && state.active.as_ref().map(|(active, _)| *active) == previous
        })
        .ok_or("The project change is no longer active.")?;
    candidate
        .1
        .verify_root()
        .map_err(|error| error.to_string())?;
    state.active = state.candidate.take();
    Ok(())
}

#[derive(Serialize)]
struct FileMutation {
    outcome: FileOutcome,
    files: Vec<String>,
    folders: Vec<String>,
}

#[tauri::command]
async fn change_workspace_file(
    window: WebviewWindow,
    id: u32,
    change: FileChange,
    reserved_paths: Vec<String>,
    workspaces: State<'_, Workspaces>,
) -> Result<FileMutation> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let state = workspaces.lock().map_err(|error| error.to_string())?;
        let workspace = state.active(id)?;
        let outcome = workspace
            .apply_file_change(change, &reserved_paths)
            .map_err(|error| error.to_string())?;
        Ok(FileMutation {
            outcome,
            files: workspace.files().map_err(|error| error.to_string())?,
            folders: workspace.folders().map_err(|error| error.to_string())?,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_workspace_file(
    window: WebviewWindow,
    id: u32,
    relative: String,
    workspaces: State<'_, Workspaces>,
) -> Result<Snapshot> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        workspaces
            .lock()
            .map_err(|error| error.to_string())?
            .active(id)?
            .read(&relative)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_workspace_file(
    window: WebviewWindow,
    id: u32,
    relative: String,
    revision: String,
    text: String,
    workspaces: State<'_, Workspaces>,
) -> Result<String> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        workspaces
            .lock()
            .map_err(|error| error.to_string())?
            .active(id)?
            .save(&relative, &revision, &text)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn find_elan(env_path_extensions: &[String]) -> Result<PathBuf> {
    find_elan_in(
        env::var_os("ELAN_HOME").as_deref(),
        env::var_os("HOME").as_deref(),
        env::var_os("PATH").as_deref(),
        env_path_extensions,
    )
    .ok_or_else(|| "Could not find elan. Install elan and reopen Iron Lean.".into())
}

#[tauri::command]
async fn read_project_toolchain(
    window: WebviewWindow,
    id: u32,
    workspaces: State<'_, Workspaces>,
) -> Result<ProjectToolchainSnapshot> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let state = workspaces.lock().map_err(|error| error.to_string())?;
        state
            .active(id)?
            .project_toolchain()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn set_project_toolchain(
    window: WebviewWindow,
    id: u32,
    expected: ProjectToolchainSnapshot,
    version: String,
    workspaces: State<'_, Workspaces>,
) -> Result<ProjectToolchainChange> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let state = workspaces.lock().map_err(|error| error.to_string())?;
        state
            .active(id)?
            .set_project_toolchain(&expected, &version)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_project_toolchains(
    window: WebviewWindow,
    env_path_extensions: Vec<String>,
) -> Result<Vec<String>> {
    require_main_window(window.label())?;
    validate_server_options(&[], &env_path_extensions).map_err(|error| error.to_string())?;
    let elan = find_elan(&env_path_extensions)?;
    let mut command = tokio::process::Command::new(elan);
    command.args(["toolchain", "list"]);
    if let Some(path) = extended_path(env::var_os("PATH").as_deref(), None, &env_path_extensions) {
        command.env("PATH", path);
    }
    let output = bounded_tool_output(
        command,
        65_536,
        Duration::from_secs(4),
        "Listing installed Lean versions",
    )
    .await?;
    let text = std::str::from_utf8(&output).map_err(|error| error.to_string())?;
    Ok(installed_project_toolchains(text))
}

#[tauri::command]
async fn list_published_toolchains(window: WebviewWindow) -> Result<Vec<PublishedToolchain>> {
    require_main_window(window.label())?;
    let mut command = tokio::process::Command::new("/usr/bin/curl");
    command
        .args([
            "--disable", // Must come first to ignore user curl configuration.
            "--no-netrc",
            "--silent",
            "--fail",
            "--compressed",
            "--proto",
            "=https",
            "--connect-timeout",
            "4",
            "--max-time",
            "10",
            "--write-out",
            "\n%{http_code}",
            "--max-filesize",
        ])
        .arg(MAX_RELEASE_CATALOG_BYTES.to_string())
        .arg("https://release.lean-lang.org/");
    let output = bounded_tool_output(
        command,
        MAX_RELEASE_CATALOG_BYTES + b"\n200".len(),
        Duration::from_secs(10),
        "Loading published Lean releases",
    )
    .await?;
    published_project_toolchains(&output).map_err(str::to_owned)
}

async fn bounded_tool_output(
    mut command: tokio::process::Command,
    limit: usize,
    deadline: Duration,
    operation: &str,
) -> Result<Vec<u8>> {
    command
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("{operation} could not read command output."))?;
    tokio::time::timeout(deadline, async {
        let mut bytes = Vec::new();
        stdout
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|error| error.to_string())?;
        if bytes.len() > limit {
            return Err(format!("{operation} returned too much data."));
        }
        if !child
            .wait()
            .await
            .map_err(|error| error.to_string())?
            .success()
        {
            return Err(format!("{operation} failed."));
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| format!("{operation} timed out."))?
}

fn preflight(elan: &Path, root: &Path, env_path_extensions: &[String]) -> Result<Toolchain> {
    let mut command = Command::new(elan);
    command.args(["dump-state", "--no-net"]).current_dir(root);
    if let Some(path) = extended_path(env::var_os("PATH").as_deref(), None, env_path_extensions) {
        command.env("PATH", path);
    }
    let output = command.output().map_err(|error| {
        format!(
            "Cannot check the toolchain with {}: {error}",
            elan.display()
        )
    })?;
    if !output.status.success() {
        return Err(format!(
            "Elan preflight failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let state = serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("Invalid elan state: {error}"))?;
    Ok(effective_toolchain(&state))
}

#[tauri::command]
async fn install_toolchain(
    window: WebviewWindow,
    id: u32,
    expected: String,
    env_path_extensions: Vec<String>,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    validate_server_options(&[], &env_path_extensions).map_err(|error| error.to_string())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_path(&workspaces, id)?;
        let elan = find_elan(&env_path_extensions)?;
        if preflight(&elan, &root, &env_path_extensions)? != Toolchain::Missing(expected.clone()) {
            return Err(
                "The effective toolchain changed. Check the project again before installing."
                    .into(),
            );
        }
        let mut command = Command::new(elan);
        command
            .args(["toolchain", "install", "--", &expected])
            .current_dir(&root);
        if let Some(path) =
            extended_path(env::var_os("PATH").as_deref(), None, &env_path_extensions)
        {
            command.env("PATH", path);
        }
        let output = command.output().map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err(format!(
                "Toolchain installation failed: {}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn project_path(workspaces: &Mutex<Projects>, id: u32) -> Result<PathBuf> {
    let state = workspaces.lock().map_err(|error| error.to_string())?;
    let project = state.active(id)?;
    project.verify_root().map_err(|error| error.to_string())?;
    Ok(project.root().to_path_buf())
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ServerEvent {
    Message { message: serde_json::Value },
    Output { line: String },
    WorkspaceFailure,
    ConfigurationChanged,
    Closed { reason: String },
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum StartResult {
    Started {
        name: String,
        declared: String,
        version: Option<String>,
    },
    Missing {
        name: String,
        declared: String,
    },
}

struct Server {
    project_id: u32,
    child: Child,
    input: Option<LeanInput>,
    sources: Option<ReadOnlyRoot>,
    configuration: Mutex<Configuration>,
    initial_manifest: Arc<AtomicBool>,
    _watch: Option<RecommendedWatcher>,
}

impl Drop for Server {
    fn drop(&mut self) {
        // Lean's watchdog also shuts down file workers when it detects EOF.
        drop(self.input.take());
        let deadline = Instant::now() + Duration::from_millis(750);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(20)),
                Err(_) => break,
            }
        }
        // The child's unreaped PID still identifies the process group we created.
        unsafe { libc::kill(-(self.child.id() as i32), libc::SIGKILL) };
        let _ = self.child.wait();
    }
}

#[derive(Default)]
struct ServerSlot(Mutex<ServerLifecycle<Server>>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerOptions {
    server_args: Vec<String>,
    env_path_extensions: Vec<String>,
}

#[tauri::command]
async fn start_lean(
    window: WebviewWindow,
    id: u32,
    session: u32,
    options: ServerOptions,
    events: Channel<ServerEvent>,
    slot: State<'_, ServerSlot>,
    workspaces: State<'_, Workspaces>,
) -> Result<StartResult> {
    require_main_window(window.label())?;
    let ServerOptions {
        server_args,
        env_path_extensions,
    } = options;
    validate_server_options(&server_args, &env_path_extensions)
        .map_err(|error| error.to_string())?;
    if !slot
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .reserve(session)
    {
        return Err("The Lean start request is no longer active.".into());
    }
    let workspaces_ref = Arc::clone(&workspaces.0);
    let extensions_for_prep = env_path_extensions.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let (root, baseline) = {
            let state = workspaces_ref.lock().map_err(|error| error.to_string())?;
            let project = state.active(id)?;
            (
                project.root().to_path_buf(),
                project.configuration().map_err(|error| error.to_string())?,
            )
        };
        let declared = baseline
            .declared()
            .map_err(|error| error.to_string())?
            .to_owned();
        let elan = find_elan(&extensions_for_prep)?;
        let toolchain = preflight(&elan, &root, &extensions_for_prep)?;
        let version = match &toolchain {
            Toolchain::Installed(_, sysroot) => probe_lean_short_version(sysroot),
            _ => None,
        };
        Ok((root, elan, toolchain, version, baseline, declared))
    })
    .await
    .map_err(|error| error.to_string())
    .and_then(|result| result);
    let mut slot = slot.0.lock().map_err(|error| error.to_string())?;
    match prepared {
        Ok((root, elan, Toolchain::Installed(name, sysroot), version, baseline, declared)) => {
            if !slot.launch(session, || {
                let state = workspaces.0.lock().map_err(|error| error.to_string())?;
                state
                    .active(id)?
                    .verify_root()
                    .map_err(|error| error.to_string())?;
                spawn_lean(
                    id,
                    &root,
                    &elan,
                    &name,
                    &sysroot,
                    &server_args,
                    &env_path_extensions,
                    baseline,
                    events,
                )
            })? {
                return Err("The Lean start was cancelled.".into());
            }
            Ok(StartResult::Started {
                name,
                declared,
                version,
            })
        }
        Ok((_, _, Toolchain::Missing(name), _, _, declared)) => {
            slot.stop(session);
            Ok(StartResult::Missing { name, declared })
        }
        Ok((_, _, Toolchain::Unverified, _, _, _)) => {
            slot.stop(session);
            Err("Cannot verify the effective toolchain without network access. Use a pinned project toolchain.".into())
        }
        Err(error) => {
            slot.stop(session);
            Err(error)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_lean(
    project_id: u32,
    root: &Path,
    elan: &Path,
    name: &str,
    sysroot: &Path,
    server_args: &[String],
    env_path_extensions: &[String],
    baseline: Configuration,
    events: Channel<ServerEvent>,
) -> Result<Server> {
    let mut launch = lake_command(sysroot, root, server_args, env_path_extensions)
        .map_err(|error| format!("Cannot run Lake from {name}: {error}"))?;
    let extra_args = if server_args.is_empty() {
        String::new()
    } else {
        format!(" {}", server_args.join(" "))
    };
    let path_note = if env_path_extensions.is_empty() {
        String::new()
    } else {
        let resolved: Vec<String> = env_path_extensions
            .iter()
            .map(|entry| {
                let path = Path::new(entry);
                if path.is_absolute() {
                    path.display().to_string()
                } else {
                    root.join(path).display().to_string()
                }
            })
            .collect();
        format!("\nPATH extensions: {}", resolved.join(", "))
    };
    let _ = events.send(ServerEvent::Output {
        line: format!(
            "Elan: {}\n{} serve -- {}{}{}",
            elan.display(),
            launch.get_program().to_string_lossy(),
            root.display(),
            extra_args,
            path_note
        ),
    });
    let watch = match watch_configuration(root, events.clone()) {
        Ok(watch) => Some(watch),
        Err(error) => {
            let _ = events.send(ServerEvent::Output {
                line: format!("Cannot watch project configuration: {error}"),
            });
            None
        }
    };
    let child = launch
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Cannot run Lake from {name}: {error}"))?;
    let mut server = Server {
        project_id,
        child,
        input: None,
        sources: sysroot
            .canonicalize()
            .ok()
            .and_then(|root| ReadOnlyRoot::open(root.join("src/lean")).ok()),
        configuration: Mutex::new(baseline),
        initial_manifest: Arc::new(AtomicBool::new(false)),
        _watch: watch,
    };
    server.input = Some(
        LeanInput::new(server.child.stdin.take().expect("piped stdin"))
            .map_err(|error| format!("Cannot open Lean input: {error}"))?,
    );
    let output = server.child.stdout.take().expect("piped stdout");
    let stderr = server.child.stderr.take().expect("piped stderr");
    let logs = events.clone();
    let initial_manifest = Arc::clone(&server.initial_manifest);
    let hold_startup_logs =
        cfg!(feature = "e2e") && env::var_os("IRON_LEAN_DELAY_STARTUP_LOG").is_some();
    let start_logs = read_startup_log(stderr.into(), hold_startup_logs, move |line| {
        let failed = lake_reported_fallback(&line);
        if line.contains("no previous manifest, creating one from scratch") {
            initial_manifest.store(true, Ordering::Relaxed);
        }
        let _ = logs.send(ServerEvent::Output { line });
        if failed {
            let _ = logs.send(ServerEvent::WorkspaceFailure);
        }
    })
    .map_err(|error| format!("Cannot read Lean output: {error}"))?;
    thread::spawn(move || {
        let mut reader = BufReader::new(output);
        let mut start_logs = Some(start_logs);
        let reason = loop {
            match Message::read(&mut reader) {
                Ok(Some(message)) => {
                    if let Some(logs) = start_logs.take() {
                        logs.wait();
                    }
                    let message = match ipc_message(message) {
                        Ok(value) => value,
                        Err(error) => break format!("Cannot forward a Lean message: {error}"),
                    };
                    if events.send(ServerEvent::Message { message }).is_err() {
                        return;
                    }
                }
                Ok(None) => break "Lean server closed its output.".into(),
                Err(error) => break format!("Lean protocol error: {error}"),
            }
        };
        let _ = events.send(ServerEvent::Closed { reason });
    });
    Ok(server)
}

fn watch_configuration(
    root: &Path,
    events: Channel<ServerEvent>,
) -> notify::Result<RecommendedWatcher> {
    let watched_root = root.to_path_buf();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let relevant = match result {
            Err(_) => true,
            Ok(event) => {
                !matches!(event.kind, EventKind::Access(_))
                    && (event.need_rescan()
                        || event.paths.iter().any(|path| {
                            path == &watched_root
                                || (path.parent() == Some(&watched_root)
                                    && path.file_name().and_then(|name| name.to_str()).is_some_and(
                                        |name| {
                                            CONFIGURATION_FILES
                                                .iter()
                                                .any(|expected| expected.eq_ignore_ascii_case(name))
                                        },
                                    ))
                        }))
            }
        };
        if relevant {
            let _ = events.send(ServerEvent::ConfigurationChanged);
        }
    })?;
    watcher.watch(root, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

#[tauri::command]
async fn inspect_configuration(
    window: WebviewWindow,
    id: u32,
    session: u32,
    ready: bool,
    slot: State<'_, ServerSlot>,
    workspaces: State<'_, Workspaces>,
) -> Result<Vec<&'static str>> {
    require_main_window(window.label())?;
    let running = slot.0.lock().map_err(|error| error.to_string())?;
    let server = running
        .running(session)
        .filter(|server| server.project_id == id)
        .ok_or("The Lean session is no longer active.")?;
    let state = workspaces.0.lock().map_err(|error| error.to_string())?;
    let current = state
        .active(id)?
        .configuration()
        .map_err(|error| error.to_string())?;
    let mut baseline = server
        .configuration
        .lock()
        .map_err(|error| error.to_string())?;
    if ready {
        baseline.adopt_initial_manifest(&current, server.initial_manifest.load(Ordering::Relaxed));
    }
    Ok(baseline.changes(&current))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DefinitionSource {
    #[serde(flatten)]
    snapshot: Snapshot,
    read_only: bool,
}

#[tauri::command]
async fn read_definition_file(
    window: WebviewWindow,
    id: u32,
    session: u32,
    uri: String,
    slot: State<'_, ServerSlot>,
    workspaces: State<'_, Workspaces>,
) -> Result<DefinitionSource> {
    require_main_window(window.label())?;
    let url = Url::parse(&uri).map_err(|error| error.to_string())?;
    if url.host_str().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("The definition must be a local file.".into());
    }
    let path = url
        .to_file_path()
        .map_err(|()| "The definition must be a local file.")?;
    let running = slot.0.lock().map_err(|error| error.to_string())?;
    let server = running
        .running(session)
        .filter(|server| server.project_id == id)
        .ok_or("The Lean session is no longer active for this project.")?;
    let state = workspaces.0.lock().map_err(|error| error.to_string())?;
    let workspace = state.active(id)?;
    let (snapshot, read_only) = if path.starts_with(workspace.root().join(".lake/packages")) {
        (workspace.read_dependency(&path), true)
    } else if let Ok(relative) = path.strip_prefix(workspace.root()) {
        (
            workspace.read(
                relative
                    .to_str()
                    .ok_or("Invalid project definition path.")?,
            ),
            false,
        )
    } else {
        (
            server
                .sources
                .as_ref()
                .ok_or("Toolchain sources are unavailable.")?
                .read(&path),
            true,
        )
    };
    let snapshot = snapshot.map_err(|error| error.to_string())?;
    if !snapshot.relative.ends_with(".lean") {
        return Err("The definition must be a Lean source file.".into());
    }
    Ok(DefinitionSource {
        snapshot,
        read_only,
    })
}

#[tauri::command]
async fn copy_module_name(
    window: WebviewWindow,
    id: u32,
    session: u32,
    name: String,
    slot: State<'_, ServerSlot>,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    if !module_name::valid_lean_module_name(&name) {
        return Err("Lean did not return a module name.".into());
    }
    let mut child = {
        let running = slot.0.lock().map_err(|error| error.to_string())?;
        running
            .running(session)
            .filter(|server| server.project_id == id)
            .ok_or("The Lean session is no longer active for this project.")?;
        let state = workspaces.0.lock().map_err(|error| error.to_string())?;
        state
            .active(id)?
            .verify_root()
            .map_err(|error| error.to_string())?;
        tokio::process::Command::new("/usr/bin/pbcopy")
            .env("LC_ALL", "en_US.UTF-8")
            .stdin(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| error.to_string())?
    };
    let copied = tokio::time::timeout(Duration::from_secs(2), async {
        let mut input = child
            .stdin
            .take()
            .ok_or("Clipboard input is unavailable.")?;
        input
            .write_all(name.as_bytes())
            .await
            .map_err(|error| error.to_string())?;
        drop(input);
        child.wait().await.map_err(|error| error.to_string())
    })
    .await
    .map_err(|_| "Copy Module Name timed out.")??;
    if !copied.success() {
        return Err("Could not copy the Lean module name.".into());
    }
    Ok(())
}

#[tauri::command]
async fn send_lean(
    window: WebviewWindow,
    session: u32,
    message: Message,
    slot: State<'_, ServerSlot>,
) -> Result<()> {
    require_main_window(window.label())?;
    let sender = slot
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .running(session)
        .and_then(|server| server.input.as_ref())
        .ok_or("The Lean server is no longer active.")?
        .sender();
    LeanInput::send(sender, message)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn stop_lean(window: WebviewWindow, session: u32, slot: State<ServerSlot>) -> Result<()> {
    require_main_window(window.label())?;
    let mut slot = slot.0.lock().map_err(|error| error.to_string())?;
    slot.stop(session);
    Ok(())
}

fn close_main_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        window.close()?;
    }
    Ok(())
}

#[tauri::command]
fn request_quit(window: WebviewWindow, app: AppHandle) -> Result<()> {
    require_main_window(window.label())?;
    close_main_window(&app).map_err(|error| error.to_string())
}

#[tauri::command]
fn test_window_appearance(
    window: WebviewWindow,
    app: AppHandle,
    dark: Option<bool>,
    state: State<TestTheme>,
) -> Result<()> {
    require_main_window(window.label())?;
    if !cfg!(feature = "e2e") {
        return Err("The native test driver is unavailable.".into());
    }
    let theme = dark.map(|dark| {
        if dark {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        }
    });
    *state.0.lock().map_err(|error| error.to_string())? = theme;
    window.set_theme(theme).map_err(|error| error.to_string())?;
    if let Some(detached) = app.get_webview_window("infoview") {
        detached
            .set_theme(theme)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn test_window_size(window: WebviewWindow, width: f64, height: f64) -> Result<()> {
    require_main_window(window.label())?;
    if !cfg!(feature = "e2e") {
        return Err("The native test driver is unavailable.".into());
    }
    window
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|error| error.to_string())
}

#[derive(Default)]
struct FileMenu(Mutex<Option<FileItems>>);

struct FileItems {
    commands: BTreeMap<&'static str, MenuItem<tauri::Wry>>,
    checks: BTreeMap<&'static str, CheckMenuItem<tauri::Wry>>,
    descriptions: BTreeMap<&'static str, CommandDescription>,
    revision: u32,
}

#[derive(Clone, Serialize)]
struct CommandDescription {
    title: &'static str,
    shortcut: Option<&'static str>,
}

#[tauri::command]
fn workbench_commands(
    window: WebviewWindow,
    menu: State<FileMenu>,
) -> Result<BTreeMap<&'static str, CommandDescription>> {
    require_main_window(window.label())?;
    let menu = menu.0.lock().map_err(|error| error.to_string())?;
    let items = menu.as_ref().ok_or("The workbench menu is unavailable.")?;
    Ok(items.descriptions.clone())
}

#[tauri::command]
fn request_workbench_close(window: WebviewWindow, app: AppHandle, action: String) -> Result<()> {
    require_main_window(window.label())?;
    if !matches!(
        action.as_str(),
        "file-close-editor" | "file-close-window" | "quit-iron-lean"
    ) {
        return Err("The requested close action is unavailable.".into());
    }
    dispatch_file_menu(&app, &action).map_err(|error| error.to_string())
}

#[tauri::command]
fn set_file_menu(
    window: WebviewWindow,
    revision: u32,
    enabled: Vec<String>,
    checked: Vec<String>,
    menu: State<FileMenu>,
) -> Result<()> {
    require_main_window(window.label())?;
    let mut menu = menu.0.lock().map_err(|error| error.to_string())?;
    let items = menu.as_mut().ok_or("The File menu is unavailable.")?;
    if revision > items.revision {
        for (&id, item) in &items.commands {
            item.set_enabled(enabled.iter().any(|command| command == id))
                .map_err(|error| error.to_string())?;
        }
        for (&id, item) in &items.checks {
            item.set_enabled(enabled.iter().any(|command| command == id))
                .map_err(|error| error.to_string())?;
            item.set_checked(checked.iter().any(|command| command == id))
                .map_err(|error| error.to_string())?;
        }
        items.revision = revision;
    }
    Ok(())
}

fn dispatch_file_menu(app: &AppHandle, id: &str) -> tauri::Result<()> {
    if matches!(id, "file-close-window" | "file-close-editor") && close_focused_infoview(app)? {
        return Ok(());
    }
    match id {
        "quit-iron-lean" | "file-close-window" => close_main_window(app),
        "file-open-project"
        | "project-select-toolchain"
        | "file-save"
        | "file-save-all"
        | "file-close-editor"
        | "edit-find"
        | "edit-find-next"
        | "edit-find-previous"
        | "edit-find-files"
        | "view-lean-output"
        | "view-problems"
        | "view-lean-infoview"
        | "view-detach-infoview"
        | "view-command-palette"
        | "go-definition"
        | "go-declaration"
        | "go-type-definition"
        | "go-references"
        | "go-call-hierarchy"
        | "go-module-imports"
        | "go-importing-modules"
        | "go-copy-module-name"
        | "go-document-symbol"
        | "go-workspace-symbol"
        | "go-file"
        | "lean-start"
        | "lean-restart"
        | "lean-stop"
        | "lean-restart-file"
        | "lean-show-setup-error"
        | "lean-show-goal"
        | "lean-toggle-all-messages"
        | "lean-toggle-expected-type"
        | "lean-toggle-live-updates"
        | "lean-toggle-pin"
        | "lean-copy-proof-comment"
        | "lean-convert-abbreviation"
        | "lean-find-symbol"
        | "lean-insert-symbol"
        | "lean-copy-symbol"
        | "app-settings" => app.emit_to(EventTarget::window("main"), "file-command", id),
        _ => Ok(()),
    }
}

#[tauri::command]
fn test_file_menu(
    window: WebviewWindow,
    app: AppHandle,
    action: Option<String>,
    checked_state: Option<bool>,
    menu: State<FileMenu>,
) -> Result<BTreeMap<&'static str, bool>> {
    require_main_window(window.label())?;
    if !cfg!(feature = "e2e") {
        return Err("The native test driver is unavailable.".into());
    }
    let state = menu.0.lock().map_err(|error| error.to_string())?;
    let items = state.as_ref().ok_or("The File menu is unavailable.")?;
    if checked_state == Some(true) {
        return items
            .checks
            .iter()
            .map(|(&id, item)| {
                item.is_checked()
                    .map(|checked| (id, checked))
                    .map_err(|error| error.to_string())
            })
            .collect();
    }
    let mut enabled = BTreeMap::new();
    for (&id, item) in &items.commands {
        enabled.insert(id, item.is_enabled().map_err(|error| error.to_string())?);
    }
    for (&id, item) in &items.checks {
        enabled.insert(id, item.is_enabled().map_err(|error| error.to_string())?);
    }
    if let Some(action) = action {
        if enabled.get(action.as_str()) == Some(&true) {
            dispatch_file_menu(&app, &action).map_err(|error| error.to_string())?;
        }
    }
    Ok(enabled)
}

fn native_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let items = menu.items()?;
    let application = items
        .first()
        .and_then(|item| item.as_submenu())
        .ok_or_else(|| tauri::Error::AssetNotFound("macOS app menu".into()))?;
    let submenu = |name| {
        items
            .iter()
            .filter_map(|item| item.as_submenu())
            .find(|submenu| submenu.text().is_ok_and(|text| text == name))
            .ok_or_else(|| tauri::Error::AssetNotFound(format!("macOS {name} menu")))
    };
    let mut commands = BTreeMap::new();
    let mut descriptions = BTreeMap::new();
    let mut append = |submenu: &Submenu<tauri::Wry>,
                      id: &'static str,
                      label: &'static str,
                      shortcut: Option<&'static str>,
                      enabled|
     -> tauri::Result<()> {
        let item = MenuItem::with_id(app, id, label, enabled, shortcut)?;
        submenu.append(&item)?;
        commands.insert(id, item);
        descriptions.insert(
            id,
            CommandDescription {
                title: label,
                shortcut,
            },
        );
        Ok(())
    };
    // Tauri's default macOS app submenu ends with the native Quit item.
    let quit_index = application.items()?.len().saturating_sub(1);
    application.remove_at(quit_index)?;
    let settings = MenuItem::with_id(app, "app-settings", "Settings…", false, Some("Cmd+,"))?;
    application.insert(&settings, 1)?;
    append(
        application,
        "quit-iron-lean",
        "Quit Iron Lean",
        Some("Cmd+Q"),
        true,
    )?;
    let file = submenu("File")?;
    for item in file.items()? {
        file.remove(&item)?;
    }
    append(
        file,
        "file-open-project",
        "Open Project…",
        Some("Cmd+O"),
        false,
    )?;
    append(
        file,
        "project-select-toolchain",
        "Select Project Lean Version…",
        None,
        false,
    )?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    append(file, "file-save", "Save", Some("Cmd+S"), false)?;
    append(file, "file-save-all", "Save All", Some("Alt+Cmd+S"), false)?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    append(
        file,
        "file-close-editor",
        "Close Editor",
        Some("Cmd+W"),
        false,
    )?;
    append(
        file,
        "file-close-window",
        "Close Window",
        Some("Shift+Cmd+W"),
        true,
    )?;
    let edit = submenu("Edit")?;
    edit.append(&PredefinedMenuItem::separator(app)?)?;
    append(edit, "edit-find", "Find…", Some("Cmd+F"), false)?;
    append(
        edit,
        "edit-find-files",
        "Find in Files…",
        Some("Shift+Cmd+F"),
        false,
    )?;
    append(edit, "edit-find-next", "Find Next", Some("Cmd+G"), false)?;
    append(
        edit,
        "edit-find-previous",
        "Find Previous",
        Some("Shift+Cmd+G"),
        false,
    )?;
    let view = submenu("View")?;
    let infoview = CheckMenuItem::with_id(
        app,
        "view-lean-infoview",
        "Lean InfoView",
        false,
        true,
        None::<&str>,
    )?;
    let detach_infoview = CheckMenuItem::with_id(
        app,
        "view-detach-infoview",
        "Detach InfoView",
        false,
        false,
        None::<&str>,
    )?;
    let output = CheckMenuItem::with_id(
        app,
        "view-lean-output",
        "Lean Output",
        false,
        false,
        Some("Shift+Cmd+U"),
    )?;
    let problems = CheckMenuItem::with_id(
        app,
        "view-problems",
        "Problems",
        false,
        false,
        Some("Shift+Cmd+M"),
    )?;
    view.insert(&infoview, 0)?;
    view.insert(&detach_infoview, 1)?;
    view.insert(&problems, 2)?;
    view.insert(&output, 3)?;
    view.insert(&PredefinedMenuItem::separator(app)?, 4)?;
    append(
        view,
        "view-command-palette",
        "Command Palette…",
        Some("Shift+Cmd+P"),
        false,
    )?;
    let go = Submenu::new(app, "Go", true)?;
    append(&go, "go-file", "Go to File…", Some("Cmd+P"), false)?;
    go.append(&PredefinedMenuItem::separator(app)?)?;
    append(&go, "go-definition", "Go to Definition", Some("F12"), false)?;
    append(&go, "go-declaration", "Go to Declaration", None, false)?;
    append(
        &go,
        "go-type-definition",
        "Go to Type Definition",
        None,
        false,
    )?;
    append(
        &go,
        "go-references",
        "Find All References",
        Some("Shift+F12"),
        false,
    )?;
    append(&go, "go-call-hierarchy", "Show Call Hierarchy", None, false)?;
    go.append(&PredefinedMenuItem::separator(app)?)?;
    append(&go, "go-module-imports", "Show Module Imports", None, false)?;
    append(
        &go,
        "go-importing-modules",
        "Show Importing Modules",
        None,
        false,
    )?;
    append(&go, "go-copy-module-name", "Copy Module Name", None, false)?;
    go.append(&PredefinedMenuItem::separator(app)?)?;
    append(
        &go,
        "go-document-symbol",
        "Go to Symbol in File…",
        None,
        false,
    )?;
    append(
        &go,
        "go-workspace-symbol",
        "Go to Workspace Symbol…",
        None,
        false,
    )?;
    let lean = Submenu::new(app, "Lean", true)?;
    append(&lean, "lean-start", "Start Lean", None, false)?;
    append(&lean, "lean-restart", "Restart Lean", None, false)?;
    append(&lean, "lean-stop", "Stop Lean", None, false)?;
    append(
        &lean,
        "lean-restart-file",
        "Restart File",
        Some("Shift+Cmd+X"),
        false,
    )?;
    append(
        &lean,
        "lean-show-setup-error",
        "Show Setup Error",
        None,
        false,
    )?;
    lean.append(&PredefinedMenuItem::separator(app)?)?;
    append(&lean, "lean-show-goal", "Show Goal", None, false)?;
    append(
        &lean,
        "lean-toggle-all-messages",
        "Toggle All Messages",
        Some("Shift+Alt+Cmd+Enter"),
        false,
    )?;
    append(
        &lean,
        "lean-toggle-expected-type",
        "Toggle Expected Type",
        None,
        false,
    )?;
    append(
        &lean,
        "lean-toggle-live-updates",
        "Toggle Live Updates",
        None,
        false,
    )?;
    append(&lean, "lean-toggle-pin", "Toggle Pin", None, false)?;
    append(
        &lean,
        "lean-copy-proof-comment",
        "Copy Contents to Comment",
        None,
        false,
    )?;
    lean.append(&PredefinedMenuItem::separator(app)?)?;
    append(
        &lean,
        "lean-convert-abbreviation",
        "Convert Current Abbreviation",
        None,
        false,
    )?;
    append(
        &lean,
        "lean-find-symbol",
        "Find Unicode Symbol…",
        None,
        false,
    )?;
    append(
        &lean,
        "lean-insert-symbol",
        "Insert Unicode Symbol…",
        None,
        false,
    )?;
    append(
        &lean,
        "lean-copy-symbol",
        "Copy Unicode Symbol…",
        None,
        false,
    )?;
    let window = submenu("Window")?;
    // The Window submenu's last stock item is Close Window; File owns it now.
    window.remove_at(window.items()?.len().saturating_sub(1))?;
    let window_index = menu
        .items()?
        .iter()
        .position(|item| item.id() == window.id())
        .ok_or_else(|| tauri::Error::AssetNotFound("macOS Window menu".into()))?;
    menu.insert(&go, window_index)?;
    menu.insert(&lean, window_index + 1)?;
    if let Ok(help) = submenu("Help") {
        menu.remove(help)?;
    }
    commands.insert("app-settings", settings);
    for (id, title, shortcut) in [
        ("app-settings", "Settings…", Some("Cmd+,")),
        ("view-lean-output", "Lean Output", Some("Shift+Cmd+U")),
        ("view-problems", "Problems", Some("Shift+Cmd+M")),
        ("view-lean-infoview", "Lean InfoView", None),
        ("view-detach-infoview", "Detach InfoView", None),
    ] {
        descriptions.insert(id, CommandDescription { title, shortcut });
    }
    *app.state::<FileMenu>().0.lock().unwrap() = Some(FileItems {
        commands,
        descriptions,
        checks: BTreeMap::from([
            ("view-lean-output", output),
            ("view-problems", problems),
            ("view-lean-infoview", infoview),
            ("view-detach-infoview", detach_infoview),
        ]),
        revision: 0,
    });
    Ok(menu)
}

fn main() {
    #[cfg(all(feature = "e2e", not(debug_assertions)))]
    compile_error!("The native test driver is for debug builds only.");

    let builder = tauri::Builder::default();
    #[cfg(feature = "e2e")]
    let builder = if let Ok(port) = env::var("TAURI_WEBDRIVER_PORT").unwrap_or_default().parse() {
        builder.plugin(tauri_plugin_wdio_webdriver::init_with_port(port))
    } else {
        builder
    };

    builder
        .manage(ServerSlot::default())
        .manage(Workspaces::default())
        .manage(FileMenu::default())
        .manage(InfoviewWindowState::default())
        .manage(TestTheme::default())
        .menu(native_menu)
        .on_menu_event(|app, event| {
            let _ = dispatch_file_menu(app, event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            prepare_workspace,
            load_preferences,
            save_preferences,
            commit_workspace,
            read_project_toolchain,
            set_project_toolchain,
            list_project_toolchains,
            list_published_toolchains,
            change_workspace_file,
            read_workspace_file,
            save_workspace_file,
            read_definition_file,
            copy_module_name,
            inspect_configuration,
            install_toolchain,
            start_lean,
            send_lean,
            stop_lean,
            request_quit,
            request_workbench_close,
            workbench_commands,
            set_file_menu,
            open_infoview_window,
            close_infoview_window,
            focus_infoview_window,
            focus_main_window,
            send_to_infoview_window,
            infoview_bridge_message,
            test_window_appearance,
            test_window_size,
            test_file_menu
        ])
        .build(tauri::generate_context!())
        .expect("build Iron Lean")
        .run(|app, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                window_destroyed(app, &label);
            }
            tauri::RunEvent::Exit => {
                let _ = destroy_infoview(app);
                if let Ok(mut slot) = app.state::<ServerSlot>().0.lock() {
                    slot.close();
                }
            }
            _ => {}
        });
}
