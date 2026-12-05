use crate::workspace::CONFIGURATION_FILES;
use std::{
    collections::HashSet,
    ffi::OsString,
    io,
    path::Path,
    process::{Child, ExitStatus},
    sync::{Arc, Mutex},
};
use tauri::Url;
use tokio::sync::watch;

const MAX_URL_BYTES: usize = 2048;
const MAX_PROGRESS_BYTES: usize = 256;
const PROXY_ENV_KEYS: [&str; 6] = [
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
];

fn invalid(message: &str) -> io::Error {
    io::Error::other(message)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CloneUrl {
    Https(String),
    File(String),
}

impl CloneUrl {
    pub fn as_str(&self) -> &str {
        match self {
            Self::Https(url) | Self::File(url) => url,
        }
    }

    pub fn is_file(&self) -> bool {
        matches!(self, Self::File(_))
    }
}

pub fn validate_download_folder_name(name: &str) -> io::Result<()> {
    if name.is_empty()
        || name.len() > 64
        || !name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        || name.ends_with('.')
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return Err(invalid(
            "Use 1 to 64 ASCII letters, digits, hyphens, underscores, or dots, starting with a letter or digit and not ending with a dot.",
        ));
    }
    if CONFIGURATION_FILES
        .iter()
        .any(|marker| name.eq_ignore_ascii_case(marker))
    {
        return Err(invalid(
            "Choose a folder name other than a Lean configuration file name.",
        ));
    }
    Ok(())
}

fn check_raw_url_structure(trimmed: &str) -> io::Result<&str> {
    if trimmed.is_empty() || trimmed.len() > MAX_URL_BYTES {
        return Err(invalid(
            "Enter an HTTPS Git repository URL (up to 2,048 bytes).",
        ));
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(invalid(
            "Repository URLs cannot contain whitespace or control characters.",
        ));
    }
    if trimmed.contains(['\\', '?', '#']) {
        return Err(invalid(
            "Repository URLs cannot contain backslashes, query parameters, or fragments.",
        ));
    }
    Ok(trimmed)
}

fn check_raw_path_segments(raw_path: &str) -> io::Result<()> {
    let trimmed = raw_path.trim_end_matches('/');
    if trimmed.is_empty() || !trimmed.starts_with('/') {
        return Err(invalid("Enter a repository URL with a repository path."));
    }
    let body = &trimmed[1..];
    if body.is_empty() {
        return Err(invalid("Enter a repository URL with a repository path."));
    }
    for segment in body.split('/') {
        if segment.is_empty() || matches!(segment, "." | "..") {
            return Err(invalid(
                "Repository URLs cannot contain empty or relative path segments.",
            ));
        }
        let lower = segment.to_ascii_lowercase();
        if ["%2e", "%2f", "%5c", "%00"]
            .iter()
            .any(|needle| lower.contains(needle))
        {
            return Err(invalid(
                "Repository URLs cannot contain encoded path separators, dots, or NUL bytes.",
            ));
        }
    }
    Ok(())
}

pub fn validate_clone_url(raw: &str) -> io::Result<String> {
    let trimmed = check_raw_url_structure(raw.trim())?;
    let Some(rest) = trimmed
        .get(..8)
        .filter(|prefix| prefix.eq_ignore_ascii_case("https://"))
        .map(|_| &trimmed[8..])
    else {
        return Err(invalid("Only https:// Git repository URLs are supported."));
    };
    let Some((authority, path_rest)) = rest.split_once('/') else {
        return Err(invalid(
            "Enter an HTTPS repository URL with a repository path.",
        ));
    };
    if authority.is_empty() || authority.contains('@') {
        return Err(invalid(
            "Enter an HTTPS repository URL with a host and no embedded credentials.",
        ));
    }
    check_raw_path_segments(&format!("/{path_rest}"))?;
    let parsed = Url::parse(trimmed).map_err(|_| invalid("Invalid HTTPS repository URL."))?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.host_str().is_some_and(|host| !host.is_empty())
    {
        return Err(invalid(
            "Enter an HTTPS repository URL without credentials, query parameters, or fragments.",
        ));
    }
    if parsed
        .path_segments()
        .is_none_or(|mut segments| !segments.any(|segment| !segment.is_empty()))
    {
        return Err(invalid(
            "Enter an HTTPS repository URL with a repository path.",
        ));
    }
    Ok(parsed.into())
}

