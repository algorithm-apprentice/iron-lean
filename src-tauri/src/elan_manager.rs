use crate::{
    download_job::{
        is_bidi_control, sanitize_output_line, sanitize_progress_line, ChildGroup, DownloadLease,
        DownloadSlot, ReserveError,
    },
    extended_path, find_elan_in,
    project_toolchain::canonical_project_toolchain,
    validate_server_options,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet, VecDeque},
    env,
    ffi::{OsStr, OsString},
    fs, io,
    io::Read,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

const VERSION_TIMEOUT: Duration = Duration::from_secs(4);
const DUMP_TIMEOUT: Duration = Duration::from_secs(4);
const GC_TIMEOUT: Duration = Duration::from_secs(8);
const DEFAULT_SWITCH_TIMEOUT: Duration = Duration::from_secs(30);
const UNINSTALL_TIMEOUT: Duration = Duration::from_secs(120);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(600);

const VERSION_LIMIT_BYTES: usize = 64 * 1024;
const JSON_LIMIT_BYTES: usize = 256 * 1024;
const STDERR_PROBE_LIMIT_BYTES: usize = 64 * 1024;
const MAX_LINE_BYTES: usize = 4096;
const MAX_TAIL_BYTES: usize = 8192;
const MAX_TAIL_LINES: usize = 40;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(75);
const MAX_TOOLCHAIN_NAME_BYTES: usize = 128;
pub const MAX_UNINSTALL_COUNT: usize = 64;
const MAX_USED_BY_DISPLAY: usize = 20;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReleaseChannel {
    Stable,
    Beta,
    Nightly,
}

