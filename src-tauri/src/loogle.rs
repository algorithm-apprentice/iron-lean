use crate::{
    download_job::{collect_git_proxy_env, is_bidi_control, sanitize_output_line, ChildGroup},
    elan_manager::waitid_exited,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    env,
    io::{self, Read},
    os::unix::process::CommandExt,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const MAX_QUERY_BYTES: usize = 512;
const MAX_MODULE_BYTES: usize = 256;
const MAX_NAME_BYTES: usize = 512;
const MAX_TYPE_BYTES: usize = 1024;
const MAX_DOC_BYTES: usize = 2048;
const MAX_HEADER_OR_ERROR_BYTES: usize = 512;
const MAX_SUGGESTIONS: usize = 12;
const MAX_HITS: usize = 50;
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const STATUS_OVERHEAD_BYTES: usize = 16;
const STDERR_CAP_BYTES: usize = 64 * 1024;
const PROD_TIMEOUT: Duration = Duration::from_secs(25);
const TEST_TIMEOUT: Duration = Duration::from_secs(15);
const SUPERSEDE_WAIT_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LoogleHit {
    pub name: String,
    pub module: String,
    #[serde(rename = "type")]
    pub r#type: String,
    pub doc: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LoogleResult {
    pub query: String,
    pub count: Option<u64>,
    pub header: Option<String>,
    pub error: Option<String>,
    pub suggestions: Vec<String>,
    pub hits: Vec<LoogleHit>,
    pub truncated_hits: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LoogleOutcome {
    Completed { result: LoogleResult },
    Cancelled,
}

#[derive(Clone, Debug)]
pub enum LoogleEndpoint {
    Official,
    LoopbackTest(String),
}

struct ActiveLoogle {
    job: u32,
    cancelled: bool,
    child: Option<Arc<ChildGroup>>,
}

struct LoogleSlotState {
    latest: u32,
    closed: bool,
    early_cancelled: HashSet<u32>,
    active: Option<ActiveLoogle>,
}

#[derive(Clone)]
pub struct LoogleSlot {
    inner: Arc<(Mutex<LoogleSlotState>, Condvar)>,
}

impl Default for LoogleSlot {
    fn default() -> Self {
        Self::new()
    }
}

impl LoogleSlot {
    pub fn new() -> Self {
        Self {
            inner: Arc::new((
                Mutex::new(LoogleSlotState {
                    latest: 0,
                    closed: false,
                    early_cancelled: HashSet::new(),
                    active: None,
                }),
                Condvar::new(),
            )),
        }
    }

    pub fn cancel(&self, job: u32) {
        let (lock, cvar) = &*self.inner;
        let to_kill = {
            let mut state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
            if let Some(active) = state.active.as_mut() {
                if active.job == job {
                    active.cancelled = true;
                    active.child.clone()
                } else {
                    if job > state.latest && state.early_cancelled.len() < 64 {
                        state.early_cancelled.insert(job);
                    }
                    None
                }
            } else {
                if job > state.latest && state.early_cancelled.len() < 64 {
                    state.early_cancelled.insert(job);
                }
                None
            }
        };
        if let Some(group) = to_kill {
            group.kill_group_only();
        }
        cvar.notify_all();
    }

    pub fn close(&self) {
        let (lock, cvar) = &*self.inner;
        let to_kill = {
            let mut state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
            state.closed = true;
            state.early_cancelled.clear();
            if let Some(active) = state.active.as_mut() {
                active.cancelled = true;
                active.child.clone()
            } else {
                None
            }
        };
        if let Some(group) = to_kill {
            group.kill_group_only();
        }
        cvar.notify_all();
    }

    fn reserve_superseding(&self, job: u32) -> Result<Option<LoogleLease>, String> {
        let (lock, cvar) = &*self.inner;
        let deadline = Instant::now() + SUPERSEDE_WAIT_TIMEOUT;
        loop {
            let to_kill = {
                let mut state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
                if state.closed {
                    return Err("Iron Lean is closing.".into());
                }
                if state.early_cancelled.remove(&job) {
                    state.latest = state.latest.max(job);
                    return Ok(None);
                }
                if job <= state.latest {
                    return Ok(None);
                }
                if let Some(active) = state.active.as_mut() {
                    if active.job < job {
                        active.cancelled = true;
                        let group = active.child.clone();
                        // Record highest job so any intermediate waiter sees it was superseded.
                        state.latest = state.latest.max(job.saturating_sub(1));
                        Some(group)
                    } else {
                        return Ok(None);
                    }
                } else {
                    state.latest = job;
                    state.early_cancelled.retain(|&id| id > job);
                    state.active = Some(ActiveLoogle {
                        job,
                        cancelled: false,
                        child: None,
                    });
                    return Ok(Some(LoogleLease {
                        slot: self.clone(),
                        job,
                    }));
                }
            };

            if let Some(Some(group)) = to_kill {
                group.kill_group_only();
            }
            cvar.notify_all();

            let state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
            let now = Instant::now();
            if now >= deadline {
                return Err("Previous Loogle search did not cancel in time.".into());
            }
            if state.active.is_some()
                && !state.closed
                && job > state.latest
                && !state.early_cancelled.contains(&job)
            {
                let remaining = deadline.saturating_duration_since(now);
                let _ = cvar.wait_timeout(state, remaining);
            } else {
                drop(state);
            }
        }
    }
}

struct LoogleLease {
    slot: LoogleSlot,
    job: u32,
}

impl LoogleLease {
    fn is_cancelled(&self) -> bool {
        let (lock, _) = &*self.slot.inner;
        let state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
        if state.closed {
            return true;
        }
        match &state.active {
            Some(active) if active.job == self.job => active.cancelled,
            _ => true,
        }
    }

    fn attach(&self, group: Arc<ChildGroup>) -> bool {
        let (lock, _) = &*self.slot.inner;
        let mut state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
        if state.closed {
            return false;
        }
        if let Some(active) = state.active.as_mut() {
            if active.job == self.job && !active.cancelled {
                active.child = Some(group);
                return true;
            }
        }
        false
    }

    fn detach(&self) {
        let (lock, _) = &*self.slot.inner;
        let mut state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
        if let Some(active) = state.active.as_mut() {
            if active.job == self.job {
                active.child = None;
            }
        }
    }
}

impl Drop for LoogleLease {
    fn drop(&mut self) {
        let (lock, cvar) = &*self.slot.inner;
        let child = {
            let mut state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
            match &mut state.active {
                Some(active) if active.job == self.job => active.child.take(),
                _ => None,
            }
        };
        if let Some(group) = child {
            let _ = group.kill_and_reap();
        }
        {
            let mut state = lock.lock().unwrap_or_else(|poison| poison.into_inner());
            if state.active.as_ref().is_some_and(|a| a.job == self.job) {
                state.active = None;
            }
        }
        cvar.notify_all();
    }
}

struct AttachedLoogleChild<'a> {
    lease: &'a LoogleLease,
    group: Arc<ChildGroup>,
}

impl<'a> AttachedLoogleChild<'a> {
    fn attach(lease: &'a LoogleLease, group: Arc<ChildGroup>) -> Option<Self> {
        if !lease.attach(Arc::clone(&group)) {
            let _ = group.kill_and_reap();
            return None;
        }
        Some(Self { lease, group })
    }
}

impl Drop for AttachedLoogleChild<'_> {
    fn drop(&mut self) {
        self.lease.detach();
        let _ = self.group.kill_and_reap();
    }
}

pub fn validate_loogle_query(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a Loogle query to search.".into());
    }
    if trimmed.len() > MAX_QUERY_BYTES {
        return Err("Loogle query exceeds the 512-byte limit.".into());
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || is_bidi_control(ch))
    {
        return Err("Loogle query contains unsupported control characters.".into());
    }
    Ok(trimmed.to_owned())
}

