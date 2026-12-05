use crate::{
    download_job::{
        collect_git_proxy_env, sanitize_output_line, ChildGroup, DownloadLease, DownloadSlot,
        ReserveError,
    },
    elan_manager::{
        map_reserve_error, parse_elan_version_any, probe_elan_stdout, run_elan_streaming,
        waitid_exited, ActiveSessionState, AttachedElanChild, ElanEnvironment, ElanJobEvent,
        ElanRunContext, SharedEventSink, StepRunResult,
    },
    extended_path, find_elan_in,
    setup_diagnostics::{is_executable_file, is_forbidden_system_root},
    validate_server_options,
    workspace::open_picked_directory,
};
use serde::Serialize;
use std::{
    env,
    ffi::{CString, OsStr},
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::{
        fs::{OpenOptionsExt, PermissionsExt},
        io::{AsRawFd, FromRawFd},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(4);
const CLT_INSTALL_TIMEOUT: Duration = Duration::from_secs(15);
const TAR_INSPECT_TIMEOUT: Duration = Duration::from_secs(15);
const TAR_EXTRACT_TIMEOUT: Duration = Duration::from_secs(30);
const CURL_TIMEOUT: Duration = Duration::from_secs(300);
const ELAN_INIT_TIMEOUT: Duration = Duration::from_secs(120);
const ELAN_UPDATE_TIMEOUT: Duration = Duration::from_secs(300);
const ELAN_UNINSTALL_TIMEOUT: Duration = Duration::from_secs(120);
const PROBE_LIMIT_BYTES: usize = 64 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CltInstallOutcome {
    #[serde(rename_all = "camelCase")]
    AlreadyInstalled {
        developer_dir: String,
    },
    PromptLaunched {
        message: String,
    },
    Cancelled,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ElanInstallOutcome {
    AlreadyInstalled {
        version: String,
    },
    #[serde(rename_all = "camelCase")]
    Completed {
        version: String,
        elan_home: String,
    },
    Cancelled,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ElanUpdateOutcome {
    #[serde(rename_all = "camelCase")]
    Completed {
        before_version: String,
        after_version: String,
    },
    Cancelled,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ElanUninstallOutcome {
    #[serde(rename_all = "camelCase")]
    Completed {
        elan_home: String,
    },
    Cancelled {
        message: String,
    },
}

#[derive(Clone, Debug)]
pub enum ElanInstallSource {
    OfficialRelease,
    CurlBinary(PathBuf),
    LocalArchive(PathBuf),
}

pub fn resolve_elan_home(
    elan_home: Option<&OsStr>,
    home: Option<&OsStr>,
) -> Result<PathBuf, String> {
    if let Some(raw) = elan_home.filter(|v| !v.is_empty()) {
        let path = PathBuf::from(raw);
        if !path.is_absolute() {
            return Err("ELAN_HOME must be an absolute path.".into());
        }
        return Ok(path);
    }
    let home_dir = home
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| "HOME must be set to an absolute path to manage Elan.".to_owned())?;
    Ok(home_dir.join(".elan"))
}

pub fn verify_self_managed_elan(elan_bin: &Path, elan_home: &Path) -> Result<(), String> {
    let expected_bin = elan_home
        .join("bin")
        .canonicalize()
        .map_err(|_| {
            format!(
                "Elan at {} is managed outside {} (for example, by Homebrew). Update or uninstall it with your package manager.",
                elan_bin.display(),
                elan_home.display()
            )
        })?;
    let canonical_bin = elan_bin.canonicalize().map_err(|error| error.to_string())?;
    let actual_parent = canonical_bin
        .parent()
        .ok_or_else(|| "Could not determine Elan binary directory.".to_owned())?;
    if actual_parent != expected_bin {
        return Err(format!(
            "Elan at {} is managed outside {} (for example, by Homebrew). Update or uninstall it with your package manager.",
            elan_bin.display(),
            elan_home.display()
        ));
    }
    Ok(())
}

pub fn resolve_xcode_select_from_override(override_var: Option<&OsStr>) -> Result<PathBuf, String> {
    let Some(raw) = override_var.filter(|v| !v.is_empty()) else {
        return Ok(PathBuf::from("/usr/bin/xcode-select"));
    };
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Err("IRON_LEAN_TEST_XCODE_SELECT must be an absolute path.".into());
    }
    let leaf = path
        .file_name()
        .and_then(OsStr::to_str)
        .filter(|name| {
            !name.is_empty() && !name.contains('/') && !name.chars().any(char::is_control)
        })
        .ok_or_else(|| "Invalid IRON_LEAN_TEST_XCODE_SELECT filename.".to_owned())?;
    let parent = path
        .parent()
        .ok_or_else(|| "Invalid IRON_LEAN_TEST_XCODE_SELECT parent directory.".to_owned())?;
    let canonical_temp = env::temp_dir()
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let (canonical_parent, parent_fd) =
        open_picked_directory(parent, || Ok(())).map_err(|error| error.to_string())?;
    if !canonical_parent.starts_with(&canonical_temp) {
        return Err("IRON_LEAN_TEST_XCODE_SELECT must reside inside temp_dir.".into());
    }
    let leaf_cstr = CString::new(leaf).map_err(|error| error.to_string())?;
    let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe {
        libc::fstatat(
            parent_fd.as_raw_fd(),
            leaf_cstr.as_ptr(),
            info.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } != 0
    {
        return Err(format!(
            "IRON_LEAN_TEST_XCODE_SELECT cannot be inspected: {}",
            io::Error::last_os_error()
        ));
    }
    let info = unsafe { info.assume_init() };
    if (info.st_mode & libc::S_IFMT) != libc::S_IFREG {
        return Err("IRON_LEAN_TEST_XCODE_SELECT must be a regular executable file.".into());
    }
    let resolved = canonical_parent.join(leaf);
    if !is_executable_file(&resolved) {
        return Err("IRON_LEAN_TEST_XCODE_SELECT is not executable.".into());
    }
    Ok(resolved)
}

pub fn resolve_xcode_select_binary() -> Result<PathBuf, String> {
    if cfg!(feature = "e2e") {
        resolve_xcode_select_from_override(env::var_os("IRON_LEAN_TEST_XCODE_SELECT").as_deref())
    } else {
        Ok(PathBuf::from("/usr/bin/xcode-select"))
    }
}

pub fn validate_archive_override_path(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("IRON_LEAN_TEST_ELAN_ARCHIVE must be an absolute path.".into());
    }
    let leaf = path
        .file_name()
        .and_then(OsStr::to_str)
        .filter(|name| {
            name.ends_with(".tar.gz") && !name.contains('/') && !name.chars().any(char::is_control)
        })
        .ok_or_else(|| "IRON_LEAN_TEST_ELAN_ARCHIVE must end with .tar.gz.".to_owned())?;
    let parent = path
        .parent()
        .ok_or_else(|| "Invalid IRON_LEAN_TEST_ELAN_ARCHIVE parent directory.".to_owned())?;
    let canonical_temp = env::temp_dir()
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let (canonical_parent, parent_fd) =
        open_picked_directory(parent, || Ok(())).map_err(|error| error.to_string())?;
    if !canonical_parent.starts_with(&canonical_temp) {
        return Err("IRON_LEAN_TEST_ELAN_ARCHIVE must reside inside temp_dir.".into());
    }
    let leaf_cstr = CString::new(leaf).map_err(|error| error.to_string())?;
    let fd = unsafe {
        libc::openat(
            parent_fd.as_raw_fd(),
            leaf_cstr.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return Err(format!(
            "Cannot open IRON_LEAN_TEST_ELAN_ARCHIVE: {}",
            io::Error::last_os_error()
        ));
    }
    let file = unsafe { File::from_raw_fd(fd) };
    let meta = file.metadata().map_err(|error| error.to_string())?;
    if !meta.file_type().is_file() || meta.len() > MAX_ARCHIVE_BYTES {
        return Err("IRON_LEAN_TEST_ELAN_ARCHIVE must be a regular file <= 64 MiB.".into());
    }
    Ok(canonical_parent.join(leaf))
}

pub fn current_elan_install_source() -> Result<ElanInstallSource, String> {
    if cfg!(feature = "e2e") {
        if let Some(raw) = env::var_os("IRON_LEAN_TEST_ELAN_ARCHIVE").filter(|v| !v.is_empty()) {
            let validated = validate_archive_override_path(Path::new(&raw))?;
            return Ok(ElanInstallSource::LocalArchive(validated));
        }
    }
    Ok(ElanInstallSource::OfficialRelease)
}

fn bound_error_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let lines: Vec<String> = text
        .lines()
        .map(sanitize_output_line)
        .map(|l| l.trim().to_owned())
        .filter(|l| !l.is_empty())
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
}

fn run_simple_probe(
    program: &Path,
    args: &[&str],
    envs: &[(&str, &str)],
    timeout: Duration,
    limit: usize,
    label: &str,
) -> Result<Vec<u8>, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    for (k, v) in envs {
        command.env(k, v);
    }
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
            .take(PROBE_LIMIT_BYTES as u64)
            .read_to_end(&mut buf);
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
    if stdout_bytes.len() > limit {
        return Err(format!("{label} output exceeded the {limit}-byte limit."));
    }
    if !status.success() {
        let detail = bound_error_text(&stderr_bytes);
        let fallback = bound_error_text(&stdout_bytes);
        let msg = if !detail.is_empty() {
            detail
        } else if !fallback.is_empty() {
            fallback
        } else {
            format!("exit status {status}")
        };
        return Err(format!("{label} failed: {msg}"));
    }
    Ok(stdout_bytes)
}

pub fn install_apple_clt_with(
    job: u32,
    xcode_select: &Path,
    slot: &DownloadSlot,
) -> Result<CltInstallOutcome, String> {
    let lease = match slot.reserve_checked(job) {
        Ok(lease) => lease,
        Err(ReserveError::Cancelled) => return Ok(CltInstallOutcome::Cancelled),
        Err(other) => {
            map_reserve_error(other)?;
            unreachable!()
        }
    };

    // Idempotent non-prompting pre-check.
    if let Ok(out) = run_simple_probe(
        xcode_select,
        &["-p"],
        &[],
        PROBE_TIMEOUT,
        PROBE_LIMIT_BYTES,
        "Checking Apple Command Line Tools",
    ) {
        let dev_dir = PathBuf::from(String::from_utf8_lossy(&out).trim());
        let git_bin = dev_dir.join("usr/bin/git");
        if is_executable_file(&git_bin)
            && run_simple_probe(
                &git_bin,
                &["--version"],
                &[],
                PROBE_TIMEOUT,
                PROBE_LIMIT_BYTES,
                "Checking Git",
            )
            .is_ok()
        {
            return Ok(CltInstallOutcome::AlreadyInstalled {
                developer_dir: sanitize_output_line(&dev_dir.to_string_lossy())
                    .trim()
                    .to_owned(),
            });
        }
    }

    if lease.is_cancelled() {
        return Ok(CltInstallOutcome::Cancelled);
    }

    let mut command = Command::new(xcode_select);
    command
        .arg("--install")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not launch Apple Command Line Tools installer: {error}"))?;
    let pid = child.id() as libc::pid_t;
    let mut stdout = child.stdout.take().ok_or("Missing stdout pipe.")?;
    let mut stderr = child.stderr.take().ok_or("Missing stderr pipe.")?;
    let group = Arc::new(ChildGroup::new(child));
    let Some(attached) = AttachedElanChild::attach(&lease, Arc::clone(&group)) else {
        return Ok(CltInstallOutcome::Cancelled);
    };

    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout
            .by_ref()
            .take(PROBE_LIMIT_BYTES as u64)
            .read_to_end(&mut buf);
        let _ = io::copy(&mut stdout, &mut io::sink());
        buf
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr
            .by_ref()
            .take(PROBE_LIMIT_BYTES as u64)
            .read_to_end(&mut buf);
        let _ = io::copy(&mut stderr, &mut io::sink());
        buf
    });

    let deadline = Instant::now() + CLT_INSTALL_TIMEOUT;
    loop {
        if lease.is_cancelled() {
            drop(attached);
            let _ = out_handle.join();
            let _ = err_handle.join();
            return Ok(CltInstallOutcome::Cancelled);
        }
        match waitid_exited(pid) {
            Ok(true) => break,
            Ok(false) => {
                if Instant::now() >= deadline {
                    drop(attached);
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err("Launching Apple Command Line Tools installer timed out.".into());
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(error) => {
                drop(attached);
                let _ = out_handle.join();
                let _ = err_handle.join();
                if lease.is_cancelled() {
                    return Ok(CltInstallOutcome::Cancelled);
                }
                return Err(format!(
                    "Apple Command Line Tools installer failed: {error}"
                ));
            }
        }
    }

    let status = group.wait_and_sweep();
    drop(attached);
    let out_bytes = out_handle.join().unwrap_or_default();
    let err_bytes = err_handle.join().unwrap_or_default();
    if lease.is_cancelled() {
        return Ok(CltInstallOutcome::Cancelled);
    }
    let status = status.map_err(|error| error.to_string())?;
    if !status.success() {
        let err = bound_error_text(&err_bytes);
        let out = bound_error_text(&out_bytes);
        let detail = if !err.is_empty() {
            err
        } else if !out.is_empty() {
            out
        } else {
            format!("exit status {status}")
        };
        return Err(format!(
            "Could not launch Apple Command Line Tools installer: {detail}"
        ));
    }

    Ok(CltInstallOutcome::PromptLaunched {
        message: "macOS Command Line Tools installer opened. Finish the installation dialog, then click Refresh in Setup Guide or run Install Lean again.".into(),
    })
}

fn elan_release_url() -> Result<&'static str, String> {
    match env::consts::ARCH {
        "aarch64" => Ok(
            "https://github.com/leanprover/elan/releases/latest/download/elan-aarch64-apple-darwin.tar.gz",
        ),
        "x86_64" => Ok(
            "https://github.com/leanprover/elan/releases/latest/download/elan-x86_64-apple-darwin.tar.gz",
        ),
        other => Err(format!("Unsupported macOS architecture for Elan: {other}.")),
    }
}

#[allow(clippy::too_many_arguments)]
fn stream_child_stdout_to_file(
    mut command: Command,
    dest_path: &Path,
    file_mode: u32,
    max_bytes: u64,
    require_non_empty: bool,
    lease: &DownloadLease,
    timeout: Duration,
    label: &str,
    progress_prefix: Option<&str>,
    on_event: &SharedEventSink,
) -> Result<bool, String> {
    if lease.is_cancelled() {
        return Ok(false);
    }
    let mut dest = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(file_mode)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dest_path)
        .map_err(|error| format!("Cannot stage file for {label}: {error}"))?;

    command
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);

    let mut child = command
        .spawn()
        .map_err(|error| format!("{label} failed to start: {error}"))?;
    let pid = child.id() as libc::pid_t;
    let mut stdout = child.stdout.take().ok_or("Missing stdout pipe.")?;
    let mut stderr = child.stderr.take().ok_or("Missing stderr pipe.")?;
    let group = Arc::new(ChildGroup::new(child));
    let Some(attached) = AttachedElanChild::attach(lease, Arc::clone(&group)) else {
        return Ok(false);
    };

    let progress_cb = Arc::clone(on_event);
    let prefix_owned = progress_prefix.map(str::to_owned);
    let label_owned = label.to_owned();
    let reader_failed = Arc::new(AtomicBool::new(false));
    let reader_failed_bg = Arc::clone(&reader_failed);
    let group_bg = Arc::clone(&group);
    let out_handle = thread::spawn(move || -> Result<u64, String> {
        let mut total = 0u64;
        let mut chunk = [0u8; 16 * 1024];
        let mut last_emit: Option<Instant> = None;
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    total = total.saturating_add(n as u64);
                    if total > max_bytes {
                        reader_failed_bg.store(true, Ordering::Release);
                        group_bg.kill_group_only();
                        return Err(format!(
                            "{label_owned} exceeded the {max_bytes}-byte maximum size limit."
                        ));
                    }
                    if let Err(error) = dest.write_all(&chunk[..n]) {
                        reader_failed_bg.store(true, Ordering::Release);
                        group_bg.kill_group_only();
                        return Err(format!("Writing staged file failed: {error}"));
                    }
                    if let Some(ref prefix) = prefix_owned {
                        let now = Instant::now();
                        if last_emit
                            .is_none_or(|prev| now.duration_since(prev) >= PROGRESS_INTERVAL)
                        {
                            last_emit = Some(now);
                            let mib = total as f64 / (1024.0 * 1024.0);
                            if let Ok(mut cb) = progress_cb.lock() {
                                cb(ElanJobEvent::Progress {
                                    line: format!("{prefix} ({mib:.1} MiB)…"),
                                });
                            }
                        }
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => {
                    reader_failed_bg.store(true, Ordering::Release);
                    group_bg.kill_group_only();
                    return Err(format!("Reading stdout failed: {error}"));
                }
            }
        }
        dest.sync_all()
            .map_err(|error| format!("Syncing staged file failed: {error}"))?;
        Ok(total)
    });

    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr
            .by_ref()
            .take(PROBE_LIMIT_BYTES as u64)
            .read_to_end(&mut buf);
        let _ = io::copy(&mut stderr, &mut io::sink());
        buf
    });

    let deadline = Instant::now() + timeout;
    loop {
        if lease.is_cancelled() {
            drop(attached);
            let _ = out_handle.join();
            let _ = err_handle.join();
            return Ok(false);
        }
        if reader_failed.load(Ordering::Acquire) {
            break;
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
                if lease.is_cancelled() {
                    return Ok(false);
                }
                return Err(format!("{label} failed: {error}"));
            }
        }
    }

    let status = group.wait_and_sweep();
    drop(attached);
    let out_res = out_handle
        .join()
        .map_err(|_| format!("{label} reader thread panicked."))?;
    let err_bytes = err_handle.join().unwrap_or_default();

    if lease.is_cancelled() {
        return Ok(false);
    }

    // Surface size-limit error BEFORE non-zero SIGPIPE exit status!
    let written = out_res?;
    let status = status.map_err(|error| format!("{label} failed: {error}"))?;
    if !status.success() {
        let detail = bound_error_text(&err_bytes);
        return Err(if detail.is_empty() {
            format!("{label} failed with {status}.")
        } else {
            format!("{label} failed: {detail}")
        });
    }
    if require_non_empty && written == 0 {
        return Err(format!("{label} produced an empty file."));
    }
    Ok(true)
}

