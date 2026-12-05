use std::{
    collections::{BTreeMap, HashMap, HashSet},
    env,
    ffi::{CString, OsStr, OsString},
    fs::File,
    future::{poll_fn, Future},
    io::{self, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::ffi::OsStrExt,
    },
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    sync::{Arc, Mutex},
    task::Poll,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tokio::{
    io::unix::AsyncFd,
    process::{Child, Command},
    sync::{mpsc, watch, Notify},
};

use crate::validate_server_options;

pub const CREDIT: usize = 64 * 1024;
pub const CHUNK: usize = 4096;
pub const INPUT_CHUNK_MAX: usize = 8192;
pub const FRAME_LIMIT: usize = 32;
pub const HUP_GRACE: Duration = Duration::from_millis(300);
pub const BATCH: Duration = Duration::from_millis(10);
pub const SAMPLE: Duration = Duration::from_millis(25);
// Darwin's _IO('t', 95), confirmed against macOS SDK <sys/ttycom.h>.
const TIOCSIG: libc::c_ulong = 0x2000_745f;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub struct TerminalSize {
    pub cols: u16,
    pub rows: u16,
}

impl TerminalSize {
    pub fn validate(self) -> Result<Self, String> {
        if !(2..=500).contains(&self.cols) || !(2..=300).contains(&self.rows) {
            return Err("The terminal size is outside its supported range.".into());
        }
        Ok(self)
    }

    pub fn native(self) -> libc::winsize {
        libc::winsize {
            ws_row: self.rows,
            ws_col: self.cols,
            ws_xpixel: 0,
            ws_ypixel: 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Cleanup {
    Live,
    Retiring,
    Unconfirmed { reason: String, retryable: bool },
    Retired,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TerminalEvent {
    Ready {
        id: u64,
    },
    Output {
        id: u64,
        sequence: u64,
        bytes: Vec<u8>,
    },
    Cleanup {
        id: u64,
        reason: String,
    },
    Closed {
        id: u64,
        reason: String,
    },
}

#[derive(Clone, Default, Serialize)]
pub struct TerminalObservation {
    pub leader: i32,
    pub foreground: Vec<i32>,
    pub cols: u16,
    pub rows: u16,
    pub credit: usize,
    pub sequences: Vec<u64>,
}

pub fn resolve_shell(env_shell: Option<&OsStr>) -> (PathBuf, &'static [&'static str]) {
    let chosen = env_shell
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| is_executable_file(path))
        .unwrap_or_else(|| PathBuf::from("/bin/zsh"));
    let args: &'static [&'static str] = match chosen.file_name().and_then(OsStr::to_str) {
        Some("csh" | "tcsh") => &["-l"],
        _ => &["-l", "-i"],
    };
    (chosen, args)
}

fn is_executable_file(path: &Path) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    let Ok(cpath) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    unsafe { libc::access(cpath.as_ptr(), libc::X_OK) == 0 }
}

pub fn terminal_path(
    elan_home: Option<&OsStr>,
    home: Option<&OsStr>,
    base_path: Option<&OsStr>,
    extensions: &[String],
) -> io::Result<Option<OsString>> {
    validate_server_options(&[], extensions)?;
    let mut dirs = Vec::new();
    let mut push_unique = |candidate: PathBuf| {
        if !candidate.as_os_str().is_empty() && !dirs.contains(&candidate) {
            dirs.push(candidate);
        }
    };
    // Include only absolute configured PATH extensions so terminal launch never
    // resolves project-relative paths against a possibly replaced root pathname.
    for entry in extensions {
        let path = Path::new(entry);
        if path.is_absolute() {
            push_unique(path.to_path_buf());
        }
    }
    let elan_bin = elan_home
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .map(|home| home.join("bin"))
        .or_else(|| {
            home.filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .map(|home| home.join(".elan/bin"))
        })
        .filter(|path| path.is_absolute());
    if let Some(bin) = elan_bin.filter(|dir| dir.is_dir()) {
        push_unique(bin);
    }
    if let Some(base) = base_path {
        for segment in env::split_paths(base) {
            push_unique(segment);
        }
    }
    if dirs.is_empty() {
        return Ok(None);
    }
    env::join_paths(dirs)
        .map(Some)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))
}