pub fn validate_clone_url_with_file_root(
    raw: &str,
    allowed_file_root: Option<&Path>,
) -> io::Result<CloneUrl> {
    let trimmed = check_raw_url_structure(raw.trim())?;
    if let Some(root) = allowed_file_root {
        if trimmed
            .get(..7)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file://"))
        {
            let rest = &trimmed[7..];
            if !rest.starts_with('/') || rest.contains('@') {
                return Err(invalid(
                    "Offline test repository URLs must be local file paths without a host.",
                ));
            }
            check_raw_path_segments(rest)?;
            let parsed =
                Url::parse(trimmed).map_err(|_| invalid("Invalid file repository URL."))?;
            if parsed.scheme() != "file"
                || parsed.host_str().is_some()
                || !parsed.username().is_empty()
                || parsed.password().is_some()
                || parsed.query().is_some()
                || parsed.fragment().is_some()
            {
                return Err(invalid("Invalid local test repository URL."));
            }
            let target = parsed
                .to_file_path()
                .map_err(|()| invalid("Invalid local test repository path."))?;
            let canonical_root = root.canonicalize()?;
            if !canonical_root.is_dir() {
                return Err(invalid("Configured test clone root is not a directory."));
            }
            let canonical_target = target.canonicalize()?;
            if !canonical_target.starts_with(&canonical_root) {
                return Err(invalid(
                    "The local test repository is outside the allowed test root.",
                ));
            }
            let canonical_url = Url::from_file_path(&canonical_target)
                .map_err(|()| invalid("Invalid canonical test repository URL."))?;
            return Ok(CloneUrl::File(canonical_url.into()));
        }
    }
    validate_clone_url(trimmed).map(CloneUrl::Https)
}

fn validate_proxy_value(key: &str, value: &str) -> io::Result<()> {
    if value.is_empty() {
        return Ok(());
    }
    if value.len() > MAX_URL_BYTES
        || value
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
        || value.contains('\\')
    {
        return Err(invalid(&format!("Invalid proxy setting in {key}.")));
    }
    if key.eq_ignore_ascii_case("NO_PROXY") {
        return Ok(());
    }
    if value.contains("://") {
        let parsed =
            Url::parse(value).map_err(|_| invalid(&format!("Invalid proxy URL in {key}.")))?;
        if !matches!(
            parsed.scheme(),
            "http" | "https" | "socks4" | "socks4a" | "socks5" | "socks5h"
        ) || !parsed.host_str().is_some_and(|host| !host.is_empty())
            || parsed.query().is_some()
            || parsed.fragment().is_some()
            || !matches!(parsed.path(), "" | "/")
        {
            return Err(invalid(&format!("Unsupported proxy URL in {key}.")));
        }
        return Ok(());
    }
    if value.contains(['/', '?', '#', '@']) {
        return Err(invalid(&format!("Invalid proxy authority in {key}.")));
    }
    let parsed = Url::parse(&format!("http://{value}"))
        .map_err(|_| invalid(&format!("Invalid proxy authority in {key}.")))?;
    if !parsed.host_str().is_some_and(|host| !host.is_empty())
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !matches!(parsed.path(), "" | "/")
    {
        return Err(invalid(&format!("Invalid proxy authority in {key}.")));
    }
    Ok(())
}

pub fn collect_git_proxy_env(
    lookup: impl Fn(&str) -> Option<OsString>,
) -> io::Result<Vec<(&'static str, String)>> {
    let mut forwarded = Vec::new();
    for key in PROXY_ENV_KEYS {
        let Some(raw) = lookup(key) else {
            continue;
        };
        let value = raw
            .into_string()
            .map_err(|_| invalid(&format!("Invalid non-UTF-8 proxy setting in {key}.")))?;
        validate_proxy_value(key, &value)?;
        forwarded.push((key, value));
    }
    Ok(forwarded)
}

pub fn is_bidi_control(ch: char) -> bool {
    matches!(
        ch,
        '\u{061C}' | '\u{200E}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
    )
}