fn inspect_elan_archive_member(archive_path: &Path) -> Result<&'static str, String> {
    let tar_env = [("LC_ALL", "C"), ("TZ", "UTC")];
    let archive_str = archive_path
        .to_str()
        .ok_or("Invalid temporary archive path.")?;
    let names_raw = run_simple_probe(
        Path::new("/usr/bin/tar"),
        &["-tzf", archive_str],
        &tar_env,
        TAR_INSPECT_TIMEOUT,
        PROBE_LIMIT_BYTES,
        "Inspecting Elan archive entries",
    )?;
    let member = if names_raw == b"elan-init\n" {
        "elan-init"
    } else if names_raw == b"./elan-init\n" {
        "./elan-init"
    } else {
        return Err(
            "Elan archive failed verification: expected strictly a single `elan-init` binary."
                .into(),
        );
    };

    let verbose_raw = run_simple_probe(
        Path::new("/usr/bin/tar"),
        &["-tvzf", archive_str],
        &tar_env,
        TAR_INSPECT_TIMEOUT,
        PROBE_LIMIT_BYTES,
        "Verifying Elan archive metadata",
    )?;
    let verbose = std::str::from_utf8(&verbose_raw)
        .map_err(|_| "Elan archive metadata is not valid UTF-8.".to_owned())?;
    if !verbose.ends_with('\n') {
        return Err("Elan archive failed verification: unterminated metadata line.".into());
    }
    let lines: Vec<&str> = verbose.split_terminator('\n').collect();
    if lines.len() != 1 {
        return Err("Elan archive failed verification: unexpected entry count.".into());
    }
    let line = lines[0];
    let expected_suffix = format!(" {member}");
    if !line.starts_with('-') || !line.ends_with(&expected_suffix) {
        return Err(
            "Elan archive failed verification: entry must be a regular `elan-init` file.".into(),
        );
    }
    Ok(member)
}