pub struct AckState {
    credit: usize,
    next_sequence: u64,
    outstanding: BTreeMap<u64, usize>,
}

impl Default for AckState {
    fn default() -> Self {
        Self::new()
    }
}

impl AckState {
    pub fn new() -> Self {
        Self {
            credit: CREDIT,
            next_sequence: 0,
            outstanding: BTreeMap::new(),
        }
    }

    pub fn available_credit(&self) -> usize {
        self.credit
    }

    pub fn outstanding_len(&self) -> usize {
        self.outstanding.len()
    }

    pub fn sequences(&self) -> Vec<u64> {
        self.outstanding.keys().copied().collect()
    }

    pub fn charge_read(&mut self, bytes: usize) {
        self.credit = self.credit.saturating_sub(bytes);
    }

    pub fn record_sent(&mut self, bytes: usize) -> u64 {
        self.next_sequence += 1;
        let sequence = self.next_sequence;
        self.outstanding.insert(sequence, bytes);
        sequence
    }

    pub fn acknowledge(&mut self, sequence: u64) -> bool {
        let Some(bytes) = self.outstanding.remove(&sequence) else {
            return false;
        };
        self.credit = (self.credit + bytes).min(CREDIT);
        true
    }
}

// Serialize the signal syscall with the poll that can reap the leader.
pub struct ProcessGroup(Mutex<Option<i32>>);

impl ProcessGroup {
    fn signal_with(&self, signal: impl FnOnce(i32)) {
        let group = self.0.lock().unwrap_or_else(|poison| poison.into_inner());
        if let Some(pid) = *group {
            signal(pid);
        }
    }

    pub fn kill(&self) {
        self.signal_with(|pid| {
            // SAFETY: this is the group of an owned, unreaped leader. The
            // mutex is held through the syscall, not just the ID claim.
            unsafe { libc::kill(-pid, libc::SIGKILL) };
        });
    }

    fn poll_reap(
        &self,
        poll: impl FnOnce() -> Poll<io::Result<ExitStatus>>,
    ) -> Poll<io::Result<ExitStatus>> {
        let mut group = self.0.lock().unwrap_or_else(|poison| poison.into_inner());
        let result = poll();
        if matches!(result, Poll::Ready(Ok(_))) {
            *group = None;
        }
        result
    }
}

pub struct OwnedChild {
    pub child: Child,
    pub group: Arc<ProcessGroup>,
}

impl OwnedChild {
    pub fn new(child: Child) -> Self {
        let pid = child.id().expect("new group child has a pid") as i32;
        Self {
            child,
            group: Arc::new(ProcessGroup(Mutex::new(Some(pid)))),
        }
    }

    pub async fn wait(&mut self) -> io::Result<ExitStatus> {
        let wait = self.child.wait();
        tokio::pin!(wait);
        poll_fn(|cx| self.group.poll_reap(|| wait.as_mut().poll(cx))).await
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        self.group.kill();
    }
}