impl ReleaseChannel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Beta => "beta",
            Self::Nightly => "nightly",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DefaultTarget {
    Channel { channel: ReleaseChannel },
    Exact { version: String },
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ToolchainUsage {
    Unused,
    InUse,
    Custom,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ElanToolchainEntry {
    pub name: String,
    pub is_default: bool,
    pub is_linked: bool,
    pub usage: ToolchainUsage,
    pub used_by: Vec<String>,
    pub total_users: usize,
    pub active_in_session: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DefaultToolchainInfo {
    pub display: String,
    pub channel: Option<ReleaseChannel>,
    pub resolved_live: Option<String>,
    pub resolved_cached: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ElanInventory {
    pub elan_version: String,
    pub default_toolchain: Option<DefaultToolchainInfo>,
    pub installed: Vec<ElanToolchainEntry>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ElanJobEvent {
    Progress { line: String },
    Output { line: String },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DefaultToolchainOutcome {
    #[serde(rename_all = "camelCase")]
    Completed {
        target: String,
        installed: Vec<String>,
        default_toolchain: Option<DefaultToolchainInfo>,
    },
    Cancelled,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ChannelUpdateOutcome {
    #[serde(rename_all = "camelCase")]
    Completed {
        channel: ReleaseChannel,
        resolved: Option<String>,
        offline_fallback: bool,
        installed: Vec<String>,
        default_toolchain: Option<DefaultToolchainInfo>,
    },
    Cancelled,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum UninstallOutcome {
    #[serde(rename_all = "camelCase")]
    Completed {
        removed: Vec<String>,
        remaining: usize,
        installed: Vec<String>,
        default_toolchain: Option<DefaultToolchainInfo>,
    },
    Cancelled {
        message: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ActiveSessionState {
    Idle,
    Starting,
    Running(String),
}

#[derive(Clone, Debug, Default)]
pub struct ElanEnvironment {
    pub elan_home: Option<OsString>,
    pub home: Option<OsString>,
    pub path: Option<OsString>,
}

impl ElanEnvironment {
    pub fn current() -> Self {
        let elan_home =
            env::var_os("ELAN_HOME").filter(|v| !v.is_empty() && Path::new(v).is_absolute());
        Self {
            elan_home,
            home: env::var_os("HOME"),
            path: env::var_os("PATH"),
        }
    }

    fn effective_elan_home(&self) -> Option<&OsStr> {
        self.elan_home
            .as_deref()
            .filter(|v| !v.is_empty() && Path::new(v).is_absolute())
    }
}

pub fn validate_toolchain_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > MAX_TOOLCHAIN_NAME_BYTES {
        return Err("Toolchain name must be between 1 and 128 bytes.".into());
    }
    if name.starts_with('-')
        || name.starts_with('/')
        || name.ends_with('/')
        || name.contains('\\')
        || matches!(name, "." | "..")
    {
        return Err("Invalid Lean toolchain name.".into());
    }
    if name
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace() || is_bidi_control(ch))
    {
        return Err("Toolchain name contains unsupported characters.".into());
    }
    if name
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return Err("Toolchain name contains invalid path segments.".into());
    }
    Ok(())
}

fn is_reserved_channel_or_sentinel(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "stable" | "beta" | "nightly" | "none"
    )
}

pub(crate) fn parse_elan_version_any(stdout: &str) -> Result<(u32, String), String> {
    let first = sanitize_output_line(stdout.lines().next().unwrap_or(""))
        .trim()
        .to_owned();
    let token = first
        .strip_prefix("elan ")
        .and_then(|rest| rest.split_whitespace().next())
        .unwrap_or("");
    let core = token.split('-').next().unwrap_or("");
    let mut parts = core.split('.');
    let major = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or_else(|| format!("Could not determine Elan version from `{first}`."))?;
    let _minor = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or_else(|| format!("Could not determine Elan version from `{first}`."))?;
    Ok((major, token.to_owned()))
}

fn parse_elan_major_version(stdout: &str) -> Result<String, String> {
    let (major, token) = parse_elan_version_any(stdout)?;
    if major < 4 {
        return Err(format!(
            "Elan {token} is outdated; Elan 4.0.0 or later is required to manage Lean toolchains."
        ));
    }
    Ok(token)
}

fn apply_elan_env(command: &mut Command, env: &ElanEnvironment, path_env: Option<&OsStr>) {
    match env.effective_elan_home() {
        Some(home) => {
            command.env("ELAN_HOME", home);
        }
        None => {
            command.env_remove("ELAN_HOME");
        }
    }
    if let Some(ref home) = env.home {
        command.env("HOME", home);
    }
    if let Some(path) = path_env {
        command.env("PATH", path);
    } else if let Some(ref path) = env.path {
        command.env("PATH", path);
    }
}

pub(crate) fn waitid_exited(pid: libc::pid_t) -> io::Result<bool> {
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::waitid(
            libc::P_PID,
            pid as libc::id_t,
            &mut info,
            libc::WEXITED | libc::WNOWAIT | libc::WNOHANG,
        )
    };
    if rc == 0 {
        Ok(info.si_pid == pid)
    } else {
        let err = io::Error::last_os_error();
        if err.kind() == io::ErrorKind::Interrupted {
            Ok(false)
        } else {
            Err(err)
        }
    }
}

pub(crate) fn probe_elan_stdout(
    elan: &Path,
    args: &[&str],
    env: &ElanEnvironment,
    path_env: Option<&OsStr>,
    timeout: Duration,
    limit: usize,
    label: &str,
) -> Result<String, String> {
    let mut command = Command::new(elan);
    command
        .args(args)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    apply_elan_env(&mut command, env, path_env);

    let mut child = command
        .spawn()
        .map_err(|error| format!("{label} failed to start: {error}"))?;
    let pid = child.id() as libc::pid_t;
    let mut stdout = child.stdout.take().ok_or("Missing stdout pipe.")?;
    let mut stderr = child.stderr.take().ok_or("Missing stderr pipe.")?;
    let group = ChildGroup::new(child);

    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout
            .by_ref()
            .take((limit + 1) as u64)
            .read_to_end(&mut buf);
        buf
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr
            .by_ref()
            .take(STDERR_PROBE_LIMIT_BYTES as u64)
            .read_to_end(&mut buf);
        // Drain remaining stderr without storing it so noisy probes do not hit SIGPIPE.
        let _ = io::copy(&mut stderr, &mut io::sink());
        buf
    });

    let deadline = Instant::now() + timeout;
    loop {
        match waitid_exited(pid) {
            Ok(true) => break,
            Ok(false) => {
                if Instant::now() >= deadline {
                    let _ = group.kill_and_reap();
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err(format!("{label} timed out."));
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                let _ = group.kill_and_reap();
                let _ = out_handle.join();
                let _ = err_handle.join();
                return Err(format!("{label} failed: {error}"));
            }
        }
    }

    let status = group
        .wait_and_sweep()
        .map_err(|error| format!("{label} failed: {error}"))?;
    let stdout_bytes = out_handle.join().unwrap_or_default();
    let stderr_bytes = err_handle.join().unwrap_or_default();

    // Check size cap BEFORE exit status: dropping stdout after limit + 1 bytes can SIGPIPE the child.
    if stdout_bytes.len() > limit {
        return Err(format!("{label} output exceeded the {limit}-byte limit."));
    }
    if !status.success() {
        let format_bounded = |bytes: &[u8]| -> String {
            let text = String::from_utf8_lossy(bytes);
            let lines: Vec<String> = text
                .lines()
                .map(sanitize_output_line)
                .map(|line| line.trim().to_owned())
                .filter(|line| !line.is_empty())
                .collect();
            let joined = lines
                .into_iter()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join(" | ");
            if joined.len() <= 512 {
                joined
            } else {
                let mut end = 512;
                while end > 0 && !joined.is_char_boundary(end) {
                    end -= 1;
                }
                format!("{}…", &joined[..end])
            }
        };
        let err_text = format_bounded(&stderr_bytes);
        let out_text = format_bounded(&stdout_bytes);
        let detail = if !err_text.is_empty() {
            err_text
        } else if !out_text.is_empty() {
            out_text
        } else {
            format!("exit status {status}")
        };
        return Err(format!("{label} failed: {detail}"));
    }
    String::from_utf8(stdout_bytes).map_err(|_| format!("{label} produced non-UTF-8 output."))
}

fn verify_elan_binary(
    env_path_extensions: &[String],
    env: &ElanEnvironment,
) -> Result<(PathBuf, Option<OsString>, String), String> {
    validate_server_options(&[], env_path_extensions).map_err(|error| error.to_string())?;
    let path_env = extended_path(env.path.as_deref(), None, env_path_extensions);
    let elan = find_elan_in(
        env.effective_elan_home(),
        env.home.as_deref(),
        env.path.as_deref(),
        env_path_extensions,
    )
    .ok_or_else(|| {
        "Elan is not installed. Install Elan 4.0.0 or later to manage Lean toolchains.".to_owned()
    })?;
    let version_out = probe_elan_stdout(
        &elan,
        &["--version"],
        env,
        path_env.as_deref(),
        VERSION_TIMEOUT,
        VERSION_LIMIT_BYTES,
        "Checking Elan version",
    )?;
    let elan_version = parse_elan_major_version(&version_out)?;
    Ok((elan, path_env, elan_version))
}

struct ParsedDumpState {
    installed: Vec<(String, PathBuf)>,
    default_toolchain: Option<DefaultToolchainInfo>,
    default_resolved_name: Option<String>,
}

fn parse_default_info(default_val: &Value) -> (Option<DefaultToolchainInfo>, Option<String>) {
    if default_val.is_null() {
        return (None, None);
    }
    let unresolved = &default_val["unresolved"];
    let mut channel = None;
    let display = if let Some(remote) = unresolved.get("Remote") {
        let origin = remote
            .get("origin")
            .and_then(Value::as_str)
            .unwrap_or("leanprover/lean4");
        let release = remote
            .get("release")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let from_channel = remote.get("from_channel").and_then(Value::as_str);
        channel = match (origin, from_channel, release) {
            ("leanprover/lean4", Some("stable"), "stable") => Some(ReleaseChannel::Stable),
            ("leanprover/lean4", Some("beta"), "beta") => Some(ReleaseChannel::Beta),
            ("leanprover/lean4-nightly", Some("nightly"), "nightly") => {
                Some(ReleaseChannel::Nightly)
            }
            _ => None,
        };
        if let Some(ch) = channel {
            ch.as_str().to_owned()
        } else {
            format!("{origin}:{release}")
        }
    } else if let Some(local_obj) = unresolved.get("Local") {
        local_obj
            .get("name")
            .and_then(Value::as_str)
            .or_else(|| local_obj.as_str())
            .unwrap_or("local")
            .to_owned()
    } else if let Some(path_obj) = unresolved.get("Path") {
        path_obj
            .get("path")
            .and_then(Value::as_str)
            .or_else(|| path_obj.as_str())
            .unwrap_or("path")
            .to_owned()
    } else {
        "unknown".to_owned()
    };

    let resolved = &default_val["resolved"];
    let resolved_live = resolved
        .pointer("/live/Ok")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let resolved_cached = resolved
        .get("cached")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let resolved_name = resolved_live.clone().or_else(|| resolved_cached.clone());
    (
        Some(DefaultToolchainInfo {
            display: sanitize_output_line(&display).trim().to_owned(),
            channel,
            resolved_live,
            resolved_cached,
        }),
        resolved_name,
    )
}

fn dump_elan_state(
    elan: &Path,
    env: &ElanEnvironment,
    path_env: Option<&OsStr>,
) -> Result<ParsedDumpState, String> {
    let raw = probe_elan_stdout(
        elan,
        &["dump-state", "--no-net"],
        env,
        path_env,
        DUMP_TIMEOUT,
        JSON_LIMIT_BYTES,
        "Reading Elan state",
    )?;
    let state: Value = serde_json::from_str(&raw)
        .map_err(|error| format!("Elan returned invalid dump-state JSON: {error}"))?;
    let toolchains = state
        .get("toolchains")
        .ok_or("Elan dump-state response is missing `toolchains`.")?;
    let installed_arr = toolchains
        .get("installed")
        .and_then(Value::as_array)
        .ok_or("Elan dump-state response is missing `toolchains.installed`.")?;

    let mut installed = Vec::with_capacity(installed_arr.len());
    for item in installed_arr {
        if let (Some(name), Some(path)) = (
            item.get("resolved_name").and_then(Value::as_str),
            item.get("path").and_then(Value::as_str),
        ) {
            installed.push((name.to_owned(), PathBuf::from(path)));
        }
    }
    let (default_toolchain, default_resolved_name) = parse_default_info(&toolchains["default"]);
    Ok(ParsedDumpState {
        installed,
        default_toolchain,
        default_resolved_name,
    })
}

#[derive(Deserialize)]
struct GcUsedEntry {
    user: String,
    toolchain: String,
}

#[derive(Deserialize)]
struct GcReport {
    unused_toolchains: Vec<String>,
    used_toolchains: Vec<GcUsedEntry>,
}

pub fn inspect_elan_toolchains_with(
    include_usage: bool,
    env_path_extensions: &[String],
    active_session: ActiveSessionState,
    env: &ElanEnvironment,
) -> Result<ElanInventory, String> {
    let (elan, path_env, elan_version) = verify_elan_binary(env_path_extensions, env)?;
    let dumped = dump_elan_state(&elan, env, path_env.as_deref())?;

    let mut unused_set: HashSet<String> = HashSet::new();
    let mut users_map: BTreeMap<String, Vec<String>> = BTreeMap::new();

    if include_usage {
        let gc_raw = probe_elan_stdout(
            &elan,
            &["toolchain", "gc", "--json"],
            env,
            path_env.as_deref(),
            GC_TIMEOUT,
            JSON_LIMIT_BYTES,
            "Inspecting Lean toolchain usage",
        )?;
        let report: GcReport = serde_json::from_str(&gc_raw)
            .map_err(|error| format!("Elan returned invalid toolchain gc JSON: {error}"))?;
        for name in report.unused_toolchains {
            unused_set.insert(name);
        }
        for entry in report.used_toolchains {
            let user = sanitize_output_line(&entry.user).trim().to_owned();
            if user.is_empty() {
                continue;
            }
            let list = users_map.entry(entry.toolchain).or_default();
            if !list.contains(&user) {
                list.push(user);
            }
        }
    }

    let active_name = match active_session {
        ActiveSessionState::Running(name) => Some(name),
        ActiveSessionState::Idle | ActiveSessionState::Starting => None,
    };

    let mut installed = Vec::with_capacity(dumped.installed.len());
    for (name, path) in dumped.installed {
        let is_default = dumped
            .default_resolved_name
            .as_deref()
            .is_some_and(|def| def == name);
        let is_linked = path.is_absolute()
            && fs::symlink_metadata(&path)
                .map(|meta| meta.file_type().is_symlink())
                .unwrap_or(false);
        let active_in_session = active_name.as_deref().is_some_and(|active| active == name);

        let mut all_users = users_map.remove(&name).unwrap_or_default();
        if active_in_session {
            let label = "Active Iron Lean session".to_owned();
            if !all_users.contains(&label) {
                all_users.insert(0, label);
            }
        }
        let total_users = all_users.len();
        let used_by: Vec<String> = all_users.into_iter().take(MAX_USED_BY_DISPLAY).collect();

        // Fail-safe precedence: inUse > unused > custom. When include_usage is false,
        // gc has not run, so uninspected non-default/non-active toolchains stay Custom.
        let usage = if !include_usage {
            if active_in_session || is_default {
                ToolchainUsage::InUse
            } else {
                ToolchainUsage::Custom
            }
        } else if active_in_session || is_default || !used_by.is_empty() {
            ToolchainUsage::InUse
        } else if unused_set.contains(&name) {
            ToolchainUsage::Unused
        } else {
            ToolchainUsage::Custom
        };

        installed.push(ElanToolchainEntry {
            name,
            is_default,
            is_linked,
            usage,
            used_by,
            total_users,
            active_in_session,
        });
    }

    Ok(ElanInventory {
        elan_version,
        default_toolchain: dumped.default_toolchain,
        installed,
    })
}

pub(crate) struct AttachedElanChild<'a> {
    lease: &'a DownloadLease,
    pub(crate) group: Arc<ChildGroup>,
}

impl<'a> AttachedElanChild<'a> {
    pub(crate) fn attach(lease: &'a DownloadLease, group: Arc<ChildGroup>) -> Option<Self> {
        if !lease.attach(Arc::clone(&group)) {
            let _ = group.kill_and_reap();
            return None;
        }
        Some(Self { lease, group })
    }
}

impl Drop for AttachedElanChild<'_> {
    fn drop(&mut self) {
        self.lease.detach_child();
        let _ = self.group.kill_and_reap();
    }
}

struct StreamOutcome {
    tail: Vec<String>,
    offline_fallback: bool,
}

pub(crate) type SharedEventSink = Arc<Mutex<Box<dyn FnMut(ElanJobEvent) + Send>>>;

pub(crate) struct ElanRunContext<'a> {
    pub(crate) elan: &'a Path,
    pub(crate) env: &'a ElanEnvironment,
    pub(crate) path_env: Option<&'a OsStr>,
    pub(crate) lease: &'a DownloadLease,
}

fn read_elan_stream<R: Read>(mut reader: R, on_event: SharedEventSink) -> StreamOutcome {
    let mut chunk = [0u8; 4096];
    let mut buf = Vec::new();
    let mut discarding = false;
    let mut pending_cr = false;
    let mut tail: VecDeque<String> = VecDeque::new();
    let mut tail_bytes = 0usize;
    let mut last_progress: Option<Instant> = None;
    let mut pending_progress: Option<String> = None;
    let mut offline_fallback = false;

    let emit = |event: ElanJobEvent| {
        if let Ok(mut cb) = on_event.lock() {
            cb(event);
        }
    };

    let mut flush = |buf: &mut Vec<u8>, discarding: &mut bool, is_output: bool| {
        if buf.is_empty() {
            *discarding = false;
            return;
        }
        let raw = String::from_utf8_lossy(buf);
        let clean = sanitize_output_line(&raw);
        let progress = sanitize_progress_line(&raw);
        buf.clear();
        *discarding = false;

        if is_output {
            if clean.is_empty() {
                return;
            }
            if clean
                .to_ascii_lowercase()
                .contains("failed to query latest release")
            {
                offline_fallback = true;
            }
            emit(ElanJobEvent::Output {
                line: clean.clone(),
            });
            if !progress.is_empty() {
                last_progress = Some(Instant::now());
                pending_progress = None;
                emit(ElanJobEvent::Progress { line: progress });
            }
            let len = clean.len();
            tail.push_back(clean);
            tail_bytes += len;
            while tail.len() > MAX_TAIL_LINES || tail_bytes > MAX_TAIL_BYTES {
                if let Some(removed) = tail.pop_front() {
                    tail_bytes = tail_bytes.saturating_sub(removed.len());
                } else {
                    break;
                }
            }
        } else {
            if progress.is_empty() {
                return;
            }
            let now = Instant::now();
            if last_progress.is_none_or(|prev| now.duration_since(prev) >= PROGRESS_INTERVAL) {
                last_progress = Some(now);
                pending_progress = None;
                emit(ElanJobEvent::Progress { line: progress });
            } else {
                pending_progress = Some(progress);
            }
        }
    };

    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                for &byte in &chunk[..count] {
                    if pending_cr {
                        pending_cr = false;
                        if byte == b'\n' {
                            flush(&mut buf, &mut discarding, true);
                            continue;
                        }
                        flush(&mut buf, &mut discarding, false);
                    }
                    if byte == b'\r' {
                        pending_cr = true;
                    } else if byte == b'\n' {
                        flush(&mut buf, &mut discarding, true);
                    } else if !discarding {
                        if buf.len() < MAX_LINE_BYTES {
                            buf.push(byte);
                        } else {
                            discarding = true;
                        }
                    }
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }

    if pending_cr {
        flush(&mut buf, &mut discarding, false);
    } else {
        flush(&mut buf, &mut discarding, true);
    }
    if let Some(last) = pending_progress.take() {
        emit(ElanJobEvent::Progress { line: last });
    }
    StreamOutcome {
        tail: tail.into_iter().collect(),
        offline_fallback,
    }
}

pub(crate) enum StepRunResult {
    Success { offline_fallback: bool },
    Cancelled,
}

pub(crate) fn run_elan_streaming(
    ctx: &ElanRunContext<'_>,
    args: &[&str],
    timeout: Duration,
    label: &str,
    shared_cb: SharedEventSink,
) -> Result<StepRunResult, String> {
    if ctx.lease.is_cancelled() {
        return Ok(StepRunResult::Cancelled);
    }
    let mut command = Command::new(ctx.elan);
    command
        .args(args)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    apply_elan_env(&mut command, ctx.env, ctx.path_env);

    let mut child = command
        .spawn()
        .map_err(|error| format!("{label} failed to start: {error}"))?;
    let pid = child.id() as libc::pid_t;
    let stdout = child.stdout.take().ok_or("Missing stdout pipe.")?;
    let stderr = child.stderr.take().ok_or("Missing stderr pipe.")?;
    let group = Arc::new(ChildGroup::new(child));

    let Some(attached) = AttachedElanChild::attach(ctx.lease, Arc::clone(&group)) else {
        return Ok(StepRunResult::Cancelled);
    };

    let out_cb = Arc::clone(&shared_cb);
    let err_cb = Arc::clone(&shared_cb);
    let out_handle = thread::spawn(move || read_elan_stream(stdout, out_cb));
    let err_handle = thread::spawn(move || read_elan_stream(stderr, err_cb));

    let deadline = Instant::now() + timeout;
    loop {
        if ctx.lease.is_cancelled() {
            drop(attached);
            let _ = out_handle.join();
            let _ = err_handle.join();
            return Ok(StepRunResult::Cancelled);
        }
        match waitid_exited(pid) {
            Ok(true) => break,
            Ok(false) => {
                if Instant::now() >= deadline {
                    drop(attached);
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err(format!("{label} timed out."));
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(error) => {
                drop(attached);
                let _ = out_handle.join();
                let _ = err_handle.join();
                if ctx.lease.is_cancelled() {
                    return Ok(StepRunResult::Cancelled);
                }
                return Err(format!("{label} failed: {error}"));
            }
        }
    }

    let status = group.wait_and_sweep();
    drop(attached);
    let out_res = out_handle.join().unwrap_or(StreamOutcome {
        tail: Vec::new(),
        offline_fallback: false,
    });
    let err_res = err_handle.join().unwrap_or(StreamOutcome {
        tail: Vec::new(),
        offline_fallback: false,
    });

    if ctx.lease.is_cancelled() {
        return Ok(StepRunResult::Cancelled);
    }

    let status = status.map_err(|error| format!("{label} failed: {error}"))?;
    if !status.success() {
        let mut combined = err_res.tail;
        if combined.is_empty() {
            combined = out_res.tail;
        }
        let detail = combined
            .into_iter()
            .rev()
            .take(5)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        return Err(if detail.is_empty() {
            format!("{label} failed with {status}.")
        } else {
            format!("{label} failed: {detail}")
        });
    }

    Ok(StepRunResult::Success {
        offline_fallback: out_res.offline_fallback || err_res.offline_fallback,
    })
}

pub(crate) fn map_reserve_error(error: ReserveError) -> Result<(), String> {
    match error {
        ReserveError::Cancelled => Ok(()),
        ReserveError::Busy => {
            Err("Another Elan toolchain operation is already in progress.".into())
        }
        ReserveError::Stale => Err("The Elan toolchain request is no longer active.".into()),
        ReserveError::Closed => Err("Iron Lean is closing.".into()),
    }
}

pub fn set_default_toolchain_with<F>(
    job: u32,
    target: DefaultTarget,
    allow_install: bool,
    env_path_extensions: &[String],
    env: &ElanEnvironment,
    slot: &DownloadSlot,
    on_event: F,
) -> Result<DefaultToolchainOutcome, String>
where
    F: FnMut(ElanJobEvent) + Send + 'static,
{
    let lease = match slot.reserve_checked(job) {
        Ok(lease) => lease,
        Err(ReserveError::Cancelled) => return Ok(DefaultToolchainOutcome::Cancelled),
        Err(other) => {
            map_reserve_error(other)?;
            unreachable!()
        }
    };

    let (elan, path_env, _) = verify_elan_binary(env_path_extensions, env)?;
    let before = dump_elan_state(&elan, env, path_env.as_deref())?;
    let installed_set: HashSet<&str> = before
        .installed
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();

    let (spec, needs_install) = match target {
        DefaultTarget::Channel { channel } => (channel.as_str().to_owned(), true),
        DefaultTarget::Exact { version } => {
            let trimmed = version.trim();
            if is_reserved_channel_or_sentinel(trimmed) {
                return Err(
                    "Select a release channel explicitly instead of passing a reserved channel name."
                        .into(),
                );
            }
            validate_toolchain_name(trimmed)?;
            if installed_set.contains(trimmed) {
                (trimmed.to_owned(), false)
            } else if let Some(canonical) = canonical_project_toolchain(trimmed) {
                let already = installed_set.contains(canonical.as_str());
                (canonical, !already)
            } else {
                return Err(
                    "Choose an installed Lean version or an official Lean 4 version tag (for example v4.36.0)."
                        .into(),
                );
            }
        }
    };

    if needs_install && !allow_install {
        return Err(
            "Explicit installation consent is required to download this Lean version.".into(),
        );
    }

    let shared_event: SharedEventSink = Arc::new(Mutex::new(Box::new(on_event)));
    let ctx = ElanRunContext {
        elan: &elan,
        env,
        path_env: path_env.as_deref(),
        lease: &lease,
    };

    if needs_install {
        match run_elan_streaming(
            &ctx,
            &["toolchain", "install", "--", &spec],
            INSTALL_TIMEOUT,
            "Installing Lean toolchain",
            Arc::clone(&shared_event),
        )? {
            StepRunResult::Cancelled => return Ok(DefaultToolchainOutcome::Cancelled),
            StepRunResult::Success { .. } => {}
        }
    }

    if lease.is_cancelled() || !lease.begin_publish() {
        return Ok(DefaultToolchainOutcome::Cancelled);
    }

    match run_elan_streaming(
        &ctx,
        &["default", "--", &spec],
        DEFAULT_SWITCH_TIMEOUT,
        "Setting default Lean version",
        shared_event,
    )? {
        StepRunResult::Cancelled => return Ok(DefaultToolchainOutcome::Cancelled),
        StepRunResult::Success { .. } => {}
    }

    let after = dump_elan_state(&elan, env, path_env.as_deref())?;
    Ok(DefaultToolchainOutcome::Completed {
        target: spec,
        installed: after.installed.into_iter().map(|(n, _)| n).collect(),
        default_toolchain: after.default_toolchain,
    })
}

pub fn update_release_channel_with<F>(
    job: u32,
    channel: ReleaseChannel,
    env_path_extensions: &[String],
    env: &ElanEnvironment,
    slot: &DownloadSlot,
    on_event: F,
) -> Result<ChannelUpdateOutcome, String>
where
    F: FnMut(ElanJobEvent) + Send + 'static,
{
    let lease = match slot.reserve_checked(job) {
        Ok(lease) => lease,
        Err(ReserveError::Cancelled) => return Ok(ChannelUpdateOutcome::Cancelled),
        Err(other) => {
            map_reserve_error(other)?;
            unreachable!()
        }
    };

    let (elan, path_env, _) = verify_elan_binary(env_path_extensions, env)?;
    let ctx = ElanRunContext {
        elan: &elan,
        env,
        path_env: path_env.as_deref(),
        lease: &lease,
    };
    let shared_event: SharedEventSink = Arc::new(Mutex::new(Box::new(on_event)));
    let offline_fallback = match run_elan_streaming(
        &ctx,
        &["toolchain", "install", "--", channel.as_str()],
        INSTALL_TIMEOUT,
        "Updating Lean release channel",
        shared_event,
    )? {
        StepRunResult::Cancelled => return Ok(ChannelUpdateOutcome::Cancelled),
        StepRunResult::Success { offline_fallback } => offline_fallback,
    };

    let after = dump_elan_state(&elan, env, path_env.as_deref())?;
    let resolved = after
        .default_toolchain
        .as_ref()
        .filter(|def| def.channel == Some(channel))
        .and_then(|def| {
            def.resolved_live
                .clone()
                .or_else(|| def.resolved_cached.clone())
        });
    Ok(ChannelUpdateOutcome::Completed {
        channel,
        resolved,
        offline_fallback,
        installed: after.installed.into_iter().map(|(n, _)| n).collect(),
        default_toolchain: after.default_toolchain,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn uninstall_toolchains_with<F>(
    job: u32,
    toolchains: Vec<String>,
    env_path_extensions: &[String],
    env: &ElanEnvironment,
    slot: &DownloadSlot,
    active_session: impl Fn() -> ActiveSessionState,
    lake_busy: impl Fn() -> bool,
    on_event: F,
) -> Result<UninstallOutcome, String>
where
    F: FnMut(ElanJobEvent) + Send + 'static,
{
    if toolchains.is_empty() {
        return Err("Select at least one installed Lean version to uninstall.".into());
    }
    if toolchains.len() > MAX_UNINSTALL_COUNT {
        return Err(format!(
            "Uninstall at most {MAX_UNINSTALL_COUNT} Lean versions at a time."
        ));
    }
    let mut seen = HashSet::new();
    let mut deduped = Vec::with_capacity(toolchains.len());
    for name in toolchains {
        validate_toolchain_name(&name)?;
        if seen.insert(name.clone()) {
            deduped.push(name);
        }
    }

    let lease = match slot.reserve_checked(job) {
        Ok(lease) => lease,
        Err(ReserveError::Cancelled) => {
            return Ok(UninstallOutcome::Cancelled {
                message: "Toolchain uninstallation was cancelled before starting.".into(),
            })
        }
        Err(other) => {
            map_reserve_error(other)?;
            unreachable!()
        }
    };

    let (elan, path_env, _) = verify_elan_binary(env_path_extensions, env)?;
    let before = dump_elan_state(&elan, env, path_env.as_deref())?;
    let installed_set: HashSet<&str> = before
        .installed
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();
    for target in &deduped {
        if !installed_set.contains(target.as_str()) {
            return Err(format!(
                "Lean version `{target}` is not currently installed. Refresh the list and try again."
            ));
        }
    }

    // Recheck active session and Lake job immediately before spawning elan uninstall.
    match active_session() {
        ActiveSessionState::Starting => {
            return Err(
                "Wait for Lean startup to finish before uninstalling Lean versions.".into(),
            );
        }
        ActiveSessionState::Running(active) if deduped.iter().any(|name| name == &active) => {
            return Err("Stop Lean before uninstalling the active session's toolchain.".into());
        }
        ActiveSessionState::Idle | ActiveSessionState::Running(_) => {}
    }
    if lake_busy() {
        return Err(
            "Wait for the active Lake operation to finish before uninstalling Lean versions."
                .into(),
        );
    }

    let mut args = vec!["toolchain", "uninstall", "--"];
    for name in &deduped {
        args.push(name.as_str());
    }
    let ctx = ElanRunContext {
        elan: &elan,
        env,
        path_env: path_env.as_deref(),
        lease: &lease,
    };
    let shared_event: SharedEventSink = Arc::new(Mutex::new(Box::new(on_event)));
    match run_elan_streaming(
        &ctx,
        &args,
        UNINSTALL_TIMEOUT,
        "Uninstalling Lean versions",
        shared_event,
    )? {
        StepRunResult::Cancelled => {
            return Ok(UninstallOutcome::Cancelled {
                message: "Uninstallation was cancelled. Earlier selections may already have been removed; open Uninstall Lean Versions to inspect remaining toolchains.".into(),
            });
        }
        StepRunResult::Success { .. } => {}
    }

    let after = dump_elan_state(&elan, env, path_env.as_deref())?;
    let remaining_set: HashSet<&str> = after
        .installed
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();
    let removed: Vec<String> = deduped
        .into_iter()
        .filter(|name| !remaining_set.contains(name.as_str()))
        .collect();
    let remaining = after.installed.len();
    Ok(UninstallOutcome::Completed {
        removed,
        remaining,
        installed: after.installed.into_iter().map(|(n, _)| n).collect(),
        default_toolchain: after.default_toolchain,
    })
}
