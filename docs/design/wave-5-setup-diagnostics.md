# Wave 5: Toolchain setup and diagnostics

**Status:** Slices **5A** (`ab4f8be`), **5B** (`f90cd3b`), and **5C** complete and validated (`docs/design/official-extension-roadmap.md` Wave 5).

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

## 5B: Global Elan toolchain management

Slice **5B** adds parity for the pinned official extension's three global Elan management commands (`lean4.setup.selectDefaultToolchain`, `lean4.setup.updateReleaseChannel`, and `lean4.setup.uninstallToolchains`) using Iron Lean's non-installing preflight, explicit installation/destructive consent, bounded cancellable subprocesses with process-group reaping, and isolated `ELAN_HOME` verification.

### Commands & Menu Wiring (`src-tauri/src/main.rs`, `src/main.mjs`)

Append a separator and three global toolchain commands to the native **Lean** submenu (automatically exposed in the Command Palette via `workbench_commands`, main-window-only, available both with and without an open project):

| Command ID | Title | `when` predicate | Behavior |
| --- | --- | --- | --- |
| `setup-select-default-toolchain` | Select Default Lean Version… | `!installing && !toolsBusy()` | Inspects Elan state (`inspect_elan_toolchains` with `includeUsage: false`), opens `#workbench-picker` with release channels (`stable`, `beta`, `nightly`), installed versions, optional **Browse Published Releases** (reusing `list_published_toolchains`), and exact pin entry; requires explicit installation consent (`#lake-confirm`, Cancel autofocus) whenever the choice is a release channel or not yet installed locally; executes `set_default_toolchain`. |
| `setup-update-release-channel` | Update Release Channel… | `!installing && !toolsBusy()` | Inspects Elan state (`includeUsage: false`), opens `#workbench-picker` for `stable`, `beta`, and `nightly` (marking the active default channel if any), requires explicit installation consent (`#lake-confirm`), and executes `update_release_channel` (`elan toolchain install -- <channel>`). |
| `setup-uninstall-toolchains` | Uninstall Lean Versions… | `!installing && !toolsBusy()` | Inspects Elan state + `elan toolchain gc --json` + active `ServerSlot` (`includeUsage: true`), opens `#elan-uninstall-dialog` showing every installed toolchain with **Unused**, **In use** (with users and active Iron Lean session), or **Custom / Linked** badges, **Select Unused** / **Clear** helpers, requires explicit destructive confirmation via `#lake-confirm` listing exact targets (with extra warning for any in-use or default toolchain, and refusing any toolchain currently running in `ServerSlot`), and executes `uninstall_toolchains`. |

### Floating Release Channels vs Offline Preflight

In real Elan 4.x, setting `default_toolchain` to a release channel (`stable`, `beta`, or `nightly`) makes `elan dump-state --no-net` report `resolved_active.live = Err(...)` and `resolved_active.cached = Some(...)`. Iron Lean intentionally preserves its strict offline preflight invariant (`effective_toolchain()` in `src-tauri/src/lib.rs` returns `Toolchain::Unverified` rather than silently executing a stale cached channel). Accordingly:

- Selecting `stable`, `beta`, or `nightly` in **Select Default Lean Version…** installs the latest release on that channel (`elan toolchain install -- <channel>`) and sets Elan's `default_toolchain` to the channel name (`elan default -- <channel>`), preserving full Elan & **Update Release Channel…** parity.
- The picker detail, consent prompt, and completion status **explicitly disclose** that unpinned standalone `.lean` files in Iron Lean require an exact default version pin (or a `lean-toolchain` file) under offline preflight. Pinned Lake projects with `lean-toolchain` are unaffected by global default changes.

### IPC Contracts (`src-tauri/src/elan_manager.rs`, `src-tauri/src/main.rs`)

All five new IPC commands enforce `require_main_window(window.label())?`, validate `env_path_extensions` with `validate_server_options(&[], &env_path_extensions)`, pass `project_root = None` to `find_elan_in` and `extended_path` (never invoking workspace-relative executables), ignore any non-absolute `ELAN_HOME` (since probes run with `current_dir("/")`), and run every Elan subprocess with `current_dir("/")`, `stdin(Stdio::null())`, and `process_group(0)`.

- **Serialized Types (camelCase JSON):**
  - `ReleaseChannel`: `"stable" | "beta" | "nightly"`
  - `DefaultTarget`: `{ kind: "channel", channel: ReleaseChannel } | { kind: "exact", version: String }`
  - `ToolchainUsage`: `"unused" | "inUse" | "custom"`
  - `ElanToolchainEntry`: `{ name: String, isDefault: bool, isLinked: bool, usage: ToolchainUsage, usedBy: Vec<String>, totalUsers: usize, activeInSession: bool }`
  - `DefaultToolchainInfo`: `{ display: String, channel: Option<ReleaseChannel>, resolvedLive: Option<String>, resolvedCached: Option<String> }`
  - `ElanInventory`: `{ elanVersion: String, defaultToolchain: Option<DefaultToolchainInfo>, installed: Vec<ElanToolchainEntry> }`
  - `ElanJobEvent`: `{ kind: "progress", line: String } | { kind: "output", line: String }`
  - `DefaultToolchainOutcome`: `{ kind: "completed", target: String, installed: Vec<String>, defaultToolchain: Option<DefaultToolchainInfo> } | { kind: "cancelled" }`
  - `ChannelUpdateOutcome`: `{ kind: "completed", channel: ReleaseChannel, resolved: Option<String>, offlineFallback: bool, installed: Vec<String>, defaultToolchain: Option<DefaultToolchainInfo> } | { kind: "cancelled" }`
  - `UninstallOutcome`: `{ kind: "completed", removed: Vec<String>, remaining: usize, installed: Vec<String>, defaultToolchain: Option<DefaultToolchainInfo> } | { kind: "cancelled", message: String }`

