use std::sync::OnceLock;

use dispatch2::DispatchQueue;
use objc2::{
    ffi::{class_addMethod, object_getClass},
    rc::Retained,
    runtime::{AnyObject, Imp, Sel},
    sel, MainThreadMarker,
};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};
use tauri::{AppHandle, Manager};

use crate::{close_main_window, Result};

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn install(app: &AppHandle) -> Result<()> {
    let mtm = MainThreadMarker::new().ok_or("Install the AppKit quit guard on the main thread.")?;
    let native = NSApplication::sharedApplication(mtm);
    let delegate = native
        .delegate()
        .ok_or("The macOS application has no delegate.")?;
    // SAFETY: delegate is a retained Objective-C object.
    let class = unsafe { object_getClass(Retained::as_ptr(&delegate).cast()) };
    let selector = sel!(applicationShouldTerminate:);
    let class_ref =
        unsafe { class.as_ref() }.ok_or("The macOS application delegate has no class.")?;
    if class_ref.instance_method(selector).is_some() {
        return Err(
            "The macOS runtime already handles applicationShouldTerminate:; review quit integration."
                .into(),
        );
    }
    APP.set(app.clone())
        .map_err(|_| "The macOS quit guard is already installed.")?;
    type ShouldTerminate = extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize;
    let method: ShouldTerminate = should_terminate;
    // SAFETY: AppKit expects NSUInteger (self, SEL, NSApplication*) on 64-bit macOS.
    let added = unsafe {
        class_addMethod(
            class.cast_mut(),
            selector,
            std::mem::transmute::<ShouldTerminate, Imp>(method),
            c"Q@:@".as_ptr(),
        )
    };
    if !added.as_bool() {
        return Err("Unable to install the AppKit quit guard.".into());
    }
    // Re-assign the retained delegate so AppKit refreshes its capability cache.
    native.setDelegate(None);
    native.setDelegate(Some(&delegate));
    Ok(())
}

extern "C-unwind" fn should_terminate(_: *mut AnyObject, _: Sel, _: *mut AnyObject) -> usize {
    let Some(app) = APP.get() else {
        return NSApplicationTerminateReply::TerminateCancel.0;
    };
    if app.get_webview_window("main").is_none() {
        return NSApplicationTerminateReply::TerminateNow.0;
    }
    let handle = app.clone();
    DispatchQueue::main().exec_async(move || {
        let _ = close_main_window(&handle);
    });
    NSApplicationTerminateReply::TerminateCancel.0
}

pub fn request_termination() {
    DispatchQueue::main().exec_async(|| {
        if let Some(mtm) = MainThreadMarker::new() {
            NSApplication::sharedApplication(mtm).terminate(None);
        }
    });
}
