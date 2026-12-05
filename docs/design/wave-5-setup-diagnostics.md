# Wave 5: Toolchain setup and diagnostics

**Status:** Slice **5A** complete and validated; slices **5B** and **5C** next (`docs/design/official-extension-roadmap.md` Wave 5).

Wave 5 brings parity with the pinned official extension's setup, help, troubleshooting, logging, and global Elan management workflows (`lean4.setup.*`, `lean4.docs.*`, `lean4.troubleshooting.*`, `lean4.alwaysAskBeforeInstallingLeanVersions`, `lean4.autofocusOutput`, `lean4.showSetupWarnings`, and `lean4.logging.*`), while preserving Iron Lean's security invariants:

- Explicit installation consent is always required; the pinned extension's ability to skip consent (`alwaysAskBeforeInstallingLeanVersions: false`) is not copied.
- Non-installing diagnostics and preflight never download or mutate toolchains, never execute workspace code, and work with or without an open project.
- All external URLs opened from Help/Documentation are fixed compile-time HTTPS destinations invoked only on explicit user action.
- Configuration-changing and destructive Elan/system operations (5B, 5C) are isolated, explicit, consent-gated, cancellable with process-group reaping, and verified in disposable `ELAN_HOME` fixtures before touching real state.

| Slice | Scope |
| --- | --- |
| **5A** | Setup diagnostics, troubleshooting report/export, setup & help resources, output auto-reveal, setup warnings, and server logging preferences. |
| **5B** | Global Elan toolchain management: Select Default Lean Version, Update Release Channel, and Uninstall Lean Versions (`elan default`, channel resolution/install, `elan toolchain gc --json` / `uninstall`). |
| **5C** | System setup: Apple Command Line Tools (`installDeps`), Elan install / update / uninstall, and guided `installLean`. |

## 5A: Setup diagnostics, help resources, and logging/output preferences

### Preferences (`src/editor-preferences.mjs`, `src/unicode-settings.mjs`, `src/lsp-trace.mjs`, `src/main.mjs`)

Extend the version-1 preferences schema with an optional `diagnostics` section (missing section defaults cleanly for full backwards compatibility; malformed present section or unknown keys — including any attempt to persist `alwaysAskBeforeInstallingLeanVersions: false` — are rejected without overwriting the existing record, within `MAX_RECORD_BYTES = 65_536`):

- `autofocusOutput`: boolean, default `false` (parity for `lean4.autofocusOutput`). When `true`, new lines appended to **Lean output** automatically reveal the Output panel **only** when `bottomView === undefined` (bottom panel closed), no `<dialog>` is open, `!transition`, and editor IME composition is inactive. It never clobbers an open `terminal`, `problems`, `search`, or `navigation` view and never steals keyboard focus. Works both when a project is open and before a project is open once setup output exists.
- `showSetupWarnings`: boolean, default `true` (parity for `lean4.showSetupWarnings`). Controls whether advisory **Warning** rows are displayed in `#setup-help-dialog` (Setup Guide and Troubleshooting tabs). Fatal **Error** rows are always displayed. The **Setup Information** Markdown snapshot (Copy / Export) always retains all findings, including warnings, so exported bug reports remain complete. `#lean-context` in InfoView stays scoped to active session/project actions.
- `logging`: object with:
  - `enabled`: boolean, default `false`.
  - `dir`: string, default `""`. Syntactic validation in both JS (`editor-preferences.mjs`) and Rust: `<= 512` UTF-8 bytes, no NUL or control characters, no `~`, no `\`, no leading/trailing whitespace, no `..` path components, and not `"."` or `"/"`.
  - `allowedMethods`: array of deduplicated strings (max 128 entries, each `1..=128` ASCII characters matching `^[A-Za-z0-9_$/.-]+$`), defaulting to the exact pinned 29-method list from `vscode-lean4` `0.0.243` `package.json` (`textDocument/didOpen`, `textDocument/didChange`, `textDocument/didClose`, `textDocument/didSave`, `textDocument/hover`, `textDocument/documentHighlight`, `completionItem/resolve`, `codeAction/resolve`, `textDocument/definition`, `textDocument/declaration`, `textDocument/typeDefinition`, `textDocument/references`, `textDocument/prepareCallHierarchy`, `callHierarchy/incomingCalls`, `callHierarchy/outgoingCalls`, `$/lean/prepareModuleHierarchy`, `$/lean/moduleHierarchy/imports`, `$/lean/moduleHierarchy/importedBy`, `textDocument/prepareRename`, `textDocument/rename`, `workspace/symbol`, `$/lean/rpc/call`, `Lean.Widget.getInteractiveDiagnostics`, `Lean.Widget.getInteractiveGoals`, `Lean.Widget.getInteractiveTermGoal`, `Lean.Widget.InteractiveDiagnostics.infoToInteractive`, `Lean.Widget.getGoToLocation`, `Lean.Widget.lazyTraceChildrenToInteractive`, `Lean.Widget.highlightMatches`). An empty array `[]` means "allow all methods not in `disallowedMethods`" (matching upstream `leanclient.ts`: `allowedMethods.length > 0 ? allowedMethods : undefined`).
  - `disallowedMethods`: array of deduplicated strings (same per-entry validation, max 128 entries), default `[]`.
- Expose these controls inside the existing **Lean Settings** dialog (`#unicode-settings`, preserving compact `840×600` scrolling layout) under a **Setup & Diagnostics** subsection: checkboxes for `autofocusOutput` and `showSetupWarnings`, a disabled checked checkbox `Always ask before installing Lean versions (always enforced in Iron Lean)`, checkbox `Enable Lean server LSP logging`, text input `Log directory`, textarea `Allowed LSP methods (one per line; empty allows all)` with a **Reset Default Methods** button, and textarea `Disallowed LSP methods (one per line)`.