pub fn install_elan_with<F>(
    job: u32,
    env_path_extensions: &[String],
    env: &ElanEnvironment,
    slot: &DownloadSlot,
    source: ElanInstallSource,
    on_event: F,
) -> Result<ElanInstallOutcome, String>
where
    F: FnMut(ElanJobEvent) + Send + 'static,
{
    validate_server_options(&[], env_path_extensions).map_err(|error| error.to_string())?;
    let lease = match slot.reserve_checked(job) {
        Ok(lease) => lease,
        Err(ReserveError::Cancelled) => return Ok(ElanInstallOutcome::Cancelled),
        Err(other) => {
            map_reserve_error(other)?;
            unreachable!()
        }
    };

    // Require absolute HOME so elan-init never falls back to getpwuid.
    let home = env
        .home
        .as_deref()
        .filter(|v| !v.is_empty() && Path::new(v).is_absolute())
        .ok_or_else(|| "HOME must be set to an absolute path before installing Elan.".to_owned())?;
    let elan_home = resolve_elan_home(env.elan_home.as_deref(), Some(home))?;
    let path_env = extended_path(env.path.as_deref(), None, env_path_extensions);

    // If Elan is already installed, report it cleanly without overwriting.
    if let Some(existing) = find_elan_in(
        Some(elan_home.as_os_str()),
        Some(home),
        env.path.as_deref(),
        env_path_extensions,
    ) {
        let ver_out = probe_elan_stdout(
            &existing,
            &["--version"],
            env,
            path_env.as_deref(),
            PROBE_TIMEOUT,
            PROBE_LIMIT_BYTES,
            "Checking existing Elan version",
        )?;
        let (_, version) = parse_elan_version_any(&ver_out)?;
        return Ok(ElanInstallOutcome::AlreadyInstalled { version });
    }

    let stage = tempfile::Builder::new()
        .prefix("iron-lean-elan-init-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir()
        .map_err(|error| format!("Cannot create temporary staging directory: {error}"))?;
    let archive_path = stage.path().join("elan-init.tar.gz");
    let shared_event: SharedEventSink = Arc::new(Mutex::new(Box::new(on_event)));

    match source {
        ElanInstallSource::LocalArchive(local) => {
            let src = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(&local)
                .map_err(|error| format!("Cannot open test Elan archive: {error}"))?;
            let meta = src.metadata().map_err(|error| error.to_string())?;
            if !meta.file_type().is_file() || meta.len() > MAX_ARCHIVE_BYTES {
                return Err("Elan archive exceeds maximum size or is not a regular file.".into());
            }
            let mut dst = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(&archive_path)
                .map_err(|error| error.to_string())?;
            let copied = io::copy(&mut Read::take(src, MAX_ARCHIVE_BYTES + 1), &mut dst)
                .map_err(|error| error.to_string())?;
            if copied > MAX_ARCHIVE_BYTES {
                return Err("Elan archive exceeds maximum size.".into());
            }
            dst.sync_all().map_err(|error| error.to_string())?;
        }
        ElanInstallSource::OfficialRelease | ElanInstallSource::CurlBinary(_) => {
            let curl_bin = match source {
                ElanInstallSource::CurlBinary(p) => p,
                _ => PathBuf::from("/usr/bin/curl"),
            };
            let url = elan_release_url()?;
            let proxy_env =
                collect_git_proxy_env(|key| env::var_os(key)).map_err(|error| error.to_string())?;
            let mut cmd = Command::new(curl_bin);
            cmd.env_clear()
                .env("HOME", "/var/empty")
                .env("LC_ALL", "C")
                .args([
                    "--disable",
                    "--no-netrc",
                    "--proto",
                    "=https",
                    "--tlsv1.2",
                    "--proto-redir",
                    "=https",
                    "--max-redirs",
                    "5",
                    "--connect-timeout",
                    "15",
                    "--speed-limit",
                    "1024",
                    "--speed-time",
                    "60",
                    "--max-time",
                    "300",
                    "--max-filesize",
                    "67108864",
                    "-fsSL",
                    "--",
                    url,
                ]);
            for (k, v) in proxy_env {
                cmd.env(k, v);
            }
            let completed = stream_child_stdout_to_file(
                cmd,
                &archive_path,
                0o600,
                MAX_ARCHIVE_BYTES,
                true,
                &lease,
                CURL_TIMEOUT,
                "Downloading Elan installer",
                Some("Downloading Elan installer"),
                &shared_event,
            )?;
            if !completed {
                return Ok(ElanInstallOutcome::Cancelled);
            }
        }
    }

    if lease.is_cancelled() {
        return Ok(ElanInstallOutcome::Cancelled);
    }

    // Verify archive strictly and extract `elan-init` via stdout streaming (zero tar disk writes).
    let member = inspect_elan_archive_member(&archive_path)?;
    let init_bin = stage.path().join("elan-init");
    let mut extract_cmd = Command::new("/usr/bin/tar");
    extract_cmd
        .env("LC_ALL", "C")
        .env("TZ", "UTC")
        .arg("-xOzf")
        .arg(&archive_path)
        .arg("--")
        .arg(member);
    let extracted = stream_child_stdout_to_file(
        extract_cmd,
        &init_bin,
        0o700,
        MAX_ARCHIVE_BYTES,
        true,
        &lease,
        TAR_EXTRACT_TIMEOUT,
        "Extracting Elan installer",
        None,
        &shared_event,
    )?;
    if !extracted {
        return Ok(ElanInstallOutcome::Cancelled);
    }

    // Run `elan-init -y --default-toolchain none` (genuinely cancellable, NO begin_publish).
    let install_env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: Some(home.to_os_string()),
        path: env.path.clone(),
    };
    let ctx = ElanRunContext {
        elan: &init_bin,
        env: &install_env,
        path_env: path_env.as_deref(),
        lease: &lease,
    };
    match run_elan_streaming(
        &ctx,
        &["-y", "--default-toolchain", "none"],
        ELAN_INIT_TIMEOUT,
        "Installing Elan",
        shared_event,
    )? {
        StepRunResult::Cancelled => return Ok(ElanInstallOutcome::Cancelled),
        StepRunResult::Success { .. } => {}
    }

    // Re-probe the newly installed `<elan_home>/bin/elan --version` specifically.
    let installed_elan = elan_home.join("bin/elan");
    let ver_out = probe_elan_stdout(
        &installed_elan,
        &["--version"],
        &install_env,
        path_env.as_deref(),
        PROBE_TIMEOUT,
        PROBE_LIMIT_BYTES,
        "Verifying installed Elan",
    )?;
    let (_, version) = parse_elan_version_any(&ver_out)?;
    Ok(ElanInstallOutcome::Completed {
        version,
        elan_home: elan_home.to_string_lossy().into_owned(),
    })
}