pub fn percent_encode_rfc3986(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn build_loogle_doc_url(module: &str, name: &str) -> Result<String, String> {
    if module.is_empty() || module.len() > MAX_MODULE_BYTES {
        return Err("Invalid Lean module name.".into());
    }
    for segment in module.split('.') {
        if segment.is_empty()
            || !segment
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            return Err("Invalid Lean module name.".into());
        }
    }
    if name.is_empty() || name.len() > MAX_NAME_BYTES {
        return Err("Invalid Lean declaration name.".into());
    }
    if name
        .chars()
        .any(|ch| ch.is_control() || is_bidi_control(ch) || ch.is_whitespace())
    {
        return Err("Invalid Lean declaration name.".into());
    }
    let module_path = module.replace('.', "/");
    let encoded_name = percent_encode_rfc3986(name);
    Ok(format!(
        "https://leanprover-community.github.io/mathlib4_docs/{module_path}.html#{encoded_name}"
    ))
}

pub fn validate_test_loogle_url(raw: &str) -> Result<String, String> {
    let Some(rest) = raw.strip_prefix("http://127.0.0.1:") else {
        return Err(
            "IRON_LEAN_TEST_LOOGLE_URL must start with http://127.0.0.1:<port>/json.".into(),
        );
    };
    let Some((port_str, path)) = rest.split_once('/') else {
        return Err("IRON_LEAN_TEST_LOOGLE_URL must use path /json.".into());
    };
    if path != "json" {
        return Err("IRON_LEAN_TEST_LOOGLE_URL must use exact path /json.".into());
    }
    if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err("IRON_LEAN_TEST_LOOGLE_URL has an invalid port.".into());
    }
    let port: u16 = port_str
        .parse()
        .map_err(|_| "IRON_LEAN_TEST_LOOGLE_URL has an invalid port.".to_owned())?;
    if port == 0 {
        return Err("IRON_LEAN_TEST_LOOGLE_URL port must be 1..=65535.".into());
    }
    Ok(format!("http://127.0.0.1:{port}/json"))
}