### Native Log Directory Authorization & LSP Logging (`src-tauri/src/setup_diagnostics.rs`, `src-tauri/src/main.rs`, `src/lsp-trace.mjs`, `src/main.mjs`)

Do **not** expose a standalone disk-mutating log-directory IPC command. Instead, authorize and resolve `log_dir` inside `start_lean` (passing `log_dir: Option<String>` inside `ServerOptions` only when `logging.enabled` is `true`, strictly after `state.require_trusted(id)?`, `verify_ownership()`, and `Toolchain::Installed` succeed):

- **Empty `dir` (`""`):**
  - **Lake project:** resolves descriptor-anchored to `.lake/logs` under `workspace.anchor` (creating `.lake` and `.lake/logs` with `mkdirat(..., 0o700)` if absent, rejecting symlinks at every segment via `O_NOFOLLOW | O_DIRECTORY`).
  - **Standalone file workspace (`!workspace.is_lake_project()`):** never creates `.lake` or any directory inside the file's parent folder. Resolves to Iron Lean's app-private log directory (`app_config_dir()/logs`, created with `0o700` and `O_NOFOLLOW | O_DIRECTORY` on the leaf).
- **Relative `dir` (non-empty, not starting with `/`, no `..`):**
  - **Lake project only:** rejected for standalone workspaces with a clear warning in Lean Output (never creates subdirectories inside an arbitrary standalone parent folder).
  - Resolved segment-by-segment from `workspace.anchor` after `verify_root()`: forbids symlinks at every segment (`O_NOFOLLOW | O_DIRECTORY`), forbids `.git` and `.iron-lean-*` components, forbids crossing nested Lean project boundaries (stops if any traversed directory contains `lean-toolchain`, `lakefile.lean`, or `lakefile.toml`), creates missing segments with `mkdirat(..., 0o700)`, and re-verifies `verify_root()` afterward.
- **Absolute `dir`:**
  - Must **already exist** (never `create_dir_all` on arbitrary absolute paths). Verified using `open_picked_directory`'s pattern (canonicalize containing parent directory, open leaf with `O_NOFOLLOW | O_DIRECTORY` so `/tmp/my-logs` resolves parent `/private/tmp` while rejecting symlinked leaves).
  - Verify effective-UID ownership (`info.uid() == geteuid()`) and writability (`libc::access(..., libc::W_OK) == 0`).
  - Reject canonical `/` and forbidden system roots: `/System`, `/Library`, `/usr`, `/bin`, `/sbin`, `/etc`, `/private/etc`, `/dev`, `/Applications`, `/Volumes`, and `/private/var` outside `/private/var/folders` and `/private/tmp`.
