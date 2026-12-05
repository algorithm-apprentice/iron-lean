use lsp_server::Message;
pub mod download_job;
pub mod elan_manager;
pub mod lake_job;
pub mod lake_manifest;
pub mod loogle;
pub mod preferences;
pub mod project_toolchain;
pub mod setup_diagnostics;
pub mod startup_log;
pub mod system_setup;
pub mod terminal;
pub mod workspace;
use serde_json::{json, Value};
use std::{
    env,
    ffi::{OsStr, OsString},
    fs,
    io::{self, Read},
    os::unix::fs::PermissionsExt,
    path::{Component, Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tokio::{
    io::AsyncWriteExt,
    sync::{mpsc, oneshot},
    task::JoinHandle,
};

type PendingWrite = (Message, oneshot::Sender<io::Result<()>>);

pub struct LeanInput {
    sender: mpsc::Sender<PendingWrite>,
    task: JoinHandle<()>,
}

impl LeanInput {
    pub fn new(input: ChildStdin) -> io::Result<Self> {
        Self::with_message_check(input, |_| Ok(()))
    }

    pub fn with_message_check(
        input: ChildStdin,
        mut check: impl FnMut(&Message) -> io::Result<()> + Send + 'static,
    ) -> io::Result<Self> {
        let mut input = tokio::process::ChildStdin::from_std(input)?;
        let (sender, mut receiver) = mpsc::channel::<PendingWrite>(16);
        let task = tokio::spawn(async move {
            while let Some((message, reply)) = receiver.recv().await {
                if let Err(error) = check(&message) {
                    let _ = reply.send(Err(error));
                    continue;
                }
                let mut frame = Vec::new();
                let result = match message.write(&mut frame) {
                    Ok(()) => input.write_all(&frame).await,
                    Err(error) => Err(error),
                };
                let failed = result.is_err();
                let _ = reply.send(result);
                if failed {
                    break;
                }
            }
        });
        Ok(Self { sender, task })
    }

    pub fn sender(&self) -> mpsc::Sender<PendingWrite> {
        self.sender.clone()
    }

    pub async fn send(sender: mpsc::Sender<PendingWrite>, message: Message) -> io::Result<()> {
        let (reply, result) = oneshot::channel();
        let closed = || io::Error::new(io::ErrorKind::BrokenPipe, "Lean input is closed");
        sender.send((message, reply)).await.map_err(|_| closed())?;
        result.await.map_err(|_| closed())?
    }
}

impl Drop for LeanInput {
    fn drop(&mut self) {
        self.task.abort();
    }
}

enum ServerPhase<T> {
    Idle,
    Starting,
    Running(T),
    Closed,
}

pub struct ServerLifecycle<T> {
    latest: u32,
    phase: ServerPhase<T>,
}

impl<T> Default for ServerLifecycle<T> {
    fn default() -> Self {
        Self {
            latest: 0,
            phase: ServerPhase::Idle,
        }
    }
}

impl<T> ServerLifecycle<T> {
    pub fn reserve(&mut self, session: u32) -> bool {
        if session <= self.latest || !matches!(self.phase, ServerPhase::Idle) {
            return false;
        }
        self.latest = session;
        self.phase = ServerPhase::Starting;
        true
    }

    pub fn launch<E>(
        &mut self,
        session: u32,
        start: impl FnOnce() -> Result<T, E>,
    ) -> Result<bool, E> {
        if session != self.latest || !matches!(self.phase, ServerPhase::Starting) {
            return Ok(false);
        }
        self.phase = ServerPhase::Idle;
        self.phase = ServerPhase::Running(start()?);
        Ok(true)
    }

    pub fn running(&self, session: u32) -> Option<&T> {
        match &self.phase {
            ServerPhase::Running(server) if self.latest == session => Some(server),
            _ => None,
        }
    }

    pub fn stop(&mut self, session: u32) {
        match self.phase {
            ServerPhase::Idle => self.latest = self.latest.max(session),
            ServerPhase::Starting | ServerPhase::Running(_) if session == self.latest => {
                self.phase = ServerPhase::Idle;
            }
            _ => {}
        }
    }

    pub fn inspect_active<R>(
        &self,
        on_starting: impl FnOnce() -> R,
        on_running: impl FnOnce(&T) -> R,
        on_idle: impl FnOnce() -> R,
    ) -> R {
        match &self.phase {
            ServerPhase::Starting => on_starting(),
            ServerPhase::Running(server) => on_running(server),
            ServerPhase::Idle | ServerPhase::Closed => on_idle(),
        }
    }

    pub fn close(&mut self) {
        self.phase = ServerPhase::Closed;
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Toolchain {
    Installed(String, PathBuf),
    Missing(String),
    Unverified,
}

pub fn effective_toolchain(state: &Value) -> Toolchain {
    let toolchains = &state["toolchains"];
    let Some(name) = toolchains["resolved_active"]["live"]["Ok"].as_str() else {
        return Toolchain::Unverified;
    };
    let Some(installed) = toolchains["installed"].as_array() else {
        return Toolchain::Unverified;
    };
    match installed
        .iter()
        .find(|entry| entry["resolved_name"] == name)
    {
        Some(entry) => match entry["path"].as_str() {
            Some(path) if Path::new(path).is_absolute() => {
                Toolchain::Installed(name.into(), path.into())
            }
            _ => Toolchain::Unverified,
        },
        None => Toolchain::Missing(name.into()),
    }
}

pub fn elan_selection_matches(state: &Value, pin: Option<&Path>) -> bool {
    let active = &state["toolchains"]["active_override"];
    let reason = &active["reason"];
    reason.as_str() == Some("Environment")
        || reason["OverrideDB"]
            .as_str()
            .is_some_and(|path| Path::new(path).is_absolute())
        || reason["ToolchainFile"]
            .as_str()
            .is_some_and(|path| Some(Path::new(path)) == pin)
        || (pin.is_none() && active.is_null())
}

const MAX_SERVER_LIST_ITEMS: usize = 32;
const MAX_SERVER_ITEM_UTF8_BYTES: usize = 512;
const BLOCKED_SERVER_LONG_FLAGS: &[&str] = &[
    "--server",
    "--worker",
    "--stdin",
    "--run",
    "--help",
    "--version",
    "--short-version",
    "--githash",
    "--features",
    "--print-prefix",
    "--print-libdir",
    "--deps",
    "--src-deps",
    "--json",
    "--setup",
    "--incr-save",
    "--incr-load",
    "--incr-header-save",
    "--plugin",
    "--load-dynlib",
];

fn valid_server_text_entry(value: &str) -> bool {
    !value.is_empty()
        && value == value.trim()
        && value.len() <= MAX_SERVER_ITEM_UTF8_BYTES
        && !value.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n'))
}

fn blocked_server_arg(value: &str) -> bool {
    if value == "--" {
        return true;
    }
    if value.starts_with("--") {
        let flag = value.split_once('=').map_or(value, |(flag, _)| flag);
        return flag.len() > 2
            && BLOCKED_SERVER_LONG_FLAGS
                .iter()
                .any(|blocked| blocked.starts_with(flag));
    }
    if let Some(short) = value.strip_prefix('-') {
        let rest = short.trim_start_matches('q');
        return matches!(rest.as_bytes().first(), Some(b'h' | b'v' | b'V' | b'g'));
    }
    false
}

fn valid_env_path_entry(value: &str) -> bool {
    if !valid_server_text_entry(value) || value.contains(':') {
        return false;
    }
    if value.starts_with('~') {
        return false;
    }
    if value.split(['/', '\\']).any(|segment| segment == "..") {
        return false;
    }
    !Path::new(value)
        .components()
        .any(|component| matches!(component, Component::ParentDir))
}

pub fn validate_server_options(
    server_args: &[String],
    env_path_extensions: &[String],
) -> io::Result<()> {
    if server_args.len() > MAX_SERVER_LIST_ITEMS
        || server_args
            .iter()
            .any(|arg| !valid_server_text_entry(arg) || blocked_server_arg(arg))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid Lean server arguments.",
        ));
    }
    if env_path_extensions.len() > MAX_SERVER_LIST_ITEMS
        || env_path_extensions
            .iter()
            .any(|entry| !valid_env_path_entry(entry))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid additional PATH directories.",
        ));
    }
    Ok(())
}