pub fn strip_terminal_sequences(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == 0x1b {
            index += 1;
            if index >= bytes.len() {
                break;
            }
            match bytes[index] {
                b'[' => {
                    index += 1;
                    while index < bytes.len() && !(0x40..=0x7e).contains(&bytes[index]) {
                        index += 1;
                    }
                    if index < bytes.len() {
                        index += 1;
                    }
                }
                b']' => {
                    index += 1;
                    while index < bytes.len() {
                        if bytes[index] == 0x07 {
                            index += 1;
                            break;
                        }
                        if bytes[index] == 0x1b && bytes.get(index + 1) == Some(&b'\\') {
                            index += 2;
                            break;
                        }
                        index += 1;
                    }
                }
                _ => {
                    if bytes[index].is_ascii() {
                        index += 1;
                    }
                }
            }
            continue;
        }
        let ch = raw[index..].chars().next().unwrap();
        index += ch.len_utf8();
        if !ch.is_control() && !is_bidi_control(ch) {
            out.push(ch);
        }
    }
    out
}

pub fn redact_credentials(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(pos) = rest.find("://") {
        let prefix_end = pos + 3;
        out.push_str(&rest[..prefix_end]);
        let after = &rest[prefix_end..];
        let token_end = after
            .find(|ch: char| ch.is_whitespace() || matches!(ch, '\'' | '"' | '<' | '>' | ')' | ']'))
            .unwrap_or(after.len());
        let token = &after[..token_end];
        let authority_end = token.find(['/', '?', '#']).unwrap_or(token.len());
        let authority = &token[..authority_end];
        if let Some(at) = authority.rfind('@') {
            out.push_str("[redacted]@");
            out.push_str(&token[at + 1..]);
        } else {
            out.push_str(token);
        }
        rest = &after[token_end..];
    }
    out.push_str(rest);
    out
}

pub fn sanitize_output_line(raw: &str) -> String {
    let stripped = strip_terminal_sequences(raw);
    let redacted = redact_credentials(&stripped);
    redacted.trim_end().to_owned()
}

pub fn sanitize_progress_line(raw: &str) -> String {
    let stripped = strip_terminal_sequences(raw);
    let redacted = redact_credentials(&stripped);
    let collapsed = redacted.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.len() <= MAX_PROGRESS_BYTES {
        return collapsed;
    }
    let mut end = MAX_PROGRESS_BYTES;
    while end > 0 && !collapsed.is_char_boundary(end) {
        end -= 1;
    }
    collapsed[..end].to_owned()
}

pub struct ChildGroup {
    pid: u32,
    child: Mutex<Option<Child>>,
}

impl ChildGroup {
    pub fn new(child: Child) -> Self {
        let pid = child.id();
        Self {
            pid,
            child: Mutex::new(Some(child)),
        }
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn is_alive(&self) -> bool {
        self.child
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .is_some()
    }

    pub fn kill_group_only(&self) {
        let guard = self
            .child
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(child) = guard.as_ref() {
            let pid = child.id() as libc::pid_t;
            // Child stays unreaped here so PGID remains pinned until waitid joins.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
                libc::kill(pid, libc::SIGKILL);
            }
        }
    }

    pub fn kill_and_reap(&self) -> Option<ExitStatus> {
        let mut guard = self
            .child
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let mut child = guard.take()?;
        let pid = child.id() as libc::pid_t;
        // Signal both the process group and direct child before reaping so PGID stays pinned.
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
            libc::kill(pid, libc::SIGKILL);
        }
        child.wait().ok()
    }

    pub fn wait_and_sweep(&self) -> io::Result<ExitStatus> {
        let mut guard = self
            .child
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let Some(mut child) = guard.take() else {
            return Err(invalid("The process was terminated."));
        };
        let pid = child.id() as libc::pid_t;
        // Sweep any lingering grandchild while git is still unreaped and pins its PGID.
        unsafe { libc::kill(-pid, libc::SIGKILL) };
        child.wait()
    }
}

impl Drop for ChildGroup {
    fn drop(&mut self) {
        let _ = self.kill_and_reap();
    }
}

