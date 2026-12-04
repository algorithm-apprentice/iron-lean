use crate::{
    download_job::{sanitize_output_line, sanitize_progress_line, ChildGroup, DownloadLease},
    extended_path,
    lake_manifest::validate_package_name,
    validate_server_options,
    workspace::Workspace,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    env, io,
    io::Read,
    mem::MaybeUninit,
    os::{
        fd::AsRawFd,
        unix::{fs::PermissionsExt, process::CommandExt},
    },
    path::Path,
    process::{Child, ChildStderr, ChildStdout, Command, Stdio},
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::Url;

const MAX_CACHE_FILE_URIS: usize = 256;
const MAX_LINE_BYTES: usize = 4096;
const MAX_TAIL_LINES: usize = 32;
const MAX_TAIL_BYTES: usize = 8192;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const PIPE_DRAIN_DEADLINE: Duration = Duration::from_secs(2);

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LakeOperation {
    ResolveDeps,
    ProbeCache,
    FetchProjectCache,
    FetchFileCaches { uris: Vec<String> },
    Build,
    Clean,
    UpdateAll,
    UpdateDependency { package: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LakeJobResult {
    Completed,
    CacheAvailable,
    CacheUnavailable,
    Cancelled,
}

fn invalid(message: &str) -> io::Error {
    io::Error::other(message)
}

fn executable(path: &Path) -> bool {
    path.metadata()
        .is_ok_and(|info| info.is_file() && info.permissions().mode() & 0o111 != 0)
}

pub fn parse_lean_version_major_minor(version: Option<&str>) -> Option<(u32, u32)> {
    let raw = version?;
    let trimmed = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let core = trimmed.split_once('-').map_or(trimmed, |(core, _)| core);
    let mut parts = core.split('.');
    let (major, minor) = (parts.next()?, parts.next()?);
    let (major, minor) = (major.parse::<u32>().ok()?, minor.parse::<u32>().ok()?);
    Some((major, minor))
}

pub fn supports_keep_toolchain(version: Option<&str>) -> bool {
    parse_lean_version_major_minor(version)
        .is_some_and(|(major, minor)| major > 4 || (major == 4 && minor >= 14))
}

pub fn verify_update_package(workspace: &Workspace, package: &str) -> io::Result<()> {
    validate_package_name(package)?;
    let manifest = workspace.read_lake_manifest()?;
    if !manifest
        .direct_git_dependencies
        .iter()
        .any(|dep| dep.name == package)
    {
        return Err(invalid(&format!(
            "Dependency '{package}' is not a direct Git dependency in lake-manifest.json."
        )));
    }
    Ok(())
}

pub fn is_unknown_cache_executable(lines: &[String]) -> bool {
    lines.iter().any(|line| {
        let lower = line.to_ascii_lowercase();
        let Some(pos) = lower.find("unknown executable") else {
            return false;
        };
        let rest = lower[pos + "unknown executable".len()..].trim_start();
        let after_quote = rest
            .strip_prefix('`')
            .or_else(|| rest.strip_prefix('\''))
            .unwrap_or(rest);
        let Some(after_cache) = after_quote.strip_prefix("cache") else {
            return false;
        };
        after_cache
            .chars()
            .next()
            .is_none_or(|ch| !ch.is_ascii_alphanumeric() && ch != '_' && ch != '-')
    })
}

pub fn resolve_cache_file_paths(workspace: &Workspace, uris: &[String]) -> io::Result<Vec<String>> {
    if !workspace.is_lake_project() {
        return Err(invalid("This operation requires a Lake project."));
    }
    if uris.is_empty() {
        return Err(invalid("Select at least one open Lean file."));
    }
    if uris.len() > MAX_CACHE_FILE_URIS {
        return Err(invalid("Too many files selected for Mathlib cache fetch."));
    }
    let mut seen = HashSet::new();
    let mut resolved = Vec::with_capacity(uris.len());
    for uri in uris {
        workspace.verify_file_scope(uri)?;
        let url = Url::parse(uri).map_err(|_| invalid("Invalid document URI."))?;
        let path = url
            .to_file_path()
            .map_err(|()| invalid("Invalid document file path."))?;
        let relative = path
            .strip_prefix(workspace.root())
            .ok()
            .and_then(Path::to_str)
            .filter(|rel| rel.ends_with(".lean"))
            .ok_or_else(|| invalid("Expected an editable project Lean source file."))?;
        if relative.starts_with('-') {
            return Err(invalid(
                "Files whose path starts with '-' cannot be passed to Mathlib's cache tool.",
            ));
        }
        if seen.insert(relative.to_owned()) {
            resolved.push(relative.to_owned());
        }
    }
    Ok(resolved)
}

fn wait_for_exit_unreaped(group: &ChildGroup) -> io::Result<()> {
    if !group.is_alive() {
        return Ok(());
    }
    let pid = group.pid();
    let mut info = MaybeUninit::<libc::siginfo_t>::zeroed();
    loop {
        let rc = unsafe {
            libc::waitid(
                libc::P_PID,
                pid as libc::id_t,
                info.as_mut_ptr(),
                libc::WEXITED | libc::WNOWAIT,
            )
        };
        if rc == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::Interrupted {
            continue;
        }
        return Err(error);
    }
}

async fn wait_for_cancel(receiver: &mut tokio::sync::watch::Receiver<bool>) {
    if *receiver.borrow() {
        return;
    }
    while receiver.changed().await.is_ok() {
        if *receiver.borrow() {
            return;
        }
    }
}

pub struct AttachedLakeChild<'a> {
    lease: &'a DownloadLease,
    group: Arc<ChildGroup>,
    stdout: Option<ChildStdout>,
    stderr: Option<ChildStderr>,
    finished: bool,
}

impl Drop for AttachedLakeChild<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.lease.detach_child();
            let _ = self.group.kill_and_reap();
        }
    }
}