### Native Architecture, Concurrency & Security Invariants (`src-tauri/src/elan_manager.rs`, `src-tauri/src/main.rs`)

1. **Dedicated Concurrency Slot, Lock Ordering, and Live-Session Coordination:**
   - Manage `ElanJobState(DownloadSlot)` in `src-tauri/src/main.rs` (reusing `DownloadSlot` and `ChildGroup` from `download_job.rs`, closed cleanly on app exit via `app.state::<ElanJobState>().0.close()`).
   - Store `toolchain_name: String` on `Server` (and expose `active_toolchain_state()` on `ServerSlot` returning `Idle | Starting | Running(String)`).
   - Add a non-blocking `is_busy()` check and an unnumbered `reserve_internal()` guard on `DownloadSlot` (occupying the slot without advancing `latest` so renderer `elanJobId` numbers stay synchronized): `uninstall_toolchains` refuses while `LakeJobState` is active, and `install_toolchain` (from Wave 0) acquires `ElanJobState::reserve_internal()` so no two commands can concurrently mutate `$ELAN_HOME/toolchains` or `settings.toml`.
   - **Lock ordering:** Never hold any mutex across subprocess execution or `.await`. Whenever multiple short locks are read synchronously, acquire strictly in the codebase's global lock order: **`ServerSlot` -> `Workspaces` -> `LakeJobState` -> `ElanJobState`**.
   - All three mutating commands reserve `ElanJobState::reserve_checked(job)` **before** running any pre-mutation `elan dump-state --no-net` check (eliminating TOCTOU races between concurrent mutations), verify Elan `>= 4.0.0`, wrap every spawned child immediately in a drop-guarded `AttachedElanChild` before any `.await`, and recheck `lease.is_cancelled()` between phases.

2. **Subprocess Bounding, Output Caps, and Streaming Discipline:**
   - **Read-only probes** (`elan --version`, `elan dump-state --no-net`, `elan toolchain gc --json`) run via `ChildGroup` + `waitid(WNOWAIT)` + `wait_and_sweep()` (reaping any grandchild processes on normal exit, error, or timeout), reading up to `limit + 1` bytes from `stdout` (returning an explicit size-limit error if `> limit`, rather than silently truncating JSON) while draining bounded `stderr` separately and parsing `stdout` only (Elan prints self-update notices and canonicalization warnings to `stderr`).
   - **Streaming mutations** (`elan toolchain install`, `elan default`, `elan toolchain uninstall`): parse stdout/stderr byte streams separating `\r`-only progress redraws from `\n`-terminated lines:
     - `\r`-only updates -> rate-limited (`>= 75 ms` between emits) `ElanJobEvent::Progress` (`sanitize_progress_line`, `<= 256` bytes), updating only the progress modal status line (never flooding Lean Output or triggering `autofocusOutput`).
     - `\n`-terminated lines -> `ElanJobEvent::Output` (`sanitize_output_line`, `<= 4 KiB` per line, bounded rolling tail `<= 8 KiB` for error context).

3. **Non-Installing Inspection (`inspect_elan_toolchains(window, include_usage: bool, env_path_extensions, slot: State<'_, ServerSlot>)`):**
   - Verifies Elan `>= 4.0.0` (`4 s`, `64 KiB` stdout cap); returns a clear error if missing or `< 4.0.0`.
   - Runs `elan dump-state --no-net` (`4 s`, `256 KiB` stdout cap) to obtain `toolchains.installed` (`resolved_name`, `path`), `isLinked` (via `symlink_metadata(path).map(|m| m.file_type().is_symlink()).unwrap_or(false)`), and `default`:
     - Parses Elan 4's exact JSON shapes (`Remote { origin, release, from_channel }`, `Local { name }`, `Path { path }`).
     - Sets `defaultChannel` only for exact `(origin, from_channel)` pairs where `release == from_channel`: `("leanprover/lean4", "stable" | "beta")` and `("leanprover/lean4-nightly", "nightly")`.
     - Marks `isDefault: true` when `resolved_name` matches `default.resolved.live.Ok` (or fallback `default.resolved.cached`).
   - When `include_usage == true` (used only by **Uninstall Lean Versions…**, avoiding experimental `gc` latency/failure on Select Default and Update Release Channel):
     - Runs `elan toolchain gc --json` (`8 s`, `256 KiB` stdout cap) and deserializes into a strict typed Serde struct requiring `unused_toolchains: Vec<String>` and `used_toolchains: Vec<{ user: String, toolchain: String }>`. Fails closed if `gc --json` exits non-zero or returns malformed JSON.
     - Ignores GC entries absent from `toolchains.installed`.
     - Merges live `ServerSlot` state: if `ServerSlot` is `Running(active_name)`, appends `"Active Iron Lean session"` to that toolchain's `usedBy` and sets `activeInSession = true`.
     - Applies fail-safe usage precedence: **`inUse`** (`activeInSession || isDefault || !usedBy.is_empty()`) > **`unused`** (in `unused_toolchains`) > **`custom`** (linked/other toolchain omitted by `gc`). Caps `usedBy` at 20 deduplicated sanitized entries plus `totalUsers`.