pub fn exited_without_reaping(pid: u32) -> io::Result<bool> {
    loop {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let result = unsafe {
            libc::waitid(
                libc::P_PID,
                pid,
                &mut info,
                libc::WEXITED | libc::WNOWAIT | libc::WNOHANG,
            )
        };
        if result == 0 {
            return Ok(unsafe { info.si_pid() } != 0);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

pub struct ProcessStamp {
    pid: i32,
    started: (u64, u64),
}

impl ProcessStamp {
    pub fn of(pid: i32) -> Option<Self> {
        let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
        let read = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        if read != size {
            return None;
        }
        let info = unsafe { info.assume_init() };
        Some(Self {
            pid,
            started: (info.pbi_start_tvsec, info.pbi_start_tvusec),
        })
    }

    pub fn confirmed_gone(&self) -> bool {
        if let Some(current) = Self::of(self.pid) {
            return current.started != self.started;
        }
        // Signal 0 only probes existence; never delivers a signal.
        unsafe {
            libc::kill(self.pid, 0) != 0
                && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
        }
    }
}

#[derive(Default)]
pub struct Foreground {
    seen: HashMap<i32, ProcessStamp>,
    uncertain: HashSet<i32>,
    missing_observation: bool,
}

impl Foreground {
    pub fn needs_resample(&self) -> bool {
        self.missing_observation || !self.uncertain.is_empty()
    }

    pub fn mark_uncertain_group(&mut self, group: i32) {
        self.uncertain.insert(group);
    }

    pub fn seen_pids(&self) -> Vec<i32> {
        self.seen.keys().copied().collect()
    }

    pub fn sample(&mut self, master: i32) {
        self.seen.retain(|_, process| !process.confirmed_gone());
        self.uncertain.retain(|group| !confirmed_absent(-*group));
        let group = unsafe { libc::tcgetpgrp(master) };
        if group < 0 {
            self.missing_observation = true;
            return;
        }
        self.missing_observation = false;
        if group == 0 {
            return;
        }
        let mut pids = [0i32; 256];
        let bytes = unsafe {
            libc::proc_listpids(
                2, // PROC_PGRP_ONLY
                group as u32,
                pids.as_mut_ptr().cast(),
                std::mem::size_of_val(&pids) as i32,
            )
        };
        if bytes <= 0 || bytes as usize >= std::mem::size_of_val(&pids) {
            self.uncertain.insert(group);
            return;
        }
        self.uncertain.remove(&group);
        for &pid in &pids[..bytes as usize / std::mem::size_of::<i32>()] {
            if pid <= 0 || self.seen.contains_key(&pid) {
                continue;
            }
            if let Some(process) = ProcessStamp::of(pid) {
                self.seen.insert(pid, process);
            } else if !confirmed_absent(pid) {
                self.uncertain.insert(group);
            }
        }
    }

    pub fn unresolved(&self, leader: i32) -> bool {
        self.missing_observation
            || self.uncertain.iter().any(|group| !confirmed_absent(-group))
            || self
                .seen
                .iter()
                .any(|(pid, process)| *pid != leader && !process.confirmed_gone())
    }
}

pub fn confirmed_absent(pid_or_group: i32) -> bool {
    unsafe {
        libc::kill(pid_or_group, 0) != 0
            && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
    }
}

pub fn send_foreground(master: i32, signal: i32) {
    // Kernel selects the current foreground process group under tty lock.
    unsafe { libc::ioctl(master, TIOCSIG, signal) };
}

pub struct Pty {
    pub master: AsyncFd<File>,
    pub child: OwnedChild,
}

impl Pty {
    pub fn spawn_in_dir(
        command: &mut Command,
        directory: File,
        size: TerminalSize,
    ) -> Result<Self, String> {
        let make = || -> io::Result<Self> {
            let (mut master, mut slave) = (-1, -1);
            let mut winsize = size.native();
            if unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut winsize,
                )
            } != 0
            {
                return Err(io::Error::last_os_error());
            }
            let master = unsafe { File::from_raw_fd(master) };
            let slave = unsafe { File::from_raw_fd(slave) };
            for file in [&master, &slave] {
                if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
                    return Err(io::Error::last_os_error());
                }
            }
            if unsafe { libc::fcntl(master.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) } == -1 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: master is an owned, nonblocking descriptor kept alive inside AsyncFd
            // until after AsyncFd deregisters it.
            let master = unsafe { AsyncFd::register(master) }?;
            command.env_remove("PWD");
            // SAFETY: directory remains owned by the closure until exec; only
            // async-signal-safe syscalls run in the child.
            unsafe {
                command.pre_exec(move || {
                    if libc::fchdir(directory.as_raw_fd()) != 0
                        || libc::setsid() == -1
                        || libc::ioctl(libc::STDIN_FILENO, libc::TIOCSCTTY.into(), 0) == -1
                    {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            let child = command
                .env("TERM", "xterm-256color")
                .env("COLORTERM", "truecolor")
                .stdin(Stdio::from(slave.try_clone()?))
                .stdout(Stdio::from(slave.try_clone()?))
                .stderr(Stdio::from(slave))
                .kill_on_drop(true)
                .spawn()?;
            Ok(Self {
                master,
                child: OwnedChild::new(child),
            })
        };
        make().map_err(|error| format!("Start native terminal: {error}"))
    }
}

pub async fn read_master(master: &AsyncFd<File>, bytes: &mut [u8]) -> io::Result<usize> {
    loop {
        let mut ready = master.readable().await?;
        if let Ok(result) = ready.try_io(|fd| {
            let mut file = fd.get_ref();
            let mut used = file.read(bytes)?;
            if used == 0 {
                return Ok(0);
            }
            while used < bytes.len() {
                match file.read(&mut bytes[used..]) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => used += count,
                }
            }
            Ok(used)
        }) {
            return result;
        }
    }
}

async fn write_master(
    master: &AsyncFd<File>,
    input: &mut mpsc::Receiver<Vec<u8>>,
) -> io::Result<()> {
    while let Some(bytes) = input.recv().await {
        let mut pending = bytes.as_slice();
        while !pending.is_empty() {
            let mut ready = master.writable().await?;
            if let Ok(result) = ready.try_io(|fd| fd.get_ref().write(pending)) {
                let count = result?;
                if count == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::WriteZero,
                        "The PTY stopped accepting input.",
                    ));
                }
                pending = &pending[count..];
            }
        }
    }
    Ok(())
}