pub fn extended_path(
    base_path: Option<&OsStr>,
    project_root: Option<&Path>,
    extensions: &[String],
) -> Option<OsString> {
    if extensions.is_empty() {
        return None;
    }
    let mut resolved = Vec::new();
    for entry in extensions {
        let path = Path::new(entry);
        let candidate = if path.is_absolute() {
            path.to_path_buf()
        } else if let Some(root) = project_root {
            root.join(path)
        } else {
            continue;
        };
        if !resolved.contains(&candidate) {
            resolved.push(candidate);
        }
    }
    if resolved.is_empty() {
        return None;
    }
    if let Some(base) = base_path {
        for segment in env::split_paths(base) {
            if !segment.as_os_str().is_empty() && !resolved.contains(&segment) {
                resolved.push(segment);
            }
        }
    }
    env::join_paths(resolved).ok()
}

pub fn find_elan_in(
    elan_home: Option<&OsStr>,
    home: Option<&OsStr>,
    base_path: Option<&OsStr>,
    extensions: &[String],
) -> Option<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(elan_home) = elan_home {
        if !elan_home.is_empty() {
            dirs.push(PathBuf::from(elan_home).join("bin"));
        }
    }
    if let Some(home) = home {
        if !home.is_empty() {
            dirs.push(PathBuf::from(home).join(".elan/bin"));
        }
    }
    if let Some(base) = base_path {
        for segment in env::split_paths(base) {
            if !segment.as_os_str().is_empty() {
                dirs.push(segment);
            }
        }
    }
    for entry in extensions {
        let path = Path::new(entry);
        if path.is_absolute() {
            dirs.push(path.to_path_buf());
        }
    }
    dirs.into_iter()
        .map(|bin| bin.join("elan"))
        .find(|path| path.is_absolute() && path.is_file())
}

