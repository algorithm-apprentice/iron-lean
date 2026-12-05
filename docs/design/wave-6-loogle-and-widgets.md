# Wave 6: Loogle Search and Isolated ProofWidgets

**Status:** Slice **6A** (Loogle Search) implemented, verified (`npm run check`, `tests/native/proof.mjs --loogle`, and live `https://loogle.lean-lang.org/json` query for `Nat.add_comm` returning 14 hits), and passed independent design and code reviews; slice **6B** (isolated ProofWidgets) next (`docs/design/official-extension-roadmap.md` Wave 6).

Wave 6 brings parity for official Lean 4 declaration search (`lean4.loogle.search` / LoogleView) and official ProofWidgets / InfoView widget interactions while preserving Iron Lean's security invariants:

- Remote Loogle queries go strictly to the fixed official endpoint (`https://loogle.lean-lang.org/json`) and **only** after explicit user submission (never automatically on open, typing, or cursor movement).
- Documentation links constructed from Loogle hits are built natively in Rust against the fixed HTTPS Mathlib4 docs root (`https://leanprover-community.github.io/mathlib4_docs/`).
- Project widget JavaScript (Slice **6B**) runs strictly in a separate origin-isolated execution environment (`iron-lean-widget:` custom protocol + sandboxed iframe without `allow-same-origin` or Tauri IPC) communicating over a narrow, lease-checked bridge; main workbench CSP (`script-src 'self'`) is never weakened, and normal goals/diagnostics continue working when widgets are disabled.

| Slice | Scope |
| --- | --- |
| **6A** | Loogle search (`lean-loogle-search`): `#loogle-dialog`, selected-text prefill without auto-submit, Unicode abbreviation input, bounded session history, clickable suggestions, sanitized results, Copy/Insert Name, and verified Mathlib4 docs links. |
| **6B** | Origin-isolated ProofWidgets sandbox (`iron-lean-widget:`), widget enablement preference, scoped `MessageChannel` / `postMessage` RPC & editor bridge, widget selection state, and real Lean 4.36 ProofWidgets verification. |

## 6A: Loogle Search (`lean-loogle-search`)

### Command & Menu Wiring (`src-tauri/src/main.rs`, `src/main.mjs`)

Add one command to the native **Lean** submenu and route `"lean-loogle-search"` in `dispatch_file_menu` (automatically exposed in Command Palette via `workbench_commands`, main-window-only, available both with and without an open project):

| Command ID | Title | `when` predicate | Behavior |
| --- | --- | --- | --- |
| `lean-loogle-search` | Search with Loogle… | `!installing && !toolsBusy()` | Opens `#loogle-dialog` inside `projectTransition`, capturing the active editor target via `captureSymbolTarget()` and pre-filling `#loogle-query` with the sanitized active editor selection (`<= 512` UTF-8 bytes) if any, **without** auto-submitting. |

### Native Architecture & Security Invariants (`src-tauri/src/loogle.rs`, `src-tauri/src/main.rs`)

Add `src-tauri/src/loogle.rs` with a dedicated `LoogleSlot` (managed in `src-tauri/src/main.rs` and closed on `RunEvent::Exit`). All three IPC commands enforce `require_main_window(window.label())?`, execute blocking subprocesses inside `tauri::async_runtime::spawn_blocking`, never hold mutexes across subprocesses or `.await`, and keep `LoogleSlot` independent from `ServerSlot` / `Workspaces` / `LakeJobState` / `ElanJobState`. Compile `validate_test_loogle_url` and `search_loogle_with` unconditionally (gating only `env::var_os("IRON_LEAN_TEST_LOOGLE_URL")` on `cfg!(feature = "e2e")`) so `cargo test` exercises every path without needing `--features e2e`.

- **Serialized Types (camelCase JSON):**
  - `LoogleHit`: `{ name: String, module: String, r#type: String, doc: Option<String> }`
  - `LoogleResult`: `{ query: String, count: Option<u64>, header: Option<String>, error: Option<String>, suggestions: Vec<String>, hits: Vec<LoogleHit>, truncatedHits: bool }`
  - `LoogleOutcome`: `{ kind: "completed", result: LoogleResult } | { kind: "cancelled" }`