enum SlotPhase {
    Idle {
        latest: u32,
    },
    Active {
        job: u32,
        cancelling: bool,
        published: bool,
        cancel: watch::Sender<bool>,
        child: Option<Arc<ChildGroup>>,
    },
    Internal {
        latest: u32,
    },
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReserveError {
    Cancelled,
    Busy,
    Stale,
    Closed,
}

impl ReserveError {
    pub fn message(self) -> &'static str {
        match self {
            Self::Cancelled => "The job was cancelled.",
            Self::Busy => "Another job is already in progress.",
            Self::Stale => "The job request is no longer active.",
            Self::Closed => "Iron Lean is closing.",
        }
    }
}

struct SlotState {
    phase: SlotPhase,
    early_cancelled: HashSet<u32>,
}

#[derive(Clone)]
pub struct DownloadSlot {
    state: Arc<Mutex<SlotState>>,
}

impl Default for DownloadSlot {
    fn default() -> Self {
        Self::new()
    }
}

impl DownloadSlot {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(SlotState {
                phase: SlotPhase::Idle { latest: 0 },
                early_cancelled: HashSet::new(),
            })),
        }
    }

    pub fn is_busy(&self) -> bool {
        self.state.lock().map_or(true, |state| {
            matches!(
                state.phase,
                SlotPhase::Active { .. } | SlotPhase::Internal { .. }
            )
        })
    }

    pub fn reserve_internal(&self) -> Result<InternalLease, ReserveError> {
        let mut state = self.state.lock().map_err(|_| ReserveError::Closed)?;
        match state.phase {
            SlotPhase::Closed => Err(ReserveError::Closed),
            SlotPhase::Active { .. } | SlotPhase::Internal { .. } => Err(ReserveError::Busy),
            SlotPhase::Idle { latest } => {
                state.phase = SlotPhase::Internal { latest };
                Ok(InternalLease { slot: self.clone() })
            }
        }
    }

    pub fn reserve_checked(&self, job: u32) -> Result<DownloadLease, ReserveError> {
        let mut state = self.state.lock().map_err(|_| ReserveError::Closed)?;
        match state.phase {
            SlotPhase::Closed => Err(ReserveError::Closed),
            SlotPhase::Active { .. } | SlotPhase::Internal { .. } => Err(ReserveError::Busy),
            SlotPhase::Idle { latest } => {
                if state.early_cancelled.remove(&job) {
                    state.phase = SlotPhase::Idle {
                        latest: latest.max(job),
                    };
                    return Err(ReserveError::Cancelled);
                }
                if job <= latest {
                    return Err(ReserveError::Stale);
                }
                state.early_cancelled.retain(|&id| id > job);
                let (cancel, _) = watch::channel(false);
                state.phase = SlotPhase::Active {
                    job,
                    cancelling: false,
                    published: false,
                    cancel,
                    child: None,
                };
                Ok(DownloadLease {
                    slot: self.clone(),
                    job,
                })
            }
        }
    }

    pub fn reserve(&self, job: u32) -> Result<DownloadLease, &'static str> {
        self.reserve_checked(job).map_err(|error| match error {
            ReserveError::Busy => "Another Lean project download is already in progress.",
            ReserveError::Closed => "Iron Lean is closing.",
            ReserveError::Cancelled | ReserveError::Stale => {
                "The download request is no longer active."
            }
        })
    }

    pub fn cancel(&self, job: u32) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let mut record_early = false;
        match &mut state.phase {
            SlotPhase::Idle { latest } if job > *latest => {
                *latest = job;
                record_early = true;
            }
            SlotPhase::Internal { latest } if job > *latest => {
                record_early = true;
            }
            SlotPhase::Active {
                job: current,
                cancelling,
                published,
                cancel,
                ..
            } => {
                if *current == job && !*published {
                    *cancelling = true;
                    let _ = cancel.send(true);
                } else if job > *current {
                    record_early = true;
                }
            }
            _ => {}
        }
        if record_early && state.early_cancelled.len() < 64 {
            state.early_cancelled.insert(job);
        }
    }

    pub fn close(&self) {
        let child = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            let taken = match &mut state.phase {
                SlotPhase::Active {
                    cancelling,
                    cancel,
                    child,
                    ..
                } => {
                    *cancelling = true;
                    let _ = cancel.send(true);
                    child.take()
                }
                _ => None,
            };
            state.phase = SlotPhase::Closed;
            state.early_cancelled.clear();
            taken
        };
        if let Some(group) = child {
            let _ = group.kill_and_reap();
        }
    }
}