pub struct TerminalOwner {
    pub id: u64,
    pub stop: watch::Sender<u64>,
    pub done: watch::Sender<Cleanup>,
    pub input: mpsc::Sender<Vec<u8>>,
    pub ack_state: Arc<Mutex<AckState>>,
    pub ack_notify: Arc<Notify>,
    pub size: watch::Sender<TerminalSize>,
    pub emergency_master: Arc<Mutex<Option<i32>>>,
    pub emergency_group: Arc<ProcessGroup>,
    pub observed: Arc<Mutex<TerminalObservation>>,
}

pub struct TerminalStreams {
    pub stop: watch::Receiver<u64>,
    pub input: mpsc::Receiver<Vec<u8>>,
    pub ack_state: Arc<Mutex<AckState>>,
    pub ack_notify: Arc<Notify>,
    pub size: watch::Receiver<TerminalSize>,
    pub emergency_master: Arc<Mutex<Option<i32>>>,
    pub observed: Arc<Mutex<TerminalObservation>>,
}

impl TerminalOwner {
    pub fn new(
        id: u64,
        size: TerminalSize,
        master_fd: i32,
        group: Arc<ProcessGroup>,
    ) -> (Self, TerminalStreams) {
        let (stop, stop_rx) = watch::channel(0);
        // Three queued 8 KiB chunks plus one active write = 32 KiB native queue.
        let (input, input_rx) = mpsc::channel(3);
        let ack_state = Arc::new(Mutex::new(AckState::new()));
        let ack_notify = Arc::new(Notify::new());
        let (size_tx, size_rx) = watch::channel(size);
        let emergency_master = Arc::new(Mutex::new(Some(master_fd)));
        let observed = Arc::new(Mutex::new(TerminalObservation::default()));
        (
            Self {
                id,
                stop,
                done: watch::channel(Cleanup::Live).0,
                input,
                ack_state: Arc::clone(&ack_state),
                ack_notify: Arc::clone(&ack_notify),
                size: size_tx,
                emergency_master: Arc::clone(&emergency_master),
                emergency_group: group,
                observed: Arc::clone(&observed),
            },
            TerminalStreams {
                stop: stop_rx,
                input: input_rx,
                ack_state,
                ack_notify,
                size: size_rx,
                emergency_master,
                observed,
            },
        )
    }

    pub fn request_stop(&self) -> watch::Receiver<Cleanup> {
        let should_request = matches!(
            *self.done.borrow(),
            Cleanup::Live
                | Cleanup::Unconfirmed {
                    retryable: true,
                    ..
                }
        );
        if should_request {
            self.done.send_replace(Cleanup::Retiring);
            self.stop.send_modify(|attempt| *attempt += 1);
        }
        self.done.subscribe()
    }

