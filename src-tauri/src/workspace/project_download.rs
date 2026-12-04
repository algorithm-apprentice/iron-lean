use super::{
    file_changes::move_exclusively,
    identity, invalid, open_at,
    project_creation::{ProjectStage, STAGED_PROJECT},
    regular, revision, selected_lakefile, Workspace, CONFIGURATION_FILES,
};
use crate::download_job::{sanitize_progress_line, ChildGroup, CloneUrl, DownloadLease};
use serde::Deserialize;
use std::{
    collections::VecDeque,
    env,
    ffi::{CStr, CString},
    fs::File,
    io::{self, Read},
    mem::MaybeUninit,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{fs::MetadataExt, process::CommandExt},
    },
    path::Path,
    process::{ChildStderr, Command, Stdio},
    sync::Arc,
    time::{Duration, Instant},
};

pub(super) const DOWNLOAD_STAGE_PREFIX: &str = ".iron-lean-download-";
const MAX_TOOLCHAIN_BYTES: u64 = 4096;
const MAX_LINE_BYTES: usize = 4096;
const MAX_TAIL_LINES: usize = 32;
const MAX_TAIL_BYTES: usize = 8192;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const STDERR_DRAIN_DEADLINE: Duration = Duration::from_secs(2);

#[derive(Clone, Deserialize)]
pub struct CloneProject {
    pub url: String,
    pub name: String,
}

#[derive(Debug)]
pub enum CloneError {
    Cancelled,
    TimedOut,
    Failed(String),
}

impl std::fmt::Display for CloneError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => f.write_str("The download was cancelled."),
            Self::TimedOut => f.write_str("The download timed out."),
            Self::Failed(message) => f.write_str(message),
        }
    }
}

fn open_at_cstr(parent: &File, name: &CStr, flags: i32) -> io::Result<File> {
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_NOFOLLOW | libc::O_CLOEXEC | flags,
            0o600,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

struct DirStream(*mut libc::DIR);

impl Drop for DirStream {
    fn drop(&mut self) {
        unsafe { libc::closedir(self.0) };
    }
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

struct ActiveChildGuard<'a> {
    lease: &'a DownloadLease,
    group: Arc<ChildGroup>,
    finished: bool,
}

impl Drop for ActiveChildGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.lease.detach_child();
            let _ = self.group.kill_and_reap();
        }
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