pub struct DownloadLease {
    slot: DownloadSlot,
    job: u32,
}

impl DownloadLease {
    pub fn job(&self) -> u32 {
        self.job
    }

    pub fn cancel_receiver(&self) -> watch::Receiver<bool> {
        let state = self
            .slot
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        match &state.phase {
            SlotPhase::Active { job, cancel, .. } if *job == self.job => cancel.subscribe(),
            _ => {
                let (_, receiver) = watch::channel(true);
                receiver
            }
        }
    }

    pub fn is_cancelled(&self) -> bool {
        let state = self
            .slot
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        match &state.phase {
            SlotPhase::Active {
                job, cancelling, ..
            } if *job == self.job => *cancelling,
            _ => true,
        }
    }

    pub fn attach(&self, group: Arc<ChildGroup>) -> bool {
        let mut state = self
            .slot
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        match &mut state.phase {
            SlotPhase::Active {
                job,
                cancelling,
                child,
                ..
            } if *job == self.job && !*cancelling => {
                *child = Some(group);
                true
            }
            _ => false,
        }
    }

    pub fn detach_child(&self) {
        let mut state = self
            .slot
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let SlotPhase::Active { job, child, .. } = &mut state.phase {
            if *job == self.job {
                *child = None;
            }
        }
    }

    pub fn begin_publish(&self) -> bool {
        let mut state = self
            .slot
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        match &mut state.phase {
            SlotPhase::Active {
                job,
                cancelling,
                published,
                ..
            } if *job == self.job && !*cancelling => {
                *published = true;
                true
            }
            _ => false,
        }
    }
}

impl Drop for DownloadLease {
    fn drop(&mut self) {
        let child = {
            let mut state = self
                .slot
                .state
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            match &mut state.phase {
                SlotPhase::Active { job, child, .. } if *job == self.job => child.take(),
                _ => None,
            }
        };
        if let Some(group) = child {
            let _ = group.kill_and_reap();
        }
        // Only release the slot to Idle after teardown finishes (and preserve Closed).
        let mut state = self
            .slot
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let SlotPhase::Active { job, .. } = &state.phase {
            if *job == self.job {
                state.phase = SlotPhase::Idle { latest: self.job };
            }
        }
    }
}

pub struct InternalLease {
    slot: DownloadSlot,
}

impl Drop for InternalLease {
    fn drop(&mut self) {
        let mut state = self
            .slot
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let SlotPhase::Internal { latest } = state.phase {
            state.phase = SlotPhase::Idle { latest };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::process::CommandExt,
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };

    fn wait_pid_gone(pid: libc::pid_t) {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if unsafe { libc::kill(pid, 0) } == -1
                && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
            {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("process {pid} still alive");
    }

    #[test]
    fn dropping_child_group_kills_and_reaps_process_group_including_grandchild() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pids");
        let mut cmd = Command::new("/bin/sh");
        cmd.args([
            "-c",
            &format!(
                "/bin/sleep 30 & child=$!; printf '%s %s' $$ \"$child\" > '{}'; wait",
                pid_file.display()
            ),
        ])
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
        let group = ChildGroup::new(cmd.spawn().unwrap());
        let deadline = Instant::now() + Duration::from_secs(3);
        let pids: Vec<libc::pid_t> = loop {
            if let Ok(text) = fs::read_to_string(&pid_file) {
                let parts: Vec<_> = text
                    .split_whitespace()
                    .filter_map(|p| p.parse::<libc::pid_t>().ok())
                    .collect();
                if parts.len() == 2 {
                    break parts;
                }
            }
            assert!(Instant::now() < deadline, "pids were not recorded");
            thread::sleep(Duration::from_millis(20));
        };
        drop(group);
        for pid in pids {
            wait_pid_gone(pid);
        }
    }
}