pub fn update_elan_with<F>(
    job: u32,
    env_path_extensions: &[String],
    env: &ElanEnvironment,
    slot: &DownloadSlot,
    active_session: impl Fn() -> ActiveSessionState,
    lake_busy: impl Fn() -> bool,
    on_event: F,
) -> Result<ElanUpdateOutcome, String>
where
    F: FnMut(ElanJobEvent) + Send + 'static,
{
    validate_server_options(&[], env_path_extensions).map_err(|error| error.to_string())?;
    let lease = match slot.reserve_checked(job) {
        Ok(lease) => lease,
        Err(ReserveError::Cancelled) => return Ok(ElanUpdateOutcome::Cancelled),
        Err(other) => {
            map_reserve_error(other)?;
            unreachable!()
        }
    };

    let elan_home = resolve_elan_home(env.elan_home.as_deref(), env.home.as_deref())?;
    let path_env = extended_path(env.path.as_deref(), None, env_path_extensions);
    let elan = find_elan_in(
        Some(elan_home.as_os_str()),
        env.home.as_deref(),
        env.path.as_deref(),
        env_path_extensions,
    )
    .ok_or_else(|| "Elan is not installed. Run Install Elan first.".to_owned())?;
    verify_self_managed_elan(&elan, &elan_home)?;

    let before_out = probe_elan_stdout(
        &elan,
        &["--version"],
        env,
        path_env.as_deref(),
        PROBE_TIMEOUT,
        PROBE_LIMIT_BYTES,
        "Checking Elan version",
    )?;
    let (_, before_version) = parse_elan_version_any(&before_out)?;

    // Recheck live session & Lake job immediately before spawning `elan self update`.
    match active_session() {
        ActiveSessionState::Idle => {}
        ActiveSessionState::Starting | ActiveSessionState::Running(_) => {
            return Err("Stop Lean before updating Elan.".into());
        }
    }
    if lake_busy() {
        return Err("Wait for the active Lake operation to finish before updating Elan.".into());
    }

    let run_env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: env.home.clone(),
        path: env.path.clone(),
    };
    let ctx = ElanRunContext {
        elan: &elan,
        env: &run_env,
        path_env: path_env.as_deref(),
        lease: &lease,
    };
    let shared_event: SharedEventSink = Arc::new(Mutex::new(Box::new(on_event)));
    match run_elan_streaming(
        &ctx,
        &["self", "update"],
        ELAN_UPDATE_TIMEOUT,
        "Updating Elan",
        shared_event,
    )? {
        StepRunResult::Cancelled => return Ok(ElanUpdateOutcome::Cancelled),
        StepRunResult::Success { .. } => {}
    }

    let after_out = probe_elan_stdout(
        &elan_home.join("bin/elan"),
        &["--version"],
        &run_env,
        path_env.as_deref(),
        PROBE_TIMEOUT,
        PROBE_LIMIT_BYTES,
        "Verifying updated Elan",
    )?;
    let (_, after_version) = parse_elan_version_any(&after_out)?;
    Ok(ElanUpdateOutcome::Completed {
        before_version,
        after_version,
    })
}