4. **Strict Validation & Mutating Commands:**
   - Shared `validate_toolchain_name(name: &str)`: `1..=128` UTF-8 bytes, `!starts_with('-')`, `!starts_with('/')`, `!ends_with('/')`, `!contains('\\')`, `!matches!(name, "." | "..")`, no `/` segment equal to `""`, `"."`, or `".."`, and no `ch.is_control() || ch.is_whitespace() || is_bidi_control(ch)`.
   - **`set_default_toolchain(window, job, target: DefaultTarget, allow_install: bool, env_path_extensions, events, elan_jobs)`:**
     - Reserves `ElanJobState` first, checks Elan `>= 4.0.0`, and inspects current `toolchains.installed` via `dump-state --no-net`.
     - For `DefaultTarget::Exact { version }`: rejects reserved channel/sentinel names (`"stable"`, `"beta"`, `"nightly"`, `"none"`, case-insensitively) even if a linked toolchain shares that name; validates with `validate_toolchain_name`; resolves in order: (a) verbatim match in `toolchains.installed` -> already installed (`spec = version`), else (b) `canonical_project_toolchain(&version)` -> `spec = canonical`, check whether `spec` is in `toolchains.installed`, else (c) reject as invalid.
     - **Native `allow_install` consent gate:** if `allow_install == false`, accepts **only** `DefaultTarget::Exact` resolved as already installed; rejects any `Channel` or uninstalled `Exact` with `"Explicit installation consent is required to download this Lean version."`.
     - **Two-step execution for `allow_install == true` (matching real Elan 4.x lazy defaults):**
       - When `target` is `Channel` or not yet installed:
         1. Run `elan toolchain install -- <spec>` (`10 min` timeout, cancellable with `ChildGroup` `SIGKILL` reaping). If it fails or is cancelled, return without running `elan default` (leaving `settings.toml` untouched).
         2. Recheck `!lease.is_cancelled()` and call `lease.begin_publish()`.
         3. Run `elan default -- <spec>` (`30 s` timeout, fast local write).
       - When already installed (`allow_install == false` or `true` for installed `Exact`): call `lease.begin_publish()` and run only `elan default -- <spec>` (`30 s` timeout).
     - Re-reads `dump-state --no-net` and returns `DefaultToolchainOutcome::Completed`.
   - **`update_release_channel(window, job, channel: ReleaseChannel, env_path_extensions, events, elan_jobs)`:**
     - Reserves `ElanJobState`, checks Elan `>= 4.0.0`, executes `elan toolchain install -- <channel>` (`10 min` timeout, cancellable with process-group reaping).
     - Scans streamed lines for Elan 4's offline-fallback warning (`"failed to query latest release"`), setting `offlineFallback: true` so the frontend truthfully warns that the release server could not be reached and the installed version was kept rather than claiming an update succeeded.
     - Re-reads `dump-state --no-net` and returns `ChannelUpdateOutcome::Completed`.
   - **`uninstall_toolchains(window, job, toolchains: Vec<String>, env_path_extensions, events, slot: State<'_, ServerSlot>, lake_jobs: State<'_, LakeJobState>, elan_jobs: State<'_, ElanJobState>)`:**
     - Rejects empty list or `> 64` items; deduplicates preserving order; validates every name with `validate_toolchain_name`.
     - Reserves `ElanJobState`, checks Elan `>= 4.0.0`, verifies against a fresh `dump-state --no-net` that every requested name exists verbatim in `toolchains.installed`, and **immediately before spawning `elan toolchain uninstall`** checks `ServerSlot` (`Starting` or `Running(active_name)` matching any requested name -> refuse with `"Stop Lean before uninstalling the active session's toolchain."`) and `LakeJobState::is_busy()` (refuse if busy).
     - Executes `elan toolchain uninstall -- <name1> <name2> ...` (`2 min` timeout, cancellable via `cancel_elan_job(job)`).
     - On cancellation: returns `UninstallOutcome::Cancelled { message }` warning that cancellation mid-uninstall may have removed earlier selections and advising the user to refresh/inspect remaining toolchains.
     - On exit `0`: re-reads `dump-state --no-net`, computes `removed` by diffing requested names against remaining `installed`, and returns `UninstallOutcome::Completed { removed, remaining, installed, defaultToolchain }`.
   - **`cancel_elan_job(window, job: u32, elan_jobs)`:** main-window-only, cancels via `ElanJobState` (supporting early cancellation before child spawn and `SIGKILL` to `-pgid` during execution).

### Frontend Workflows, Concurrency & State Updates (`src/elan-manager.mjs`, `src/editor-preferences.mjs`, `src/main.mjs`, `index.html`, `src/style.css`)

- Add pure helper module `src/elan-manager.mjs` exporting:
  - `defaultToolchainPicks(inventory, published, query)`: lists channels (`stable`, `beta`, `nightly`, each disclosing offline-preflight note and `requiresInstall: true`), installed versions (`requiresInstall: false`, marking current default and linked status), published releases, and exact pin entry (`requiresInstall: !installedSet.has(canonical)`).
  - `releaseChannelPicks(inventory, query)`: lists `stable`, `beta`, `nightly`, highlighting `inventory.defaultToolchain?.channel`.
  - `summarizeUninstallSelection(installed, selectedNames)`: computes counts/warnings for unused, in-use, default, active-session, and linked selections, enforcing the 64-item cap.
  - `shouldClearMissingToolchain(missingName, installedNames, activeDeclared, newDefault)`: returns `true` only if `missingName` is now present in `installedNames` or the active workspace is unpinned (`!activeDeclared`) and `newDefault` resolved to an installed exact version.