pub fn parse_lean_short_version(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains(['\n', '\r']) {
        return None;
    }
    let normalized = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let (core, prerelease) = match normalized.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (normalized, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?;
    let minor = parts.next()?;
    let patch = parts.next();
    if parts.next().is_some() {
        return None;
    }
    if major.is_empty()
        || !major.bytes().all(|b| b.is_ascii_digit())
        || minor.is_empty()
        || !minor.bytes().all(|b| b.is_ascii_digit())
        || major.parse::<u32>().is_err()
        || minor.parse::<u32>().is_err()
    {
        return None;
    }
    if let Some(patch) = patch {
        if patch.is_empty()
            || !patch.bytes().all(|b| b.is_ascii_digit())
            || patch.parse::<u32>().is_err()
        {
            return None;
        }
    }
    if let Some(pre) = prerelease {
        if pre.is_empty() || !pre.chars().all(|c| c.is_ascii_graphic()) {
            return None;
        }
    }
    Some(normalized.to_string())
}

pub fn probe_lean_short_version(sysroot: &Path) -> Option<String> {
    let lean = sysroot.join("bin/lean");
    if !lean.is_file() {
        return None;
    }
    let mut child = Command::new(lean)
        .arg("--short-version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("LEAN_SYSROOT", sysroot)
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.take(257).read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + Duration::from_secs(2);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    if !status?.success() {
        return None;
    }
    let output = reader.join().ok()?;
    if output.len() > 256 {
        return None;
    }
    let text = String::from_utf8(output).ok()?;
    parse_lean_short_version(&text)
}

pub fn lake_command(
    sysroot: &Path,
    project_root: &Path,
    server_args: &[String],
    env_path_extensions: &[String],
) -> io::Result<Command> {
    validate_server_options(server_args, env_path_extensions)?;
    let lake = sysroot.join("bin/lake");
    if !lake.is_file() || !sysroot.join("bin/lean").is_file() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "the toolchain is missing Lake or Lean",
        ));
    }
    let mut command = pinned_server_command(lake, sysroot, project_root, env_path_extensions);
    command
        .args(["serve", "--"])
        .arg(project_root)
        .args(server_args);
    Ok(command)
}

pub fn lean_file_command(
    sysroot: &Path,
    parent: &Path,
    server_args: &[String],
    env_path_extensions: &[String],
) -> io::Result<(Command, tempfile::TempDir)> {
    validate_server_options(server_args, env_path_extensions)?;
    let lean = sysroot.join("bin/lean");
    if !lean.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "the toolchain is missing Lean",
        ));
    }
    let helper_directory = tempfile::Builder::new()
        .prefix("iron-lean-server-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir()?;
    let helper = helper_directory.path().canonicalize()?.join("no-lake");
    // Lean writes a full JSON line before inspecting the no-Lakefile exit status.
    fs::write(&helper, "#!/bin/sh\nIFS= read -r header\nexit 2\n")?;
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o700))?;
    let mut command = pinned_server_command(lean, sysroot, parent, env_path_extensions);
    command
        .arg("--server")
        .args(server_args)
        .env("LAKE", helper);
    Ok((command, helper_directory))
}

fn pinned_server_command(
    binary: PathBuf,
    sysroot: &Path,
    root: &Path,
    env_path_extensions: &[String],
) -> Command {
    let mut command = Command::new(binary);
    command.current_dir(root).env("LEAN_SYSROOT", sysroot);
    if let Some(path) = extended_path(
        env::var_os("PATH").as_deref(),
        Some(root),
        env_path_extensions,
    ) {
        command.env("PATH", path);
    }
    command
}

pub fn lake_reported_fallback(line: &str) -> bool {
    line.contains("falling back to plain `lean --server`")
}

pub fn ipc_message(message: Message) -> serde_json::Result<Value> {
    let null_result = matches!(&message, Message::Response(response) if response.result.is_none() && response.error.is_none());
    let mut value = serde_json::to_value(message)?;
    value["jsonrpc"] = json!("2.0");
    if null_result {
        value["result"] = Value::Null;
    }
    Ok(value)
}