pub fn current_loogle_endpoint() -> Result<LoogleEndpoint, String> {
    if cfg!(feature = "e2e") {
        if let Some(raw) = env::var_os("IRON_LEAN_TEST_LOOGLE_URL").filter(|v| !v.is_empty()) {
            let text = raw
                .into_string()
                .map_err(|_| "IRON_LEAN_TEST_LOOGLE_URL must be valid UTF-8.".to_owned())?;
            return Ok(LoogleEndpoint::LoopbackTest(validate_test_loogle_url(
                &text,
            )?));
        }
    }
    Ok(LoogleEndpoint::Official)
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    const ELLIPSIS: &str = "…";
    if max_bytes < ELLIPSIS.len() {
        let mut end = max_bytes;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        return text[..end].to_owned();
    }
    let mut end = max_bytes - ELLIPSIS.len();
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{ELLIPSIS}", &text[..end])
}

fn sanitize_multiline(raw: &str, max_bytes: usize) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let cleaned: Vec<String> = normalized
        .split('\n')
        .map(|line| sanitize_output_line(&line.replace('\t', " ")))
        .collect();
    let trimmed = cleaned.join("\n").trim().to_owned();
    truncate_utf8(&trimmed, max_bytes)
}

fn sanitize_single_line(raw: &str, max_bytes: usize) -> String {
    let normalized = raw.replace(['\r', '\n', '\t'], " ");
    let collapsed = sanitize_output_line(&normalized)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    truncate_utf8(collapsed.trim(), max_bytes)
}

#[derive(Deserialize)]
struct RawLoogleHit {
    #[serde(default)]
    name: String,
    #[serde(default)]
    module: String,
    #[serde(default, rename = "type")]
    r#type: String,
    #[serde(default)]
    doc: Option<String>,
}

#[derive(Deserialize)]
struct RawLoogleResponse {
    #[serde(default)]
    count: Option<u64>,
    #[serde(default)]
    header: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    suggestions: Option<Vec<String>>,
    #[serde(default)]
    hits: Option<Vec<RawLoogleHit>>,
}