- **Single transition guard:** All three commands run inside **one** `projectTransition(async (owner) => { ... })` spanning inspection -> picker/dialog -> `#lake-confirm` -> `try { installing = true; editor.updateOptions({ readOnly: true }); updateControls(); ... } finally { installing = false; updateControls(); }` -> post-completion refresh. This guarantees no competing menu command, Command Palette action, detached InfoView action, project switch, or window close (`handleWorkbenchClose`) can overlap.
- **Shared monotonic `elanJobId` & progress modal:** All three mutating commands share one monotonic `elanJobId` counter and a generalized `withJobProgressDialog({ title, step, onCancel, run })` reusing `#lake-job-progress` (wiring Cancel & Escape to `cancel_elan_job(job)` without closing the dialog prematurely while the process exits).
- **UI & `#lake-confirm` bounds:**
  - Constrain `#lake-confirm-message` with `white-space: pre-line; max-height: 220px; overflow: auto; overflow-wrap: anywhere;` so multi-target uninstall confirmations fit cleanly at `840×600`.
  - Add one compact modal `#elan-uninstall-dialog` (`<= 840×600` scrolling list) handling empty state (`0` installed: disables **Select Unused**, **Clear**, and **Uninstall Selected…**), showing **Unused**, **In use** (with truncated `usedBy` / active session notice), and **Custom / Linked** badges, disabling the checkbox for `activeInSession === true` toolchains with an explicit `"Stop Lean first"` hint, capping selection at `64` items with an inline note, and defaulting Cancel focus.
- **Post-mutation workbench sync:**
  - Store `run.declaredToolchain = result.declared` in `startLean`.
  - Extend `composeConfigurationNotice` in `src/editor-preferences.mjs` with `defaultToolchainChanged: boolean`: after `set_default_toolchain` or `update_release_channel`, if `active?.ready && !active.broken && !active.declaredToolchain` and the updated default toolchain's resolved version differs from `active.toolchain` (or changed to a floating channel), set `active.defaultToolchainChanged = true` and call `refreshConfigurationNotice(active)` so the Restart Lean banner appears cleanly.
  - Clear `missingToolchain` only per `shouldClearMissingToolchain(...)`.

### Acceptance

- **JS unit (`tests/elan-manager.test.mjs`, `tests/workbench-ui.test.mjs`):**
  - Verify `defaultToolchainPicks`, `releaseChannelPicks`, `summarizeUninstallSelection` (including empty state, `inUse`/`default`/`activeInSession`/`custom`/`isLinked` flags, and 64-item cap), `shouldClearMissingToolchain`, and `composeConfigurationNotice({ defaultToolchainChanged: true })`.
  - Verify `#elan-uninstall-dialog` markup in `index.html`.
- **Rust (`src-tauri/tests/elan_manager.rs`):**
  - Verify `inspect_elan_toolchains` in disposable `ELAN_HOME` (and symlinked `ELAN_HOME`): parses `dump-state --no-net` (`Remote`, `Local { name }`, `Path { path }`) + optional `gc --json` (`include_usage: false` skips `gc`; `include_usage: true` classifies `inUse > unused > custom`, ignores non-installed GC entries, tags `isLinked`, merges active `ServerSlot` toolchain into `inUse`), rejects missing/`< 4.0.0` Elan and malformed `gc --json`, enforces `limit + 1` cap, and ignores relative `env_path_extensions` / relative `ELAN_HOME`.
  - Verify `validate_toolchain_name` rejects leading `-`, `/`, `\`, `..`, Unicode control/BiDi/whitespace, and `> 128` bytes; verify `DefaultTarget::Exact` rejects `"stable"`/`"beta"`/`"nightly"`/`"none"` even when a linked toolchain has that name.
  - Verify `set_default_toolchain` native consent gate (`allow_install: false` refuses channels & uninstalled versions), installed switch via real Elan 4.x in disposable `ELAN_HOME`, two-step install-then-default when `allow_install: true`, and rollback (leaving `default_toolchain` unchanged) when install fails or is cancelled.
  - Verify `update_release_channel` runs `toolchain install -- <channel>`, detects Elan 4's `"failed to query latest release"` offline fallback (`offlineFallback: true`), and routes `\r` progress vs `\n` output cleanly.
  - Verify `uninstall_toolchains` rejects empty, `> 64`, invalid, non-installed, busy-`LakeJobState`, `Starting`-`ServerSlot`, and active-session-toolchain targets; deduplicates and removes only selected toolchains via real Elan 4.x in disposable `ELAN_HOME`; computes `removed` by diffing fresh `dump-state --no-net`.
  - Verify `cancel_elan_job` early cancellation and live process-group `SIGKILL` reaping including grandchild processes, plus `install_toolchain` exclusion against `ElanJobState`.
- **macOS native WebDriver (`tests/native/elan-manager.mjs` via `--elan-manager` + `--detached-infoview`):**
  - Verify all 3 commands appear in native **Lean** menu and Command Palette both pre-project and with a project open.
  - Using an isolated disposable `ELAN_HOME` (with two installed toolchains, one linked custom toolchain, and stubbed Elan wrapper logging every command without touching `~/.elan` or network):
    - **Select Default Lean Version…:** switch installed exact version without consent prompt; select uninstalled exact version and `stable` channel -> verify `#lake-confirm` default focus on **Cancel** (Cancel leaves Elan untouched), and Confirm runs two-step `toolchain install` then `default` with `#lake-job-progress` (verifying competing commands & `handleWorkbenchClose` are blocked while running) and updates default.
    - **Update Release Channel…:** verify consent, Cancel no-op, Confirm runs `toolchain install -- stable` (and offline-fallback warning message), and live **Cancel** / Escape during a held install cancels cleanly and reaps the child process group!
    - **Uninstall Lean Versions…:** verify `#elan-uninstall-dialog` and `#lake-confirm` fit compact `840×600` in Dark Modern & Light Modern with **Unused**, **In use**, and **Custom / Linked** badges; verify **Select Unused** selects ONLY unused items; verify active-session toolchain is marked in-use and refused while Lean is running; verify Cancel leaves all toolchains intact; verify Confirm removes only selected toolchains and logs to Output.
  - Verify detached InfoView refuses `inspect_elan_toolchains`, `set_default_toolchain`, `update_release_channel`, `uninstall_toolchains`, and `cancel_elan_job` in `--detached-infoview`.

## 5C: System setup (`installDeps`, Elan lifecycle, and guided `installLean`)