1. **Superseding Concurrency State Machine (`LoogleSlot`):**
   - `LoogleSlot` wraps a `Mutex<LoogleSlotState>` + `Condvar` tracking `latest: u32`, `closed: bool`, `early_cancelled: HashSet<u32>`, and `active: Option<{ job, cancelled, child: Option<Arc<ChildGroup>> }>`.
   - `cancel(job)`: sets `cancelled = true` (or records `early_cancelled` if not yet active) and **immediately calls `child.kill_group_only()`** on any attached `ChildGroup` so teardown completes within milliseconds.
   - `reserve_superseding(job)`: if `closed`, returns `Closed`; if `job <= latest` or `early_cancelled.remove(&job)`, returns `Stale`/`Cancelled`; if an older `active.job < job` is running, **atomically cancels it (`cancelled = true` + `kill_group_only()`) and waits on the `Condvar` (bounded `<= 2 s`)** until the older lease drops before installing `job` as active. This eliminates `ReserveError::Busy` races on rapid re-search, suggestion clicks, or close-reopen!
   - `close()`: sets `closed = true`, cancels & kills any active `ChildGroup`, and wakes waiters.

2. **`search_loogle(window, job: u32, query: String, loogle_slot: State<'_, LoogleSlot>) -> Result<LoogleOutcome>` (`async fn` + `spawn_blocking`):**
   - Reserves `loogle_slot.reserve_superseding(job)` (returning `LoogleOutcome::Cancelled` if cancelled).
   - Validates `query`: trims outer whitespace, requires `1..=512` UTF-8 bytes, rejects `char::is_control` and `is_bidi_control`.
   - Percent-encodes `query` strictly (RFC 3986 unreserved `A-Z a-z 0-9 - _ . ~` literal; all other UTF-8 bytes `%XX`) and builds `https://loogle.lean-lang.org/json?q=<encoded>`.
   - **E2E loopback override (`#[cfg(feature = "e2e")]`):** If `IRON_LEAN_TEST_LOOGLE_URL` is set and non-empty, validates strictly as `http://127.0.0.1:<port>/json` (`port: 1..=65535`, no userinfo/query/fragment/extra path) and **fails closed** on any invalid value.
   - Executes hardened `/usr/bin/curl` with `current_dir("/")`, `stdin(Stdio::null())`, `process_group(0)`, attached to `LoogleSlot` via a drop-guarded `AttachedLoogleChild` (`ChildGroup` + `waitid(WNOWAIT)` + `wait_and_sweep()`), and Rust wall-clock timeout (`25 s` production / `15 s` E2E):
     - Production args: `--disable --no-netrc --proto =https --tlsv1.2 --max-redirs 0 --connect-timeout 10 --max-time 20 --max-filesize 2097152 -sS -H "Accept: application/json" -H "User-Agent: iron-lean/<CARGO_PKG_VERSION>" --write-out "\n%{http_code}" -- <url>` (no `-f`, no `-L` redirects!).
     - E2E loopback args: `--disable --no-netrc --proto =http --max-redirs 0 --connect-timeout 5 --max-time 10 --max-filesize 2097152 -sS -H "Accept: application/json" -H "User-Agent: iron-lean/<CARGO_PKG_VERSION>" --write-out "\n%{http_code}" -- <loopback_url>?q=<encoded>` with `NO_PROXY=127.0.0.1` and no proxy env vars.
     - Environment: `env_clear()`, `HOME=/var/empty`, `LC_ALL=C`, plus **only** validated proxy variables from `collect_git_proxy_env()` (production only).
     - Streams stdout up to `2 MiB + 16` bytes (accounting for the trailing `\n<code>` line, setting `reader_failed` and calling `group.kill_group_only()` immediately on overflow and surfacing the explicit size-limit error before non-zero exit status); drains stderr capped at `64 KiB` and redacts/bounds stderr errors to `<= 512` bytes via `sanitize_output_line`.
   - Splits the trailing `\n<http_code>` status line from the body:
     - On HTTP `200`: parses typed Serde `RawLoogleResponse` (allowing unknown fields such as `"heartbeats"`, accepting `"doc": null`, handling empty `{}` cleanly).
     - On non-`200` (such as Loogle's real HTTP `503` load-shedding JSON `{"error": "Loogle is currently under load..."}`): if the body is valid JSON with a non-empty `"error"`, returns that sanitized structured `LoogleResult { error: Some(...), ... }` cleanly; otherwise returns `Err("Loogle request failed (HTTP <code>).")`.
   - **Multiline-preserving & single-line sanitization and strict field caps:**
     - `sanitize_multiline(raw, max_bytes)`: normalizes `\r\n`/`\r` -> `\n`, replaces `\t` with `' '`, strips ANSI escapes, BiDi controls, and non-`\n` control chars, trims outer whitespace, truncates cleanly on a UTF-8 char boundary (`header <= 512 B`, `error <= 512 B`, `type <= 1 KiB`, `doc <= 2 KiB`).
     - `sanitize_single_line(raw, max_bytes)`: strips ANSI/control/BiDi, collapses whitespace to single spaces, trims, truncates cleanly (`name <= 512 B`, `module <= 256 B`, `suggestions <= 12` entries each `<= 512 B`).
     - Caps `hits` at `50` (`truncatedHits: true` when more were returned).

3. **`cancel_loogle_search(window, job: u32, loogle_slot: State<'_, LoogleSlot>)`:**
   - Main-window-only; cancels via `LoogleSlot::cancel(job)` (immediately calling `kill_group_only()` on any attached `ChildGroup`).

4. **`open_loogle_doc(window, module: String, name: String)`:**
   - Main-window-only. Never accepts a raw URL from the renderer.
   - Validates `module`: `1..=256` UTF-8 bytes, dot-separated non-empty ASCII segments matching `^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$`.
   - Validates `name`: `1..=512` UTF-8 bytes, no control chars (`char::is_control`), no BiDi chars (`is_bidi_control`), and no whitespace (`char::is_whitespace`). Allows Lean 4 / Mathlib4 identifier characters including `?`, `/`, `#`, `'`, `!`, `«`, `»`, and Unicode (e.g., `List.head?`, `«term_/_»`), because `name` is placed strictly after `#` and RFC 3986 percent-encoded (`?` -> `%3F`, `/` -> `%2F`, `#` -> `%23`, `%` -> `%25`), preventing any path/query/fragment injection.
   - Constructs fixed HTTPS URL: `https://leanprover-community.github.io/mathlib4_docs/<module_with_slashes>.html#<percent_encoded_name>`.
   - Opens via a shared `open_verified_https_url(url)` helper extracted from `open_help_url` in `src-tauri/src/main.rs` (enforcing `url.starts_with("https://")`, bounded `5 s` `/usr/bin/open` with explicit `child.kill().await` on timeout, `current_dir("/")`, null stdio, and honoring `IRON_LEAN_TEST_OPEN_URL_LOG` under `#[cfg(feature = "e2e")]`).

### Frontend UI, Unicode Entry, History & Guarded Insert (`src/loogle.mjs`, `src/main.mjs`, `index.html`, `src/style.css`)

- Retain `let unicodePreferences = defaultUnicodePreferences();` in `src/main.mjs` (updated inside `bindEditorSettings`'s apply callback) so Loogle honors live `unicodePreferences.enabled` and `unicodePreferences.leader`.
- Add pure helper module `src/loogle.mjs` (unit-testable in Node without DOM dependencies) exporting:
  - `extractLooglePrefill(selectionText)`: strips control and BiDi chars, collapses `\s+` to `' '`, trims, and truncates to `<= 512` UTF-8 bytes without splitting UTF-16 surrogate pairs.
  - `convertLoogleAbbreviation(value, caretOffset, leader, abbreviations, appendSpace = false)`: inspects text ending at collapsed `caretOffset`, resolves the longest matching Lean Unicode abbreviation via `abbreviations` and `symbolText` (`src/unicode-symbols.mjs`, properly handling `$CURSOR` markers such as `\<>` -> `⟨⟩` with caret inside!), and returns `{ nextValue, nextCaret, matched }`.
  - `previewLoogleAbbreviation(value, caretOffset, leader, abbreviations)`: returns a live preview hint (stripping `$CURSOR`, e.g., `\forall → ∀ (Tab/Space)`) when `unicodePreferences.enabled` is true.
  - `pushLoogleHistory(history, query, max = 20)`: deduplicates and prepends `query` on explicit submission, capping at 20 entries.
- Add compact modal `<dialog id="loogle-dialog" aria-labelledby="loogle-title">` (`<= 840×600` Dark Modern & Light Modern, `textContent`-only rendering, `type="button"` on non-submit/non-close buttons, `event.preventDefault()` on form submit so `Enter` submits Search without closing `<dialog>`):
  - Explicit remote-service notice (`"Queries are sent to https://loogle.lean-lang.org only when you press Search."`).
  - Query `<input id="loogle-query">` (JS validates `utf8Encoder.encode(trimmed).length <= 512` cleanly before invoking Rust, with Rust authoritative), live `#loogle-unicode-hint`, **Search** button, and **Cancel Search** button.
  - Unicode conversion inside `#loogle-query` (only when `unicodePreferences.enabled && !event.isComposing && input.selectionStart === input.selectionEnd`):
    - `Tab`: converts matching abbreviation without adding a space (`\N` + `Tab` -> `ℕ`, `\<>` + `Tab` -> `⟨|⟩`).
    - `Space`: converts matching abbreviation and appends a trailing space (`\forall` + `Space` -> `∀ `) when `$CURSOR` is absent (or places caret at `$CURSOR`).
  - **Recent Searches** (`#loogle-history`, hidden when empty, clickable chips that run that search immediately, plus **Clear History**).
  - Status / header / error lines (`#loogle-status`, `#loogle-error` with `white-space: pre-line` to preserve multiline Loogle headers/errors; appends `"Showing first 50 results."` when `truncatedHits` is true; shows `"No results found."` when empty `{}` returns; surfaces clipboard/doc-open errors in `#loogle-error`).
  - Clickable **Suggestions** (`#loogle-suggestions`, hidden when empty) that set `#loogle-query` and run the suggested query immediately.
  - Scrollable results list (`#loogle-results`): each hit renders `name`, `module`, `type`, optional `doc` (`white-space: pre-wrap`), and action buttons:
    - **Copy Name** -> copies `hit.name` via `copyToClipboard`, updates `#loogle-status` (errors shown in `#loogle-error`).
    - **Insert Name** -> enabled ONLY when `captureSymbolTarget()` captured a valid editable Lean target (`isEditableLeanSource(selected)`). Executes **synchronously inside `projectTransition` before closing `#loogle-dialog`** (reusing `captureSymbolTarget()`'s exact `{ tab, model, tabFocusSequence, version, selections }` lease!): re-verifies `target.current()`, applies `editor.pushUndoStop()` / `editor.executeEdits('iron-lean.loogle', edits, nextSelections)` / `editor.pushUndoStop()` wrapped inside `unicodeInput.withoutTracking(...)` (replacing each captured selection or inserting at caret and placing caret after the inserted name), closes `#loogle-dialog` (`dialog.close('inserted')`), and focuses `editor.focus()`. If re-verification fails, shows an error in `#loogle-error` without modifying any buffer.
    - **Docs** -> invokes `open_loogle_doc({ module: hit.module, name: hit.name })`.
  - **Reopen & cancel semantics:**
    - Reopening `#loogle-dialog` with a non-empty editor selection that differs from the last submitted query clears stale results/errors so the dialog never displays mismatched results for the prefilled query.
    - Track the active search promise at module scope; starting a new search or closing/Escaping `#loogle-dialog` immediately invokes `cancel_loogle_search({ job })`, invalidates late replies via monotonic `loogleJobId`, and ensures rapid re-search never fails with `Busy`.

### Acceptance

- **JS unit (`tests/loogle.test.mjs`, `tests/workbench-ui.test.mjs`):**
  - Verify `extractLooglePrefill` (empty, multiline collapse, control/BiDi stripping, 512-byte UTF-8 boundary without splitting surrogate pairs).
  - Verify `convertLoogleAbbreviation` & `previewLoogleAbbreviation` (`\N`/`\forall`/`\to`, `$CURSOR` abbreviations like `\<>`, `appendSpace`, custom leader, custom translation, non-matching prefix, caret in middle).
  - Verify `pushLoogleHistory` (deduplication, MRU ordering, 20-entry cap).
  - Verify `#loogle-dialog` markup in `index.html`.
- **Rust (`src-tauri/tests/loogle.rs`):**
  - Verify query validation (empty, whitespace-only, `> 512` UTF-8 bytes, control chars, BiDi chars) and RFC 3986 percent-encoding (Unicode `∀`, `ℕ`, quotes, spaces).
  - Verify `build_loogle_doc_url` strict validation (`module` rejecting `..`, `/`, `%`, empty segments; `name` rejecting empty, `> 512` bytes, whitespace, control/BiDi chars while **accepting** real Lean/Mathlib names `List.head?`, `«term_/_»`, `«term#[_,]»` with exact RFC 3986 percent-encoding after `#`).
  - Verify `search_loogle_with` against a local loopback mock HTTP server:
    - Successful hits JSON (`count`, multiline `header`, leading-space `type` trimmed, `doc`, unknown field `"heartbeats"` ignored, empty `{}` response, ANSI/control/BiDi sanitization, 50-hit truncation cap, `name`/`module` caps).
    - Multiline `error` + `suggestions` JSON (both HTTP `200` and HTTP `503` load-shedding JSON!).
    - Hardened `curl` args (`--disable` first, `--no-netrc`, `--max-redirs 0`, no `-f`, no `-L`, `Accept`/`User-Agent`, `env_clear()`), `> 2 MiB` response cap (immediate child kill + size-limit error), non-200 non-JSON / malformed JSON errors, and live cancellation + rapid superseding search on `LoogleSlot` reaping the child process group without `Busy`!
  - Verify `validate_test_loogle_url` fails closed on non-loopback, non-`/json`, or malformed URLs.
- **macOS native WebDriver (`tests/native/loogle.mjs` via `--loogle` + `--detached-infoview`):**
  - Run with a local Node HTTP mock Loogle server (`IRON_LEAN_TEST_LOOGLE_URL=http://127.0.0.1:<port>/json`) and `IRON_LEAN_TEST_OPEN_URL_LOG`:
    - Verify `lean-loogle-search` appears in **Lean** menu and Command Palette pre-project (with **Insert Name** disabled) and with a project open (and verify **Insert Name** stays disabled on Markdown / `lakefile.toml` / read-only `.lean` while **Copy Name** and **Docs** remain enabled).
    - Verify pre-filling from editor selection populates `#loogle-query` with **zero** automatic HTTP requests until user clicks **Search**!
    - Verify Unicode abbreviation conversion (`\forall` + `Space` -> `∀ `, `\N` + `Tab` -> `ℕ`) inside `#loogle-query`.
    - Verify submitting a query displays results, records history, and fits compact `840×600` Dark Modern & Light Modern.
    - Verify multiline error + clickable suggestion and Recent Search chip trigger follow-up searches cleanly.
    - Verify **Copy Name**, **Insert Name** (replaces selected text in active editable Lean file as 1 undoable edit with no Unicode tracking side-effects), and **Docs** (including a real `?` declaration like `List.head?` logged to `IRON_LEAN_TEST_OPEN_URL_LOG` with `%3F`).
    - Verify live **Cancel Search** and Escape during a stalled mock server request cancel cleanly and allow an immediate follow-up search without `Busy`.
  - Verify detached InfoView refuses `search_loogle`, `cancel_loogle_search`, and `open_loogle_doc` in `--detached-infoview` (all 37 main-window-only commands).
- **Manual macOS check (recorded before code review):**
  - Real query (`Nat.add_comm`) against live `https://loogle.lean-lang.org/json` via Iron Lean UI confirming live results render cleanly.