    pub fn acknowledge(&self, sequence: u64) {
        let woke = self
            .ack_state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .acknowledge(sequence);
        if woke {
            self.ack_notify.notify_one();
        }
    }

    pub fn emergency_kill(&self) {
        let guard = self
            .emergency_master
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(fd) = *guard {
            send_foreground(fd, libc::SIGKILL);
        }
        drop(guard);
        self.emergency_group.kill();
    }
}

pub async fn wait_cleanup(done: Option<watch::Receiver<Cleanup>>) -> Result<(), String> {
    if let Some(mut done) = done {
        let terminal = tokio::time::timeout(
            Duration::from_secs(5),
            done.wait_for(|status| {
                matches!(status, Cleanup::Retired | Cleanup::Unconfirmed { .. })
            }),
        )
        .await
        .map_err(|_| {
            "Terminal cleanup could not be confirmed. The terminal is still tracked; try Close Terminal again."
                .to_owned()
        })?
        .map_err(|_| "The native terminal closed without proving process cleanup.".to_owned())?;
        if let Cleanup::Unconfirmed { reason, .. } = &*terminal {
            return Err(reason.clone());
        }
    }
    Ok(())
}

pub async fn run_pty(
    terminal: u64,
    pty: Pty,
    mut streams: TerminalStreams,
    mut emit: impl FnMut(TerminalEvent) -> bool,
    publish: impl FnMut(Cleanup),
) -> String {
    let master = pty.master.get_ref().as_raw_fd();
    let child = pty.child;
    let leader = child.child.id().expect("PTY child is not reaped") as i32;
    let mut foreground = Foreground::default();
    let mut buffer = [0u8; CHUNK];
    let mut ticker = tokio::time::interval(SAMPLE);
    let mut reading = true;
    let mut exited = None;
    let mut pending = 0usize;
    let mut flush_at = None;
    let _ = emit(TerminalEvent::Ready { id: terminal });

    let reason = {
        let writer = write_master(&pty.master, &mut streams.input);
        tokio::pin!(writer);
        loop {
            let (credit, outstanding_len, sequences) = {
                let state = streams
                    .ack_state
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner());
                (
                    state.available_credit(),
                    state.outstanding_len(),
                    state.sequences(),
                )
            };
            let _ = sequences;
            let room = CHUNK.saturating_sub(pending).min(credit);
            let can_read = reading && room > 0 && outstanding_len < FRAME_LIMIT;
            let can_flush = pending > 0 && outstanding_len < FRAME_LIMIT;
            let deadline = if can_flush { flush_at } else { None };
            let flush = async move {
                if let Some(deadline) = deadline {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            };
            tokio::select! {
                biased;
                _ = streams.stop.wait_for(|stop| *stop != 0) => break "Terminal stopped".to_owned(),
                _ = ticker.tick() => {
                    let leader_exited = exited_without_reaping(leader as u32).unwrap_or(false);
                    foreground.sample(master);
                    {
                        let mut native = TerminalSize { cols: 0, rows: 0 }.native();
                        unsafe { libc::ioctl(master, libc::TIOCGWINSZ, &mut native) };
                        let (avail, seqs) = {
                            let state = streams
                                .ack_state
                                .lock()
                                .unwrap_or_else(|poison| poison.into_inner());
                            (state.available_credit(), state.sequences())
                        };
                        *streams
                            .observed
                            .lock()
                            .unwrap_or_else(|poison| poison.into_inner()) = TerminalObservation {
                            leader,
                            foreground: foreground.seen_pids(),
                            cols: native.ws_col,
                            rows: native.ws_row,
                            credit: avail,
                            sequences: seqs,
                        };
                    }
                    if leader_exited {
                        let deadline = *exited.get_or_insert_with(|| tokio::time::Instant::now() + HUP_GRACE);
                        if pending > 0 {
                            flush_at = Some(tokio::time::Instant::now());
                        }
                        if (!reading && pending == 0) || tokio::time::Instant::now() >= deadline {
                            break "Terminal process exited".to_owned();
                        }
                    }
                }
                _ = streams.ack_notify.notified() => {}
                size = streams.size.changed() => if size.is_ok() {
                    let winsize = streams.size.borrow_and_update().native();
                    unsafe { libc::ioctl(master, libc::TIOCSWINSZ, &winsize) };
                },
                result = &mut writer => {
                    break result.err().map_or_else(
                        || "Terminal input closed".into(),
                        |error| format!("Write terminal: {error}"),
                    );
                }
                _ = flush => {
                    let sequence = streams
                        .ack_state
                        .lock()
                        .unwrap_or_else(|poison| poison.into_inner())
                        .record_sent(pending);
                    if !emit(TerminalEvent::Output {
                        id: terminal,
                        sequence,
                        bytes: buffer[..pending].to_vec(),
                    }) {
                        break "The terminal renderer disconnected".to_owned();
                    }
                    pending = 0;
                    flush_at = None;
                }
                result = read_master(&pty.master, &mut buffer[pending..pending + room]), if can_read => {
                    match result {
                        Ok(0) => reading = false,
                        Ok(count) => {
                            streams
                                .ack_state
                                .lock()
                                .unwrap_or_else(|poison| poison.into_inner())
                                .charge_read(count);
                            pending += count;
                            let now = tokio::time::Instant::now();
                            let exhausted = pending == CHUNK || count == room;
                            if exhausted {
                                flush_at = Some(now);
                            } else {
                                flush_at.get_or_insert(now + BATCH);
                            }
                        }
                        Err(error) if error.raw_os_error() == Some(libc::EIO) => reading = false,
                        Err(error) => break format!("Read terminal: {error}"),
                    }
                }
            }
        }
    };

    retire_pty(
        child,
        pty.master,
        streams.emergency_master,
        foreground,
        &mut streams.stop,
        publish,
    )
    .await;
    reason
}