- **Wire enforcement & failure handling:**
  - If resolution succeeds, store `authorized_log_dir: Some(canonical_path)` in `Server` and return `log_dir: Some(path)` in `StartResult::Started`. `LeanInput::with_message_check` inspects `initialize` requests: if `params.initializationOptions.logCfg` is present, it requires `logCfg.logDir` to match `authorized_log_dir` exactly (rejecting any unverified/smuggled path at the native LSP boundary).
  - If `log_dir` validation or creation fails, do **not** abort Lean startup: emit a clear warning in Lean Output (`ServerEvent::Output`), set `authorized_log_dir = None`, return `log_dir: None` in `StartResult::Started`, and omit `logCfg` from `initialize`.
- **Restart notice & client trace filtering:**
  - `run.launchPreferences` tracks `{ serverArgs, envPathExtensions, logging }`. `changedServerPreferenceLabels` reports `'server logging'` only when either `run.launchPreferences.logging.enabled` or current `diagnosticsPreferences.logging.enabled` is `true` and the effective logging configuration differs (editing `logging.dir` while logging remains disabled does not trigger a restart notice).
  - `src/lsp-trace.mjs` matches Lean 4.36's `Lean/Server/Logging.lean` RPC filtering when `logging.enabled === true` and `traceServer !== 'off'`: for `$/lean/rpc/call` requests, extract both `'$/lean/rpc/call'` and `params.method` (recording both in the pending request map so responses check both); when `allowedMethods.length > 0`, require all extracted methods to be in `allowedMethods` (and suppress responses with unknown/evicted IDs); when `disallowedMethods.length > 0`, suppress if any extracted method is in `disallowedMethods`.

### Non-installing Setup Diagnostics & Troubleshooting Export (`src-tauri/src/setup_diagnostics.rs`, `src-tauri/src/main.rs`, `src/setup-diagnostics.mjs`)

Rust (`src-tauri/src/setup_diagnostics.rs`) is the **single owner** of both structured classification and GitHub-flavored Markdown report generation (reusing `download_job::sanitize_output_line` for control/BiDi/ANSI stripping, plus inline newline/backtick escaping and dynamic code-fence backtick escaping). JS (`src/setup-diagnostics.mjs`) provides only pure UI view/warning filtering (`visibleSetupIssues(report, showSetupWarnings)`), avoiding duplicate formatters.

Add main-window-only command `collect_setup_information(window, id: Option<u32>, env_path_extensions: Vec<String>, workspaces)`:

- **Input & subprocess guardrails:**
  - Validate `env_path_extensions` via `validate_server_options(&[], &env_path_extensions)` and pass `project_root = None` to `extended_path(...)` so relative entries from an untrusted workspace never enter `PATH`.
  - Run **every** probe through one shared bounded helper: `4 s` timeout, `64 KiB` stdout/stderr cap, `stdin(Stdio::null())`, `kill_on_drop(true)`, and `current_dir("/")` (except `elan dump-state --no-net`, which uses the verified active workspace root when valid).
  - If `id: Some(req_id)` does not match `state.active_id()`, return `Err("The active project changed. Refresh setup information.")`. If an active workspace fails `verify_ownership()`, record a workspace **Error** (`"The active workspace root or file was replaced; reopen it."`) and run `elan dump-state --no-net` in `/` instead of the compromised root.
