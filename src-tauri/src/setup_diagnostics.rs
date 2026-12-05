use crate::{
    download_job::sanitize_output_line,
    extended_path, find_elan_in, validate_server_options,
    workspace::{has_lean_boundary, open_at, open_picked_directory, SaveStage, Workspace},
};
use lsp_server::Message;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env,
    ffi::{CStr, CString, OsStr, OsString},
    fs::{self, File},
    io::{self, Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, PermissionsExt},
        io::AsRawFd,
        process::CommandExt,
    },
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

pub const MAX_EXPORT_BYTES: usize = 256 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(4);
const PROBE_MAX_BYTES: usize = 64 * 1024;
const MAX_LOG_DIR_BYTES: usize = 512;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum HelpResource {
    Learn,
    LeanManual,
    ExtensionManual,
    MathlibDocs,
    Zulip,
}

impl HelpResource {
    pub fn url(self) -> &'static str {
        match self {
            Self::Learn => "https://lean-lang.org/learn/",
            Self::LeanManual => "https://lean-lang.org/doc/reference/latest/",
            Self::ExtensionManual => {
                "https://github.com/leanprover/vscode-lean4/blob/9ac77ca57bf7b7ee5907269142a5bef979aa15bf/vscode-lean4/manual/manual.md"
            }
            Self::MathlibDocs => "https://leanprover-community.github.io/mathlib4_docs/",
            Self::Zulip => "https://leanprover.zulipchat.com/",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupIssue {
    pub id: String,
    pub title: String,
    pub detail: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupSummary {
    pub operating_system: String,
    pub cpu_architecture: String,
    pub cpu_model: String,
    pub total_memory: String,
    pub app_version: String,
    pub curl_status: String,
    pub clt_status: String,
    pub clt_installed: bool,
    pub git_status: String,
    pub elan_status: String,
    pub elan_state: String,
    pub elan_home: Option<String>,
    pub elan_managed_externally: bool,
    pub elan_version: Option<String>,
    pub active_toolchain: String,
    pub active_resolution: String,
    pub installed_toolchains: Vec<String>,
    pub total_installed_toolchains: usize,
    pub lean_status: String,
    pub lake_status: String,
    pub workspace_kind: String,
    pub workspace_path: Option<String>,
    pub declared_toolchain: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupReport {
    pub summary: SetupSummary,
    pub errors: Vec<SetupIssue>,
    pub warnings: Vec<SetupIssue>,
    pub markdown: String,
}

#[derive(Clone, Debug, Default)]
pub struct SetupEnvironment {
    pub elan_home: Option<OsString>,
    pub home: Option<OsString>,
    pub path: Option<OsString>,
    pub xcode_select: Option<PathBuf>,
}

impl SetupEnvironment {
    pub fn current() -> Result<Self, String> {
        let xcode_select = crate::system_setup::resolve_xcode_select_binary()?;
        Ok(Self {
            elan_home: env::var_os("ELAN_HOME"),
            home: env::var_os("HOME"),
            path: env::var_os("PATH"),
            xcode_select: Some(xcode_select),
        })
    }
}

#[derive(Clone, Debug)]
pub struct WorkspaceSetupContext {
    pub kind: String,
    pub path: PathBuf,
    pub valid_root: Option<PathBuf>,
    pub declared_toolchain: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LeanVersionKind {
    UpToDate(String),
    PreStableLean4(String),
    Lean3(String),
    Invalid(String),
}

fn invalid_input(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn parse_semver_triple(raw: &str) -> Option<(u32, u32, u32, Option<String>)> {
    let trimmed = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let (core, pre) = match trimmed.split_once('-') {
        Some((core, pre)) if !pre.is_empty() => (core, Some(pre.to_owned())),
        Some(_) => return None,
        None => (trimmed, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    let patch = parts
        .next()
        .map(str::parse::<u32>)
        .transpose()
        .ok()?
        .unwrap_or(0);
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, pre))
}

pub fn classify_lean_version(raw: &str) -> LeanVersionKind {
    let sanitized = sanitize_output_line(raw);
    let token = sanitized
        .split_once("version ")
        .map(|(_, rest)| {
            rest.split(|c: char| c.is_whitespace() || c == ',' || c == ')')
                .next()
                .unwrap_or("")
        })
        .unwrap_or_else(|| sanitized.split_whitespace().next().unwrap_or(""));
    let Some((major, minor, patch, pre)) = parse_semver_triple(token) else {
        return LeanVersionKind::Invalid(sanitized);
    };
    let display = match &pre {
        Some(p) => format!("{major}.{minor}.{patch}-{p}"),
        None => format!("{major}.{minor}.{patch}"),
    };
    if major < 4 {
        LeanVersionKind::Lean3(display)
    } else if major == 4 && minor == 0 && patch == 0 && pre.is_some() {
        LeanVersionKind::PreStableLean4(display)
    } else {
        LeanVersionKind::UpToDate(display)
    }
}

struct ProbeOutput {
    success: bool,
    stdout: String,
    stderr: String,
}

#[derive(Default)]
pub struct ExportSlot(Arc<Mutex<bool>>);

pub struct ExportGuard(Arc<Mutex<bool>>);

impl ExportSlot {
    pub fn acquire(&self) -> Result<ExportGuard, String> {
        let mut active = self.0.lock().map_err(|error| error.to_string())?;
        if *active {
            return Err("A setup report export is already open.".into());
        }
        *active = true;
        Ok(ExportGuard(Arc::clone(&self.0)))
    }
}

impl Drop for ExportGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.lock() {
            *active = false;
        }
    }
}

pub fn build_workspace_setup_context(
    active: Option<(u32, &Workspace)>,
    id: Option<u32>,
) -> Result<Option<WorkspaceSetupContext>, String> {
    if let Some(req_id) = id {
        if active.map(|(active_id, _)| active_id) != Some(req_id) {
            return Err("The active project changed. Refresh setup information.".into());
        }
    }
    let Some((_, ws)) = active else {
        return Ok(None);
    };
    let kind = if ws.is_lake_project() {
        "Lake project".to_owned()
    } else {
        "Standalone file".to_owned()
    };
    let path = ws
        .standalone_file()
        .unwrap_or_else(|| ws.root().to_path_buf());
    match ws.verify_ownership() {
        Ok(()) => {
            let (declared_toolchain, error) = match ws.toolchain_pin() {
                Ok(Some(pin)) => (Some(pin.snapshot.text.trim().to_owned()), None),
                Ok(None) => (None, None),
                Err(err) => (None, Some(format!("Cannot read lean-toolchain: {err}"))),
            };
            Ok(Some(WorkspaceSetupContext {
                kind,
                path,
                valid_root: Some(ws.root().to_path_buf()),
                declared_toolchain,
                error,
            }))
        }
        Err(_) => Ok(Some(WorkspaceSetupContext {
            kind,
            path,
            valid_root: None,
            declared_toolchain: None,
            error: Some("The active workspace root or file was replaced; reopen it.".into()),
        })),
    }
}

fn run_bounded(
    program: &Path,
    args: &[&str],
    cwd: &Path,
    envs: &[(&str, Option<&OsStr>)],
) -> Result<ProbeOutput, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    for (k, v) in envs {
        match v {
            Some(val) => {
                command.env(k, val);
            }
            None => {
                command.env_remove(k);
            }
        }
    }
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let mut stdout = child.stdout.take().ok_or("Missing stdout pipe")?;
    let mut stderr = child.stderr.take().ok_or("Missing stderr pipe")?;
    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout
            .by_ref()
            .take(PROBE_MAX_BYTES as u64)
            .read_to_end(&mut buf);
        buf
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr
            .by_ref()
            .take(PROBE_MAX_BYTES as u64)
            .read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + PROBE_TIMEOUT;
    let kill_group = |child: &mut std::process::Child| {
        if let Ok(pgid) = libc::pid_t::try_from(child.id()) {
            if pgid > 0 {
                unsafe {
                    libc::kill(-pgid, libc::SIGKILL);
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    };
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_group(&mut child);
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err("Timed out".into());
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                kill_group(&mut child);
                let _ = out_handle.join();
                let _ = err_handle.join();
                return Err(error.to_string());
            }
        }
    };
    let stdout_bytes = out_handle.join().unwrap_or_default();
    let stderr_bytes = err_handle.join().unwrap_or_default();
    Ok(ProbeOutput {
        success: status.success(),
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
    })
}

fn sysctl_string(name: &str) -> Option<String> {
    let cname = CString::new(name).ok()?;
    let mut len: libc::size_t = 0;
    if unsafe {
        libc::sysctlbyname(
            cname.as_ptr(),
            std::ptr::null_mut(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    } != 0
        || len == 0
        || len > 512
    {
        return None;
    }
    let mut buf = vec![0u8; len];
    if unsafe {
        libc::sysctlbyname(
            cname.as_ptr(),
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    } != 0
    {
        return None;
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    Some(sanitize_inline(&String::from_utf8_lossy(&buf[..end])))
}

fn sysctl_u64(name: &str) -> Option<u64> {
    let cname = CString::new(name).ok()?;
    let mut val: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    if unsafe {
        libc::sysctlbyname(
            cname.as_ptr(),
            (&mut val as *mut u64).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    } != 0
    {
        return None;
    }
    Some(val)
}

fn darwin_release() -> String {
    let mut info = std::mem::MaybeUninit::<libc::utsname>::uninit();
    if unsafe { libc::uname(info.as_mut_ptr()) } != 0 {
        return "unknown".into();
    }
    let info = unsafe { info.assume_init() };
    let rel = unsafe { CStr::from_ptr(info.release.as_ptr()) };
    sanitize_inline(&rel.to_string_lossy())
}

pub(crate) fn is_executable_file(path: &Path) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    let Ok(cpath) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    unsafe { libc::access(cpath.as_ptr(), libc::X_OK) == 0 }
}

fn sanitize_inline(raw: &str) -> String {
    sanitize_output_line(raw)
        .replace(['\r', '\n'], " ")
        .trim()
        .to_owned()
}

fn escape_md_inline(raw: &str) -> String {
    let clean = sanitize_inline(raw);
    let mut out = String::with_capacity(clean.len());
    for ch in clean.chars() {
        if matches!(ch, '\\' | '*' | '_' | '`' | '[' | ']' | '<' | '>') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn inline_code(value: &str) -> String {
    let clean = sanitize_inline(value);
    if clean.is_empty() {
        return "(empty)".into();
    }
    let mut max_run = 0usize;
    let mut cur = 0usize;
    for ch in clean.chars() {
        if ch == '`' {
            cur += 1;
            max_run = max_run.max(cur);
        } else {
            cur = 0;
        }
    }
    let fence = "`".repeat(max_run + 1);
    if clean.starts_with('`')
        || clean.ends_with('`')
        || clean.starts_with(' ')
        || clean.ends_with(' ')
    {
        format!("{fence} {clean} {fence}")
    } else {
        format!("{fence}{clean}{fence}")
    }
}

fn format_unresolved_toolchain(unresolved: &Value) -> String {
    if let Some(remote) = unresolved.get("Remote") {
        let origin = remote
            .get("origin")
            .and_then(Value::as_str)
            .unwrap_or("leanprover/lean4");
        let release = remote
            .get("release")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        return format!("{origin}:{release}");
    }
    if let Some(local) = unresolved.get("Local").and_then(Value::as_str) {
        return local.to_owned();
    }
    if let Some(path) = unresolved.get("Path").and_then(Value::as_str) {
        return path.to_owned();
    }
    "unknown".into()
}

fn active_description(toolchains: &Value) -> String {
    if let Some(ov) = toolchains.get("active_override").filter(|v| !v.is_null()) {
        let name = ov
            .get("unresolved")
            .map(format_unresolved_toolchain)
            .unwrap_or_else(|| "unknown".into());
        let reason = match ov.get("reason") {
            Some(Value::String(s)) if s == "Environment" => "set by ELAN_TOOLCHAIN".into(),
            Some(Value::Object(map)) if map.contains_key("ToolchainFile") => {
                let path = map["ToolchainFile"].as_str().unwrap_or("lean-toolchain");
                format!("set by {}", sanitize_inline(path))
            }
            Some(Value::Object(map)) if map.contains_key("OverrideDB") => {
                let path = map["OverrideDB"].as_str().unwrap_or("");
                format!("set by elan override in {}", sanitize_inline(path))
            }
            Some(Value::Object(map)) if map.contains_key("Manual") => {
                let path = map["Manual"].as_str().unwrap_or("");
                format!("set by elan override in {}", sanitize_inline(path))
            }
            _ => "override".into(),
        };
        return format!("{name} ({reason})");
    }
    if let Some(def) = toolchains.get("default").filter(|v| !v.is_null()) {
        let name = def
            .get("unresolved")
            .map(format_unresolved_toolchain)
            .unwrap_or_else(|| "unknown".into());
        return format!("{name} (default Lean version)");
    }
    "None".into()
}

pub fn collect_setup_information_with(
    workspace: Option<WorkspaceSetupContext>,
    env_path_extensions: &[String],
    setup_env: &SetupEnvironment,
) -> Result<SetupReport, String> {
    validate_server_options(&[], env_path_extensions).map_err(|error| error.to_string())?;
    let path_env = extended_path(setup_env.path.as_deref(), None, env_path_extensions);
    let root_dir = Path::new("/");

    let product_ver = run_bounded(
        Path::new("/usr/bin/sw_vers"),
        &["-productVersion"],
        root_dir,
        &[],
    )
    .ok()
    .filter(|out| out.success)
    .map(|out| sanitize_inline(&out.stdout))
    .filter(|s| !s.is_empty())
    .unwrap_or_else(|| "unknown".into());
    let mem_bytes = sysctl_u64("hw.memsize").unwrap_or(0);
    let mem_gb = if mem_bytes > 0 {
        format!("{:.1} GiB", mem_bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else {
        "Unknown".into()
    };

    let resolved_elan_home = crate::system_setup::resolve_elan_home(
        setup_env.elan_home.as_deref(),
        setup_env.home.as_deref(),
    )
    .ok();
    let mut summary = SetupSummary {
        operating_system: format!("macOS {product_ver} (Darwin {})", darwin_release()),
        cpu_architecture: env::consts::ARCH.to_owned(),
        cpu_model: sysctl_string("machdep.cpu.brand_string").unwrap_or_else(|| "Unknown".into()),
        total_memory: mem_gb,
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        curl_status: "Not installed".into(),
        clt_status: "Not installed".into(),
        clt_installed: false,
        git_status: "Not installed".into(),
        elan_status: "Not installed".into(),
        elan_state: "missing".into(),
        elan_home: resolved_elan_home
            .as_ref()
            .map(|p| sanitize_inline(&p.to_string_lossy())),
        elan_managed_externally: false,
        elan_version: None,
        active_toolchain: "None".into(),
        active_resolution: "None".into(),
        installed_toolchains: Vec::new(),
        total_installed_toolchains: 0,
        lean_status: "Not installed".into(),
        lake_status: "Not installed".into(),
        workspace_kind: "None".into(),
        workspace_path: None,
        declared_toolchain: None,
    };
    let mut errors = Vec::new();
    let mut warnings = Vec::new();

    // Workspace context
    let mut elan_cwd = root_dir.to_path_buf();
    if let Some(ws) = workspace {
        summary.workspace_kind = ws.kind;
        summary.workspace_path = Some(sanitize_inline(&ws.path.to_string_lossy()));
        summary.declared_toolchain = ws.declared_toolchain.map(|s| sanitize_inline(&s));
        if let Some(err) = ws.error {
            errors.push(SetupIssue {
                id: "workspace".into(),
                title: "Workspace error".into(),
                detail: sanitize_inline(&err),
            });
        } else if let Some(valid_root) = ws.valid_root {
            elan_cwd = valid_root;
        }
    }

    // curl probe
    match run_bounded(Path::new("/usr/bin/curl"), &["--version"], root_dir, &[]) {
        Ok(out) if out.success => {
            let first = sanitize_inline(out.stdout.lines().next().unwrap_or("curl"));
            summary.curl_status = format!("Installed ({first})");
        }
        Ok(out) => {
            let detail = sanitize_inline(&out.stderr);
            summary.curl_status = format!("Error ({detail})");
            errors.push(SetupIssue {
                id: "curl".into(),
                title: "curl is unavailable".into(),
                detail: "Iron Lean needs /usr/bin/curl to fetch release catalogs and packages."
                    .into(),
            });
        }
        Err(err) => {
            summary.curl_status = format!("Unavailable ({})", sanitize_inline(&err));
            errors.push(SetupIssue {
                id: "curl".into(),
                title: "curl is unavailable".into(),
                detail: "Iron Lean needs /usr/bin/curl to fetch release catalogs and packages."
                    .into(),
            });
        }
    }

    // Apple Command Line Tools & Git probe (NEVER invoke /usr/bin/git directly).
    let xcode_select = setup_env
        .xcode_select
        .as_deref()
        .unwrap_or_else(|| Path::new("/usr/bin/xcode-select"));
    let mut has_clt_git = false;
    if let Ok(out) = run_bounded(xcode_select, &["-p"], root_dir, &[]) {
        if out.success {
            let dev_dir = PathBuf::from(out.stdout.trim());
            let git_bin = dev_dir.join("usr/bin/git");
            if is_executable_file(&git_bin) {
                summary.clt_status = format!(
                    "Installed ({})",
                    sanitize_inline(&dev_dir.to_string_lossy())
                );
                if let Ok(git_out) = run_bounded(&git_bin, &["--version"], root_dir, &[]) {
                    if git_out.success {
                        has_clt_git = true;
                        summary.git_status = format!(
                            "Installed ({})",
                            sanitize_inline(git_out.stdout.lines().next().unwrap_or("git"))
                        );
                    }
                }
            }
        }
    }
    summary.clt_installed = has_clt_git;
    if !has_clt_git {
        summary.clt_status = "Missing (run xcode-select --install)".into();
        summary.git_status = "Not installed".into();
    }

    // Elan probe
    let mut elan_up_to_date = false;
    let mut lean_installed = false;
    let elan_path = find_elan_in(
        setup_env.elan_home.as_deref(),
        setup_env.home.as_deref(),
        setup_env.path.as_deref(),
        env_path_extensions,
    );
    let mut child_envs: Vec<(&str, Option<&OsStr>)> = Vec::new();
    child_envs.push(("ELAN_HOME", setup_env.elan_home.as_deref()));
    if let Some(ref home) = setup_env.home {
        child_envs.push(("HOME", Some(home.as_os_str())));
    }
    if let Some(ref path) = path_env {
        child_envs.push(("PATH", Some(path.as_os_str())));
    } else if let Some(ref path) = setup_env.path {
        child_envs.push(("PATH", Some(path.as_os_str())));
    }

    if let Some(elan) = elan_path {
        summary.elan_managed_externally = resolved_elan_home
            .as_ref()
            .is_none_or(|home| crate::system_setup::verify_self_managed_elan(&elan, home).is_err());
        match run_bounded(&elan, &["--version"], root_dir, &child_envs) {
            Ok(out) if out.success => {
                let first = sanitize_inline(out.stdout.lines().next().unwrap_or(""));
                let ver_token = first
                    .strip_prefix("elan ")
                    .and_then(|s| s.split_whitespace().next())
                    .unwrap_or("");
                if let Some((major, minor, patch, pre)) = parse_semver_triple(ver_token) {
                    let ver_str = match pre {
                        Some(p) => format!("{major}.{minor}.{patch}-{p}"),
                        None => format!("{major}.{minor}.{patch}"),
                    };
                    summary.elan_version = Some(ver_str.clone());
                    if major >= 4 {
                        elan_up_to_date = true;
                        summary.elan_state = "ready".into();
                        summary.elan_status = format!("Up to date ({ver_str})");
                    } else {
                        summary.elan_state = "outdated".into();
                        summary.elan_status =
                            format!("Outdated ({ver_str}; Elan 4.0.0 or later is required)");
                        summary.lean_status =
                            "Unknown (Elan 4.0.0 or later is required for non-installing inspection)"
                                .into();
                        summary.lake_status = summary.lean_status.clone();
                        errors.push(SetupIssue {
                            id: "elan".into(),
                            title: format!("Elan {ver_str} is outdated"),
                            detail: "Iron Lean requires Elan 4.0.0 or later for non-installing toolchain preflight. Update Elan to continue.".into(),
                        });
                    }
                } else {
                    summary.elan_state = "error".into();
                    summary.elan_status = format!("Error (unexpected output: {first})");
                    errors.push(SetupIssue {
                        id: "elan".into(),
                        title: "Could not determine Elan version".into(),
                        detail: format!("`elan --version` returned: {first}"),
                    });
                }
            }
            Ok(out) => {
                let msg = sanitize_inline(&format!("{} {}", out.stdout, out.stderr));
                summary.elan_state = "error".into();
                summary.elan_status = format!("Error ({msg})");
                errors.push(SetupIssue {
                    id: "elan".into(),
                    title: "Elan failed to run".into(),
                    detail: msg,
                });
            }
            Err(err) => {
                let msg = sanitize_inline(&err);
                summary.elan_state = "error".into();
                summary.elan_status = format!("Error ({msg})");
                errors.push(SetupIssue {
                    id: "elan".into(),
                    title: "Elan failed to run".into(),
                    detail: msg,
                });
            }
        }

        if elan_up_to_date {
            match run_bounded(&elan, &["dump-state", "--no-net"], &elan_cwd, &child_envs) {
                Ok(out) if out.success => match serde_json::from_str::<Value>(&out.stdout) {
                    Ok(state) => {
                        let toolchains = &state["toolchains"];
                        summary.active_toolchain = active_description(toolchains);
                        let mut installed_map: Vec<(String, PathBuf)> = Vec::new();
                        if let Some(items) = toolchains["installed"].as_array() {
                            for item in items {
                                if let (Some(name), Some(path)) = (
                                    item.get("resolved_name").and_then(Value::as_str),
                                    item.get("path").and_then(Value::as_str),
                                ) {
                                    installed_map.push((name.to_owned(), PathBuf::from(path)));
                                }
                            }
                        }
                        summary.total_installed_toolchains = installed_map.len();
                        summary.installed_toolchains = installed_map
                            .iter()
                            .take(20)
                            .map(|(n, _)| sanitize_inline(n))
                            .collect();
                        if installed_map.is_empty() {
                            errors.push(SetupIssue {
                                id: "toolchains".into(),
                                title: "No Lean toolchains installed".into(),
                                detail: "Install a Lean 4 toolchain with Elan to check proofs."
                                    .into(),
                            });
                        }

                        // Resolve active sysroot: live first, then cached fallback under --no-net.
                        let resolved = &toolchains["resolved_active"];
                        let live_name = resolved
                            .pointer("/live/Ok")
                            .and_then(Value::as_str)
                            .map(str::to_owned);
                        let cached_name = resolved
                            .get("cached")
                            .and_then(Value::as_str)
                            .map(str::to_owned);

                        let mut sysroot: Option<(String, PathBuf, bool)> = None;
                        if let Some(name) = live_name {
                            if let Some((_, p)) = installed_map
                                .iter()
                                .find(|(n, p)| n == &name && p.is_absolute() && p.is_dir())
                            {
                                summary.active_resolution = format!("Installed ({name}, live)");
                                sysroot = Some((name, p.clone(), false));
                            } else {
                                summary.active_resolution = format!("Not installed ({name})");
                                summary.lean_status = format!("Not installed ({name})");
                                summary.lake_status = "Not installed".into();
                                errors.push(SetupIssue {
                                    id: "lean".into(),
                                    title: format!("Required Lean version {name} is not installed"),
                                    detail: "Install this Lean version explicitly when starting Lean, or select an installed version.".into(),
                                });
                            }
                        } else if let Some(name) = cached_name {
                            if let Some((_, p)) = installed_map
                                .iter()
                                .find(|(n, p)| n == &name && p.is_absolute() && p.is_dir())
                            {
                                summary.active_resolution =
                                    format!("Installed ({name}, cached channel)");
                                warnings.push(SetupIssue {
                                    id: "lean-cached".into(),
                                    title: "Active release channel uses cached offline resolution".into(),
                                    detail: format!(
                                        "Offline diagnostics resolved the active channel to cached version {name}."
                                    ),
                                });
                                sysroot = Some((name, p.clone(), true));
                            } else {
                                summary.active_resolution = format!("Unresolved ({name})");
                                errors.push(SetupIssue {
                                    id: "lean".into(),
                                    title: "Active Lean version is not installed".into(),
                                    detail: format!(
                                        "Cached toolchain {name} is not installed locally."
                                    ),
                                });
                            }
                        } else {
                            summary.active_resolution = "None".into();
                            if !installed_map.is_empty() {
                                errors.push(SetupIssue {
                                    id: "lean".into(),
                                    title: "No active Lean toolchain".into(),
                                    detail: "Open a Lean project with a lean-toolchain file or configure a default Lean version in Elan.".into(),
                                });
                            }
                        }

                        if let Some((_, root_path, _)) = sysroot {
                            let lean_bin = root_path.join("bin/lean");
                            let lake_bin = root_path.join("bin/lake");
                            if is_executable_file(&lean_bin) {
                                let lean_env = [("LEAN_SYSROOT", Some(root_path.as_os_str()))];
                                match run_bounded(&lean_bin, &["--version"], root_dir, &lean_env) {
                                    Ok(lout) if lout.success => {
                                        let first = lout.stdout.lines().next().unwrap_or("");
                                        match classify_lean_version(first) {
                                            LeanVersionKind::UpToDate(v) => {
                                                lean_installed = true;
                                                summary.lean_status = format!("Up to date ({v})");
                                            }
                                            LeanVersionKind::PreStableLean4(v) => {
                                                lean_installed = true;
                                                summary.lean_status =
                                                    format!("Pre-stable Lean 4 ({v})");
                                                warnings.push(SetupIssue {
                                                    id: "lean-prestable".into(),
                                                    title: format!("Pre-stable Lean 4 version ({v})"),
                                                    detail: "This workspace uses a Lean 4 version prior to 4.0.0 stable.".into(),
                                                });
                                            }
                                            LeanVersionKind::Lean3(v) => {
                                                summary.lean_status = format!("Lean 3 ({v})");
                                                errors.push(SetupIssue {
                                                    id: "lean".into(),
                                                    title: format!("Lean 3 ({v}) is unsupported"),
                                                    detail:
                                                        "Iron Lean supports Lean 4 toolchains only."
                                                            .into(),
                                                });
                                            }
                                            LeanVersionKind::Invalid(raw) => {
                                                summary.lean_status =
                                                    format!("Error (unrecognized version: {raw})");
                                                errors.push(SetupIssue {
                                                    id: "lean".into(),
                                                    title: "Could not parse Lean version".into(),
                                                    detail: raw,
                                                });
                                            }
                                        }
                                    }
                                    Ok(lout) => {
                                        let msg = sanitize_inline(&format!(
                                            "{} {}",
                                            lout.stdout, lout.stderr
                                        ));
                                        summary.lean_status = format!("Error ({msg})");
                                        errors.push(SetupIssue {
                                            id: "lean".into(),
                                            title: "Lean failed to run".into(),
                                            detail: msg,
                                        });
                                    }
                                    Err(err) => {
                                        let msg = sanitize_inline(&err);
                                        summary.lean_status = format!("Error ({msg})");
                                        errors.push(SetupIssue {
                                            id: "lean".into(),
                                            title: "Lean failed to run".into(),
                                            detail: msg,
                                        });
                                    }
                                }
                            } else {
                                summary.lean_status = "Missing lean binary in sysroot".into();
                                errors.push(SetupIssue {
                                    id: "lean".into(),
                                    title: "Lean binary missing".into(),
                                    detail: format!(
                                        "Expected executable at {}.",
                                        sanitize_inline(&lean_bin.to_string_lossy())
                                    ),
                                });
                            }
                            if is_executable_file(&lake_bin) {
                                summary.lake_status = "Available".into();
                            } else {
                                summary.lake_status = "Missing lake binary in sysroot".into();
                                errors.push(SetupIssue {
                                    id: "lake".into(),
                                    title: "Lake binary missing".into(),
                                    detail: format!(
                                        "Expected executable at {}.",
                                        sanitize_inline(&lake_bin.to_string_lossy())
                                    ),
                                });
                            }
                        }
                    }
                    Err(err) => {
                        let msg = sanitize_inline(&err.to_string());
                        summary.elan_state = "error".into();
                        errors.push(SetupIssue {
                            id: "elan".into(),
                            title: "Invalid Elan state output".into(),
                            detail: msg,
                        });
                    }
                },
                Ok(out) => {
                    let msg = sanitize_inline(&format!("{} {}", out.stdout, out.stderr));
                    summary.elan_state = "error".into();
                    errors.push(SetupIssue {
                        id: "elan".into(),
                        title: "Elan dump-state failed".into(),
                        detail: msg,
                    });
                }
                Err(err) => {
                    let msg = sanitize_inline(&err);
                    summary.elan_state = "error".into();
                    errors.push(SetupIssue {
                        id: "elan".into(),
                        title: "Elan dump-state failed".into(),
                        detail: msg,
                    });
                }
            }
        }
    } else {
        summary.elan_state = "missing".into();
        summary.elan_status = "Not installed".into();
        summary.lean_status = "Not installed".into();
        summary.lake_status = "Not installed".into();
        errors.push(SetupIssue {
            id: "elan".into(),
            title: "Elan is not installed".into(),
            detail: "Install Elan (Lean's toolchain manager) to install and run Lean 4.".into(),
        });
    }

    // Classify missing Apple CLT / Git per severity table.
    if !has_clt_git {
        let issue = SetupIssue {
            id: "clt".into(),
            title: "Apple Command Line Tools (Git) not installed".into(),
            detail: "Install Apple Command Line Tools (`xcode-select --install`) for Git and project creation/download.".into(),
        };
        if elan_up_to_date && lean_installed {
            warnings.push(issue);
        } else {
            errors.push(issue);
        }
    }

    let markdown = format_setup_markdown(&summary, &errors, &warnings);
    Ok(SetupReport {
        summary,
        errors,
        warnings,
        markdown,
    })
}

pub fn format_setup_markdown(
    summary: &SetupSummary,
    errors: &[SetupIssue],
    warnings: &[SetupIssue],
) -> String {
    let mut lines = vec![
        "# Iron Lean Setup Information".to_owned(),
        String::new(),
        format!(
            "- **Operating system:** {}",
            inline_code(&summary.operating_system)
        ),
        format!(
            "- **CPU architecture:** {}",
            inline_code(&summary.cpu_architecture)
        ),
        format!("- **CPU model:** {}", inline_code(&summary.cpu_model)),
        format!("- **Total RAM:** {}", inline_code(&summary.total_memory)),
        format!(
            "- **Iron Lean version:** {}",
            inline_code(&summary.app_version)
        ),
        format!("- **curl:** {}", inline_code(&summary.curl_status)),
        format!(
            "- **Apple Command Line Tools:** {}",
            inline_code(&summary.clt_status)
        ),
        format!("- **Git:** {}", inline_code(&summary.git_status)),
        format!("- **Elan:** {}", inline_code(&summary.elan_status)),
        format!("- **Lean:** {}", inline_code(&summary.lean_status)),
        format!("- **Lake:** {}", inline_code(&summary.lake_status)),
        format!(
            "- **Active toolchain:** {}",
            inline_code(&summary.active_toolchain)
        ),
        format!(
            "- **Active resolution:** {}",
            inline_code(&summary.active_resolution)
        ),
    ];

    let installed_text = if summary.installed_toolchains.is_empty() {
        "None".to_owned()
    } else {
        let list = summary
            .installed_toolchains
            .iter()
            .map(|t| inline_code(t))
            .collect::<Vec<_>>()
            .join(", ");
        if summary.total_installed_toolchains > summary.installed_toolchains.len() {
            format!(
                "{list} (showing {} of {})",
                summary.installed_toolchains.len(),
                summary.total_installed_toolchains
            )
        } else {
            list
        }
    };
    lines.push(format!("- **Installed Lean versions:** {installed_text}"));

    let ws_desc = match (&summary.workspace_path, &summary.declared_toolchain) {
        (Some(path), Some(pin)) => format!(
            "{} ({}, {})",
            inline_code(&summary.workspace_kind),
            inline_code(path),
            inline_code(pin)
        ),
        (Some(path), None) => format!(
            "{} ({})",
            inline_code(&summary.workspace_kind),
            inline_code(path)
        ),
        _ => inline_code(&summary.workspace_kind),
    };
    lines.push(format!("- **Workspace:** {ws_desc}"));

    if !errors.is_empty() {
        lines.push(String::new());
        lines.push("## Setup Errors".to_owned());
        for issue in errors {
            lines.push(format!(
                "- **{}:** {}",
                escape_md_inline(&issue.title),
                inline_code(&issue.detail)
            ));
        }
    }
    if !warnings.is_empty() {
        lines.push(String::new());
        lines.push("## Setup Warnings".to_owned());
        for issue in warnings {
            lines.push(format!(
                "- **{}:** {}",
                escape_md_inline(&issue.title),
                inline_code(&issue.detail)
            ));
        }
    }
    lines.push(String::new());
    lines.join("\n")
}

pub fn validate_log_dir_syntax(raw: &str) -> io::Result<()> {
    if raw.len() > MAX_LOG_DIR_BYTES {
        return Err(invalid_input("The log directory path is too long."));
    }
    if raw.is_empty() {
        return Ok(());
    }
    if raw.trim() != raw
        || raw.chars().any(char::is_control)
        || raw.contains(['~', '\\'])
        || raw == "."
        || raw.chars().all(|c| c == '/')
        || raw.split('/').any(|seg| seg == "." || seg == "..")
    {
        return Err(invalid_input("Choose a valid log directory path."));
    }
    Ok(())
}

pub fn validate_initialize_log_cfg(
    message: &Message,
    authorized_log_dir: Option<&str>,
) -> io::Result<()> {
    let Message::Request(request) = message else {
        return Ok(());
    };
    if request.method != "initialize" {
        return Ok(());
    }
    let Some(log_cfg) = request.params.pointer("/initializationOptions/logCfg") else {
        return Ok(());
    };
    if log_cfg.is_null() {
        return Ok(());
    }
    let supplied = log_cfg
        .as_object()
        .and_then(|obj| obj.get("logDir"))
        .and_then(Value::as_str);
    if authorized_log_dir.is_none() || supplied != authorized_log_dir {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Unauthorized Lean server log directory.",
        ));
    }
    Ok(())
}

fn ensure_dir_at(parent: &File, name: &str) -> io::Result<File> {
    let cname = CString::new(name)?;
    if unsafe { libc::mkdirat(parent.as_raw_fd(), cname.as_ptr(), 0o700) } != 0 {
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::AlreadyExists {
            return Err(error);
        }
    }
    open_at(parent, name, libc::O_DIRECTORY)
}

pub(crate) fn is_forbidden_system_root(canonical: &Path) -> bool {
    if canonical == Path::new("/") {
        return true;
    }
    const FORBIDDEN: &[&str] = &[
        "/System",
        "/Library",
        "/usr",
        "/bin",
        "/sbin",
        "/etc",
        "/private/etc",
        "/dev",
        "/Applications",
        "/Volumes",
    ];
    if FORBIDDEN.iter().any(|root| canonical.starts_with(root)) {
        return true;
    }
    if canonical.starts_with("/private/var")
        && !canonical.starts_with("/private/var/folders")
        && !canonical.starts_with("/private/tmp")
    {
        return true;
    }
    false
}

pub fn resolve_log_directory(
    workspace: &Workspace,
    raw_dir: &str,
    app_logs_dir: &Path,
) -> io::Result<PathBuf> {
    validate_log_dir_syntax(raw_dir)?;

    if raw_dir.is_empty() {
        if workspace.is_lake_project() {
            workspace.verify_root()?;
            let anchor = workspace.anchor_clone()?;
            let lake = ensure_dir_at(&anchor, ".lake")?;
            let _logs = ensure_dir_at(&lake, "logs")?;
            workspace.verify_root()?;
            return Ok(workspace.root().join(".lake/logs"));
        }
        // Standalone file: use app-private log dir, never touch file's parent folder.
        if let Some(parent) = app_logs_dir.parent() {
            fs::create_dir_all(parent)?;
        }
        let parent_canon = app_logs_dir
            .parent()
            .ok_or_else(|| invalid_input("Invalid application log directory."))?
            .canonicalize()?;
        let parent_fd = open_picked_directory(&parent_canon, || Ok(()))?.1;
        let leaf = app_logs_dir
            .file_name()
            .and_then(OsStr::to_str)
            .ok_or_else(|| invalid_input("Invalid application log directory name."))?;
        let _logs = ensure_dir_at(&parent_fd, leaf)?;
        return Ok(parent_canon.join(leaf));
    }

    let path = Path::new(raw_dir);
    if !path.is_absolute() {
        if !workspace.is_lake_project() {
            return Err(invalid_input(
                "Relative log directories require an admitted Lake project.",
            ));
        }
        workspace.verify_root()?;
        let mut segments = Vec::new();
        for component in path.components() {
            let Component::Normal(segment) = component else {
                continue;
            };
            let name = segment
                .to_str()
                .ok_or_else(|| invalid_input("Expected a UTF-8 log directory path."))?;
            let lower = name.to_ascii_lowercase();
            if lower == ".git" || lower.starts_with(".iron-lean-") {
                return Err(invalid_input(
                    "The log directory cannot use internal project directories.",
                ));
            }
            segments.push(name);
        }
        let mut dir = workspace.anchor_clone()?;
        let mut built = workspace.root().to_path_buf();
        for name in segments {
            let next = ensure_dir_at(&dir, name)?;
            if has_lean_boundary(&next)? {
                return Err(invalid_input(
                    "The log directory cannot cross into a nested Lean project.",
                ));
            }
            built.push(name);
            dir = next;
        }
        workspace.verify_root()?;
        return Ok(built);
    }

    // Absolute directory: must already exist, no symlinked leaf, user-owned & writable, non-system.
    let (canonical, dir) = open_picked_directory(path, || Ok(()))?;
    if is_forbidden_system_root(&canonical) {
        return Err(invalid_input(
            "Choose a user-owned log directory outside macOS system folders.",
        ));
    }
    let meta = dir.metadata()?;
    if meta.uid() != unsafe { libc::geteuid() } {
        return Err(invalid_input(
            "The log directory must be owned by your user.",
        ));
    }
    let cpath = CString::new(canonical.as_os_str().as_bytes())?;
    if unsafe { libc::access(cpath.as_ptr(), libc::W_OK) } != 0 {
        return Err(invalid_input("The log directory is not writable."));
    }
    Ok(canonical)
}

fn reject_non_regular_target(parent: &File, leaf: &CString) -> io::Result<()> {
    let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            leaf.as_ptr(),
            info.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } != 0
    {
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::NotFound {
            return Ok(());
        }
        return Err(error);
    }
    let info = unsafe { info.assume_init() };
    if (info.st_mode & libc::S_IFMT) != libc::S_IFREG || info.st_nlink != 1 {
        return Err(invalid_input(
            "Cannot overwrite a symlink, hard link, or directory when exporting setup information.",
        ));
    }
    Ok(())
}

pub fn export_markdown_to_path(target: &Path, markdown: &str) -> io::Result<PathBuf> {
    if markdown.is_empty() || markdown.len() > MAX_EXPORT_BYTES || markdown.as_bytes().contains(&0)
    {
        return Err(invalid_input("Invalid setup information report content."));
    }
    let leaf = target
        .file_name()
        .and_then(OsStr::to_str)
        .filter(|name| {
            !name.is_empty()
                && !name.contains('/')
                && !name.chars().any(char::is_control)
                && name.ends_with(".md")
        })
        .ok_or_else(|| invalid_input("Choose a .md filename to export setup information."))?;
    let parent_path = target
        .parent()
        .filter(|p| p.is_absolute())
        .ok_or_else(|| invalid_input("Choose an absolute export destination."))?;
    let (canonical_parent, parent_fd) = open_picked_directory(parent_path, || Ok(()))?;
    let leaf_cstr = CString::new(leaf)?;
    reject_non_regular_target(&parent_fd, &leaf_cstr)?;

    let mut stage = SaveStage::new(parent_fd.try_clone()?, &canonical_parent)?;
    stage.file.write_all(markdown.as_bytes())?;
    stage
        .file
        .set_permissions(fs::Permissions::from_mode(0o600))?;
    stage.file.sync_all()?;
    reject_non_regular_target(&parent_fd, &leaf_cstr)?;
    stage.commit(&leaf_cstr)?;
    Ok(canonical_parent.join(leaf))
}

pub fn validate_test_export_path(path: &Path) -> io::Result<PathBuf> {
    if !path.is_absolute() {
        return Err(invalid_input("Test export path must be absolute."));
    }
    let leaf = path
        .file_name()
        .and_then(OsStr::to_str)
        .filter(|name| name.ends_with(".md") && !name.chars().any(char::is_control))
        .ok_or_else(|| invalid_input("Test export path must end with .md."))?;
    let parent = path
        .parent()
        .ok_or_else(|| invalid_input("Test export path must have a parent directory."))?;
    let canonical_temp = env::temp_dir().canonicalize()?;
    let (canonical_parent, parent_fd) = open_picked_directory(parent, || Ok(()))?;
    if !canonical_parent.starts_with(&canonical_temp) {
        return Err(invalid_input(
            "Test export path must reside inside the system temporary directory.",
        ));
    }
    let leaf_cstr = CString::new(leaf)?;
    reject_non_regular_target(&parent_fd, &leaf_cstr)?;
    Ok(canonical_parent.join(leaf))
}