fn read_pipe_stream<R: Read>(
    mut reader: R,
    emit_output: bool,
    mut on_progress: impl FnMut(String),
    mut on_output: impl FnMut(String),
) -> Vec<String> {
    let mut chunk = [0u8; 4096];
    let mut line_buf = Vec::new();
    let mut discarding = false;
    let mut tail: VecDeque<String> = VecDeque::new();
    let mut tail_bytes = 0usize;
    let mut last_phase = String::new();
    let mut last_emit: Option<Instant> = None;
    let mut pending_emit: Option<String> = None;

    let mut flush_line = |buf: &mut Vec<u8>, discarding: &mut bool| {
        if buf.is_empty() {
            *discarding = false;
            return;
        }
        let raw = String::from_utf8_lossy(buf);
        let clean_output = sanitize_output_line(&raw);
        let clean_progress = sanitize_progress_line(&raw);
        buf.clear();
        *discarding = false;
        if clean_output.is_empty() {
            return;
        }
        if emit_output {
            on_output(clean_output.clone());
        }
        if !clean_progress.is_empty() {
            let phase = clean_progress
                .split_once(':')
                .map_or(clean_progress.as_str(), |(prefix, _)| prefix);
            let now = Instant::now();
            if phase != last_phase
                || last_emit.is_none_or(|prev| now.duration_since(prev) >= PROGRESS_INTERVAL)
            {
                last_phase = phase.to_owned();
                last_emit = Some(now);
                pending_emit = None;
                on_progress(clean_progress);
            } else {
                pending_emit = Some(clean_progress);
            }
        }
        let line_len = clean_output.len();
        tail.push_back(clean_output);
        tail_bytes += line_len;
        while tail.len() > MAX_TAIL_LINES || tail_bytes > MAX_TAIL_BYTES {
            if let Some(removed) = tail.pop_front() {
                tail_bytes = tail_bytes.saturating_sub(removed.len());
            } else {
                break;
            }
        }
    };

    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                for &byte in &chunk[..count] {
                    if byte == b'\r' || byte == b'\n' {
                        flush_line(&mut line_buf, &mut discarding);
                    } else if !discarding {
                        if line_buf.len() < MAX_LINE_BYTES {
                            line_buf.push(byte);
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
    flush_line(&mut line_buf, &mut discarding);
    if let Some(last) = pending_emit.take() {
        on_progress(last);
    }
    tail.into_iter().collect()
}

pub fn spawn_lake_command(
    workspace: &Workspace,
    sysroot: &Path,
    lean_version: Option<&str>,
    operation: &LakeOperation,
    env_path_extensions: &[String],
) -> Result<Child, String> {
    if !workspace.is_lake_project() {
        return Err("This operation requires a Lake project.".into());
    }
    validate_server_options(&[], env_path_extensions).map_err(|error| error.to_string())?;
    workspace.verify_root().map_err(|error| error.to_string())?;
    workspace.launch_pin().map_err(|error| error.to_string())?;

    let files = match operation {
        LakeOperation::FetchFileCaches { uris } => {
            resolve_cache_file_paths(workspace, uris).map_err(|error| error.to_string())?
        }
        LakeOperation::UpdateDependency { package } => {
            verify_update_package(workspace, package).map_err(|error| error.to_string())?;
            Vec::new()
        }
        _ => Vec::new(),
    };

    let use_keep_toolchain = match operation {
        LakeOperation::UpdateAll => true,
        LakeOperation::UpdateDependency { .. } => {
            let (major, minor) = parse_lean_version_major_minor(lean_version).ok_or_else(|| {
                "Cannot verify the Lean toolchain version to safely run lake update.".to_string()
            })?;
            major > 4 || (major == 4 && minor >= 14)
        }
        _ => supports_keep_toolchain(lean_version),
    };

    let lake = sysroot.join("bin/lake");
    let lean = sysroot.join("bin/lean");
    if !executable(&lake) || !executable(&lean) {
        return Err(
            "The resolved Lean toolchain is missing an executable Lake or Lean binary.".into(),
        );
    }

    let anchor = workspace
        .anchor_clone()
        .map_err(|error| format!("Cannot anchor the project directory: {error}"))?;
    let mut command = Command::new(&lake);
    if use_keep_toolchain {
        command.arg("--keep-toolchain");
    }
    match operation {
        LakeOperation::ResolveDeps => {
            command.arg("resolve-deps");
        }
        LakeOperation::ProbeCache => {
            command.args(["exe", "cache"]);
        }
        LakeOperation::FetchProjectCache => {
            command.args(["exe", "cache", "get"]);
        }
        LakeOperation::FetchFileCaches { .. } => {
            command.args(["exe", "cache", "get"]).args(&files);
        }
        LakeOperation::Build => {
            command.arg("build");
        }
        LakeOperation::Clean => {
            command.arg("clean");
        }
        LakeOperation::UpdateAll => {
            command.arg("update").env("MATHLIB_NO_CACHE_ON_UPDATE", "1");
        }
        LakeOperation::UpdateDependency { package } => {
            // Do not pass `--`: Lake's CLI parser routes arguments after `--` into `subArgs`
            // and leaves `getArgs` empty, which would silently upgrade every dependency.
            command
                .args(["update", package])
                .env("MATHLIB_NO_CACHE_ON_UPDATE", "1");
        }
    }

    command
        .env("LEAN_SYSROOT", sysroot)
        .env("GIT_TERMINAL_PROMPT", "0")
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Some(path) = extended_path(
        env::var_os("PATH").as_deref(),
        Some(workspace.root()),
        env_path_extensions,
    ) {
        command.env("PATH", path);
    }

    let fd = anchor.as_raw_fd();
    // Anchor stays open until after spawn(); pre_exec switches cwd via the held descriptor.
    unsafe {
        command.pre_exec(move || {
            if libc::fchdir(fd) == 0 {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        });
    }

    let child = command
        .spawn()
        .map_err(|error| format!("Cannot start Lake: {error}"))?;
    drop(anchor);
    Ok(child)
}

pub fn attach_lake_child<'a>(
    workspace: &Workspace,
    sysroot: &Path,
    lean_version: Option<&str>,
    operation: &LakeOperation,
    env_path_extensions: &[String],
    lease: &'a DownloadLease,
) -> Result<Option<AttachedLakeChild<'a>>, String> {
    if lease.is_cancelled() {
        return Ok(None);
    }
    let mut child = spawn_lake_command(
        workspace,
        sysroot,
        lean_version,
        operation,
        env_path_extensions,
    )?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let group = Arc::new(ChildGroup::new(child));
    if !lease.attach(Arc::clone(&group)) {
        let _ = group.kill_and_reap();
        return Ok(None);
    }
    Ok(Some(AttachedLakeChild {
        lease,
        group,
        stdout: Some(stdout),
        stderr: Some(stderr),
        finished: false,
    }))
}

#[allow(clippy::too_many_arguments)]
pub async fn wait_attached_lake_child(
    mut attached: AttachedLakeChild<'_>,
    operation: &LakeOperation,
    deadline: Duration,
    on_progress: impl Fn(String) + Send + Sync + 'static,
    on_output: impl Fn(String) + Send + Sync + 'static,
) -> Result<LakeJobResult, String> {
    let stdout = attached.stdout.take().expect("piped stdout");
    let stderr = attached.stderr.take().expect("piped stderr");
    let group = Arc::clone(&attached.group);

    let emit_output = !matches!(operation, LakeOperation::ProbeCache);
    let progress_cb = Arc::new(on_progress);
    let output_cb = Arc::new(on_output);

    let wait_group = Arc::clone(&group);
    let mut waited = tokio::task::spawn_blocking(move || wait_for_exit_unreaped(&wait_group));

    let p_out = Arc::clone(&progress_cb);
    let o_out = Arc::clone(&output_cb);
    let stdout_task = tokio::task::spawn_blocking(move || {
        read_pipe_stream(
            stdout,
            emit_output,
            move |line| {
                if emit_output {
                    p_out(line);
                }
            },
            move |line| o_out(line),
        )
    });

    let p_err = Arc::clone(&progress_cb);
    let o_err = Arc::clone(&output_cb);
    let stderr_task = tokio::task::spawn_blocking(move || {
        read_pipe_stream(
            stderr,
            emit_output,
            move |line| {
                if emit_output {
                    p_err(line);
                }
            },
            move |line| o_err(line),
        )
    });

    enum WaitOutcome {
        Exited(io::Result<std::process::ExitStatus>),
        Cancelled,
        TimedOut,
        WaitError(String),
    }

    let mut cancel_rx = attached.lease.cancel_receiver();
    let outcome = tokio::select! {
        wait_res = &mut waited => {
            match wait_res {
                Ok(Ok(())) => WaitOutcome::Exited(group.wait_and_sweep()),
                Ok(Err(error)) => {
                    let _ = group.kill_and_reap();
                    if attached.lease.is_cancelled() {
                        WaitOutcome::Cancelled
                    } else {
                        WaitOutcome::WaitError(error.to_string())
                    }
                }
                Err(error) => {
                    let _ = group.kill_and_reap();
                    WaitOutcome::WaitError(error.to_string())
                }
            }
        }
        _ = wait_for_cancel(&mut cancel_rx) => {
            group.kill_group_only();
            let _ = waited.await;
            let _ = group.wait_and_sweep();
            WaitOutcome::Cancelled
        }
        _ = tokio::time::sleep(deadline) => {
            group.kill_group_only();
            let _ = waited.await;
            let _ = group.wait_and_sweep();
            WaitOutcome::TimedOut
        }
    };

    attached.finished = true;
    attached.lease.detach_child();

    let (stdout_tail, stderr_tail) = tokio::time::timeout(PIPE_DRAIN_DEADLINE, async {
        let (out, err) = tokio::join!(stdout_task, stderr_task);
        (out.ok().unwrap_or_default(), err.ok().unwrap_or_default())
    })
    .await
    .unwrap_or_default();

    let mut combined_tail = Vec::with_capacity(stdout_tail.len() + stderr_tail.len());
    combined_tail.extend(stdout_tail);
    combined_tail.extend(stderr_tail);

    match outcome {
        WaitOutcome::Cancelled => Ok(LakeJobResult::Cancelled),
        WaitOutcome::TimedOut => {
            if !emit_output {
                for line in &combined_tail {
                    output_cb(line.clone());
                }
            }
            Err("The Lake command timed out.".into())
        }
        WaitOutcome::WaitError(_) | WaitOutcome::Exited(_) if attached.lease.is_cancelled() => {
            Ok(LakeJobResult::Cancelled)
        }
        WaitOutcome::WaitError(error) => Err(error),
        WaitOutcome::Exited(Ok(status)) if status.success() => {
            if matches!(operation, LakeOperation::ProbeCache) {
                Ok(LakeJobResult::CacheAvailable)
            } else {
                Ok(LakeJobResult::Completed)
            }
        }
        WaitOutcome::Exited(Ok(status)) => {
            if matches!(operation, LakeOperation::ProbeCache)
                && is_unknown_cache_executable(&combined_tail)
            {
                return Ok(LakeJobResult::CacheUnavailable);
            }
            if !emit_output {
                for line in &combined_tail {
                    output_cb(line.clone());
                }
            }
            let summary = combined_tail
                .iter()
                .rev()
                .take(4)
                .cloned()
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join(" | ");
            if summary.is_empty() {
                Err(format!("Lake exited with {status}."))
            } else {
                Err(format!("Lake exited with {status}: {summary}"))
            }
        }
        WaitOutcome::Exited(Err(error)) => Err(error.to_string()),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn run_lake_step(
    workspace: &Workspace,
    sysroot: &Path,
    lean_version: Option<&str>,
    operation: &LakeOperation,
    env_path_extensions: &[String],
    lease: &DownloadLease,
    deadline: Duration,
    on_progress: impl Fn(String) + Send + Sync + 'static,
    on_output: impl Fn(String) + Send + Sync + 'static,
) -> Result<LakeJobResult, String> {
    let Some(attached) = attach_lake_child(
        workspace,
        sysroot,
        lean_version,
        operation,
        env_path_extensions,
        lease,
    )?
    else {
        return Ok(LakeJobResult::Cancelled);
    };
    wait_attached_lake_child(attached, operation, deadline, on_progress, on_output).await
}