Slice **5C** completes Wave 5 parity by implementing the remaining five `lean4.setup.*` commands (`lean4.setup.installDeps`, `lean4.setup.installElan`, `lean4.setup.updateElan`, `lean4.setup.uninstallElan`, and guided `lean4.setup.installLean`) on macOS without piping remote shell scripts into `sh`, while preserving explicit per-step consent, live-session safety, process-group reaping, and full isolation in tests.

### Commands & Menu Wiring (`src-tauri/src/main.rs`, `src/main.mjs`)

Add a **System Setup** submenu inside the native **Lean** submenu, route all five command IDs in `dispatch_file_menu` (automatically registered in `workbench_commands` for the Command Palette, main-window-only, available both with and without an open project):

| Command ID | Title | `when` predicate | Behavior |
| --- | --- | --- | --- |
| `setup-install-lean` | Install Lean… | `!installing && !toolsBusy()` | Runs non-installing preflight (`collect_setup_information`), then guides the user step-by-step inside **one** `projectTransition` using owner-scoped inner helpers (never calling re-entrant `projectTransition` wrappers) with explicit consent at each stage: (1) Apple Command Line Tools if missing (**Install**, **Skip for Now**, or **Cancel**), (2) Elan install if missing or Elan update if `< 4.0.0`, and (3) selecting/installing a default Lean 4 version via `selectDefaultToolchainWithOwner`. |
| `setup-install-deps` | Install Apple Command Line Tools… | `!installing && !toolsBusy()` | Pre-checks CLT via `collect_setup_information` (never invoking `/usr/bin/git` directly). If already installed, reports its developer directory cleanly without prompting; otherwise asks explicit consent (`#lake-confirm`, Cancel autofocus) and runs `install_apple_clt` (`/usr/bin/xcode-select --install`). |
| `setup-install-elan` | Install Elan… | `!installing && !toolsBusy()` | Pre-checks via `collect_setup_information`; if Elan is already installed, reports its version cleanly. Otherwise asks explicit consent (`#lake-confirm`, Cancel autofocus) disclosing the official GitHub binary archive URL, exact target `ELAN_HOME`, `--default-toolchain none` (no Lean version downloaded automatically), and shell startup file updates (`~/.profile`, `~/.bash_profile`, `~/.zprofile`), then runs `install_elan` inside `#lake-job-progress`. |
| `setup-update-elan` | Update Elan… | `!installing && !toolsBusy()` | Checks for an active Lean session in the frontend before confirmation (refusing while Lean is running), verifies Elan is installed and self-managed under `ELAN_HOME`, asks explicit consent (`#lake-confirm`), and runs `update_elan` (`elan self update`) inside `#lake-job-progress`. |
| `setup-uninstall-elan` | Uninstall Elan… | `!installing && !toolsBusy()` | Checks for an active Lean session in the frontend before confirmation (refusing while Lean is running), verifies Elan is installed and self-managed under `ELAN_HOME`, displays a destructive confirmation (`#lake-confirm`, Cancel autofocus) naming the exact target `ELAN_HOME` directory and warning that **all installed Lean toolchains** inside it will be removed, and runs `uninstall_elan` (`elan self uninstall -y`) inside `#lake-job-progress`. |

Also add a quick **Install Lean…** follow-up button to `#setup-tab-guide` in `#setup-help-dialog` (`data-setup-action="setup-install-lean"`), updating `setupHelpDialog.updateActionButtons()` to disable it when `exporting || installing || toolsBusy()`.

### Structured `SetupSummary` Extensions (`src-tauri/src/setup_diagnostics.rs`)

Add structured fields to `SetupSummary` so frontend setup flows never rely on brittle status-string parsing (preserving existing Markdown formatting in `format_setup_markdown`):
- `elanHome: Option<String>` — resolved via shared `resolve_elan_home` helper (un-canonicalized normalized path matching what `elan` operates on, or `None` if `ELAN_HOME` is invalid/relative or `HOME` is unavailable).
- `cltInstalled: bool` — `true` iff `<dev_dir>/usr/bin/git --version` succeeded via `xcode-select -p`.
- `elanState: "missing" | "outdated" | "ready" | "error"` — structured classification of Elan (`ready` = `>= 4.0.0` and `dump-state --no-net` succeeded; `outdated` = `< 4.0.0`; `missing` = not found; `error` = failed to execute or malformed output).
- `elanManagedExternally: bool` — `true` when `find_elan_in` found `elan` outside canonical `<resolved_elan_home>/bin` (for example, Homebrew `/opt/homebrew/bin/elan`).

### IPC Contracts (`src-tauri/src/system_setup.rs`, `src-tauri/src/main.rs`)