fn parse_loogle_json(query: &str, body: &[u8]) -> Result<LoogleResult, String> {
    let parsed: RawLoogleResponse = serde_json::from_slice(body)
        .map_err(|error| format!("Loogle returned invalid JSON: {error}"))?;
    let header = parsed
        .header
        .map(|h| sanitize_multiline(&h, MAX_HEADER_OR_ERROR_BYTES))
        .filter(|h| !h.is_empty());
    let error = parsed
        .error
        .map(|e| sanitize_multiline(&e, MAX_HEADER_OR_ERROR_BYTES))
        .filter(|e| !e.is_empty());
    let suggestions: Vec<String> = parsed
        .suggestions
        .unwrap_or_default()
        .into_iter()
        .take(MAX_SUGGESTIONS)
        .map(|s| sanitize_single_line(&s, MAX_QUERY_BYTES))
        .filter(|s| !s.is_empty())
        .collect();
    let raw_hits = parsed.hits.unwrap_or_default();
    let truncated_hits = raw_hits.len() > MAX_HITS;
    let hits: Vec<LoogleHit> = raw_hits
        .into_iter()
        .take(MAX_HITS)
        .filter_map(|hit| {
            let name = sanitize_single_line(&hit.name, MAX_NAME_BYTES);
            let module = sanitize_single_line(&hit.module, MAX_MODULE_BYTES);
            if name.is_empty() || module.is_empty() {
                return None;
            }
            let r#type = sanitize_multiline(&hit.r#type, MAX_TYPE_BYTES);
            let doc = hit
                .doc
                .map(|d| sanitize_multiline(&d, MAX_DOC_BYTES))
                .filter(|d| !d.is_empty());
            Some(LoogleHit {
                name,
                module,
                r#type,
                doc,
            })
        })
        .collect();

    Ok(LoogleResult {
        query: query.to_owned(),
        count: parsed.count,
        header,
        error,
        suggestions,
        hits,
        truncated_hits,
    })
}