async fn retire_pty(
    child: OwnedChild,
    owned_master: AsyncFd<File>,
    emergency_master: Arc<Mutex<Option<i32>>>,
    mut foreground: Foreground,
    stop: &mut watch::Receiver<u64>,
    mut publish: impl FnMut(Cleanup),
) {
    let master = owned_master.get_ref().as_raw_fd();
    let leader = child.child.id().expect("PTY child is not reaped") as i32;
    publish(Cleanup::Retiring);
    foreground.sample(master);
    send_foreground(master, libc::SIGHUP);
    let deadline = tokio::time::Instant::now() + HUP_GRACE;
    while tokio::time::Instant::now() < deadline {
        if !foreground.unresolved(leader) && exited_without_reaping(leader as u32).unwrap_or(false)
        {
            break;
        }
        tokio::time::sleep(SAMPLE).await;
        foreground.sample(master);
    }
    let group = child.group.clone();
    wait_for_cleanup_proof(
        &mut foreground,
        stop,
        |foreground| foreground.sample(master),
        |reaped| {
            send_foreground(master, libc::SIGKILL);
            if !reaped {
                group.kill();
            }
        },
        child,
        |mut child| async move {
            let result = match tokio::time::timeout(Duration::from_secs(2), child.wait()).await {
                Ok(Ok(_)) => Ok(()),
                Ok(Err(error)) => Err((
                    format!("Could not reap the terminal leader: {error}"),
                    error.raw_os_error() != Some(libc::ECHILD),
                )),
                Err(_) => Err((
                    "The terminal leader did not exit within the cleanup wait.".into(),
                    true,
                )),
            };
            (child, result)
        },
        publish,
    )
    .await;
    *emergency_master
        .lock()
        .unwrap_or_else(|poison| poison.into_inner()) = None;
    drop(owned_master);
    while foreground.unresolved(leader) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

pub async fn wait_for_cleanup_proof<ChildHandle, Reap>(
    foreground: &mut Foreground,
    stop: &mut watch::Receiver<u64>,
    mut sample: impl FnMut(&mut Foreground),
    mut kill: impl FnMut(bool),
    mut child: ChildHandle,
    mut reap: impl FnMut(ChildHandle) -> Reap,
    mut publish: impl FnMut(Cleanup),
) where
    Reap: Future<Output = (ChildHandle, Result<(), (String, bool)>)>,
{
    let mut reaped = false;
    loop {
        let attempt = *stop.borrow_and_update();
        sample(foreground);
        kill(reaped);
        let wait_error = if reaped {
            None
        } else {
            let (owned, result) = reap(child).await;
            child = owned;
            match result {
                Ok(()) => {
                    reaped = true;
                    None
                }
                Err(error) => Some(error),
            }
        };
        foreground
            .uncertain
            .retain(|group| !confirmed_absent(-*group));
        let unconfirmed = wait_error.or_else(|| {
            foreground.needs_resample().then(|| {
                (
                    "The terminal foreground could not be observed; try Close Terminal again."
                        .into(),
                    true,
                )
            })
        });
        let Some((reason, retryable)) = unconfirmed else {
            break;
        };
        publish(Cleanup::Unconfirmed { reason, retryable });
        if !retryable {
            std::future::pending::<()>().await;
        }
        let retry = tokio::select! {
            result = stop.wait_for(|requested| *requested != attempt) => result.is_ok(),
            () = async {
                while foreground.uncertain.iter().any(|group| !confirmed_absent(-group)) {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }, if reaped && !foreground.missing_observation && !foreground.uncertain.is_empty() => {
                foreground.uncertain.clear();
                break;
            }
        };
        if !retry {
            std::future::pending::<()>().await;
        }
        publish(Cleanup::Retiring);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        future::ready,
    };

    #[tokio::test]
    async fn reap_retry_resamples_foreground_before_signaling_again() {
        let (request, mut stop) = watch::channel(1);
        let current_group = Cell::new(1);
        let trace = RefCell::new(Vec::new());
        let mut foreground = Foreground::default();
        let mut proof = std::pin::pin!(wait_for_cleanup_proof(
            &mut foreground,
            &mut stop,
            |_| trace.borrow_mut().push(("sample", current_group.get())),
            |_| trace.borrow_mut().push(("kill", current_group.get())),
            false,
            |waited| ready((
                true,
                if waited {
                    Ok(())
                } else {
                    Err(("transient wait failure".into(), true))
                },
            )),
            |status| if matches!(status, Cleanup::Unconfirmed { .. }) {
                trace
                    .borrow_mut()
                    .push(("unconfirmed", current_group.get()));
            },
        ));
        tokio::select! {
            biased;
            _ = &mut proof => panic!("a failed reap must not release the terminal"),
            () = ready(()) => {},
        }
        current_group.set(2);
        request.send_replace(2);
        proof.await;
        assert_eq!(
            *trace.borrow(),
            [
                ("sample", 1),
                ("kill", 1),
                ("unconfirmed", 1),
                ("sample", 2),
                ("kill", 2),
            ]
        );
    }

    #[test]
    fn competing_signal_cannot_use_group_id_after_reap_poll() {
        use std::{os::unix::process::ExitStatusExt, sync::mpsc::channel, thread};
        let group = ProcessGroup(Mutex::new(Some(7)));
        let (entered, wait) = channel();
        let (release, proceed) = channel();
        thread::scope(|scope| {
            let reap = scope.spawn(|| {
                group.poll_reap(move || {
                    entered.send(()).unwrap();
                    proceed.recv().unwrap();
                    Poll::Ready(Ok(ExitStatus::from_raw(0)))
                })
            });
            wait.recv().unwrap();
            let locked = group.0.try_lock().is_err();
            let stop = scope
                .spawn(|| group.signal_with(|_| panic!("would signal a reused process-group ID")));
            release.send(()).unwrap();
            assert!(locked, "wait may reap only under the group lock");
            assert!(matches!(reap.join().unwrap(), Poll::Ready(Ok(_))));
            stop.join().unwrap();
        });
    }
}