All four new native IPC commands enforce `require_main_window(window.label())?`, reserve `ElanJobState::reserve_checked(job)` (sharing the frontend's monotonic `elanJobId` counter and `cancel_elan_job`), validate `env_path_extensions` with `validate_server_options(&[], &env_path_extensions)` where applicable, pass `project_root = None` to `find_elan_in`/`extended_path`, reuse subprocess/streaming helpers from `elan_manager.rs` (`probe_elan_stdout`, `run_elan_streaming`, `AttachedElanChild`, `waitid_exited`, `ElanEnvironment`), run every subprocess with `current_dir("/")`, `stdin(Stdio::null())`, and `process_group(0)`, and preserve the global lock order (`ServerSlot` -> `Workspaces` -> `LakeJobState` -> `ElanJobState`, never across subprocesses or `.await`).

- **Serialized Outcomes (camelCase JSON):**
  - `CltInstallOutcome`: `{ kind: "alreadyInstalled", developerDir: String } | { kind: "promptLaunched", message: String } | { kind: "cancelled" }`
  - `ElanInstallOutcome`: `{ kind: "alreadyInstalled", version: String } | { kind: "completed", version: String, elanHome: String } | { kind: "cancelled" }`
  - `ElanUpdateOutcome`: `{ kind: "completed", beforeVersion: String, afterVersion: String } | { kind: "cancelled" }`
  - `ElanUninstallOutcome`: `{ kind: "completed", elanHome: String } | { kind: "cancelled", message: String }`

### Native Architecture & Security Invariants (`src-tauri/src/system_setup.rs`, `src-tauri/src/setup_diagnostics.rs`, `src-tauri/src/main.rs`)

1. **Shared `ELAN_HOME`, External-Elan, and E2E Binary Validators:**
   - **`resolve_elan_home(elan_home: Option<&OsStr>, home: Option<&OsStr>) -> Result<PathBuf, String>`:**
     - If `elan_home` is `Some` and non-empty: require `Path::new(v).is_absolute()` (fail closed with `Err("ELAN_HOME must be an absolute path.")` if relative — never silently falling back to `$HOME/.elan`!).
     - Otherwise require `home` to be `Some`, non-empty, and absolute (never falling back to `getpwuid`), returning `<home>/.elan`.
   - **Self-managed Elan check (`verify_self_managed_elan`):** Before `update_elan` or `uninstall_elan`, canonicalize both the located `elan` binary's parent directory and `<resolved_elan_home>/bin` (handling symlinked `ELAN_HOME` and symlinked `elan` binaries cleanly); if they differ, return an actionable error (`"Elan at <path> is managed outside <elan_home> (for example, by Homebrew). Update or uninstall it with your package manager."`).
   - **Shared E2E `xcode-select` validator (`resolve_xcode_select_binary`):** Used by **both** `SetupEnvironment::current()` (so `collect_setup_information` honors it!) and `install_apple_clt`. Under `#[cfg(feature = "e2e")]`, if `IRON_LEAN_TEST_XCODE_SELECT` is set and non-empty, require an absolute path whose canonical parent (`open_picked_directory`) is inside canonical `std::env::temp_dir()` and whose leaf (`fstatat(..., AT_SYMLINK_NOFOLLOW)`) is an executable regular file — **failing closed** with `Err` if invalid rather than falling back to `/usr/bin/xcode-select`.

2. **Apple Command Line Tools (`install_apple_clt(window, job, elan_jobs)`):**
   - Reserves `ElanJobState::reserve_checked(job)`.
   - Idempotent pre-check: probes `<xcode_select> -p` (`4 s`, `64 KiB` cap); if it exits 0 and `<dev_dir>/usr/bin/git --version` succeeds, returns `CltInstallOutcome::AlreadyInstalled { developerDir }`.
   - Otherwise executes `<xcode_select> --install` attached to `lease` via `AttachedElanChild` (`15 s` timeout, `current_dir("/")`, `stdin(Stdio::null())`, `process_group(0)`).
   - Returns `CltInstallOutcome::Cancelled` if cancelled, `CltInstallOutcome::PromptLaunched` on exit 0 (instructing the user to finish Apple's Software Update installer and then click **Refresh** in **Setup Guide** or re-run **Install Lean…**), or a sanitized bounded error (`<= 512` bytes) on failure.

3. **Elan Installation without Remote Shell Execution (`install_elan(window, job, env_path_extensions, events, elan_jobs)`):**
   - Reserves `ElanJobState::reserve_checked(job)`, validates `HOME` is set and absolute, and resolves `elan_home = resolve_elan_home(...)` (failing closed on relative `ELAN_HOME`).
   - Checks `find_elan_in(...)`; if Elan is already installed, probes `elan --version` and returns `ElanInstallOutcome::AlreadyInstalled { version }` without modifying anything.
   - Maps compile-time `std::env::consts::ARCH` strictly to `"aarch64-apple-darwin"` or `"x86_64-apple-darwin"` and constructs the fixed compile-time HTTPS URL:
     `https://github.com/leanprover/elan/releases/latest/download/elan-<triple>.tar.gz`.
   - Creates a private `0o700` `tempfile::TempDir` staging directory (`iron-lean-elan-init-*`).
   - **Hardened download step** (cancellable via `ElanJobState`, `5 min` timeout):
     - Production: spawns `/usr/bin/curl --disable --no-netrc --proto =https --tlsv1.2 --proto-redir =https --max-redirs 5 --connect-timeout 15 --speed-limit 1024 --speed-time 60 --max-time 300 --max-filesize 67108864 -fsSL -- <url>` with `env_clear()`, `HOME=/var/empty`, `LC_ALL=C`, and **only** validated proxy variables from `collect_git_proxy_env()`. Streams `curl` stdout in Rust into `<stage>/elan-init.tar.gz` opened with `O_CREAT | O_EXCL | O_NOFOLLOW` (`0o600`), enforcing a hard `64 MiB + 1` byte cap mid-stream (closing chunked-transfer bypass on macOS < 15), emitting rate-limited `ElanJobEvent::Progress` byte-count updates, and sanitizing `curl` stderr via `sanitize_output_line` so proxy credentials are redacted.
     - Under `#[cfg(feature = "e2e")]`: if `IRON_LEAN_TEST_ELAN_ARCHIVE` is set and non-empty, validates parent via `open_picked_directory` + `starts_with(canonical_temp)`, opens the leaf via `openat(..., O_RDONLY | O_NOFOLLOW | O_CLOEXEC)` verifying `S_IFREG` and `<= 64 MiB` (**failing closed** on any invalid path, never falling back to GitHub), and copies it into `<stage>/elan-init.tar.gz`.
   - **Strict BSD `tar` inspection & zero-disk-write stdout extraction** (verified against real upstream `elan-aarch64-apple-darwin.tar.gz` containing solely `elan-init`):
     - With `LC_ALL=C TZ=UTC`, `ChildGroup`, `15 s` timeout, `64 KiB` cap:
       1. Run `/usr/bin/tar -tzf <stage>/elan-init.tar.gz` and require stdout to match **verbatim** `b"elan-init\n"` or `b"./elan-init\n"` (eliminating spaces, trailing spaces, control chars, traversal, and multiple entries).
       2. Run `/usr/bin/tar -tvzf <stage>/elan-init.tar.gz` and require strictly 1 `\n`-terminated line whose first byte is `b'-'` (regular file only — rejects symlinks, hardlinks, directories, FIFOs, devices) and whose untrimmed line ends with `" " + exact_member_name`.
     - Extract via `/usr/bin/tar -xOzf <stage>/elan-init.tar.gz -- <exact_member_name>` (`30 s` timeout, cancellable via `ElanJobState` + `ChildGroup`), streaming stdout directly in Rust into `<stage>/elan-init` created with `O_CREAT | O_EXCL | O_NOFOLLOW` (`0o700`), reading at most `64 MiB + 1` bytes (requiring `1..=64 MiB`, stopping zip bombs mid-stream!), and calling `sync_all()` before closing. `tar` never creates any filesystem node on disk.
   - **Execution step** (genuinely cancellable via `ElanJobState` — **no** `begin_publish()` call, `2 min` timeout):
     - Runs `<stage>/elan-init -y --default-toolchain none` with `ELAN_HOME=<elan_home>`, `HOME=<home>`, and extended `PATH` (never silently downloading a Lean version!).
   - Re-probes `<elan_home>/bin/elan --version` specifically and returns `ElanInstallOutcome::Completed { version, elanHome }`. The `TempDir` staging directory drops and cleans up automatically on every exit path.

4. **Elan Update (`update_elan(window, job, env_path_extensions, events, server_slot, lake_jobs, elan_jobs)`):**
   - Reserves `ElanJobState::reserve_checked(job)`.
   - Verifies Elan is installed (`find_elan_in`), verifies it is self-managed under `resolve_elan_home(...)`, and probes `beforeVersion` (allows updating Elan `< 4.0.0` as well as `>= 4.0.0`).
   - Immediately before spawning `elan self update`, checks `ServerSlot` (`Starting` or `Running` -> refuse with `"Stop Lean before updating Elan."`) and `LakeJobState::is_busy()` (refuse with `"Wait for the active Lake operation to finish before updating Elan."`).
   - Runs `elan self update` (`5 min` timeout, cancellable via `ChildGroup` reaping, `\r` progress vs `\n` output streaming).
   - Re-probes `<elan_home>/bin/elan --version` and returns `ElanUpdateOutcome::Completed { beforeVersion, afterVersion }`.

5. **Elan Uninstall (`uninstall_elan(window, job, expected_elan_home, env_path_extensions, events, server_slot, lake_jobs, elan_jobs)`):**
   - Reserves `ElanJobState::reserve_checked(job)` and requires `HOME` to be set and absolute.
   - Resolves `elan_home = resolve_elan_home(...)` (failing closed on relative `ELAN_HOME`) and verifies Elan is installed and self-managed under `<elan_home>/bin`.
   - **Catastrophic-delete & confirmation guards:**
     - Requires `expected_elan_home` to match `elan_home` verbatim.
     - Refuses if `elan_home` (or its canonical path) is `/`, equals `$HOME` (or canonical `$HOME`), matches `is_forbidden_system_root`, or does not contain `bin/elan`.
   - Immediately before spawning `elan self uninstall -y`, checks `ServerSlot` (`Starting` or `Running` -> refuse with `"Stop Lean before uninstalling Elan."`) and `LakeJobState::is_busy()` (refuse with `"Wait for the active Lake operation to finish before uninstalling Elan."`).
   - Executes `elan self uninstall -y` (`2 min` timeout, genuinely cancellable via `ElanJobState` — **no** `begin_publish()` call — returning `ElanUninstallOutcome::Cancelled { message }` warning that `$ELAN_HOME` may be partially removed if cancelled mid-uninstall).
   - Returns `ElanUninstallOutcome::Completed { elanHome }`.

### Frontend Guided Flow & Safety (`src/system-setup.mjs`, `src/main.mjs`, `index.html`)

- Add pure helper module `src/system-setup.mjs` exporting:
  - `planInstallLeanStep(report, { skipClt = false } = {})` -> `{ step: 'error' | 'clt' | 'install-elan' | 'update-elan' | 'select-toolchain' | 'ready', reason?: string }`:
    - `'error'` if `report.errors` contains `id === 'curl'`, `summary.elanState === 'error'`, or `summary.elanState === 'outdated' && summary.elanManagedExternally`.
    - `'clt'` if `!summary.cltInstalled && !skipClt`.
    - `'install-elan'` if `summary.elanState === 'missing'`.
    - `'update-elan'` if `summary.elanState === 'outdated'`.
    - `'select-toolchain'` if `summary.totalInstalledToolchains === 0 || summary.activeToolchain === 'None'`.
    - `'ready'` otherwise.
  - Confirmation copy builders for CLT install, Elan install (disclosing exact `elanHome`, GitHub release URL, `--default-toolchain none`, and shell profile edits), Elan update, and Elan uninstall (disclosing exact `elanHome` and full toolchain removal).
- Factor owner-scoped helpers (`selectDefaultToolchainWithOwner(owner, envPathExtensions)`, `runInstallAppleClt(owner)`, `runInstallElan(owner, envPathExtensions, report)`, `runUpdateElan(owner, envPathExtensions, report)`) so guided `installLean` executes every step inside **one** `projectTransition` without re-entry:
  - When `'clt'`: `#lake-confirm` offers **Install Command Line Tools** (`'confirm'`), **Skip for Now** (`'secondary'`), or **Cancel** (`'cancel'`). On `'confirm'` -> runs `install_apple_clt`; if `promptLaunched`, stops the wizard cleanly with clear status instructing the user to finish Apple's installer and re-run **Install Lean…**. On `'secondary'` -> sets `skipClt = true` and re-evaluates!
  - When `'install-elan'` / `'update-elan'`: asks explicit consent -> runs `install_elan` / `update_elan` -> re-fetches `collect_setup_information` and continues to `'select-toolchain'`.
  - When `'select-toolchain'`: calls `selectDefaultToolchainWithOwner(owner, envPathExtensions)`.
  - When `'ready'`: informs the user that Elan and Lean 4 are installed and offers to open **Select Default Lean Version…** or close.
- Log concise summaries to Lean Output (`writeOutput`) on `install_elan`, `update_elan`, and `uninstall_elan` completion; clear `project.leanFailure` on `install_elan` / `update_elan` success; clear `missingToolchain` (`setMissingToolchain(undefined)`) on `uninstall_elan` success.

### Acceptance

- **JS unit (`tests/system-setup.test.mjs`, `tests/workbench-ui.test.mjs`):**
  - Verify `planInstallLeanStep` across all states (`error` on missing `curl`, broken Elan, externally managed outdated Elan; `clt` vs `skipClt: true`; `install-elan`; `update-elan`; `select-toolchain` on 0 toolchains or `activeToolchain === 'None'`; `ready`).
  - Verify confirmation copy builders include exact target paths, shell-profile disclosure for Elan install, and destructive warnings for Elan uninstall.
  - Verify `#setup-tab-guide` exposes `data-setup-action="setup-install-lean"`.
- **Rust (`src-tauri/tests/system_setup.rs`):**
  - Verify `install_apple_clt_with`: returns `AlreadyInstalled` when `<dev_dir>/usr/bin/git` works; invokes `xcode-select --install` and returns `PromptLaunched` when missing; returns bounded sanitized error on failure; rejects invalid `IRON_LEAN_TEST_XCODE_SELECT` fail-closed.
  - Verify `install_elan_with`: returns `AlreadyInstalled` when Elan already exists; verifies scrubbed `curl` env (`--disable` first, `--no-netrc`, proxy allowlist only, no `CURL_HOME` leak, chunked/>64 MiB download cap); rejects tarballs with `..` traversal, absolute paths, symlinks, hardlinks, FIFOs, spaces/trailing spaces in name, multiple entries, wrong entry name, or >64 MiB uncompressed zip bomb **before** writing anything malicious; extracts valid `elan-init` via `tar -xOzf` into `0o700` temp file, runs `elan-init -y --default-toolchain none` inside disposable `ELAN_HOME` + `HOME`, re-probes `<elan_home>/bin/elan --version`, cleans up staging temp dir, fails closed on invalid `IRON_LEAN_TEST_ELAN_ARCHIVE`, rejects relative `ELAN_HOME`, and supports early & mid-execution cancellation with process-group reaping.
  - Verify `update_elan_with`: upgrades outdated Elan 3.1.1 -> 4.4.0 in disposable `ELAN_HOME`, refuses externally managed Elan, refuses when `ServerSlot` is `Starting`/`Running` or `LakeJobState` is busy, and supports live cancellation with grandchild reaping.
  - Verify `uninstall_elan_with`: refuses mismatched `expected_elan_home`, relative `ELAN_HOME`, dangerous targets (`/` / `$HOME` / system root), externally managed Elan, and active `ServerSlot`/`LakeJobState`; handles symlinked `ELAN_HOME` and runs `elan self uninstall -y` cleanly in disposable `ELAN_HOME` + `HOME`, with partial-removal cancel notice.
- **macOS native WebDriver (`tests/native/system-setup.mjs` via `--system-setup` + `--detached-infoview`):**
  - Launch with scrubbed `PATH=/usr/bin:/bin:/usr/sbin:/sbin` (preventing host `~/.elan/bin` or Homebrew leakage), disposable `HOME`, disposable `ELAN_HOME`, stub `IRON_LEAN_TEST_XCODE_SELECT`, and stub `IRON_LEAN_TEST_ELAN_ARCHIVE` `.tar.gz`.
  - Verify all 5 commands appear in **Lean → System Setup** and Command Palette pre-project and with a project open, and `#setup-tab-guide` exposes **Install Lean…**.
  - Exercise **Install Apple Command Line Tools…** (consent Cancel no-op, Confirm -> `promptLaunched`, then CLT present -> `alreadyInstalled` without prompt), **Install Elan…** (consent disclosure & Cancel no-op, Confirm -> extracts stub `elan-init` and installs Elan 4.4.0 into disposable `ELAN_HOME`), **Update Elan…** (consent, Confirm, live-session refusal), **Uninstall Elan…** (exact `ELAN_HOME` disclosure, Cancel no-op, live-session refusal, Confirm after Stop Lean), and **Guided Install Lean…** (missing CLT -> Skip -> missing Elan -> install Elan -> select default toolchain).
  - Verify detached InfoView refuses `install_apple_clt`, `install_elan`, `update_elan`, and `uninstall_elan` in `--detached-infoview` (all 34 main-window-only commands).
- **Manual macOS checks (recorded before code review):**
  - Real upstream `elan-<arch>-apple-darwin.tar.gz` download, strict archive inspection, and installation into a disposable `ELAN_HOME` + `HOME` (confirming real `elan-init -y --default-toolchain none` installs Elan `>= 4.0.0` cleanly without downloading a Lean version or touching real `~/.elan`).
  - Real `/usr/bin/xcode-select` detection check on macOS host.
  - Compact `840×600` Dark Modern & Light Modern check of `#setup-tab-guide` (with **Install Lean…**) and `#lake-confirm` for **Uninstall Elan…**.