- **Strictly non-installing probes (never invokes Elan shims `lean`/`lake`):**
  - **System info:** macOS product version (`/usr/bin/sw_vers -productVersion`) + Darwin release (`libc::uname`), CPU architecture (`std::env::consts::ARCH`), CPU model (`sysctlbyname("machdep.cpu.brand_string")`), total RAM (`sysctlbyname("hw.memsize")`), and Iron Lean version (`CARGO_PKG_VERSION`).
  - **`curl` & Apple Command Line Tools / `git`:** probe `/usr/bin/curl --version`; locate real Git exclusively via `/usr/bin/xcode-select -p` + checking `<dev_dir>/usr/bin/git` is an executable regular file and running `<git> --version` (never invoking `/usr/bin/git` directly, which triggers macOS's GUI CLT prompt when CLT is absent).
  - **Elan:** locate via `find_elan_in` (`ELAN_HOME`, `HOME/.elan/bin`, `PATH`, absolute `envPathExtensions`); run `elan --version`. If Elan `>= 4.0.0`, run `elan dump-state --no-net` and parse active override/default, installed toolchains (displaying up to 20 plus total count), and resolved active toolchain: check `resolved_active.live.Ok` first, and if `live` is `Err` under `--no-net` (standard for a default release channel such as `stable`), fall back to `resolved_active.cached` matched against `toolchains.installed` (exact `resolved_name` with existing absolute `path`), clearly labeling whether resolution was `live` or `cached`. If Elan `< 4.0.0`, do not run `dump-state`; report Lean/Lake as `Unknown (Elan 4.0.0 or later is required for non-installing inspection)`.
  - **Lean & Lake:** only when an installed sysroot path is resolved from `elan dump-state --no-net`, run `<sysroot>/bin/lean --version` with `LEAN_SYSROOT=<sysroot>` (reusing `probe_lean_short_version`'s parsing) and check `<sysroot>/bin/lake` is an executable regular file. Classify Lean version strictly: `major < 4` -> `Lean3`; `major == 4 && minor == 0 && patch == 0 && prerelease.is_some()` -> `PreStableLean4`; all other `>= 4.0.0` -> `UpToDate`.
- **Severity classification table:**

  | Check | OK | Warning | Error |
  | --- | --- | --- | --- |
  | `curl` (`/usr/bin/curl`) | Executable, exits 0 | — | Missing or fails |
  | Apple CLT / `git` | Real `<dev_dir>/usr/bin/git` executable | Missing when Elan `>= 4.0.0` and an installed Lean exist (blocks New/Download Project only) | Missing when Elan or Lean is missing (blocks initial setup) |
  | Elan | Installed, `>= 4.0.0` | — | Missing, `< 4.0.0` (Iron Lean requires `dump-state --no-net`), or execution error |
  | Installed toolchains | `>= 1` installed | — | Elan `>= 4.0.0` with 0 installed toolchains |
  | Active Lean version | `>= 4.0.0` (`UpToDate`) | `PreStableLean4` (`4.0.0-*`), or active default channel resolved only via `cached` under `--no-net` | `Lean3` (`major < 4`), `NotInstalled` / missing project pin, or execution error |
  | Lake binary | `<sysroot>/bin/lake` executable | — | Missing inside resolved Lean sysroot |
  | Active workspace | Valid Lake project, standalone file, or no workspace open | — | Workspace ownership failure or unreadable `lean-toolchain` |

- **Troubleshooting Export (`export_setup_information`):**
  - Main-window-only command `export_setup_information(window, id: Option<u32>, env_path_extensions: Vec<String>, workspaces, export_slot) -> Result<ExportOutcome>` (`ExportOutcome::Cancelled | Saved { path: String }`).
  - Guarded by a native `ExportSlot` (`Mutex<bool>`) so concurrent clicks cannot stack `NSSavePanel` sheets.
  - Regenerates the Markdown report natively in Rust (bounded `<= 256 KiB`, no NUL bytes), then opens a native macOS `NSSavePanel` sheet on the main window (`iron-lean-setup-info.md`, allowed type `md`, `canCreateDirectories = true`).
  - Under `#[cfg(feature = "e2e")]`, `IRON_LEAN_TEST_EXPORT_PATH` bypasses the modal sheet **only** when the path is absolute, ends in `.md`, has a canonical existing parent directory inside canonical `std::env::temp_dir()`, and has no symlinked leaf.
  - Resolves parent via `open_picked_directory` (`project_creation.rs`), checks any existing target with `fstatat(..., AT_SYMLINK_NOFOLLOW)` (refusing symlinks, hard links `nlink != 1`, directories, and non-regular files), and writes atomically by reusing `SaveStage` (`0o600`, `sync_all()`, `renameat` on held parent fd).

### Setup Guide, Troubleshooting Guide, Help & Menu Wiring (`index.html`, `src/main.mjs`, `src-tauri/src/main.rs`)

Add a curated native **Help** submenu and register all 7 commands in the shared command registry & palette (main-window-only):

| Command ID | Title | `when` predicate | Behavior |
| --- | --- | --- | --- |
| `docs-show-setup-guide` | Setup Guide… | `!installing && !toolsBusy()` | Opens `#setup-help-dialog` on **Setup Guide** tab inside `projectTransition`. |
| `troubleshooting-show-guide` | Troubleshooting Guide… | `!installing && !toolsBusy()` | Opens `#setup-help-dialog` on **Troubleshooting** tab inside `projectTransition`. |
| `troubleshooting-show-setup-information` | Show Setup Information… | `!installing && !toolsBusy()` | Opens `#setup-help-dialog` on **Setup Information** tab inside `projectTransition`. |
| `troubleshooting-show-output` | Show Lean Output | `hasProject() || hasOutput` | Reveals and focuses `#output-button` without closing Lean Output if already open. |
| `docs-show-manual` | Lean 4 Extension Manual… | `!installing` | Directly calls `open_help_url('extensionManual')`. |
| `docs-show-resources` | Documentation Resources… | `!installing && !toolsBusy()` | Opens `#setup-help-dialog` on **Documentation Resources** tab inside `projectTransition`. |
| `docs-show-abbreviations` | Unicode Input Abbreviations… | `!installing && !toolsBusy()` | Delegates directly to `symbolPicker.open('find')` (no duplicate table). |

- **Pre-project Lean Output:** `writeOutput` sets `hasOutput = true` and calls `updateControls()` once on empty->non-empty transition; `view-lean-output`, `troubleshooting-show-output`, and `#output-button` enable when `hasProject() || hasOutput`, and `toggleBottomPanel('output')` permits `'output'` when `project || hasOutput` (update `docs/design/macos-menu-and-startup.md` accordingly).
- **Single modal dialog (`#setup-help-dialog`):** Supports **four** focused tabs/views inside `projectTransition`:
  1. **Setup Guide:** Live checklist (Apple CLT/Git/curl, Elan, installed toolchains, active workspace) populated by `collect_setup_information` with monotonic request tokens (discarding stale replies after close/refresh) and follow-up actions (**Refresh**, **Settings…**, **Open Project…**, **New Lean Project…**, **Show Setup Information**) that close the dialog, exit `projectTransition`, and dispatch the command cleanly (matching `openCommandPalette`).
  2. **Troubleshooting:** Active setup **Errors** and (when `showSetupWarnings` is `true`) **Warnings**, concise recovery checklist, and follow-up actions (**Show Setup Information**, **Show Lean Output**, **Restart Lean**).
  3. **Setup Information:** Complete Markdown troubleshooting report (`<pre>`) with **Refresh**, **Copy Markdown**, and **Export Report…**.
  4. **Documentation Resources:** Curated buttons invoking main-window-only `open_help_url(resource: HelpResource)` where `HelpResource` is a fixed compile-time enum mapped to hardcoded HTTPS URLs (renderer never passes a raw URL):
     - `Learn` -> `https://lean-lang.org/learn/`
     - `LeanManual` -> `https://lean-lang.org/doc/reference/latest/`
     - `ExtensionManual` -> `https://github.com/leanprover/vscode-lean4/blob/9ac77ca57bf7b7ee5907269142a5bef979aa15bf/vscode-lean4/manual/manual.md`
     - `MathlibDocs` -> `https://leanprover-community.github.io/mathlib4_docs/`
     - `Zulip` -> `https://leanprover.zulipchat.com/`
     `open_help_url` runs `/usr/bin/open` with `current_dir("/")`, null stdio, bounded `5 s` wait, and reaps the child. Under `#[cfg(feature = "e2e")]`, if `IRON_LEAN_TEST_OPEN_URL_LOG` points to a canonical path inside `std::env::temp_dir()`, it records the resolved URL to that log instead of launching Safari unattended.

### Acceptance

- **JS unit (`tests/setup-diagnostics.test.mjs`, `tests/unicode-preferences.test.mjs`, `tests/lsp-trace.test.mjs`):**
  - Validate `diagnostics` preferences defaults, partial legacy records, round-trip persistence, `autofocusOutput`, `showSetupWarnings`, rejection of unknown keys (including `alwaysAskBeforeInstallingLeanVersions: false`), `logging.enabled`, `logging.dir` (rejecting `..`, `~`, `\`, `"."`, `"/"`, untrimmed whitespace, NUL/control chars, >512 bytes), `logging.allowedMethods` (exact 29 pinned defaults, deduplication, invalid chars/lengths rejected), and `logging.disallowedMethods`.
  - Verify `changedServerPreferenceLabels` triggers `'server logging'` only when logging is enabled on launch or currently, and stays silent when editing `logging.dir` while disabled.
  - Verify `lsp-trace.mjs` filters both top-level LSP methods and `$/lean/rpc/call` inner `params.method` (including matching responses and suppressing unknown/evicted response IDs when `allowedMethods` is non-empty).
  - Verify `visibleSetupIssues(report, showSetupWarnings)` hides warnings when `false` while always retaining errors.
- **Rust (`src-tauri/tests/setup_diagnostics.rs`):**
  - Verify `collect_setup_information` in isolated `ELAN_HOME`: installed Elan `>= 4.0.0` with cached default channel (`live: Err`, `cached: v4.36.0`), missing Elan, outdated Elan `< 4.0.0`, Lean3 / `4.0.0-m1` (`PreStableLean4`) / `4.36.0` (`UpToDate`) classification, missing CLT wrapper without invoking `/usr/bin/git` stub, `env_path_extensions` validation & relative-path omission, stale workspace ID refusal, replaced workspace root reporting, and Markdown inline/fence sanitization.
  - Verify `resolve_log_directory` for Lake empty default (`.lake/logs`), Lake relative path, standalone empty default (app-private dir, never parent folder), standalone relative rejection, `..` / `.git` / `.iron-lean-*` / nested-project-boundary / symlinked-segment rejection, and absolute path existing-dir + symlinked-leaf + system-root rejection.
  - Verify `open_help_url` fixed enum -> HTTPS URL mapping and `export_setup_information` atomic write, symlink/directory/hard-link/NUL/out-of-temp-root rejection, and `256 KiB` cap.
- **macOS native WebDriver (`tests/native/setup-diagnostics.mjs` via `--setup-diagnostics`):**
  - Verify Help submenu and Command Palette expose all 7 commands with no project open and with a project open; `docs-show-abbreviations` opens `#symbol-picker`; `docs-show-manual` and **Documentation Resources** invoke `open_help_url` with exact hardcoded HTTPS URLs (verified via `IRON_LEAN_TEST_OPEN_URL_LOG`).
  - Open all 4 tabs of `#setup-help-dialog` (Dark Modern & Light Modern, compact `840×600`, plus `#unicode-settings` compact `840×600` with Setup & Diagnostics controls and read-only always-ask checkbox); verify live isolated `ELAN_HOME` diagnostics, `showSetupWarnings` UI filtering without hiding errors or omitting Markdown snapshot warnings, **Copy Markdown**, and **Export Report…** atomic write via `IRON_LEAN_TEST_EXPORT_PATH`.
  - Verify `troubleshooting-show-output` opens and focuses Lean Output without toggling it closed (including before a project is open once output exists), and `autofocusOutput: true` reveals Output when closed without overriding an open terminal/problems/modal view.
  - Verify `logging.enabled: true` with `.lake/logs` raises the `'server logging'` restart notice while Lean is running, passes authorized `initializationOptions.logCfg` on restart, and causes real Lean 4.36 to write a filtered `LSP_*.log` inside `.lake/logs`; also verify an invalid `logging.dir` logs a warning in Lean Output while still starting Lean without `logCfg`, and that an unauthorized `logCfg.logDir` is rejected at the native LSP input boundary.
  - Verify detached InfoView refuses `collect_setup_information`, `export_setup_information`, and `open_help_url` in `--detached-infoview`.
- **Manual macOS checks (recorded before code review):**
  - Real `NSSavePanel` sheet save & cancel from **Setup Information → Export Report…** (confirming file written to chosen destination on save and no file created on cancel).
  - Real `/usr/bin/open` from **Help → Lean 4 Extension Manual…** launching the default browser at the pinned HTTPS manual URL.