fn verify_safe_elan_uninstall_target(elan_home: &Path, home: &Path) -> Result<(), String> {
    if elan_home == Path::new("/") || elan_home == home {
        return Err("Refusing to uninstall Elan from a root or home directory.".into());
    }
    if is_forbidden_system_root(elan_home) {
        return Err("Refusing to uninstall Elan from a macOS system folder.".into());
    }
    let canon = elan_home
        .canonicalize()
        .map_err(|_| format!("No Elan installation found at {}.", elan_home.display()))?;
    if canon == Path::new("/") || is_forbidden_system_root(&canon) {
        return Err("Refusing to uninstall Elan from a macOS system folder.".into());
    }
    let canon_home = home
        .canonicalize()
        .map_err(|error| format!("Cannot verify HOME directory: {error}"))?;
    if canon == canon_home {
        return Err("Refusing to uninstall Elan from your home directory.".into());
    }
    if !is_executable_file(&elan_home.join("bin/elan")) {
        return Err(format!(
            "No Elan installation found at {}.",
            elan_home.display()
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn uninstall_elan_with<F>(
    job: u32,
    expected_elan_home: String,
    env_path_extensions: &[String],
    env: &ElanEnvironment,
    slot: &DownloadSlot,
    active_session: impl Fn() -> ActiveSessionState,
    lake_busy: impl Fn() -> bool,
    on_event: F,
) -> Result<ElanUninstallOutcome, String>
where
    F: FnMut(ElanJobEvent) + Send + 'static,
{
    validate_server_options(&[], env_path_extensions).map_err(|error| error.to_string())?;
    let lease = match slot.reserve_checked(job) {
        Ok(lease) => lease,
        Err(ReserveError::Cancelled) => {
            return Ok(ElanUninstallOutcome::Cancelled {
                message: "Elan uninstallation was cancelled before starting.".into(),
            })
        }
        Err(other) => {
            map_reserve_error(other)?;
            unreachable!()
        }
    };

    let home = env
        .home
        .as_deref()
        .filter(|v| !v.is_empty() && Path::new(v).is_absolute())
        .map(PathBuf::from)
        .ok_or_else(|| {
            "HOME must be set to an absolute path before uninstalling Elan.".to_owned()
        })?;
    let elan_home = resolve_elan_home(env.elan_home.as_deref(), Some(home.as_os_str()))?;
    let elan_home_str = elan_home.to_string_lossy().into_owned();
    if expected_elan_home != elan_home_str {
        return Err(format!(
            "Target Elan home changed (expected `{expected_elan_home}`, found `{elan_home_str}`). Confirm again before uninstalling."
        ));
    }
    verify_safe_elan_uninstall_target(&elan_home, &home)?;

    let path_env = extended_path(env.path.as_deref(), None, env_path_extensions);
    let elan = find_elan_in(
        Some(elan_home.as_os_str()),
        Some(home.as_os_str()),
        env.path.as_deref(),
        env_path_extensions,
    )
    .ok_or_else(|| "Elan is not installed.".to_owned())?;
    verify_self_managed_elan(&elan, &elan_home)?;

    // Recheck live session & Lake job immediately before spawning `elan self uninstall -y`.
    match active_session() {
        ActiveSessionState::Idle => {}
        ActiveSessionState::Starting | ActiveSessionState::Running(_) => {
            return Err("Stop Lean before uninstalling Elan.".into());
        }
    }
    if lake_busy() {
        return Err(
            "Wait for the active Lake operation to finish before uninstalling Elan.".into(),
        );
    }

    let run_env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: Some(home.into_os_string()),
        path: env.path.clone(),
    };
    let ctx = ElanRunContext {
        elan: &elan,
        env: &run_env,
        path_env: path_env.as_deref(),
        lease: &lease,
    };
    let shared_event: SharedEventSink = Arc::new(Mutex::new(Box::new(on_event)));
    match run_elan_streaming(
        &ctx,
        &["self", "uninstall", "-y"],
        ELAN_UNINSTALL_TIMEOUT,
        "Uninstalling Elan",
        shared_event,
    )? {
        StepRunResult::Cancelled => Ok(ElanUninstallOutcome::Cancelled {
            message: format!(
                "Elan uninstallation was cancelled. `{elan_home_str}` may have been partially removed; open Setup Guide to inspect its current state."
            ),
        }),
        StepRunResult::Success { .. } => Ok(ElanUninstallOutcome::Completed {
            elan_home: elan_home_str,
        }),
    }
}
