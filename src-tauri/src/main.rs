mod infoview_window;
mod module_name;
mod quit;
mod widget_runtime;

use block2::RcBlock;
use infoview_window::{
    close_focused_infoview, close_infoview_window, copy_infoview_text, destroy_infoview,
    focus_infoview_window, focus_main_window, infoview_bridge_message, open_infoview_window,
    require_main_window, send_to_infoview_window, window_destroyed, InfoviewWindowState, TestTheme,
};
use iron_lean::{
    download_job::{
        collect_git_proxy_env, validate_clone_url, validate_clone_url_with_file_root,
        validate_download_folder_name, CloneUrl, DownloadSlot, ReserveError,
    },
    effective_toolchain,
    elan_manager::{
        inspect_elan_toolchains_with, set_default_toolchain_with, uninstall_toolchains_with,
        update_release_channel_with, ActiveSessionState, ChannelUpdateOutcome, DefaultTarget,
        DefaultToolchainOutcome, ElanEnvironment, ElanInventory, ElanJobEvent, ReleaseChannel,
        UninstallOutcome,
    },
    elan_selection_matches, extended_path, find_elan_in, ipc_message, lake_command,
    lake_job::{
        attach_lake_child, resolve_cache_file_paths, verify_update_package,
        wait_attached_lake_child, LakeJobResult, LakeOperation,
    },
    lake_manifest::{DependencyToolchainInfo, LakeManifestInfo},
    lake_reported_fallback, lean_file_command,
    loogle::{
        build_loogle_doc_url, current_loogle_endpoint, search_loogle_with, LoogleOutcome,
        LoogleSlot,
    },
    preferences::Preferences,
    probe_lean_short_version,
    project_toolchain::{
        installed_project_toolchains, published_project_toolchains, PublishedToolchain,
        MAX_RELEASE_CATALOG_BYTES,
    },
    setup_diagnostics::{
        build_workspace_setup_context, collect_setup_information_with, export_markdown_to_path,
        resolve_log_directory, validate_initialize_log_cfg, validate_test_export_path, ExportSlot,
        HelpResource, SetupEnvironment, SetupReport, WorkspaceSetupContext,
    },
    startup_log::read_startup_log,
    system_setup::{
        current_elan_install_source, install_apple_clt_with, install_elan_with,
        resolve_xcode_select_binary, uninstall_elan_with, update_elan_with, CltInstallOutcome,
        ElanInstallOutcome, ElanUninstallOutcome, ElanUpdateOutcome,
    },
    terminal::{
        resolve_shell, run_pty, terminal_path, wait_cleanup, Cleanup, Pty, TerminalEvent,
        TerminalObservation, TerminalOwner, TerminalSize, INPUT_CHUNK_MAX,
    },
    validate_server_options,
    workspace::{
        CloneError, CloneProject, Configuration, FileChange, FileOutcome, LeanFileSelection,
        NewProject, ProjectDestination, ProjectStage, ProjectTemplate, ProjectToolchainChange,
        ProjectToolchainSnapshot, ReadOnlyRoot, Snapshot, ToolchainPin, Workspace,
        CONFIGURATION_FILES,
    },
    LeanInput, ServerLifecycle, Toolchain,
};
use lsp_server::Message;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSModalResponse, NSModalResponseCancel, NSModalResponseOK, NSOpenPanel, NSSavePanel, NSWindow,
};
use objc2_foundation::{NSArray, NSString, NSURL};
use serde::{Deserialize, Serialize};
use std::{
    cell::Cell,
    collections::{BTreeMap, HashSet},
    env,
    io::{self, BufReader, Write},
    os::{
        fd::AsRawFd,
        unix::{
            fs::{OpenOptionsExt, PermissionsExt},
            process::CommandExt,
        },
    },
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
    nested_projects: Vec<String>,
    standalone_file: Option<PathBuf>,
}

fn app_base_config_dir(app: &AppHandle) -> Result<PathBuf> {
    if cfg!(feature = "e2e") {
        if let Some(path) = env::var_os("IRON_LEAN_PREFS_HOME") {
            return Ok(PathBuf::from(path));
        }
    }
    app.path()
        .app_config_dir()
        .map_err(|error| error.to_string())
}