pub fn search_loogle_with(
    job: u32,
    raw_query: &str,
    endpoint: &LoogleEndpoint,
    slot: &LoogleSlot,
) -> Result<LoogleOutcome, String> {
    let query = validate_loogle_query(raw_query)?;
    let Some(lease) = slot.reserve_superseding(job)? else {
        return Ok(LoogleOutcome::Cancelled);
    };

    let encoded = percent_encode_rfc3986(&query);
    let user_agent = format!("iron-lean/{}", env!("CARGO_PKG_VERSION"));
    let (url, is_test, timeout) = match endpoint {
        LoogleEndpoint::Official => (
            format!("https://loogle.lean-lang.org/json?q={encoded}"),
            false,
            PROD_TIMEOUT,
        ),
        LoogleEndpoint::LoopbackTest(base) => (format!("{base}?q={encoded}"), true, TEST_TIMEOUT),
    };

    let mut cmd = Command::new("/usr/bin/curl");
    cmd.env_clear()
        .env("HOME", "/var/empty")
        .env("LC_ALL", "C")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);

    if is_test {
        cmd.env("NO_PROXY", "127.0.0.1").args([
            "--disable",
            "--no-netrc",
            "--proto",
            "=http",
            "--max-redirs",
            "0",
            "--connect-timeout",
            "5",
            "--max-time",
            "10",
            "--max-filesize",
            "2097152",
            "-sS",
            "-H",
            "Accept: application/json",
            "-H",
            &format!("User-Agent: {user_agent}"),
            "--write-out",
            "\n%{http_code}",
            "--",
            &url,
        ]);
    } else {
        let proxy_env =
            collect_git_proxy_env(|key| env::var_os(key)).map_err(|error| error.to_string())?;
        for (k, v) in proxy_env {
            cmd.env(k, v);
        }
        cmd.args([
            "--disable",
            "--no-netrc",
            "--proto",
            "=https",
            "--tlsv1.2",
            "--max-redirs",
            "0",
            "--connect-timeout",
            "10",
            "--max-time",
            "20",
            "--max-filesize",
            "2097152",
            "-sS",
            "-H",
            "Accept: application/json",
            "-H",
            &format!("User-Agent: {user_agent}"),
            "--write-out",
            "\n%{http_code}",
            "--",
            &url,
        ]);
    }

    let mut child = cmd
        .spawn()
        .map_err(|error| format!("Could not start Loogle search: {error}"))?;
    let pid = child.id() as libc::pid_t;
    let mut stdout = child.stdout.take().ok_or("Missing stdout pipe.")?;
    let mut stderr = child.stderr.take().ok_or("Missing stderr pipe.")?;
    let group = Arc::new(ChildGroup::new(child));
    let Some(attached) = AttachedLoogleChild::attach(&lease, Arc::clone(&group)) else {
        return Ok(LoogleOutcome::Cancelled);
    };

    let limit = MAX_RESPONSE_BYTES + STATUS_OVERHEAD_BYTES;
    let reader_failed = Arc::new(AtomicBool::new(false));
    let reader_failed_bg = Arc::clone(&reader_failed);
    let group_bg = Arc::clone(&group);
    let out_handle = thread::spawn(move || -> Result<Vec<u8>, String> {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 16 * 1024];
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    if buf.len().saturating_add(n) > limit {
                        reader_failed_bg.store(true, Ordering::Release);
                        group_bg.kill_group_only();
                        return Err("Loogle response exceeded the 2 MiB maximum size limit.".into());
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => {
                    reader_failed_bg.store(true, Ordering::Release);
                    group_bg.kill_group_only();
                    return Err(format!("Reading Loogle response failed: {error}"));
                }
            }
        }
        Ok(buf)
    });

    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr
            .by_ref()
            .take(STDERR_CAP_BYTES as u64)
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
            return Ok(LoogleOutcome::Cancelled);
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
                    return Err("Loogle search timed out.".into());
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                drop(attached);
                let _ = out_handle.join();
                let _ = err_handle.join();
                if lease.is_cancelled() {
                    return Ok(LoogleOutcome::Cancelled);
                }
                return Err(format!("Loogle search failed: {error}"));
            }
        }
    }

    let status = group.wait_and_sweep();
    drop(attached);
    let out_res = out_handle
        .join()
        .map_err(|_| "Loogle reader thread panicked.".to_owned())?;
    let err_bytes = err_handle.join().unwrap_or_default();

    if lease.is_cancelled() {
        return Ok(LoogleOutcome::Cancelled);
    }

    // Surface size-limit error BEFORE curl's non-zero SIGPIPE exit status!
    let raw = out_res?;
    let status = status.map_err(|error| format!("Loogle search failed: {error}"))?;
    if !status.success() {
        if status.code() == Some(63) {
            return Err("Loogle response exceeded the 2 MiB maximum size limit.".into());
        }
        let detail = sanitize_single_line(&String::from_utf8_lossy(&err_bytes), 512);
        return Err(if detail.is_empty() {
            format!("Loogle search failed with {status}.")
        } else {
            format!("Loogle search failed: {detail}")
        });
    }

    // Split trailing `\n<http_code>` written by `--write-out "\n%{http_code}"`.
    let Some(split_pos) = raw.iter().rposition(|&b| b == b'\n') else {
        return Err("Loogle response was missing HTTP status.".into());
    };
    let body = &raw[..split_pos];
    if body.len() > MAX_RESPONSE_BYTES {
        return Err("Loogle response exceeded the 2 MiB maximum size limit.".into());
    }
    let code_str = std::str::from_utf8(&raw[split_pos + 1..])
        .unwrap_or("")
        .trim();
    let http_code: u16 = code_str
        .parse()
        .map_err(|_| "Loogle returned an invalid HTTP status code.".to_owned())?;

    if http_code == 200 {
        return Ok(LoogleOutcome::Completed {
            result: parse_loogle_json(&query, body)?,
        });
    }

    // Surface structured Loogle JSON errors (e.g., HTTP 503 load-shedding) when present!
    if let Ok(parsed) = parse_loogle_json(&query, body) {
        if parsed.error.is_some() {
            return Ok(LoogleOutcome::Completed { result: parsed });
        }
    }
    Err(format!("Loogle request failed (HTTP {http_code})."))
}