fn read_stderr_stream(mut stderr: ChildStderr, mut on_progress: impl FnMut(String)) -> Vec<String> {
    let mut chunk = [0u8; 4096];
    let mut line_buf = Vec::new();
    let mut discarding = false;
    let mut tail: VecDeque<String> = VecDeque::new();
    let mut tail_bytes = 0usize;
    let mut last_phase = String::new();
    let mut last_emit = Instant::now() - PROGRESS_INTERVAL;
    let mut pending_emit: Option<String> = None;

    let mut flush_line = |buf: &mut Vec<u8>, discarding: &mut bool| {
        if buf.is_empty() {
            *discarding = false;
            return;
        }
        let raw = String::from_utf8_lossy(buf);
        let clean = sanitize_progress_line(&raw);
        buf.clear();
        *discarding = false;
        if clean.is_empty() {
            return;
        }
        let phase = clean
            .split_once(':')
            .map_or(clean.as_str(), |(prefix, _)| prefix);
        let now = Instant::now();
        if phase != last_phase || now.duration_since(last_emit) >= PROGRESS_INTERVAL {
            last_phase = phase.to_owned();
            last_emit = now;
            pending_emit = None;
            on_progress(clean.clone());
        } else {
            pending_emit = Some(clean.clone());
        }
        let line_len = clean.len();
        tail.push_back(clean);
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
        match stderr.read(&mut chunk) {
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

struct CleanupFrame {
    dir: File,
    name_in_parent: Option<CString>,
    pending_subdirs: Vec<CString>,
}

fn scan_cleanup_dir(dir: &File, expected_dev: u64, euid: u32) -> io::Result<Vec<CString>> {
    let info = dir.metadata()?;
    if !info.is_dir() || info.dev() != expected_dev || info.uid() != euid {
        return Err(invalid("Unexpected directory state during stage cleanup."));
    }
    let mode = info.mode() & 0o777;
    if mode & 0o700 != 0o700 {
        let rc = unsafe { libc::fchmod(dir.as_raw_fd(), (mode | 0o700) as libc::mode_t) };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let dot = CString::new(".").unwrap();
    let scan_fd = open_at_cstr(dir, &dot, libc::O_DIRECTORY)?;
    let raw_stream = unsafe { libc::fdopendir(scan_fd.as_raw_fd()) };
    if raw_stream.is_null() {
        return Err(io::Error::last_os_error());
    }
    // Ownership of scan_fd transferred to DirStream (closedir closes it).
    std::mem::forget(scan_fd);
    let _stream = DirStream(raw_stream);

    let mut subdirs = Vec::new();
    let mut files = Vec::new();
    let dir_fd = dir.as_raw_fd();
    loop {
        unsafe { *libc::__error() = 0 };
        let entry = unsafe { libc::readdir(raw_stream) };
        if entry.is_null() {
            let err = unsafe { *libc::__error() };
            if err != 0 {
                return Err(io::Error::from_raw_os_error(err));
            }
            break;
        }
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
        if name.to_bytes() == b"." || name.to_bytes() == b".." {
            continue;
        }
        let mut st = MaybeUninit::<libc::stat>::uninit();
        if unsafe {
            libc::fstatat(
                dir_fd,
                name.as_ptr(),
                st.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        let st = unsafe { st.assume_init() };
        if st.st_mode & libc::S_IFMT == libc::S_IFDIR {
            subdirs.push(name.to_owned());
        } else {
            files.push(name.to_owned());
        }
    }
    // Close the directory stream before unlinking so readdir cookies cannot skip entries.
    drop(_stream);
    for name in files {
        if unsafe { libc::unlinkat(dir_fd, name.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(subdirs)
}

fn empty_directory_nofollow(root: &File, expected_dev: u64, euid: u32) -> io::Result<()> {
    let initial = root.try_clone()?;
    let pending_subdirs = scan_cleanup_dir(&initial, expected_dev, euid)?;
    let mut stack = vec![CleanupFrame {
        dir: initial,
        name_in_parent: None,
        pending_subdirs,
    }];

    while let Some(frame) = stack.last_mut() {
        if let Some(sub_name) = frame.pending_subdirs.pop() {
            let child = open_at_cstr(&frame.dir, &sub_name, libc::O_DIRECTORY)?;
            let subdirs = scan_cleanup_dir(&child, expected_dev, euid)?;
            stack.push(CleanupFrame {
                dir: child,
                name_in_parent: Some(sub_name),
                pending_subdirs: subdirs,
            });
        } else {
            let finished = stack.pop().unwrap();
            drop(finished.dir);
            if let Some(name) = finished.name_in_parent {
                let parent = stack.last().expect("parent frame");
                if unsafe {
                    libc::unlinkat(parent.dir.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR)
                } != 0
                {
                    return Err(io::Error::last_os_error());
                }
            }
        }
    }
    Ok(())
}

impl ProjectStage {
    pub async fn clone_repository(
        &self,
        url: &CloneUrl,
        git: &Path,
        proxy_env: &[(&'static str, String)],
        lease: &DownloadLease,
        deadline: Duration,
        on_progress: impl FnMut(String) + Send + 'static,
    ) -> Result<(), CloneError> {
        if lease.is_cancelled() {
            return Err(CloneError::Cancelled);
        }
        self.verify_stage()
            .map_err(|error| CloneError::Failed(error.to_string()))?;

        let path = env::join_paths([
            git.parent()
                .ok_or_else(|| CloneError::Failed("Invalid Git binary path.".into()))?,
            Path::new("/usr/bin"),
            Path::new("/bin"),
        ])
        .map_err(|error| CloneError::Failed(error.to_string()))?;

        let mut command = Command::new(git);
        command
            .env_clear()
            .env("HOME", "/var/empty")
            .env("PATH", &path)
            .env("LC_ALL", "C")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ASKPASS", "/usr/bin/false")
            .env("GIT_SSH_COMMAND", "/usr/bin/false")
            .env("GIT_LFS_SKIP_SMUDGE", "1");

        if !url.is_file() {
            for (key, value) in proxy_env {
                command.env(key, value);
            }
        }

        let allowed_protocol = if url.is_file() {
            "protocol.file.allow=always"
        } else {
            "protocol.https.allow=always"
        };
        command
            .args([
                "-c",
                "protocol.allow=never",
                "-c",
                allowed_protocol,
                "-c",
                "http.sslVerify=true",
                "-c",
                "http.followRedirects=initial",
                "-c",
                "http.lowSpeedLimit=1",
                "-c",
                "http.lowSpeedTime=60",
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.attributesFile=/dev/null",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.protectHFS=true",
                "-c",
                "core.protectNTFS=true",
                "-c",
                "submodule.recurse=false",
                "-c",
                "credential.helper=",
                "clone",
                "--template=",
                "--no-recurse-submodules",
                "--no-hardlinks",
                "--progress",
                "--",
                url.as_str(),
                ".",
            ])
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let fd = self.project.as_raw_fd();
        // Child inherits the held directory descriptor until exec; hook only changes cwd.
        unsafe {
            command.pre_exec(move || {
                if libc::fchdir(fd) == 0 {
                    Ok(())
                } else {
                    Err(io::Error::last_os_error())
                }
            });
        }

        let mut child = command
            .spawn()
            .map_err(|error| CloneError::Failed(format!("Cannot start Git: {error}")))?;
        let stderr = child.stderr.take().expect("piped stderr");
        let group = Arc::new(ChildGroup::new(child));
        let mut guard = ActiveChildGuard {
            lease,
            group: Arc::clone(&group),
            finished: false,
        };

        // Start waitid watcher before exposing the child to DownloadSlot so PGID cannot race exit.
        let wait_group = Arc::clone(&group);
        let mut waited = tokio::task::spawn_blocking(move || wait_for_exit_unreaped(&wait_group));
        let stderr_task =
            tokio::task::spawn_blocking(move || read_stderr_stream(stderr, on_progress));

        if !lease.attach(Arc::clone(&group)) {
            group.kill_group_only();
            let _ = waited.await;
            let _ = group.wait_and_sweep();
            guard.finished = true;
            let _ = tokio::time::timeout(STDERR_DRAIN_DEADLINE, stderr_task).await;
            return Err(CloneError::Cancelled);
        }

        let mut cancel_rx = lease.cancel_receiver();
        let outcome = tokio::select! {
            wait_res = &mut waited => {
                match wait_res {
                    Ok(Ok(())) => match group.wait_and_sweep() {
                        Ok(status) if status.success() => Ok(()),
                        Ok(status) => Err(CloneError::Failed(format!("Git exited with {status}"))),
                        Err(error) => Err(CloneError::Failed(error.to_string())),
                    },
                    Ok(Err(error)) => {
                        let _ = group.kill_and_reap();
                        if lease.is_cancelled() {
                            Err(CloneError::Cancelled)
                        } else {
                            Err(CloneError::Failed(error.to_string()))
                        }
                    }
                    Err(error) => {
                        let _ = group.kill_and_reap();
                        Err(CloneError::Failed(error.to_string()))
                    }
                }
            }
            _ = wait_for_cancel(&mut cancel_rx) => {
                group.kill_group_only();
                let _ = waited.await;
                let _ = group.wait_and_sweep();
                Err(CloneError::Cancelled)
            }
            _ = tokio::time::sleep(deadline) => {
                group.kill_group_only();
                let _ = waited.await;
                let _ = group.wait_and_sweep();
                Err(CloneError::TimedOut)
            }
        };

        guard.finished = true;
        lease.detach_child();
        let tail = tokio::time::timeout(STDERR_DRAIN_DEADLINE, stderr_task)
            .await
            .ok()
            .and_then(|res| res.ok())
            .unwrap_or_default();

        match outcome {
            Ok(()) if lease.is_cancelled() => Err(CloneError::Cancelled),
            Ok(()) => Ok(()),
            Err(CloneError::Failed(message)) => {
                let summary = tail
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
                    Err(CloneError::Failed(message))
                } else {
                    Err(CloneError::Failed(format!("{message}: {summary}")))
                }
            }
            Err(other) => Err(other),
        }
    }

    pub fn verify_cloned_project(&self) -> io::Result<()> {
        // Validate directly against the held project descriptor so a moved parent is not
        // misclassified as an invalid repository.
        let lakefile = selected_lakefile(&self.project)?.ok_or_else(|| {
            invalid(
                "The downloaded repository is not a Lake project (missing lakefile.lean or lakefile.toml).",
            )
        })?;
        open_at(&self.project, lakefile, libc::O_NONBLOCK)
            .and_then(|file| regular(&file))
            .map_err(|error| invalid(&format!("Cannot use {lakefile}: {error}")))?;

        let declaration = CONFIGURATION_FILES[0];
        let file = open_at(&self.project, declaration, libc::O_NONBLOCK).map_err(|error| {
            invalid(&format!(
                "The downloaded repository is missing a valid {declaration}: {error}"
            ))
        })?;
        let before = regular(&file).map_err(|error| {
            invalid(&format!(
                "The downloaded repository has an invalid {declaration}: {error}"
            ))
        })?;
        if before.len() > MAX_TOOLCHAIN_BYTES {
            return Err(invalid("The downloaded lean-toolchain file is too large."));
        }
        let mut text = String::new();
        file.take(MAX_TOOLCHAIN_BYTES + 1)
            .read_to_string(&mut text)
            .map_err(|error| {
                invalid(&format!(
                    "Cannot read the downloaded {declaration} as UTF-8: {error}"
                ))
            })?;
        let current = open_at(&self.project, declaration, libc::O_NONBLOCK)?;
        if text.len() as u64 > MAX_TOOLCHAIN_BYTES
            || text.contains('\0')
            || text.trim().is_empty()
            || revision(&regular(&current)?) != revision(&before)
        {
            return Err(invalid(
                "The downloaded repository has an empty or invalid lean-toolchain file.",
            ));
        }
        Ok(())
    }

    pub fn verify_ready_to_publish(&self) -> io::Result<()> {
        self.destination.verify_available()?;
        self.verify_stage()
    }

    pub fn publish_download(&self) -> io::Result<()> {
        self.verify_ready_to_publish()?;
        move_exclusively(
            &self.container,
            STAGED_PROJECT,
            &self.destination.parent,
            &self.destination.folder_name,
        )
        .map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                self.destination.already_exists()
            } else {
                error
            }
        })
    }

    pub fn cleanup(&self) -> io::Result<()> {
        self.verify_stage()?;
        let container_dev = self.container.metadata()?.dev();
        let euid = unsafe { libc::geteuid() };
        empty_directory_nofollow(&self.project, container_dev, euid)?;
        let project_name = CString::new(STAGED_PROJECT)?;
        if unsafe {
            libc::unlinkat(
                self.container.as_raw_fd(),
                project_name.as_ptr(),
                libc::AT_REMOVEDIR,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        let container = self.path.parent().unwrap();
        self.namespace.verify()?;
        Workspace::verify_anchor(container, identity(&self.container.metadata()?))?;
        let container_name = CString::new(
            container
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| invalid("Invalid staging container name."))?,
        )?;
        if unsafe {
            libc::unlinkat(
                self.namespace.directory.as_raw_fd(),
                container_name.as_ptr(),
                libc::AT_REMOVEDIR,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::download_job::{validate_clone_url_with_file_root, DownloadSlot};
    use crate::workspace::ProjectDestination;
    use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};
    use tauri::Url;

    fn real_git() -> PathBuf {
        let output = Command::new("/usr/bin/xcode-select")
            .arg("-p")
            .output()
            .unwrap();
        PathBuf::from(String::from_utf8(output.stdout).unwrap().trim()).join("usr/bin/git")
    }

    fn wait_pid_gone(pid: libc::pid_t) {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if unsafe { libc::kill(pid, 0) } == -1
                && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
            {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("process {pid} still alive");
    }

    #[tokio::test]
    async fn cancel_timeout_and_drop_kill_process_group_including_grandchild() {
        let sandbox = tempfile::tempdir().unwrap();
        let root = sandbox.path().canonicalize().unwrap();
        let parent = root.join("Parent");
        let sources = root.join("Sources");
        fs::create_dir_all(&parent).unwrap();
        fs::create_dir_all(sources.join("Repo")).unwrap();
        let url = validate_clone_url_with_file_root(
            Url::from_file_path(sources.join("Repo")).unwrap().as_str(),
            Some(&sources),
        )
        .unwrap();

        let make_wrapper = |name: &str, pid_file: &Path| {
            let script = root.join(name);
            fs::write(
                &script,
                format!(
                    "#!/bin/sh\nif [ \"$1\" = warmup ]; then exit 0; fi\n/bin/sleep 30 & child=$!\nprintf '%s %s' $$ \"$child\" > '{}'\nwait\n",
                    pid_file.display()
                ),
            )
            .unwrap();
            fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
            assert!(Command::new(&script)
                .arg("warmup")
                .status()
                .unwrap()
                .success());
            script
        };

        async fn read_pids(pid_file: &Path) -> Vec<libc::pid_t> {
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                if let Ok(text) = fs::read_to_string(pid_file) {
                    let parts: Vec<_> = text
                        .split_whitespace()
                        .filter_map(|p| p.parse::<libc::pid_t>().ok())
                        .collect();
                    if parts.len() == 2 {
                        return parts;
                    }
                }
                assert!(Instant::now() < deadline, "wrapper did not write pids");
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }

        let slot = DownloadSlot::new();

        // 1. Timeout kills wrapper + grandchild and stage cleans up.
        let pid_file = root.join("timeout.pids");
        let wrapper = make_wrapper("timeout-git", &pid_file);
        let stage = ProjectDestination::open_for_download(&parent, "TimedOut".into())
            .unwrap()
            .stage()
            .unwrap();
        let container = stage.path().parent().unwrap().to_path_buf();
        let lease = slot.reserve(1).unwrap();
        let err = stage
            .clone_repository(
                &url,
                &wrapper,
                &[],
                &lease,
                Duration::from_millis(1500),
                |_| {},
            )
            .await
            .unwrap_err();
        assert!(matches!(err, CloneError::TimedOut));
        let pids = read_pids(&pid_file).await;
        for pid in pids {
            wait_pid_gone(pid);
        }
        stage.cleanup().unwrap();
        assert!(!container.exists());
        drop(lease);

        // 2. Cancel kills wrapper + grandchild and stage cleans up.
        let pid_file = root.join("cancel.pids");
        let wrapper = make_wrapper("cancel-git", &pid_file);
        let stage = ProjectDestination::open_for_download(&parent, "Cancelled".into())
            .unwrap()
            .stage()
            .unwrap();
        let container = stage.path().parent().unwrap().to_path_buf();
        let lease = slot.reserve(2).unwrap();
        let slot_for_cancel = slot.clone();
        let pid_file_for_cancel = pid_file.clone();
        let canceller = tokio::spawn(async move {
            let pids = read_pids(&pid_file_for_cancel).await;
            slot_for_cancel.cancel(2);
            pids
        });
        let err = stage
            .clone_repository(&url, &wrapper, &[], &lease, Duration::from_secs(30), |_| {})
            .await
            .unwrap_err();
        assert!(matches!(err, CloneError::Cancelled));
        for pid in canceller.await.unwrap() {
            wait_pid_gone(pid);
        }
        stage.cleanup().unwrap();
        assert!(!container.exists());
        drop(lease);

        // 3. Dropping the clone future while lease remains alive still kills wrapper + grandchild.
        let pid_file = root.join("drop.pids");
        let wrapper = make_wrapper("drop-git", &pid_file);
        let stage = ProjectDestination::open_for_download(&parent, "Dropped".into())
            .unwrap()
            .stage()
            .unwrap();
        let lease = slot.reserve(3).unwrap();
        let pids = {
            let future = stage.clone_repository(
                &url,
                &wrapper,
                &[],
                &lease,
                Duration::from_secs(30),
                |_| {},
            );
            tokio::pin!(future);
            tokio::select! {
                _ = &mut future => panic!("wrapper exited unexpectedly"),
                pids = read_pids(&pid_file) => pids,
            }
        };
        // future has dropped while lease is still held; process group must already be reaped!
        for pid in pids {
            wait_pid_gone(pid);
        }
        stage.cleanup().unwrap();
        drop(lease);
    }

    #[tokio::test]
    async fn git_environment_uses_empty_home_and_ignores_global_hooks() {
        let sandbox = tempfile::tempdir().unwrap();
        let root = sandbox.path().canonicalize().unwrap();
        let parent = root.join("Parent");
        let sources = root.join("Sources");
        fs::create_dir_all(&parent).unwrap();
        fs::create_dir_all(sources.join("Repo")).unwrap();
        let url = validate_clone_url_with_file_root(
            Url::from_file_path(sources.join("Repo")).unwrap().as_str(),
            Some(&sources),
        )
        .unwrap();
        let env_dump = root.join("env.txt");
        let args_dump = root.join("args.txt");
        let inspector = root.join("inspect-git");
        fs::write(
            &inspector,
            format!(
                "#!/bin/sh\nprintf 'HOME=%s\\nNOSYS=%s\\nGLOBAL=%s\\nHTTPS_PROXY=%s\\n' \"$HOME\" \"$GIT_CONFIG_NOSYSTEM\" \"$GIT_CONFIG_GLOBAL\" \"$HTTPS_PROXY\" > '{}'\nprintf '%s\\n' \"$@\" > '{}'\nexit 0\n",
                env_dump.display(),
                args_dump.display(),
            ),
        )
        .unwrap();
        fs::set_permissions(&inspector, fs::Permissions::from_mode(0o700)).unwrap();

        let stage = ProjectDestination::open_for_download(&parent, "EnvCheck".into())
            .unwrap()
            .stage()
            .unwrap();
        let slot = DownloadSlot::new();
        let lease = slot.reserve(1).unwrap();
        let proxies = vec![("HTTPS_PROXY", "http://127.0.0.1:8888".to_string())];
        stage
            .clone_repository(
                &url,
                &inspector,
                &proxies,
                &lease,
                Duration::from_secs(5),
                |_| {},
            )
            .await
            .unwrap();
        let recorded = fs::read_to_string(&env_dump).unwrap();
        assert!(recorded.contains("HOME=/var/empty\n"), "{recorded}");
        assert!(recorded.contains("NOSYS=1\n"), "{recorded}");
        assert!(recorded.contains("GLOBAL=/dev/null\n"), "{recorded}");
        // file:// clone must never receive host proxy variables.
        assert!(recorded.contains("HTTPS_PROXY=\n"), "{recorded}");
        let args = fs::read_to_string(&args_dump).unwrap();
        for required in [
            "protocol.allow=never",
            "http.sslVerify=true",
            "core.hooksPath=/dev/null",
            "submodule.recurse=false",
            "--template=",
            "--no-recurse-submodules",
        ] {
            assert!(args.contains(required), "missing {required} in {args}");
        }
        stage.cleanup().unwrap();
        drop(lease);

        // Verify real git ignores an active post-checkout hook configured via global Git config.
        let hooks = root.join("TrapHooks");
        fs::create_dir(&hooks).unwrap();
        let witness = root.join("hook-ran");
        let hook = hooks.join("post-checkout");
        fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", witness.display())).unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
        let fake_config = root.join("fake-gitconfig");
        fs::write(
            &fake_config,
            format!("[core]\n\thooksPath = {}\n", hooks.display()),
        )
        .unwrap();
        let repo = sources.join("RealRepo");
        fs::create_dir_all(&repo).unwrap();
        let git = real_git();
        assert!(Command::new(&git)
            .current_dir(&repo)
            .args(["init", "--quiet", "--template=", "--initial-branch=main"])
            .status()
            .unwrap()
            .success());
        fs::write(repo.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
        fs::write(repo.join("lakefile.toml"), "name = \"RealRepo\"\n").unwrap();
        assert!(Command::new(&git)
            .current_dir(&repo)
            .args(["add", "--all"])
            .status()
            .unwrap()
            .success());
        assert!(Command::new(&git)
            .current_dir(&repo)
            .args([
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@localhost",
                "commit",
                "--quiet",
                "--no-gpg-sign",
                "-m",
                "Init",
            ])
            .status()
            .unwrap()
            .success());
        let repo_url = validate_clone_url_with_file_root(
            Url::from_file_path(&repo).unwrap().as_str(),
            Some(&sources),
        )
        .unwrap();
        let previous = env::var_os("GIT_CONFIG_GLOBAL");
        env::set_var("GIT_CONFIG_GLOBAL", &fake_config);
        let stage = ProjectDestination::open_for_download(&parent, "HookIsolated".into())
            .unwrap()
            .stage()
            .unwrap();
        let lease = slot.reserve(2).unwrap();
        let cloned = stage
            .clone_repository(
                &repo_url,
                &git,
                &[],
                &lease,
                Duration::from_secs(30),
                |_| {},
            )
            .await;
        match previous {
            Some(val) => env::set_var("GIT_CONFIG_GLOBAL", val),
            None => env::remove_var("GIT_CONFIG_GLOBAL"),
        }
        cloned.unwrap();
        assert!(
            !witness.exists(),
            "global post-checkout hook must never execute"
        );
        stage.cleanup().unwrap();
    }

    #[test]
    fn verify_cloned_project_rejects_bad_configs_and_survives_moved_parent() {
        let sandbox = tempfile::tempdir().unwrap();
        let root = sandbox.path().canonicalize().unwrap();
        let parent = root.join("Parent");
        fs::create_dir(&parent).unwrap();

        // Hard-linked lakefile.toml rejected.
        let stage = ProjectDestination::open_for_download(&parent, "HardLink".into())
            .unwrap()
            .stage()
            .unwrap();
        let other = root.join("OtherToml");
        fs::write(&other, "name = \"Other\"\n").unwrap();
        fs::hard_link(&other, stage.path().join("lakefile.toml")).unwrap();
        fs::write(
            stage.path().join("lean-toolchain"),
            "leanprover/lean4:v4.36.0\n",
        )
        .unwrap();
        assert!(stage.verify_cloned_project().is_err());
        stage.cleanup().unwrap();

        // Whitespace-only, NUL, and oversize lean-toolchain rejected.
        for bad_pin in [
            b"   \n\t ".as_slice(),
            b"leanprover/lean4:v4.36.0\0\n".as_slice(),
            &vec![b'a'; 5000],
        ] {
            let stage = ProjectDestination::open_for_download(&parent, "BadPin".into())
                .unwrap()
                .stage()
                .unwrap();
            fs::write(stage.path().join("lakefile.toml"), "name = \"BadPin\"\n").unwrap();
            fs::write(stage.path().join("lean-toolchain"), bad_pin).unwrap();
            assert!(stage.verify_cloned_project().is_err());
            stage.cleanup().unwrap();
        }

        // Valid clone still validates on held fd after parent moves, while publish fails and
        // recovery_path returns the relocated stage path.
        let stage = ProjectDestination::open_for_download(&parent, "Relocated".into())
            .unwrap()
            .stage()
            .unwrap();
        fs::write(stage.path().join("lakefile.toml"), "name = \"Relocated\"\n").unwrap();
        fs::write(
            stage.path().join("lean-toolchain"),
            "leanprover/lean4:v4.36.0\n",
        )
        .unwrap();
        let moved = root.join("MovedParent");
        let rel = stage.path().strip_prefix(&parent).unwrap().to_path_buf();
        fs::rename(&parent, &moved).unwrap();
        fs::create_dir(&parent).unwrap();
        assert!(stage.verify_cloned_project().is_ok());
        assert!(stage.publish_download().is_err());
        assert_eq!(stage.recovery_path().unwrap(), moved.join(rel));

        // Verify real git binary is available for integration tests.
        assert!(real_git().is_file());
    }

    #[test]
    fn stderr_streaming_bounds_oversize_lines_and_rolling_tail() {
        let mut child = Command::new("/bin/sh")
            .args([
                "-c",
                "head -c 20000 /dev/zero | tr '\\0' 'x' >&2; printf '\\n' >&2; i=1; while [ $i -le 60 ]; do printf 'line %d http://user:secret@host/p\\n' \"$i\" >&2; i=$((i+1)); done",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stderr = child.stderr.take().unwrap();
        let mut emitted = Vec::new();
        let tail = read_stderr_stream(stderr, |line| emitted.push(line));
        assert!(child.wait().unwrap().success());
        assert!(tail.len() <= MAX_TAIL_LINES);
        assert!(tail.iter().map(String::len).sum::<usize>() <= MAX_TAIL_BYTES);
        assert!(tail.iter().all(|line| !line.contains("secret")));
        assert!(tail.last().is_some_and(|line| line.contains("line 60")));
        assert!(emitted
            .iter()
            .all(|line| line.len() <= 256 && !line.contains("secret")));
    }
}