fn preferences_store(app: &AppHandle) -> Result<Preferences> {
    Ok(Preferences::new(
        app_base_config_dir(app)?.join("preferences.json"),
    ))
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

enum Cutover {
    Replace {
        lease: u64,
        previous: Option<u32>,
        candidate: u32,
    },
    Close {
        lease: u64,
        previous: Option<u32>,
    },
    Sealed,
}

#[derive(Default)]
struct Projects {
    next_id: u32,
    next_lease: u64,
    next_terminal_id: u64,
    active: Option<(u32, Workspace)>,
    trusted: Option<u32>,
    candidate: Option<WorkspaceCandidate>,
    cutover: Option<Cutover>,
    terminal: Option<TerminalOwner>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum WorkspaceSelection {
    Nested { id: u32, relative: String },
    LeanFile,
}

enum CandidateOrigin {
    Folder,
    Nested { id: u32, relative: String },
    LeanFile(LeanFileSelection),
}

struct WorkspaceCandidate {
    id: u32,
    workspace: Workspace,
    origin: CandidateOrigin,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum WorkspaceOpening {
    Replace { project: Project },
    Reuse { id: u32, snapshot: Snapshot },
}

impl Projects {
    fn active_id(&self) -> Option<u32> {
        self.active.as_ref().map(|(id, _)| *id)
    }

    fn active(&self, id: u32) -> Result<&Workspace> {
        self.active
            .as_ref()
            .filter(|(current, _)| *current == id)
            .map(|(_, workspace)| workspace)
            .ok_or_else(|| "The project is no longer active.".into())
    }

    fn require_open(&self) -> Result<()> {
        if self.cutover.is_some() {
            return Err("The workspace is changing or closing.".into());
        }
        Ok(())
    }

    fn require_trusted(&self, id: u32) -> Result<&Workspace> {
        self.require_open()?;
        let workspace = self.active(id)?;
        if self.trusted != Some(id) {
            return Err("Trust this workspace before running project tools or a terminal.".into());
        }
        Ok(workspace)
    }

    fn terminal_id(&self) -> Option<u64> {
        self.terminal.as_ref().map(|owner| owner.id)
    }

    fn prepare(
        &mut self,
        workspace: Workspace,
        origin: CandidateOrigin,
    ) -> Result<WorkspaceOpening> {
        self.require_open()?;
        self.next_id += 1;
        let id = self.next_id;
        let project = Project {
            id,
            path: workspace.root().to_path_buf(),
            root_uri: Url::from_directory_path(workspace.root())
                .map_err(|()| "Invalid project URI")?
                .into(),
            files: workspace.files().map_err(|error| error.to_string())?,
            folders: workspace.folders().map_err(|error| error.to_string())?,
            nested_projects: workspace
                .nested_projects()
                .map_err(|error| error.to_string())?,
            standalone_file: workspace.standalone_file(),
        };
        self.candidate = Some(WorkspaceCandidate {
            id,
            workspace,
            origin,
        });
        Ok(WorkspaceOpening::Replace { project })
    }

    fn validate_candidate(&self, id: u32, previous: Option<u32>) -> Result<Option<Snapshot>> {
        let candidate = self
            .candidate
            .as_ref()
            .filter(|candidate| candidate.id == id && self.active_id() == previous)
            .ok_or("The project change is no longer active.")?;
        if let CandidateOrigin::Nested { id, relative } = &candidate.origin {
            self.active(*id)?
                .verify_nested_candidate(relative, &candidate.workspace)
                .map_err(|error| error.to_string())?;
        }
        candidate
            .workspace
            .toolchain_pin()
            .map_err(|error| error.to_string())?;
        if let CandidateOrigin::LeanFile(selection) = &candidate.origin {
            return selection
                .snapshot_in(&candidate.workspace)
                .map(Some)
                .map_err(|error| error.to_string());
        }
        Ok(None)
    }
}

#[derive(Default)]
struct Workspaces(Arc<Mutex<Projects>>);

#[derive(Default)]
struct DownloadState(DownloadSlot);

#[derive(Default)]
struct LakeJobState(DownloadSlot);

#[derive(Default)]
struct ElanJobState(DownloadSlot);

#[derive(Default)]
struct LoogleState(LoogleSlot);

#[tauri::command]
async fn search_loogle(
    window: WebviewWindow,
    job: u32,
    query: String,
    loogle: State<'_, LoogleState>,
) -> Result<LoogleOutcome> {
    require_main_window(window.label())?;
    let slot = loogle.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let endpoint = current_loogle_endpoint()?;
        search_loogle_with(job, &query, &endpoint, &slot)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn cancel_loogle_search(
    window: WebviewWindow,
    job: u32,
    loogle: State<'_, LoogleState>,
) -> Result<()> {
    require_main_window(window.label())?;
    loogle.0.cancel(job);
    Ok(())
}

#[tauri::command]
async fn open_loogle_doc(window: WebviewWindow, module: String, name: String) -> Result<()> {
    require_main_window(window.label())?;
    let url = build_loogle_doc_url(&module, &name)?;
    open_verified_https_url(&url).await
}

#[tauri::command]
async fn inspect_elan_toolchains(
    window: WebviewWindow,
    include_usage: bool,
    env_path_extensions: Vec<String>,
    slot: State<'_, ServerSlot>,
) -> Result<ElanInventory> {
    require_main_window(window.label())?;
    let active_session = slot.active_toolchain_state();
    tauri::async_runtime::spawn_blocking(move || {
        inspect_elan_toolchains_with(
            include_usage,
            &env_path_extensions,
            active_session,
            &ElanEnvironment::current(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn set_default_toolchain(
    window: WebviewWindow,
    job: u32,
    target: DefaultTarget,
    allow_install: bool,
    env_path_extensions: Vec<String>,
    events: Channel<ElanJobEvent>,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<DefaultToolchainOutcome> {
    require_main_window(window.label())?;
    let slot = elan_jobs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        set_default_toolchain_with(
            job,
            target,
            allow_install,
            &env_path_extensions,
            &ElanEnvironment::current(),
            &slot,
            move |event| {
                let _ = events.send(event);
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn update_release_channel(
    window: WebviewWindow,
    job: u32,
    channel: ReleaseChannel,
    env_path_extensions: Vec<String>,
    events: Channel<ElanJobEvent>,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<ChannelUpdateOutcome> {
    require_main_window(window.label())?;
    let slot = elan_jobs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        update_release_channel_with(
            job,
            channel,
            &env_path_extensions,
            &ElanEnvironment::current(),
            &slot,
            move |event| {
                let _ = events.send(event);
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn uninstall_toolchains(
    window: WebviewWindow,
    job: u32,
    toolchains: Vec<String>,
    env_path_extensions: Vec<String>,
    events: Channel<ElanJobEvent>,
    server_slot: State<'_, ServerSlot>,
    lake_jobs: State<'_, LakeJobState>,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<UninstallOutcome> {
    require_main_window(window.label())?;
    let server = Arc::clone(&server_slot.0);
    let lake = lake_jobs.0.clone();
    let slot = elan_jobs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        uninstall_toolchains_with(
            job,
            toolchains,
            &env_path_extensions,
            &ElanEnvironment::current(),
            &slot,
            move || active_toolchain_state_from(&server),
            move || lake.is_busy(),
            move |event| {
                let _ = events.send(event);
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn cancel_elan_job(
    window: WebviewWindow,
    job: u32,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<()> {
    require_main_window(window.label())?;
    elan_jobs.0.cancel(job);
    Ok(())
}

#[tauri::command]
async fn install_apple_clt(
    window: WebviewWindow,
    job: u32,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<CltInstallOutcome> {
    require_main_window(window.label())?;
    let slot = elan_jobs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let xcode_select = resolve_xcode_select_binary()?;
        install_apple_clt_with(job, &xcode_select, &slot)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn install_elan(
    window: WebviewWindow,
    job: u32,
    env_path_extensions: Vec<String>,
    events: Channel<ElanJobEvent>,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<ElanInstallOutcome> {
    require_main_window(window.label())?;
    let slot = elan_jobs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let source = current_elan_install_source()?;
        let raw_env = ElanEnvironment {
            elan_home: env::var_os("ELAN_HOME"),
            home: env::var_os("HOME"),
            path: env::var_os("PATH"),
        };
        install_elan_with(
            job,
            &env_path_extensions,
            &raw_env,
            &slot,
            source,
            move |event| {
                let _ = events.send(event);
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn update_elan(
    window: WebviewWindow,
    job: u32,
    env_path_extensions: Vec<String>,
    events: Channel<ElanJobEvent>,
    server_slot: State<'_, ServerSlot>,
    lake_jobs: State<'_, LakeJobState>,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<ElanUpdateOutcome> {
    require_main_window(window.label())?;
    let server = Arc::clone(&server_slot.0);
    let lake = lake_jobs.0.clone();
    let slot = elan_jobs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let raw_env = ElanEnvironment {
            elan_home: env::var_os("ELAN_HOME"),
            home: env::var_os("HOME"),
            path: env::var_os("PATH"),
        };
        update_elan_with(
            job,
            &env_path_extensions,
            &raw_env,
            &slot,
            move || active_toolchain_state_from(&server),
            move || lake.is_busy(),
            move |event| {
                let _ = events.send(event);
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn uninstall_elan(
    window: WebviewWindow,
    job: u32,
    expected_elan_home: String,
    env_path_extensions: Vec<String>,
    events: Channel<ElanJobEvent>,
    server_slot: State<'_, ServerSlot>,
    lake_jobs: State<'_, LakeJobState>,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<ElanUninstallOutcome> {
    require_main_window(window.label())?;
    let server = Arc::clone(&server_slot.0);
    let lake = lake_jobs.0.clone();
    let slot = elan_jobs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let raw_env = ElanEnvironment {
            elan_home: env::var_os("ELAN_HOME"),
            home: env::var_os("HOME"),
            path: env::var_os("PATH"),
        };
        uninstall_elan_with(
            job,
            expected_elan_home,
            &env_path_extensions,
            &raw_env,
            &slot,
            move || active_toolchain_state_from(&server),
            move || lake.is_busy(),
            move |event| {
                let _ = events.send(event);
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ExportOutcome {
    Cancelled,
    Saved { path: String },
}

fn workspace_setup_context(
    workspaces: &Arc<Mutex<Projects>>,
    id: Option<u32>,
) -> Result<Option<WorkspaceSetupContext>> {
    let state = workspaces.lock().map_err(|error| error.to_string())?;
    let active = state
        .active
        .as_ref()
        .map(|(active_id, ws)| (*active_id, ws));
    build_workspace_setup_context(active, id)
}

#[tauri::command]
async fn collect_setup_information(
    window: WebviewWindow,
    id: Option<u32>,
    env_path_extensions: Vec<String>,
    workspaces: State<'_, Workspaces>,
) -> Result<SetupReport> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let context = workspace_setup_context(&workspaces, id)?;
        let setup_env = SetupEnvironment::current()?;
        collect_setup_information_with(context, &env_path_extensions, &setup_env)
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn pick_export_markdown_path(window: &WebviewWindow) -> Result<Option<PathBuf>> {
    if cfg!(feature = "e2e") {
        if let Some(path) = env::var_os("IRON_LEAN_TEST_EXPORT_PATH").filter(|v| !v.is_empty()) {
            let validated =
                validate_test_export_path(Path::new(&path)).map_err(|error| error.to_string())?;
            return Ok(Some(validated));
        }
    }
    let (reply, result) = tokio::sync::oneshot::channel();
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let Some(main) = MainThreadMarker::new() else {
                let _ = reply.send(Err("The save dialog requires the main thread.".into()));
                return;
            };
            let native = match owner.ns_window() {
                Ok(pointer) => unsafe { &*pointer.cast::<NSWindow>() },
                Err(error) => {
                    let _ = reply.send(Err(error.to_string()));
                    return;
                }
            };
            let panel = NSSavePanel::savePanel(main);
            panel.setCanCreateDirectories(true);
            panel.setNameFieldStringValue(&NSString::from_str("iron-lean-setup-info.md"));
            #[allow(deprecated)]
            panel.setAllowedFileTypes(Some(&NSArray::from_retained_slice(&[NSString::from_str(
                "md",
            )])));
            let picked = panel.clone();
            let reply = Cell::new(Some(reply));
            let complete = RcBlock::new(move |response: NSModalResponse| {
                let result = match response {
                    response if response == NSModalResponseCancel => Ok(None),
                    response if response == NSModalResponseOK => picked
                        .URL()
                        .and_then(|url| url.path())
                        .map(|path| Some(PathBuf::from(path.to_string())))
                        .ok_or_else(|| "The save dialog did not return a local file.".into()),
                    _ => Err("Cannot open the setup export save dialog.".into()),
                };
                if let Some(reply) = reply.take() {
                    let _ = reply.send(result);
                }
            });
            panel.beginSheetModalForWindow_completionHandler(native, &complete);
        })
        .map_err(|error| error.to_string())?;
    result.await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn export_setup_information(
    window: WebviewWindow,
    id: Option<u32>,
    env_path_extensions: Vec<String>,
    workspaces: State<'_, Workspaces>,
    export_slot: State<'_, ExportSlot>,
) -> Result<ExportOutcome> {
    require_main_window(window.label())?;
    let _guard = export_slot.acquire()?;
    let workspaces_for_collect = Arc::clone(&workspaces.0);
    let report = tauri::async_runtime::spawn_blocking(move || {
        let context = workspace_setup_context(&workspaces_for_collect, id)?;
        let setup_env = SetupEnvironment::current()?;
        collect_setup_information_with(context, &env_path_extensions, &setup_env)
    })
    .await
    .map_err(|error| error.to_string())??;

    let Some(target) = pick_export_markdown_path(&window).await? else {
        return Ok(ExportOutcome::Cancelled);
    };
    let markdown = report.markdown;
    let saved = tauri::async_runtime::spawn_blocking(move || {
        export_markdown_to_path(&target, &markdown).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(ExportOutcome::Saved {
        path: saved.to_string_lossy().into_owned(),
    })
}

async fn open_verified_https_url(url: &str) -> Result<()> {
    if !url.starts_with("https://") {
        return Err("Only HTTPS documentation URLs are permitted.".into());
    }
    if cfg!(feature = "e2e") {
        if let Some(log_path) = env::var_os("IRON_LEAN_TEST_OPEN_URL_LOG").filter(|v| !v.is_empty())
        {
            let target = PathBuf::from(log_path);
            if !target.is_absolute() {
                return Err("Test URL log path must be absolute.".into());
            }
            let leaf = target.file_name().ok_or("Invalid test URL log filename.")?;
            let canonical_temp = env::temp_dir()
                .canonicalize()
                .map_err(|error| error.to_string())?;
            let parent = target
                .parent()
                .ok_or("Invalid test URL log path.")?
                .canonicalize()
                .map_err(|error| error.to_string())?;
            if !parent.starts_with(&canonical_temp) {
                return Err("Test URL log path must reside inside temp_dir.".into());
            }
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .custom_flags(libc::O_NOFOLLOW)
                .open(parent.join(leaf))
                .map_err(|error| error.to_string())?;
            writeln!(file, "{url}").map_err(|error| error.to_string())?;
            return Ok(());
        }
    }
    let mut child = tokio::process::Command::new("/usr/bin/open")
        .arg(url)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("Could not open documentation link: {error}"))?;
    let status = match tokio::time::timeout(Duration::from_secs(5), child.wait()).await {
        Ok(result) => result.map_err(|error| error.to_string())?,
        Err(_) => {
            let _ = child.kill().await;
            return Err("Opening the documentation link timed out.".to_owned());
        }
    };
    if !status.success() {
        return Err("Could not open the requested documentation link.".into());
    }
    Ok(())
}

#[tauri::command]
async fn open_help_url(window: WebviewWindow, resource: HelpResource) -> Result<()> {
    require_main_window(window.label())?;
    open_verified_https_url(resource.url()).await
}

async fn pick_lean_file(window: &WebviewWindow) -> Result<Option<PathBuf>> {
    let (reply, result) = tokio::sync::oneshot::channel();
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let Some(main) = MainThreadMarker::new() else {
                let _ = reply.send(Err("The file picker requires the main thread.".into()));
                return;
            };
            let Ok(raw) = owner.ns_window() else {
                let _ = reply.send(Err(
                    "The file picker's workbench window is unavailable.".into()
                ));
                return;
            };
            // Tauri supplies a live NSWindow for this webview on the main thread.
            let native = unsafe { &*raw.cast::<NSWindow>() };
            let panel = NSOpenPanel::openPanel(main);
            panel.setMessage(Some(&NSString::from_str("Open Lean File")));
            panel.setCanChooseDirectories(false);
            panel.setCanChooseFiles(true);
            panel.setCanCreateDirectories(false);
            panel.setAllowsMultipleSelection(false);
            panel.setResolvesAliases(false);
            if cfg!(feature = "e2e") {
                if let Ok(path) = env::var("IRON_LEAN_TEST_FILE_PICKER_DIRECTORY") {
                    let url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(&path), true);
                    panel.setDirectoryURL(Some(&url));
                }
            }
            // Use an extension filter for .lean even if the system has no registered type for it.
            #[allow(deprecated)]
            panel.setAllowedFileTypes(Some(&NSArray::from_retained_slice(&[NSString::from_str(
                "lean",
            )])));
            let picked = panel.clone();
            let reply = Cell::new(Some(reply));
            let complete = RcBlock::new(move |response: NSModalResponse| {
                let result = match response {
                    response if response == NSModalResponseCancel => Ok(None),
                    response if response == NSModalResponseOK => picked
                        .URL()
                        .and_then(|url| url.path())
                        .map(|path| Some(PathBuf::from(path.to_string())))
                        .ok_or_else(|| "The file picker did not return a local file.".into()),
                    _ => Err("Cannot open the Lean file picker.".into()),
                };
                if let Some(reply) = reply.take() {
                    let _ = reply.send(result);
                }
            });
            panel.beginSheetModalForWindow_completionHandler(native, &complete);
        })
        .map_err(|error| error.to_string())?;
    result.await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn prepare_workspace(
    window: WebviewWindow,
    mut path: Option<PathBuf>,
    selection: Option<WorkspaceSelection>,
    workspaces: State<'_, Workspaces>,
) -> Result<Option<WorkspaceOpening>> {
    require_main_window(window.label())?;
    if path.is_some() && !cfg!(feature = "e2e") {
        return Err("Use the native picker to open a project or a file.".into());
    }
    if matches!(selection, Some(WorkspaceSelection::LeanFile)) && path.is_none() {
        path = pick_lean_file(&window).await?;
        if path.is_none() {
            return Ok(None);
        }
    }
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let (workspace, origin) = match selection {
            Some(WorkspaceSelection::LeanFile) => {
                let selection = LeanFileSelection::open(&path.ok_or("Select a Lean file.")?)
                    .map_err(|error| error.to_string())?;
                {
                    let state = workspaces.lock().map_err(|error| error.to_string())?;
                    if let Some((id, active)) = &state.active {
                        if let Ok(snapshot) = selection.snapshot_in(active) {
                            return Ok(Some(WorkspaceOpening::Reuse { id: *id, snapshot }));
                        }
                    }
                }
                let workspace = selection.admit().map_err(|error| error.to_string())?;
                (workspace, CandidateOrigin::LeanFile(selection))
            }
            Some(WorkspaceSelection::Nested { id, relative }) if path.is_none() => {
                let state = workspaces.lock().map_err(|error| error.to_string())?;
                let workspace = state
                    .active(id)?
                    .open_nested_project(&relative)
                    .map_err(|error| error.to_string())?;
                (workspace, CandidateOrigin::Nested { id, relative })
            }
            Some(_) => return Err("Invalid project selection.".into()),
            None => {
                let selected = path.or_else(|| {
                    rfd::FileDialog::new()
                        .set_title("Open Lean Project")
                        .pick_folder()
                });
                let Some(path) = selected else {
                    return Ok(None);
                };
                let workspace =
                    Workspace::open_nearest_project(&path).map_err(|error| error.to_string())?;
                (workspace, CandidateOrigin::Folder)
            }
        };
        let mut state = workspaces.lock().map_err(|error| error.to_string())?;
        state.prepare(workspace, origin).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn grant_workspace_trust(
    window: WebviewWindow,
    id: u32,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = workspaces.lock().map_err(|error| error.to_string())?;
        state.require_open()?;
        state
            .active(id)?
            .verify_ownership()
            .map_err(|error| error.to_string())?;
        state.trusted = Some(id);
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn begin_workspace_cutover(
    window: WebviewWindow,
    id: u32,
    previous: Option<u32>,
    expected_terminal: Option<u64>,
    workspaces: State<'_, Workspaces>,
) -> Result<u64> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = workspaces.lock().map_err(|error| error.to_string())?;
        state.require_open()?;
        state.validate_candidate(id, previous)?;
        if state.terminal_id() != expected_terminal {
            return Err("Terminal state changed before switching workspaces. Try again.".into());
        }
        state.next_lease += 1;
        let lease = state.next_lease;
        state.cutover = Some(Cutover::Replace {
            lease,
            previous,
            candidate: id,
        });
        Ok(lease)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn begin_close_cutover(
    window: WebviewWindow,
    previous: Option<u32>,
    expected_terminal: Option<u64>,
    workspaces: State<'_, Workspaces>,
) -> Result<u64> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = workspaces.lock().map_err(|error| error.to_string())?;
        state.require_open()?;
        if state.active_id() != previous {
            return Err("The active project changed before closing. Try again.".into());
        }
        if state.terminal_id() != expected_terminal {
            return Err("Terminal state changed before closing. Try again.".into());
        }
        state.next_lease += 1;
        let lease = state.next_lease;
        state.cutover = Some(Cutover::Close { lease, previous });
        Ok(lease)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn release_workspace_cutover(
    window: WebviewWindow,
    lease: u64,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    let mut state = workspaces.0.lock().map_err(|error| error.to_string())?;
    if matches!(
        state.cutover,
        Some(Cutover::Replace { lease: current, .. } | Cutover::Close { lease: current, .. })
            if current == lease
    ) {
        state.cutover = None;
    }
    Ok(())
}

#[tauri::command]
async fn commit_workspace(
    window: WebviewWindow,
    id: u32,
    previous: Option<u32>,
    lease: u64,
    workspaces: State<'_, Workspaces>,
) -> Result<Option<Snapshot>> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = workspaces.lock().map_err(|error| error.to_string())?;
        if !matches!(
            state.cutover,
            Some(Cutover::Replace {
                lease: current,
                previous: expected_previous,
                candidate,
            }) if current == lease && expected_previous == previous && candidate == id
        ) {
            return Err("The workspace change fence is no longer active.".into());
        }
        if state.terminal.is_some() {
            return Err("Close the active terminal before switching workspaces.".into());
        }
        let snapshot = state.validate_candidate(id, previous)?;
        state.active = state
            .candidate
            .take()
            .map(|candidate| (candidate.id, candidate.workspace));
        state.trusted = None;
        state.cutover = None;
        Ok(snapshot)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn finalize_workbench_close(
    window: WebviewWindow,
    app: AppHandle,
    lease: u64,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    {
        let mut state = workspaces.0.lock().map_err(|error| error.to_string())?;
        if !matches!(
            state.cutover,
            Some(Cutover::Close {
                lease: current,
                previous: expected_previous,
            }) if current == lease && expected_previous == state.active_id()
        ) {
            return Err("The workbench close fence is no longer active.".into());
        }
        if state.terminal.is_some() {
            return Err("Close the active terminal before closing Iron Lean.".into());
        }
        state.cutover = Some(Cutover::Sealed);
    }
    let _ = destroy_infoview(&app);
    if let Err(error) = window.destroy() {
        if let Ok(mut state) = workspaces.0.lock() {
            if matches!(state.cutover, Some(Cutover::Sealed)) {
                state.cutover = None;
            }
        }
        return Err(error.to_string());
    }
    Ok(())
}

#[tauri::command]
async fn start_terminal(
    window: WebviewWindow,
    id: u32,
    size: TerminalSize,
    env_path_extensions: Vec<String>,
    events: Channel<TerminalEvent>,
    workspaces: State<'_, Workspaces>,
) -> Result<u64> {
    require_main_window(window.label())?;
    let size = size.validate()?;
    let (shell_path, shell_args) = resolve_shell(env::var_os("SHELL").as_deref());
    let path_env = terminal_path(
        env::var_os("ELAN_HOME").as_deref(),
        env::var_os("HOME").as_deref(),
        env::var_os("PATH").as_deref(),
        &env_path_extensions,
    )
    .map_err(|error| error.to_string())?;

    let (terminal_id, pty, streams) = {
        let mut state = workspaces.0.lock().map_err(|error| error.to_string())?;
        let workspace = state.require_trusted(id)?;
        if !workspace.is_lake_project() {
            return Err("The project terminal requires a Lake project.".into());
        }
        if state.terminal.is_some() {
            return Err("Close the active terminal before starting another.".into());
        }
        workspace.verify_root().map_err(|error| error.to_string())?;
        let cwd = workspace
            .anchor_clone()
            .map_err(|error| error.to_string())?;
        let mut command = tokio::process::Command::new(&shell_path);
        command.args(shell_args);
        if let Some(path) = path_env {
            command.env("PATH", path);
        }
        let pty = Pty::spawn_in_dir(&mut command, cwd, size)?;
        state.next_terminal_id += 1;
        let terminal_id = state.next_terminal_id;
        let master_fd = pty.master.get_ref().as_raw_fd();
        let group = Arc::clone(&pty.child.group);
        let (owner, streams) = TerminalOwner::new(terminal_id, size, master_fd, group);
        state.terminal = Some(owner);
        (terminal_id, pty, streams)
    };

    let ws_arc = Arc::clone(&workspaces.0);
    let events_for_run = events.clone();
    tauri::async_runtime::spawn(async move {
        let ws_publish = Arc::clone(&ws_arc);
        let events_publish = events_for_run.clone();
        let reason = run_pty(
            terminal_id,
            pty,
            streams,
            move |event| events_for_run.send(event).is_ok(),
            move |status| {
                let reason = match &status {
                    Cleanup::Retiring => "Retiring terminal processes…".to_owned(),
                    Cleanup::Unconfirmed { reason, .. } => reason.clone(),
                    _ => return,
                };
                if let Ok(state) = ws_publish.lock() {
                    if let Some(owner) = state.terminal.as_ref().filter(|o| o.id == terminal_id) {
                        owner.done.send_replace(status);
                    }
                }
                let _ = events_publish.send(TerminalEvent::Cleanup {
                    id: terminal_id,
                    reason,
                });
            },
        )
        .await;
        if let Ok(mut state) = ws_arc.lock() {
            if state
                .terminal
                .as_ref()
                .is_some_and(|owner| owner.id == terminal_id)
            {
                let owner = state.terminal.take().unwrap();
                owner.done.send_replace(Cleanup::Retired);
            }
        }
        let _ = events.send(TerminalEvent::Closed {
            id: terminal_id,
            reason,
        });
    });

    Ok(terminal_id)
}

#[tauri::command]
fn terminal_input(
    window: WebviewWindow,
    terminal: u64,
    text: String,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    if text.len() > INPUT_CHUNK_MAX {
        return Err("The terminal input chunk exceeds its limit.".into());
    }
    let state = workspaces.0.lock().map_err(|error| error.to_string())?;
    let owner = state
        .terminal
        .as_ref()
        .filter(|owner| owner.id == terminal)
        .ok_or("This terminal is no longer active.")?;
    if *owner.done.borrow() != Cleanup::Live {
        return Err("The terminal is retiring and no longer accepts input.".into());
    }
    owner
        .input
        .try_send(text.into_bytes())
        .map_err(|_| "The terminal input queue is full or closed.".into())
}

#[tauri::command]
fn terminal_ack(
    window: WebviewWindow,
    terminal: u64,
    sequence: u64,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    let state = workspaces.0.lock().map_err(|error| error.to_string())?;
    if let Some(owner) = state.terminal.as_ref().filter(|owner| owner.id == terminal) {
        owner.acknowledge(sequence);
    }
    Ok(())
}

#[tauri::command]
fn terminal_resize(
    window: WebviewWindow,
    terminal: u64,
    size: TerminalSize,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    let size = size.validate()?;
    let state = workspaces.0.lock().map_err(|error| error.to_string())?;
    let owner = state
        .terminal
        .as_ref()
        .filter(|owner| owner.id == terminal)
        .ok_or("This terminal is no longer active.")?;
    owner.size.send_replace(size);
    Ok(())
}

#[tauri::command]
async fn stop_terminal(
    window: WebviewWindow,
    terminal: u64,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    let done = {
        let state = workspaces.0.lock().map_err(|error| error.to_string())?;
        state
            .terminal
            .as_ref()
            .filter(|owner| owner.id == terminal)
            .map(TerminalOwner::request_stop)
    };
    wait_cleanup(done).await
}

#[tauri::command]
fn test_terminal_observation(
    window: WebviewWindow,
    workspaces: State<'_, Workspaces>,
) -> Result<Option<TerminalObservation>> {
    require_main_window(window.label())?;
    if !cfg!(feature = "e2e") {
        return Err("The native test driver is unavailable.".into());
    }
    let state = workspaces.0.lock().map_err(|error| error.to_string())?;
    Ok(state.terminal.as_ref().map(|owner| {
        owner
            .observed
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .clone()
    }))
}

#[tauri::command]
fn test_appkit_quit(window: WebviewWindow) -> Result<()> {
    require_main_window(window.label())?;
    if !cfg!(feature = "e2e") {
        return Err("The native test driver is unavailable.".into());
    }
    quit::request_termination();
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
async fn verify_workspace_files(
    window: WebviewWindow,
    id: u32,
    uris: Vec<String>,
    workspaces: State<'_, Workspaces>,
) -> Result<()> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let state = workspaces.lock().map_err(|error| error.to_string())?;
        let project = state.active(id)?;
        for uri in uris {
            project
                .verify_file_scope(&uri)
                .map_err(|error| error.to_string())?;
        }
        Ok(())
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
    list_installed_toolchains(&env_path_extensions, None).await
}

async fn list_installed_toolchains(
    env_path_extensions: &[String],
    home: Option<&Path>,
) -> Result<Vec<String>> {
    validate_server_options(&[], env_path_extensions).map_err(|error| error.to_string())?;
    let elan = find_elan(env_path_extensions)?;
    let mut command = tokio::process::Command::new(elan);
    command.args(["toolchain", "list"]);
    if let Some(home) = home {
        command.env("ELAN_HOME", home);
    }
    if let Some(path) = extended_path(env::var_os("PATH").as_deref(), None, env_path_extensions) {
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

fn creation_elan_home() -> Result<PathBuf> {
    env::var_os("ELAN_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(".elan")))
        .filter(|home| home.is_absolute() && home.is_dir())
        .ok_or_else(|| "Could not locate the configured Elan home.".into())
}

#[derive(Serialize)]
struct NewProjectVersion {
    version: String,
    mathlib: bool,
}

#[tauri::command]
async fn list_new_project_versions(
    window: WebviewWindow,
    env_path_extensions: Vec<String>,
) -> Result<Vec<NewProjectVersion>> {
    require_main_window(window.label())?;
    let home = creation_elan_home()?;
    Ok(list_installed_toolchains(&env_path_extensions, Some(&home))
        .await?
        .into_iter()
        .filter(|version| ProjectTemplate::Lean.supports(version))
        .map(|version| NewProjectVersion {
            mathlib: ProjectTemplate::Mathlib.supports(&version),
            version,
        })
        .collect())
}

fn executable(path: &Path) -> bool {
    path.metadata()
        .is_ok_and(|info| info.is_file() && info.permissions().mode() & 0o111 != 0)
}

async fn find_creation_git() -> Result<PathBuf> {
    let mut command = tokio::process::Command::new("/usr/bin/xcode-select");
    command.arg("-p");
    let developer = bounded_tool_output(
        command,
        4096,
        Duration::from_secs(4),
        "Finding Git in the macOS developer tools",
    )
    .await
    .map_err(|_| "Git requires the macOS Command Line Tools or Xcode.")?;
    let root = Path::new(
        std::str::from_utf8(&developer)
            .map_err(|error| error.to_string())?
            .trim_end_matches(['\r', '\n']),
    );
    let git = root.join("usr/bin/git");
    if !git.is_absolute() || !executable(&git) {
        return Err("The selected macOS developer tools do not provide Git.".into());
    }
    Ok(git)
}

fn creation_recovery(stage: &ProjectStage, attempted: &Path) -> String {
    match stage.recovery_path() {
        Ok(path) => format!("Generated files are at {}.", path.display()),
        Err(_) => format!("Attempted path (unverified): {}.", attempted.display()),
    }
}

fn download_recovery(stage: &ProjectStage, attempted: &Path) -> String {
    match stage.recovery_path() {
        Ok(path) => format!("Downloaded files are at {}.", path.display()),
        Err(_) => format!("Attempted path (unverified): {}.", attempted.display()),
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum DownloadEvent {
    Started { destination: PathBuf },
    Progress { line: String },
    Publishing,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum DownloadOutcome {
    Dismissed,
    Cancelled,
    Ready { project: Project },
}

async fn find_download_git() -> Result<PathBuf> {
    if cfg!(feature = "e2e") {
        if let Some(path) = env::var_os("IRON_LEAN_TEST_GIT").filter(|v| !v.is_empty()) {
            let path = PathBuf::from(path);
            if path.is_absolute() && executable(&path) {
                return Ok(path);
            }
            return Err("Configured test Git wrapper is unavailable.".into());
        }
    }
    find_creation_git().await
}

fn cleanup_download_stage(stage: &ProjectStage, context: &str) -> Result<()> {
    stage.cleanup().map_err(|clean_err| {
        format!(
            "{context} (cleanup stopped: {clean_err}) {}",
            download_recovery(stage, stage.path())
        )
    })
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum PreflightOutcome {
    Installed { name: String, declared: String },
    Missing { name: String, declared: String },
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum LakeJobEvent {
    Progress { line: String },
    Output { line: String },
}

#[tauri::command]
async fn read_lake_manifest(
    window: WebviewWindow,
    id: u32,
    workspaces: State<'_, Workspaces>,
) -> Result<LakeManifestInfo> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let state = workspaces.lock().map_err(|error| error.to_string())?;
        let project = state.active(id)?;
        project
            .read_lake_manifest()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn inspect_dependency_toolchain(
    window: WebviewWindow,
    id: u32,
    package: String,
    workspaces: State<'_, Workspaces>,
) -> Result<DependencyToolchainInfo> {
    require_main_window(window.label())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let state = workspaces.lock().map_err(|error| error.to_string())?;
        let project = state.active(id)?;
        project
            .inspect_dependency_toolchain(&package)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn preflight_lake_project(
    window: WebviewWindow,
    id: u32,
    uris: Option<Vec<String>>,
    package: Option<String>,
    env_path_extensions: Vec<String>,
    workspaces: State<'_, Workspaces>,
) -> Result<PreflightOutcome> {
    require_main_window(window.label())?;
    validate_server_options(&[], &env_path_extensions).map_err(|error| error.to_string())?;
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let (root, pin) = {
            let state = workspaces.lock().map_err(|error| error.to_string())?;
            let project = state.require_trusted(id)?;
            if !project.is_lake_project() {
                return Err("This operation requires a Lake project.".into());
            }
            if let Some(uris) = &uris {
                resolve_cache_file_paths(project, uris).map_err(|error| error.to_string())?;
            }
            if let Some(package) = &package {
                verify_update_package(project, package).map_err(|error| error.to_string())?;
            }
            (
                project.root().to_path_buf(),
                project.toolchain_pin().map_err(|error| error.to_string())?,
            )
        };
        let declared = pin
            .as_ref()
            .map(|p| p.snapshot.text.trim().to_owned())
            .ok_or_else(|| "Invalid lean-toolchain file.".to_string())?;
        let elan = find_elan(&env_path_extensions)?;
        let toolchain = preflight(&elan, &root, pin.as_ref(), &env_path_extensions)?;
        {
            let state = workspaces.lock().map_err(|error| error.to_string())?;
            let project = state.require_trusted(id)?;
            verify_launch_pin(project, pin.as_ref())?;
            if let Some(uris) = &uris {
                resolve_cache_file_paths(project, uris).map_err(|error| error.to_string())?;
            }
            if let Some(package) = &package {
                verify_update_package(project, package).map_err(|error| error.to_string())?;
            }
        }
        match toolchain {
            Toolchain::Installed(name, _) => Ok(PreflightOutcome::Installed { name, declared }),
            Toolchain::Missing(name) => Ok(PreflightOutcome::Missing { name, declared }),
            Toolchain::Unverified => Err(
                "Cannot verify the effective toolchain without network access. Select an exact Lean version in Elan or in lean-toolchain."
                    .into(),
            ),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn cancel_lake_job(
    window: WebviewWindow,
    job: u32,
    lake_jobs: State<'_, LakeJobState>,
) -> Result<()> {
    require_main_window(window.label())?;
    lake_jobs.0.cancel(job);
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn run_lake_job(
    window: WebviewWindow,
    id: u32,
    job: u32,
    operation: LakeOperation,
    env_path_extensions: Vec<String>,
    events: Channel<LakeJobEvent>,
    workspaces: State<'_, Workspaces>,
    lake_jobs: State<'_, LakeJobState>,
) -> Result<LakeJobResult> {
    require_main_window(window.label())?;
    validate_server_options(&[], &env_path_extensions).map_err(|error| error.to_string())?;
    {
        let state = workspaces.0.lock().map_err(|error| error.to_string())?;
        state.require_trusted(id)?;
    }
    let lease = match lake_jobs.0.reserve_checked(job) {
        Ok(lease) => lease,
        Err(ReserveError::Cancelled) => return Ok(LakeJobResult::Cancelled),
        Err(error) => return Err(error.message().into()),
    };

    struct PreparedLakeJob {
        pin: Option<ToolchainPin>,
        sysroot: PathBuf,
        lean_version: Option<String>,
    }

    let workspaces_for_prep = Arc::clone(&workspaces.0);
    let op_for_prep = operation.clone();
    let exts_for_prep = env_path_extensions.clone();
    let lease_cancelled = lease.cancel_receiver();
    let prep = tauri::async_runtime::spawn_blocking(
        move || -> Result<Option<PreparedLakeJob>> {
            let (root, pin) = {
                let state = workspaces_for_prep
                    .lock()
                    .map_err(|error| error.to_string())?;
                let project = state.require_trusted(id)?;
                if !project.is_lake_project() {
                    return Err("This operation requires a Lake project.".into());
                }
                if let LakeOperation::FetchFileCaches { uris } = &op_for_prep {
                    resolve_cache_file_paths(project, uris).map_err(|error| error.to_string())?;
                }
                if let LakeOperation::UpdateDependency { package } = &op_for_prep {
                    verify_update_package(project, package).map_err(|error| error.to_string())?;
                }
                (
                    project.root().to_path_buf(),
                    project.toolchain_pin().map_err(|error| error.to_string())?,
                )
            };
            if *lease_cancelled.borrow() {
                return Ok(None);
            }
            let elan = find_elan(&exts_for_prep)?;
            let toolchain = preflight(&elan, &root, pin.as_ref(), &exts_for_prep)?;
            let sysroot = match toolchain {
                Toolchain::Installed(_, sysroot) => sysroot,
                Toolchain::Missing(name) => {
                    return Err(format!(
                        "Toolchain required: {name}. Install it before running Lake."
                    ));
                }
                Toolchain::Unverified => {
                    return Err(
                        "Cannot verify the effective toolchain without network access. Select an exact Lean version in Elan or in lean-toolchain."
                            .into(),
                    );
                }
            };
            let lean_version = probe_lean_short_version(&sysroot);
            if *lease_cancelled.borrow() {
                return Ok(None);
            }
            Ok(Some(PreparedLakeJob {
                pin,
                sysroot,
                lean_version,
            }))
        },
    )
    .await
    .map_err(|error| error.to_string())?;

    let prepared = match prep {
        Ok(Some(prepared)) => prepared,
        Ok(None) => return Ok(LakeJobResult::Cancelled),
        Err(_) if lease.is_cancelled() => return Ok(LakeJobResult::Cancelled),
        Err(error) => return Err(error),
    };
    let PreparedLakeJob {
        pin,
        sysroot,
        lean_version,
    } = prepared;

    // Lock Workspaces -> JobSlot synchronously with no intermediate await so Child is
    // immediately wrapped in AttachedLakeChild and attached to LakeJobState.
    let attached = {
        let state = workspaces.0.lock().map_err(|error| error.to_string())?;
        let project = state.require_trusted(id)?;
        if lease.is_cancelled() {
            None
        } else {
            verify_launch_pin(project, pin.as_ref())?;
            attach_lake_child(
                project,
                &sysroot,
                lean_version.as_deref(),
                &operation,
                &env_path_extensions,
                &lease,
            )?
        }
    };

    let Some(attached) = attached else {
        return Ok(LakeJobResult::Cancelled);
    };

    let deadline = if matches!(operation, LakeOperation::ProbeCache) {
        Duration::from_secs(5 * 60)
    } else {
        Duration::from_secs(30 * 60)
    };
    let progress_events = events.clone();
    wait_attached_lake_child(
        attached,
        &operation,
        deadline,
        move |line| {
            let _ = progress_events.send(LakeJobEvent::Progress { line });
        },
        move |line| {
            let _ = events.send(LakeJobEvent::Output { line });
        },
    )
    .await
}

#[tauri::command]
fn cancel_download_project(
    window: WebviewWindow,
    job: u32,
    downloads: State<'_, DownloadState>,
) -> Result<()> {
    require_main_window(window.label())?;
    downloads.0.cancel(job);
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn download_lean_project(
    window: WebviewWindow,
    job: u32,
    request: CloneProject,
    parent: Option<PathBuf>,
    previous: Option<u32>,
    events: Channel<DownloadEvent>,
    workspaces: State<'_, Workspaces>,
    downloads: State<'_, DownloadState>,
) -> Result<DownloadOutcome> {
    require_main_window(window.label())?;
    if parent.is_some() && !cfg!(feature = "e2e") {
        return Err("Use the native folder picker to choose a project location.".into());
    }
    validate_download_folder_name(&request.name).map_err(|error| error.to_string())?;
    let url = if cfg!(feature = "e2e") {
        let allowed = env::var_os("IRON_LEAN_ALLOW_FILE_CLONE_ROOT")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from);
        validate_clone_url_with_file_root(&request.url, allowed.as_deref())
            .map_err(|error| error.to_string())?
    } else {
        validate_clone_url(&request.url)
            .map(CloneUrl::Https)
            .map_err(|error| error.to_string())?
    };
    let proxy_env = if url.is_file() {
        Vec::new()
    } else {
        collect_git_proxy_env(|key| env::var_os(key)).map_err(|error| error.to_string())?
    };

    let lease = downloads.0.reserve(job).map_err(str::to_owned)?;
    let folder_name = request.name.clone();
    let destination = tauri::async_runtime::spawn_blocking(move || {
        parent
            .or_else(|| {
                rfd::FileDialog::new()
                    .set_title("Choose the Parent Folder for the Downloaded Lean Project")
                    .pick_folder()
            })
            .map(|path| {
                ProjectDestination::open_for_download(&path, folder_name)
                    .map_err(|error| error.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())??;
    let Some(destination) = destination else {
        return Ok(DownloadOutcome::Dismissed);
    };
    if lease.is_cancelled() {
        return Ok(DownloadOutcome::Cancelled);
    }

    let path = destination.path();
    let _ = events.send(DownloadEvent::Started {
        destination: path.clone(),
    });
    let git = find_download_git().await?;
    if lease.is_cancelled() {
        return Ok(DownloadOutcome::Cancelled);
    }

    let current = move |state: &Projects| {
        (state.active_id() == previous)
            .then_some(())
            .ok_or("The workbench changed during project download.")
    };
    let stage = {
        let state = workspaces.0.lock().map_err(|error| error.to_string())?;
        current(&state)?;
        if lease.is_cancelled() {
            return Ok(DownloadOutcome::Cancelled);
        }
        destination.stage().map_err(|error| error.to_string())?
    };
    if lease.is_cancelled() {
        cleanup_download_stage(&stage, "Download cancelled")?;
        return Ok(DownloadOutcome::Cancelled);
    }

    let progress_events = events.clone();
    if let Err(error) = stage
        .clone_repository(
            &url,
            &git,
            &proxy_env,
            &lease,
            Duration::from_secs(15 * 60),
            move |line| {
                let _ = progress_events.send(DownloadEvent::Progress { line });
            },
        )
        .await
    {
        return match error {
            CloneError::Cancelled => {
                cleanup_download_stage(&stage, "Download cancelled")?;
                Ok(DownloadOutcome::Cancelled)
            }
            CloneError::TimedOut | CloneError::Failed(_) => {
                let message = format!("Project download failed: {error}");
                cleanup_download_stage(&stage, &message)?;
                Err(message)
            }
        };
    }

    // Step (1): cancellation recheck.
    if lease.is_cancelled() {
        cleanup_download_stage(&stage, "Download cancelled")?;
        return Ok(DownloadOutcome::Cancelled);
    }
    // Step (2): Lake-root validation directly on the held descriptor (before path checks).
    if let Err(error) = stage.verify_cloned_project() {
        let message = format!("Project download failed: {error}");
        cleanup_download_stage(&stage, &message)?;
        return Err(message);
    }

    // Step (3): lock Workspaces before DownloadSlot, check ownership & cancel, publish exclusively.
    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = workspaces.lock().map_err(|error| {
            format!(
                "Project download stopped: {error} {}",
                download_recovery(&stage, stage.path())
            )
        })?;
        if lease.is_cancelled() {
            drop(state);
            cleanup_download_stage(&stage, "Download cancelled")?;
            return Ok(DownloadOutcome::Cancelled);
        }
        if let Err(error) = current(&state) {
            return Err(format!(
                "Project download stopped: {error} {}",
                download_recovery(&stage, stage.path())
            ));
        }
        if let Err(error) = stage.verify_ready_to_publish() {
            return Err(format!(
                "Project download stopped: {error} {}",
                download_recovery(&stage, stage.path())
            ));
        }
        if !lease.begin_publish() {
            drop(state);
            cleanup_download_stage(&stage, "Download cancelled")?;
            return Ok(DownloadOutcome::Cancelled);
        }
        let _ = events.send(DownloadEvent::Publishing);
        if let Err(error) = stage.publish_download() {
            return Err(format!(
                "Project download stopped: {error} {}",
                download_recovery(&stage, stage.path())
            ));
        }
        let downloaded = |error: &dyn std::fmt::Display| {
            format!(
                "Could not open the downloaded project: {error} {}",
                download_recovery(&stage, &path)
            )
        };
        let workspace = stage.admit().map_err(|error| downloaded(&error))?;
        match state
            .prepare(workspace, CandidateOrigin::Folder)
            .map_err(|error| downloaded(&error))?
        {
            WorkspaceOpening::Replace { project } => Ok(DownloadOutcome::Ready { project }),
            WorkspaceOpening::Reuse { .. } => unreachable!(),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn create_lean_project(
    window: WebviewWindow,
    request: NewProject,
    parent: Option<PathBuf>,
    previous: Option<u32>,
    env_path_extensions: Vec<String>,
    workspaces: State<'_, Workspaces>,
) -> Result<Option<WorkspaceOpening>> {
    require_main_window(window.label())?;
    request.validate().map_err(|error| error.to_string())?;
    if parent.is_some() && !cfg!(feature = "e2e") {
        return Err("Use the native folder picker to choose a project location.".into());
    }
    let version = request.version.clone();
    let destination = tauri::async_runtime::spawn_blocking(move || {
        parent
            .or_else(|| {
                rfd::FileDialog::new()
                    .set_title("Choose the Parent Folder for the New Lean Project")
                    .pick_folder()
            })
            .map(|path| ProjectDestination::open(&path, request).map_err(|error| error.to_string()))
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())??;
    let Some(destination) = destination else {
        return Ok(None);
    };

    let home = creation_elan_home()?;
    let installed = list_installed_toolchains(&env_path_extensions, Some(&home)).await?;
    if !installed.contains(&version) {
        return Err(format!("{version} is not installed. Install the exact Lean version with Elan before creating the project."));
    }
    // Elan encodes '/' as '--' and ':' as '---' for its local installed directory.
    let sysroot = home
        .join("toolchains")
        .join(version.replace('/', "--").replace(':', "---"));
    if !executable(&sysroot.join("bin/lean")) || !executable(&sysroot.join("bin/lake")) {
        return Err(format!(
            "The installed Lean version {version} is missing Lean or Lake."
        ));
    }
    let git = find_creation_git().await?;
    let path = destination.path();
    let current = move |state: &Projects| {
        (state.active_id() == previous)
            .then_some(())
            .ok_or("The workbench changed during project creation.")
    };
    let stage = {
        let state = workspaces.0.lock().map_err(|error| error.to_string())?;
        current(&state)?;
        destination.stage().map_err(|error| error.to_string())?
    };
    stage.scaffold(&sysroot, &git).await.map_err(|error| {
        format!(
            "Project creation stopped: {error} {}",
            creation_recovery(&stage, stage.path())
        )
    })?;

    let workspaces = Arc::clone(&workspaces.0);
    tauri::async_runtime::spawn_blocking(move || {
        let incomplete = |error: &dyn std::fmt::Display| {
            format!(
                "Project creation stopped: {error} {}",
                creation_recovery(&stage, stage.path())
            )
        };
        let mut state = workspaces.lock().map_err(|error| incomplete(&error))?;
        current(&state).map_err(|error| incomplete(&error))?;
        stage.publish().map_err(|error| incomplete(&error))?;
        let created = |error: &dyn std::fmt::Display| {
            format!(
                "Could not open the new project: {error} {}",
                creation_recovery(&stage, &path)
            )
        };
        let workspace = stage.admit().map_err(|error| created(&error))?;
        state
            .prepare(workspace, CandidateOrigin::Folder)
            .map(Some)
            .map_err(|error| created(&error))
    })
    .await
    .map_err(|error| error.to_string())?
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

fn preflight(
    elan: &Path,
    root: &Path,
    pin: Option<&ToolchainPin>,
    env_path_extensions: &[String],
) -> Result<Toolchain> {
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
    if !elan_selection_matches(&state, pin.map(|pin| pin.path.as_path())) {
        return Err("Elan did not resolve the expected lean-toolchain context. Reopen the workspace and try again.".into());
    }
    Ok(effective_toolchain(&state))
}

fn verify_launch_pin(project: &Workspace, expected: Option<&ToolchainPin>) -> Result<()> {
    let current = project.toolchain_pin().map_err(|error| error.to_string())?;
    if current.as_ref() != expected {
        return Err("The workspace's lean-toolchain changed during preflight. Try again.".into());
    }
    Ok(())
}

#[tauri::command]
async fn install_toolchain(
    window: WebviewWindow,
    id: u32,
    expected: String,
    env_path_extensions: Vec<String>,
    workspaces: State<'_, Workspaces>,
    elan_jobs: State<'_, ElanJobState>,
) -> Result<()> {
    require_main_window(window.label())?;
    validate_server_options(&[], &env_path_extensions).map_err(|error| error.to_string())?;
    let workspaces = Arc::clone(&workspaces.0);
    let elan_slot = elan_jobs.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _elan_guard = elan_slot
            .reserve_internal()
            .map_err(|error| error.message().to_owned())?;
        let (root, pin) = {
            let state = workspaces.lock().map_err(|error| error.to_string())?;
            let project = state.require_trusted(id)?;
            (
                project.root().to_path_buf(),
                project.toolchain_pin().map_err(|error| error.to_string())?,
            )
        };
        let elan = find_elan(&env_path_extensions)?;
        if preflight(&elan, &root, pin.as_ref(), &env_path_extensions)?
            != Toolchain::Missing(expected.clone())
        {
            return Err(
                "The effective toolchain changed. Check the workspace again before installing."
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
        let child = {
            let state = workspaces.lock().map_err(|error| error.to_string())?;
            verify_launch_pin(state.require_trusted(id)?, pin.as_ref())?;
            command
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|error| error.to_string())?
        };
        let output = child
            .wait_with_output()
            .map_err(|error| error.to_string())?;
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
    #[serde(rename_all = "camelCase")]
    Started {
        name: String,
        declared: Option<String>,
        version: Option<String>,
        log_dir: Option<String>,
    },
    Missing {
        name: String,
        declared: Option<String>,
    },
}

struct Server {
    project_id: u32,
    toolchain_name: String,
    child: Child,
    input: Option<LeanInput>,
    sources: Option<ReadOnlyRoot>,
    configuration: Mutex<Configuration>,
    initial_manifest: Arc<AtomicBool>,
    _watch: Option<RecommendedWatcher>,
    _no_lake: Option<tempfile::TempDir>,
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
struct ServerSlot(Arc<Mutex<ServerLifecycle<Server>>>);

fn active_toolchain_state_from(slot: &Arc<Mutex<ServerLifecycle<Server>>>) -> ActiveSessionState {
    let Ok(guard) = slot.lock() else {
        return ActiveSessionState::Starting;
    };
    guard.inspect_active(
        || ActiveSessionState::Starting,
        |server| ActiveSessionState::Running(server.toolchain_name.clone()),
        || ActiveSessionState::Idle,
    )
}

impl ServerSlot {
    fn active_toolchain_state(&self) -> ActiveSessionState {
        active_toolchain_state_from(&self.0)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerOptions {
    server_args: Vec<String>,
    env_path_extensions: Vec<String>,
    #[serde(default)]
    log_dir: Option<String>,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn start_lean(
    window: WebviewWindow,
    app: AppHandle,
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
        log_dir,
    } = options;
    validate_server_options(&server_args, &env_path_extensions)
        .map_err(|error| error.to_string())?;
    {
        let state = workspaces.0.lock().map_err(|error| error.to_string())?;
        state.require_trusted(id)?;
    }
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
        let (root, baseline, pin) = {
            let state = workspaces_ref.lock().map_err(|error| error.to_string())?;
            let project = state.require_trusted(id)?;
            (
                project.root().to_path_buf(),
                project.configuration().map_err(|error| error.to_string())?,
                project.toolchain_pin().map_err(|error| error.to_string())?,
            )
        };
        if !baseline.matches_pin(pin.as_ref()) {
            return Err(
                "The workspace's lean-toolchain changed during preflight. Try again.".into(),
            );
        }
        let declared = pin.as_ref().map(|pin| pin.snapshot.text.trim().to_owned());
        let elan = find_elan(&extensions_for_prep)?;
        let toolchain = preflight(&elan, &root, pin.as_ref(), &extensions_for_prep)?;
        {
            let state = workspaces_ref.lock().map_err(|error| error.to_string())?;
            verify_launch_pin(state.require_trusted(id)?, pin.as_ref())?;
        }
        let version = match &toolchain {
            Toolchain::Installed(_, sysroot) => probe_lean_short_version(sysroot),
            _ => None,
        };
        Ok((elan, toolchain, version, baseline, declared, pin))
    })
    .await
    .map_err(|error| error.to_string())
    .and_then(|result| result);
    let mut slot = slot.0.lock().map_err(|error| error.to_string())?;
    match prepared {
        Ok((elan, Toolchain::Installed(name, sysroot), version, baseline, declared, pin)) => {
            let mut authorized_log_dir: Option<String> = None;
            if !slot.launch(session, || {
                let state = workspaces.0.lock().map_err(|error| error.to_string())?;
                let workspace = state.require_trusted(id)?;
                workspace
                    .verify_ownership()
                    .map_err(|error| error.to_string())?;
                verify_launch_pin(workspace, pin.as_ref())?;
                let resolved_log_dir = if let Some(ref requested) = log_dir {
                    match app_base_config_dir(&app)
                        .map(|dir| dir.join("logs"))
                        .and_then(|app_logs_dir| {
                            resolve_log_directory(workspace, requested, &app_logs_dir)
                                .map_err(|error| error.to_string())
                        }) {
                        Ok(dir) => {
                            authorized_log_dir = Some(dir.to_string_lossy().into_owned());
                            Some(dir)
                        }
                        Err(error) => {
                            let _ = events.send(ServerEvent::Output {
                                line: format!("Lean server logging disabled: {error}"),
                            });
                            None
                        }
                    }
                } else {
                    None
                };
                spawn_lean(
                    id,
                    workspace,
                    pin.as_ref(),
                    &elan,
                    &name,
                    &sysroot,
                    &server_args,
                    &env_path_extensions,
                    baseline,
                    events,
                    Arc::clone(&workspaces.0),
                    resolved_log_dir,
                )
            })? {
                return Err("The Lean start was cancelled.".into());
            }
            Ok(StartResult::Started {
                name,
                declared,
                version,
                log_dir: authorized_log_dir,
            })
        }
        Ok((_, Toolchain::Missing(name), _, _, declared, _)) => {
            slot.stop(session);
            Ok(StartResult::Missing { name, declared })
        }
        Ok((_, Toolchain::Unverified, _, _, _, _)) => {
            slot.stop(session);
            Err("Cannot verify the effective toolchain without network access. Select an exact Lean version in Elan or in lean-toolchain.".into())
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
    workspace: &Workspace,
    pin: Option<&ToolchainPin>,
    elan: &Path,
    name: &str,
    sysroot: &Path,
    server_args: &[String],
    env_path_extensions: &[String],
    baseline: Configuration,
    events: Channel<ServerEvent>,
    workspaces: Arc<Mutex<Projects>>,
    authorized_log_dir: Option<PathBuf>,
) -> Result<Server> {
    let root = workspace.root();
    let lake_project = workspace.is_lake_project();
    let launch_error = |error| {
        format!(
            "Cannot run {} from {name}: {error}",
            if lake_project { "Lake" } else { "Lean" }
        )
    };
    let (mut launch, no_lake) = if lake_project {
        (
            lake_command(sysroot, root, server_args, env_path_extensions).map_err(launch_error)?,
            None,
        )
    } else {
        let (command, helper) = lean_file_command(sysroot, root, server_args, env_path_extensions)
            .map_err(launch_error)?;
        (command, Some(helper))
    };
    let args = launch
        .get_args()
        .map(|arg| arg.to_string_lossy())
        .collect::<Vec<_>>()
        .join(" ");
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
    let watch = match watch_configuration(root, pin.map(|pin| pin.path.as_path()), events.clone()) {
        Ok(watch) => Some(watch),
        Err(error) => {
            let _ = events.send(ServerEvent::Output {
                line: format!("Cannot watch workspace configuration: {error}"),
            });
            None
        }
    };
    verify_launch_pin(workspace, pin)?;
    let child = launch
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(launch_error)?;
    let _ = events.send(ServerEvent::Output {
        line: format!(
            "Elan: {}\n{} {}{}",
            elan.display(),
            launch.get_program().to_string_lossy(),
            args,
            path_note
        ),
    });
    let mut server = Server {
        project_id,
        toolchain_name: name.to_owned(),
        child,
        input: None,
        sources: sysroot
            .canonicalize()
            .ok()
            .and_then(|root| ReadOnlyRoot::open(root.join("src/lean")).ok()),
        configuration: Mutex::new(baseline),
        initial_manifest: Arc::new(AtomicBool::new(false)),
        _watch: watch,
        _no_lake: no_lake,
    };
    server.input = Some(
        LeanInput::with_message_check(
            server.child.stdin.take().expect("piped stdin"),
            workspace_document_check(workspaces, project_id, authorized_log_dir),
        )
        .map_err(|error| format!("Cannot open Lean input: {error}"))?,
    );
    let output = server.child.stdout.take().expect("piped stdout");
    let stderr = server.child.stderr.take().expect("piped stderr");
    let logs = events.clone();
    let initial_manifest = Arc::clone(&server.initial_manifest);
    let hold_startup_logs =
        cfg!(feature = "e2e") && env::var_os("IRON_LEAN_DELAY_STARTUP_LOG").is_some();
    let start_logs = read_startup_log(stderr.into(), hold_startup_logs, move |line| {
        let failed = lake_project && lake_reported_fallback(&line);
        if lake_project && line.contains("no previous manifest, creating one from scratch") {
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

fn workspace_document_check(
    workspaces: Arc<Mutex<Projects>>,
    project_id: u32,
    authorized_log_dir: Option<PathBuf>,
) -> impl FnMut(&Message) -> io::Result<()> {
    let mut opened = HashSet::new();
    let mut retired = false;
    let allowed_log_dir = authorized_log_dir.map(|p| p.to_string_lossy().into_owned());
    move |message| {
        validate_initialize_log_cfg(message, allowed_log_dir.as_deref())?;
        let Message::Notification(notification) = message else {
            return Ok(());
        };
        let uri = notification
            .params
            .pointer("/textDocument/uri")
            .and_then(|value| value.as_str());
        let method = notification.method.as_str();
        if method == "textDocument/didClose" {
            if let Some(uri) = uri {
                opened.remove(uri);
            }
            return Ok(());
        }
        let changing = method == "textDocument/didChange";
        if !changing && method != "textDocument/didOpen" {
            return Ok(());
        }
        if retired {
            return Err(io::Error::other(
                "Lean document synchronization is no longer active. Reopen the project.",
            ));
        }
        let check = || -> io::Result<&str> {
            let uri = uri
                .filter(|uri| uri.ends_with(".lean"))
                .ok_or_else(|| io::Error::other("Expected an editable Lean document URI."))?;
            if changing && !opened.contains(uri) {
                return Err(io::Error::other(
                    "Lean has not opened this document in the current session.",
                ));
            }
            let state = workspaces
                .lock()
                .map_err(|_| io::Error::other("Project state is unavailable."))?;
            state
                .active(project_id)
                .map_err(io::Error::other)?
                .verify_file_scope(uri)?;
            Ok(uri)
        };
        match check() {
            Ok(uri) => {
                if !changing {
                    opened.insert(uri.to_owned());
                }
                Ok(())
            }
            Err(error) => {
                if changing {
                    retired = true;
                }
                Err(error)
            }
        }
    }
}

fn watch_configuration(
    root: &Path,
    pin: Option<&Path>,
    events: Channel<ServerEvent>,
) -> notify::Result<RecommendedWatcher> {
    let watched_root = root.to_path_buf();
    let enclosing = pin.and_then(Path::parent).filter(|parent| *parent != root);
    let watched_enclosing = enclosing.map(Path::to_path_buf);
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let relevant = match result {
            Err(_) => true,
            Ok(event) => {
                !matches!(event.kind, EventKind::Access(_))
                    && (event.need_rescan()
                        || event.paths.iter().any(|path| {
                            configuration_path(path, &watched_root, &CONFIGURATION_FILES)
                                || watched_enclosing.as_ref().is_some_and(|parent| {
                                    configuration_path(path, parent, &CONFIGURATION_FILES[..1])
                                })
                        }))
            }
        };
        if relevant {
            let _ = events.send(ServerEvent::ConfigurationChanged);
        }
    })?;
    watcher.watch(root, RecursiveMode::NonRecursive)?;
    if let Some(enclosing) = enclosing {
        watcher.watch(enclosing, RecursiveMode::NonRecursive)?;
    }
    Ok(watcher)
}

fn configuration_path(path: &Path, root: &Path, names: &[&str]) -> bool {
    path == root
        || (path.parent() == Some(root)
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    names
                        .iter()
                        .any(|expected| expected.eq_ignore_ascii_case(name))
                }))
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
    let relative =
        if workspace.is_lake_project() || workspace.standalone_file().as_ref() == Some(&path) {
            path.strip_prefix(workspace.root()).ok()
        } else {
            None
        };
    let (snapshot, read_only) = if workspace.is_lake_project()
        && path.starts_with(workspace.root().join(".lake/packages"))
    {
        (workspace.read_dependency(&path), true)
    } else if let Some(relative) = relative {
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
        "file-new-lean-project"
        | "file-download-lean-project"
        | "file-open-project"
        | "file-open-lean-file"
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
        | "view-project-terminal"
        | "close-project-terminal"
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
        | "project-build"
        | "project-clean"
        | "project-update-dependency"
        | "project-fetch-cache"
        | "project-fetch-file-cache"
        | "project-fetch-all-open-file-caches"
        | "project-fetch-open-file-caches"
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
        | "lean-loogle-search"
        | "setup-select-default-toolchain"
        | "setup-update-release-channel"
        | "setup-uninstall-toolchains"
        | "setup-install-lean"
        | "setup-install-deps"
        | "setup-install-elan"
        | "setup-update-elan"
        | "setup-uninstall-elan"
        | "docs-show-setup-guide"
        | "troubleshooting-show-guide"
        | "troubleshooting-show-setup-information"
        | "troubleshooting-show-output"
        | "docs-show-manual"
        | "docs-show-resources"
        | "docs-show-abbreviations"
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
        "file-new-lean-project",
        "New Lean Project…",
        None,
        false,
    )?;
    append(
        file,
        "file-download-lean-project",
        "Download Lean Project…",
        None,
        false,
    )?;
    append(
        file,
        "file-open-project",
        "Open Project…",
        Some("Cmd+O"),
        false,
    )?;
    append(file, "file-open-lean-file", "Open Lean File…", None, false)?;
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
    let terminal = CheckMenuItem::with_id(
        app,
        "view-project-terminal",
        "Project Terminal",
        false,
        false,
        Some("Shift+Cmd+`"),
    )?;
    let close_terminal = MenuItem::with_id(
        app,
        "close-project-terminal",
        "Close Terminal",
        false,
        None::<&str>,
    )?;
    view.insert(&infoview, 0)?;
    view.insert(&detach_infoview, 1)?;
    view.insert(&problems, 2)?;
    view.insert(&output, 3)?;
    view.insert(&terminal, 4)?;
    view.insert(&close_terminal, 5)?;
    view.insert(&PredefinedMenuItem::separator(app)?, 6)?;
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
    append(&lean, "project-build", "Build Project", None, false)?;
    append(&lean, "project-clean", "Clean Project…", None, false)?;
    append(
        &lean,
        "project-update-dependency",
        "Update Dependency…",
        None,
        false,
    )?;
    append(
        &lean,
        "project-fetch-cache",
        "Fetch Mathlib Cache",
        None,
        false,
    )?;
    append(
        &lean,
        "project-fetch-file-cache",
        "Fetch Mathlib Cache for Current File",
        None,
        false,
    )?;
    append(
        &lean,
        "project-fetch-all-open-file-caches",
        "Fetch Mathlib Cache for All Open Files",
        None,
        false,
    )?;
    append(
        &lean,
        "project-fetch-open-file-caches",
        "Fetch Mathlib Cache for Open Files…",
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
    lean.append(&PredefinedMenuItem::separator(app)?)?;
    append(
        &lean,
        "lean-loogle-search",
        "Search with Loogle…",
        None,
        false,
    )?;
    lean.append(&PredefinedMenuItem::separator(app)?)?;
    append(
        &lean,
        "setup-select-default-toolchain",
        "Select Default Lean Version…",
        None,
        false,
    )?;
    append(
        &lean,
        "setup-update-release-channel",
        "Update Release Channel…",
        None,
        false,
    )?;
    append(
        &lean,
        "setup-uninstall-toolchains",
        "Uninstall Lean Versions…",
        None,
        false,
    )?;
    let system_setup = Submenu::new(app, "System Setup", true)?;
    append(
        &system_setup,
        "setup-install-lean",
        "Install Lean…",
        None,
        false,
    )?;
    system_setup.append(&PredefinedMenuItem::separator(app)?)?;
    append(
        &system_setup,
        "setup-install-deps",
        "Install Apple Command Line Tools…",
        None,
        false,
    )?;
    append(
        &system_setup,
        "setup-install-elan",
        "Install Elan…",
        None,
        false,
    )?;
    append(
        &system_setup,
        "setup-update-elan",
        "Update Elan…",
        None,
        false,
    )?;
    append(
        &system_setup,
        "setup-uninstall-elan",
        "Uninstall Elan…",
        None,
        false,
    )?;
    lean.append(&system_setup)?;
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
    let help = Submenu::new(app, "Help", true)?;
    append(&help, "docs-show-setup-guide", "Setup Guide…", None, false)?;
    append(
        &help,
        "troubleshooting-show-guide",
        "Troubleshooting Guide…",
        None,
        false,
    )?;
    append(
        &help,
        "troubleshooting-show-setup-information",
        "Show Setup Information…",
        None,
        false,
    )?;
    append(
        &help,
        "troubleshooting-show-output",
        "Show Lean Output",
        None,
        false,
    )?;
    help.append(&PredefinedMenuItem::separator(app)?)?;
    append(
        &help,
        "docs-show-manual",
        "Lean 4 Extension Manual…",
        None,
        false,
    )?;
    append(
        &help,
        "docs-show-resources",
        "Documentation Resources…",
        None,
        false,
    )?;
    append(
        &help,
        "docs-show-abbreviations",
        "Unicode Input Abbreviations…",
        None,
        false,
    )?;
    menu.append(&help)?;
    commands.insert("app-settings", settings);
    commands.insert("close-project-terminal", close_terminal);
    for (id, title, shortcut) in [
        ("app-settings", "Settings…", Some("Cmd+,")),
        ("view-lean-output", "Lean Output", Some("Shift+Cmd+U")),
        ("view-problems", "Problems", Some("Shift+Cmd+M")),
        (
            "view-project-terminal",
            "Project Terminal",
            Some("Shift+Cmd+`"),
        ),
        ("close-project-terminal", "Close Terminal", None),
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
            ("view-project-terminal", terminal),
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
        .register_uri_scheme_protocol(widget_runtime::SCHEME, |_context, request| {
            widget_runtime::respond(request)
        })
        .manage(ServerSlot::default())
        .manage(Workspaces::default())
        .manage(DownloadState::default())
        .manage(LakeJobState::default())
        .manage(ElanJobState::default())
        .manage(LoogleState::default())
        .manage(ExportSlot::default())
        .manage(FileMenu::default())
        .manage(InfoviewWindowState::default())
        .manage(TestTheme::default())
        .setup(|app| {
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_navigation(widget_runtime::allows_workbench_navigation)
                .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            quit::install(app.handle()).map_err(io::Error::other)?;
            Ok(())
        })
        .menu(native_menu)
        .on_menu_event(|app, event| {
            let _ = dispatch_file_menu(app, event.id().as_ref());
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.app_handle().emit_to(
                        EventTarget::window("main"),
                        "workbench-close-requested",
                        (),
                    );
                }
            }
        })
        .invoke_handler(widget_runtime::guard_ipc(tauri::generate_handler![
            prepare_workspace,
            grant_workspace_trust,
            begin_workspace_cutover,
            begin_close_cutover,
            release_workspace_cutover,
            finalize_workbench_close,
            collect_setup_information,
            export_setup_information,
            open_help_url,
            inspect_elan_toolchains,
            set_default_toolchain,
            update_release_channel,
            uninstall_toolchains,
            cancel_elan_job,
            install_apple_clt,
            install_elan,
            update_elan,
            uninstall_elan,
            search_loogle,
            cancel_loogle_search,
            open_loogle_doc,
            load_preferences,
            save_preferences,
            commit_workspace,
            start_terminal,
            terminal_input,
            terminal_ack,
            terminal_resize,
            stop_terminal,
            read_project_toolchain,
            set_project_toolchain,
            list_project_toolchains,
            list_new_project_versions,
            create_lean_project,
            download_lean_project,
            cancel_download_project,
            preflight_lake_project,
            run_lake_job,
            cancel_lake_job,
            read_lake_manifest,
            inspect_dependency_toolchain,
            list_published_toolchains,
            change_workspace_file,
            read_workspace_file,
            verify_workspace_files,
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
            copy_infoview_text,
            test_window_appearance,
            test_window_size,
            test_file_menu,
            test_terminal_observation,
            test_appkit_quit
        ]))
        .build(tauri::generate_context!())
        .expect("build Iron Lean")
        .run(|app, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                if label == "main" {
                    if let Ok(mut state) = app.state::<Workspaces>().0.lock() {
                        state.cutover = Some(Cutover::Sealed);
                        if let Some(owner) = state.terminal.as_ref() {
                            let _ = owner.request_stop();
                        }
                    }
                }
                window_destroyed(app, &label);
            }
            tauri::RunEvent::Exit => {
                let _ = destroy_infoview(app);
                if let Ok(mut state) = app.state::<Workspaces>().0.lock() {
                    state.cutover = Some(Cutover::Sealed);
                    if let Some(owner) = state.terminal.as_ref() {
                        owner.emergency_kill();
                    }
                }
                app.state::<DownloadState>().0.close();
                app.state::<LakeJobState>().0.close();
                app.state::<ElanJobState>().0.close();
                app.state::<LoogleState>().0.close();
                if let Ok(mut slot) = app.state::<ServerSlot>().0.lock() {
                    slot.close();
                }
            }
            _ => {}
        });
}
