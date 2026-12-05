# Wave 7: Official extension parity closeout

**Reference:** [`leanprover.lean4` 0.0.243](https://github.com/leanprover/vscode-lean4/tree/9ac77ca57bf7b7ee5907269142a5bef979aa15bf), commit `9ac77ca57bf7b7ee5907269142a5bef979aa15bf`. The [manifest](https://github.com/leanprover/vscode-lean4/blob/9ac77ca57bf7b7ee5907269142a5bef979aa15bf/vscode-lean4/package.json) has 84 commands and 40 settings. The [manual](https://github.com/leanprover/vscode-lean4/blob/9ac77ca57bf7b7ee5907269142a5bef979aa15bf/vscode-lean4/manual/manual.md) adds workflows supplied by VS Code itself.

**Status:** Closed on the Lean 4.36.0 macOS baseline. Independent design, code, and documentation reviews passed. The inventory records the intentional differences and deferred server-dependent work.

## Closeout scope and acceptance

Close the [roadmap](official-extension-roadmap.md) against the installed Lean 4.36.0 baseline. Map every pinned contribution and manual heading to an Iron Lean action, verified behavior, documented equivalent, or named exception. Use earlier wave evidence for individual capabilities and rerun the consolidated proof, pinned Mathlib, startup/recovery, menu, appearance, and packaged acceptance on the final checkout. Report real regressions and distinguish them from unavailable server capabilities and intentional host differences. No extension-host compatibility layer, newer toolchain installation, or additional workbench settings are part of this closeout.

Use the existing test-only WKWebView driver, with disposable workspaces or isolated Elan homes for changing state. Test the production bundle through Launch Services with the native File menu and picker; inspect compact Dark Modern and Light Modern images. Record the platform, exact Lean/Mathlib versions, commands, results, and remaining exceptions. Acceptance requires a reviewed inventory and reproducible evidence for each consolidated check.

Wave 6 passed its separate review and landed in `57eee36` and `844b9de`. The inventory below cites reproducible earlier evidence from the [editor and InfoView roadmap](official-extension-roadmap.md), [Wave 3](wave-3-navigation.md), [Wave 4](wave-4-project-workflows.md), [Wave 5](wave-5-setup-diagnostics.md), and [Wave 6](wave-6-loogle-and-widgets.md). The final-checkout results are recorded separately under Closeout run.

## Manifest commands

The commands in each row share an implementation or acceptance path. `--` flags in the evidence column are for `tests/native/proof.mjs`, built using `npm run test:native -- <flags>`. In-widget context menu entries appear on applicable content rather than as document-independent palette commands.

| Pinned command IDs | Workbench action or disposition | Reproducible check |
| --- | --- | --- |
| `lean4.restartServer`, `lean4.stopServer`, `lean4.restartFile`, `lean4.refreshFileDependencies`, `lean4.redisplaySetupError` | **Lean → Restart Lean**, **Stop Lean**, **Restart File**, and **Show Setup Error**. Restart File refreshes that file's dependencies, covering both upstream names. | Default proof, `--stop-lean`, `--restart-lean-file`, `--redisplay-setup-error`. |
| `lean4.input.convert`, `lean4.input.findSymbol`, `lean4.input.insertSymbol`, `lean4.input.copySymbol` | Lean abbreviation conversion and Find/Insert/Copy Unicode Symbol. Tab is contextual; Option-Command-\ chooses Insert for an editable editor and Copy otherwise. | `--unicode-tab`, `--unicode-symbols`; Wave 1 native checks before trust. |
| `lean4.displayGoal`, `lean4.toggleInfoview`, `lean4.displayList`, `lean4.infoView.copyToComment`, `lean4.infoView.toggleStickyPosition`, `lean4.infoView.toggleUpdating`, `lean4.infoView.toggleExpectedType` | Show Goal, Lean InfoView, Toggle All Messages, Copy Contents to Comment, Toggle Pin, Toggle Live Updates, Toggle Expected Type. | `--infoview-display-commands`, `--copy-proof-comment`, `--infoview-pins`. |
| `lean4.infoview.goToDefinition`, `lean4.infoview.select`, `lean4.infoview.unselect`, `lean4.infoview.unselectAll` | InfoView term context menu and Shift-click selection. | `--infoview-trace-context`, `--widgets` (selected locations as widget input). |
| `lean4.infoview.pause`, `lean4.infoview.unpause`, `lean4.infoview.pin`, `lean4.infoview.unpin`, `lean4.infoview.refresh`, `lean4.infoview.pauseAllMessages`, `lean4.infoview.unpauseAllMessages` | InfoView state header and context menu. All Messages can pause independently. | `--infoview-pause-edits`, `--infoview-pin-edits`, `--infoview-display-commands`, `--detached-infoview`. |
| `lean4.infoview.copyState`, `lean4.infoview.copyMessage`, `lean4.infoview.goToPinnedLocation`, `lean4.infoview.goToMessageLocation`, `lean4.infoview.hideTraceSearch`, `lean4.infoview.showTraceSearch` | InfoView context menu and inline actions. Copies from the widget-capable view are confirmed in the workbench. | `--infoview-trace-context`, `--infoview-pins`, `--detached-infoview`, `--widgets`; separately walk through **Go to Source Location of Message** as described below. |
| `lean4.infoview.displayTargetBeforeAssumptions`, `lean4.infoview.displayAssumptionsBeforeTarget`, `lean4.infoview.hideTypeAssumptions`, `lean4.infoview.showTypeAssumptions`, `lean4.infoview.hideInstanceAssumptions`, `lean4.infoview.showInstanceAssumptions`, `lean4.infoview.hideInaccessibleAssumptions`, `lean4.infoview.showInaccessibleAssumptions`, `lean4.infoview.hideLetValues`, `lean4.infoview.showLetValues`, `lean4.infoview.hideGoalNames`, `lean4.infoview.showGoalNames`, `lean4.infoview.emphasizeFirstGoal`, `lean4.infoview.deemphasizeFirstGoal`, `lean4.infoview.saveSettings` | InfoView gear/context menu. **Save Current Settings to Default Settings** persists the seven display fields. | `--infoview-settings-save`, `--detached-infoview`; `tests/infoview-context-menu.test.mjs` lists all 32 entry keys. |
| `lean4.loogle.search` | **Lean → Search with Loogle…**. Select text or type a query; submit explicitly. | `--loogle` uses a loopback mock; real `Nat.add_comm` query recorded in [Wave 6](wave-6-loogle-and-widgets.md). |
| `lean4.troubleshooting.showTroubleshootingGuide`, `lean4.troubleshooting.showOutput`, `lean4.troubleshooting.showSetupInformation` | Help troubleshooting, Lean Output, and Setup Information with copy/export. | `--setup-diagnostics`. |
| `lean4.docs.showSetupGuide`, `lean4.docs.showExtensionManual`, `lean4.docs.showDocResources`, `lean4.docs.showAbbreviations` | **Help** guide, official manual, trusted documentation URLs, and the Unicode abbreviation reference. | `--setup-diagnostics`, `--unicode-symbols`. |
| `lean4.setup.installLean`, `lean4.setup.installDeps`, `lean4.setup.installElan`, `lean4.setup.updateElan`, `lean4.setup.uninstallElan` | **Lean → System Setup**, including guided Install Lean and Apple Command Line Tools on macOS. | `--system-setup`, `--approved-install`. |
| `lean4.setup.selectDefaultToolchain`, `lean4.setup.updateReleaseChannel`, `lean4.setup.uninstallToolchains` | Default version, channel update, and version removal are directly under **Lean**. | `--elan-manager` in an isolated Elan home. |
| `lean4.project.createStandaloneProject`, `lean4.project.createMathlibProject`, `lean4.project.open`, `lean4.project.clone`, `lean4.project.selectProjectToolchain` | **File → New Lean Project…** with Lean/Mathlib starters, **Open Project…**, **Download Lean Project…**, and **Select Project Lean Version…**. Opening a standalone file has its own native picker. | `--create-projects`, `--download-projects`, `--project-toolchain`, `--published-releases`, `--nested-projects`, `--standalone-files`. |
| `lean4.project.build`, `lean4.project.clean`, `lean4.project.updateDependency`, `lean4.project.fetchCache`, `lean4.project.fetchOpenFileCaches`, `lean4.project.fetchAllOpenFileCaches`, `lean4.project.fetchFileCache` | Project Build, Clean, Update Dependency, and Mathlib cache for project, selected open Lean sources, all open Lean sources, or the current source. | `--lake-workflows` verifies cache routing through a fixture executable; `--update-dependency` verifies the targeted update. The prepared Mathlib smoke uses a cache prepared outside the app. |
| `lean4.leanModuleHierarchy.showModuleHierarchy`, `lean4.leanModuleHierarchy.showInverseModuleHierarchy`, `lean4.leanModuleHierarchy.refresh`, `lean4.leanModuleHierarchy.showImports`, `lean4.leanModuleHierarchy.showImportedBy`, `lean4.copyModuleName` | **Go → Show Module Imports**, **Show Importing Modules**, and **Copy Module Name**. Hierarchy direction and refresh are in its own view and enabled only with the provider. | `--module-navigation`, `--project-navigation`. |
| `lean4.foldAllProofs`, `lean4.unfoldAllProofs` | Deferred: there are no proof-only commands on this baseline. Lean 4.36 does not report proof-specific ranges. | `--folding` exercises controlled ordinary folds and fallback; `--folding-live` exercises ordinary server ranges. These do not assert proof-command availability. |

## Manifest settings and other contributions

| Pinned setting IDs | Workbench behavior or disposition | Reproducible check |
| --- | --- | --- |
| `lean4.input.enabled`, `lean4.input.customTranslations`, `lean4.input.languages`, `lean4.input.leader`, `lean4.input.eagerReplacementEnabled` | **Lean Settings → Unicode Input**. Language IDs act only on matching supported editable models. | `--unicode-settings-save`, `--unicode-settings-reload`, `--unicode-input`. |
| `lean4.automaticallyBuildDependencies`, `lean4.envPathExtensions`, `lean4.serverArgs`, `lean4.trace.server` | **Lean Settings → Lean Server** applies the allowed preferences to one Lean session. Trace levels are live; process launch settings take effect on restart where applicable. The dependency-build toggle is unavailable before Lean 4.2; those servers always build dependencies. | `--server-preferences-save`, `--server-preferences-reload`. |
| `lean4.alwaysAskBeforeInstallingLeanVersions`, `lean4.autofocusOutput`, `lean4.showSetupWarnings`, `lean4.logging.enabled`, `lean4.logging.dir`, `lean4.logging.allowedMethods`, `lean4.logging.disallowedMethods` | **Lean Settings → Setup & Diagnostics**. Consent is always required; the reference's bypass preference is not implemented. | `--setup-diagnostics`, `--missing-toolchain`, `--approved-install`. |
| `lean4.infoview.autoOpen`, `lean4.infoview.style` | **Lean Settings → InfoView** controls launch visibility, font family, size, and line spacing. Raw CSS and arbitrary themes are outside the supported presentation controls. | `--infoview-typography-save`, `--detached-infoview`. |
| `lean4.infoview.autoOpenShowsGoal`, `lean4.infoview.debounceTime`, `lean4.infoview.showExpectedType`, `lean4.infoview.expectedTypeVisibility`, `lean4.infoview.showTooltipOnHover`, `lean4.infoview.messageOrder` | InfoView settings for initial Messages state, update delay, expected-type visibility, tooltips, and message order. The legacy expected-type boolean has the same visible effect through the three-way control. | `--infoview-rendering-save` and `--infoview-display-commands`. |
| `lean4.infoview.allErrorsOnLine` | Bundled default retained: the upstream setting only affects the fallback, while Lean 4.36 supplies interactive diagnostics by line. No partially effective toggle is exposed. | `--diagnostic-decorations`; cursor-local silent diagnostics and independent All Messages. |
| `lean4.infoview.showGoalNames`, `lean4.infoview.emphasizeFirstGoal`, `lean4.infoview.reverseTacticState`, `lean4.infoview.hideTypeAssumptions`, `lean4.infoview.hideInstanceAssumptions`, `lean4.infoview.hideInaccessibleAssumptions`, `lean4.infoview.hideLetValues` | Save the corresponding InfoView gear options as defaults. | `--infoview-settings-save`, `--infoview-settings-reload`. |
| `lean4.alwaysShowTitleBarMenu` | Native **Lean** menu and Command Palette offer context-appropriate commands. No VS Code title-bar button. | `--project-navigation --project-navigation-ax`, packaged picker. |
| `lean4.showDiagnosticGutterDecorations`, `lean4.showUnsolvedGoalsDecoration`, `lean4.unsolvedGoalsDecorationLightThemeColor`, `lean4.unsolvedGoalsDecorationDarkThemeColor`, `lean4.goalsAccomplishedDecorationKind`, `lean4.decorationEditDelay` | **Lean Settings → Proof Decorations**. | `--diagnostic-decorations`, `--proof-decorations`. |
| `lean4.foldProofsByDefault` | The default setting and proof-only commands are absent in this baseline. Ordinary source folds are available. | `--folding`, `--folding-live`; proof-specific support remains deferred. |

- **Languages, grammars, and defaults:** `.lean` is admitted as `lean4` with `source.lean4` syntax; the upstream `lean` compatibility ID has no separate admitted model. `.lean4markdown` uses the adapted Markdown grammar. The workflows represented by upstream scopes `source.lean4.markdown` and `markdown.lean4.codeblock` are rendered Lean fences. Verify those fences, Lean bracket/comment/indentation rules, and UTF-8/whitespace save behavior with `--highlighting`, `--markdown-documents`, `--editor-defaults`, and `--save-defaults`. Markdown editing does not launch Lean on its own.
- **Semantic markup and scopes:** supported Lean token roles layer on TextMate. `--semantic-highlighting` and `--doc-markup` cover ordinary semantics and lexical markup. The manifest's `markup`, `markupText`, `markupHeading`, `markupQuote`, `markupList`, `markupInlineCode`, `markupCodeBlock`, `markupUrl`, and `markupCrossReference`, and modifiers `markupBold`, `markupItalic`, `markupSyntax` are deferred. They need both a compatible server legend and an Iron Lean mapping.
- **Colors:** `lean4.infoView.hypothesisName`, `lean4.infoView.inaccessibleHypothesisName`, `lean4.infoView.goalCount`, `lean4.infoView.turnstile`, and `lean4.infoView.caseLabel` use both Modern themes. `--infoview-colors` covers contrast and runtime appearance changes.
- **Keybindings, menus, submenus, and views:** five of the eight contributed bindings have corresponding native defaults: contextual Tab, the two Option-Command-`\` routes for Insert and Copy, Shift-Command-X for Restart File, and Shift-Option-Command-Return for Toggle All Messages. **View → Lean InfoView** and the two Go menu module directions have configurable shortcut routes without their upstream defaults. Lean, Go, and project menus and the Command Palette share availability. `--project-navigation --project-navigation-ax` activates the real View → Command Palette item; `--source-jumps --source-jumps-ax` checks Go items and `--infoview-display-commands --infoview-display-native-menu` checks Show Goal. The InfoView and Loogle views use the native proof surface and search dialog.
- **Walkthrough and TOML validation:** `lean4.welcome` maps to the native Setup Guide. `lakefile.toml` uses the pinned local schema with hover, completion, and diagnostics. Verify `--setup-diagnostics` and `--lakefile-editing`.

## Manual headings

| Pinned headings (grouped by workflow) | Workbench evidence |
| --- | --- |
| Setting up Lean 4; Configuring settings | Help → Setup Guide and Command-, with explicit save/reset and trust/install consent. `--setup-diagnostics`, `--system-setup`. |
| Using commands; Command menu; Command palette; Chords; Configuring keyboard shortcuts | Native Lean menu, View → Command Palette, and **Keyboard Shortcuts…** in Lean Settings. `--project-navigation --project-navigation-ax`. |
| Interacting with Lean files; File processing; Errors, warnings and information; File restarting; Unicode input | Editor/status and gutter feedback, Problems, current-file restart, contextual abbreviations. `--diagnostic-decorations`, `--restart-lean-file`, `--unicode-input`. |
| InfoView; Sections; Tactic state and expected type; Status bar; InfoView hovers; InfoView 'Go to definition'; Widgets; Theming; Trace search | Docked/detached view, live/pinned proof cards, message sections, tooltip and guarded jumps, opt-in widgets, Modern colors, and searchable traces. `--infoview-display-commands`, `--infoview-pins`, `--infoview-colors`, `--infoview-trace-context`, `--widgets`, `--detached-infoview`. The Mathlib `conv?` example has its own walkthrough below; the prepared proof smoke does not exercise it. |
| Hovers; Auto-completion; Code actions; Signature help; Inlay hints; Occurrence highlighting; Semantic highlighting | Monaco contributions use Lean's advertised providers. Word-based suggestions are off; inlays show hints and tooltips, without double-click insertion. Use Monaco hover/suggest and Quick Fix gestures. `--code-actions`, `--annotations` (controlled replies; see Wave 1 for the live probes), `--semantic-highlighting` and the proof smoke. The host's global VS Code settings and extensions (such as Error Lens) are outside this scope. |
| Go to symbol; Document outline; Breadcrumbs bar; Collapsible code blocks; Sticky scroll | Go to Symbol, Explorer Outline, breadcrumbs, Monaco folding, and sticky scroll. `--symbol-navigation`, `--folding`, `--sticky-scroll`. Proof-only folds await a compatible server. |
| Navigating Lean projects; Go to definition, declaration and type definition; Call hierarchy; Find references; Workspace symbol search; Project text search; Module hierarchy; Copy module name; Go to file; Explorer | Native Go/Explorer actions and guarded navigation. Find in Files is literal with case and path filters and reviewed replacement; Quick Open searches project filenames. `--source-jumps`, `--indexed-navigation`, `--symbol-navigation`, `--module-navigation`, `--project-navigation --project-navigation-ax`. |
| Managing Lean projects; Creating projects; Opening projects; Nested projects (linked in the contents); Project actions; Lakefile editing; Terminal | Native project/standalone admission and trust, scoped Lake and cache actions, TOML schema, project PTY. Unpinned standalone files do not silently use a cached floating Elan channel. `--create-projects`, `--standalone-files`, `--nested-projects`, `--lake-workflows`, `--update-dependency`, `--lakefile-editing`, `--project-terminal`. |
| Managing Lean versions; Elan; Selecting default Lean versions; Updating Lean release channels; Uninstalling Lean versions; Installing, updating and uninstalling Elan | Version actions under **Lean**, Elan lifecycle under **Lean → System Setup**, and project version under **File**. `--project-toolchain`, `--elan-manager`, `--system-setup`. |
| Finding definitions and theorems; LoogleView | Search with Loogle, explicit remote submit, candidate docs, Copy/Insert Name. `--loogle`. |
| Troubleshooting issues; Setup diagnostics; Collecting setup information; Output view; Restarting Lean | Help panel, setup report copy/export, Lean Output and guarded Restart Lean. `--setup-diagnostics`, `--redisplay-setup-error`, default proof and dependency-recovery suites. |

## Closeout run

Run the following on an unlocked macOS desktop with Accessibility permission for the calling terminal and permission to send native key events. If repeating a paired `*-save` and `*-reload` check cited above, pass the same fresh, disposable `IRON_LEAN_PREFS_HOME` to both invocations. Otherwise let the harness use its own isolated preferences.

```sh
npm run check
cargo clippy --manifest-path src-tauri/Cargo.toml --features e2e --all-targets -- -D warnings
VITE_IRON_LEAN_E2E=1 npm run build
cargo build --manifest-path src-tauri/Cargo.toml --features e2e
```

Each line below is one invocation of `node tests/native/proof.mjs` with the indicated environment or arguments. Keep `IRON_LEAN_MATHLIB_FIXTURE` unset for all other cases. Set `IRON_LEAN_UI_REVIEW_DIR` to an existing writable directory for the local proof and widget runs. Inspect `dark-840.png` and `light-840.png` for readable editor and proof text, properly truncated names, visible status and Output, and keyboard focus at 840 × 600. Inspect `widgets-dark.png` and `widgets-light.png` for the same proof-pane geometry and legible controls.

| Invocation suffix or environment | Expected observation |
| --- | --- |
| No flags; `IRON_LEAN_UI_REVIEW_DIR` set | Live local proof, diagnostics, disabled widget boundary, dirty-buffer recovery, and both Modern captures. |
| No flags; `IRON_LEAN_MATHLIB_FIXTURE` set to the disposable [Mathlib consumer at `fc4f59e5`](milestone-c-recovery.md#acceptance) | Live `Nat.Prime` proof, unsaved diagnostic, read-only dependency navigation, and Lean/Lake process cleanup. |
| `--trust-modal --trust-modal-keyboard` | Physical keyboard dismissal, explicit trust, and separate replacement consent. |
| `--missing-toolchain` | Preflight reports the effective missing version and decline does not install. |
| `--approved-install` | Explicit consent installs the fixture pin in an isolated Elan home and resumes startup. |
| `--dependency-failure` | Broken dependency is reported, and recovery preserves the dirty importing source. |
| `--forced-stop` | Forced shutdown reaps the Lake/watchdog/worker process group. |
| `--project-navigation --project-navigation-ax` | Explorer/navigation workflow and actual View menu Command Palette dispatch. |
| `--source-jumps --source-jumps-ax` | Actual Go menu activation for Go to Declaration and Go to Type Definition; inspect Go to Definition's menu position and F12 accelerator. The default proof smoke exercises the Monaco definition action. |
| `--infoview-display-commands --infoview-display-native-menu` | Actual Lean menu Show Goal dispatch and display commands. |
| `--highlighting` | Both Modern syntax palettes and appearance switching preserve the model and caret. |
| `--highlighting-fallback` (injected build below) | Forced TextMate failure leaves editing available and reports the cause. |
| `--editor-defaults` | Ordinary quote and interpolated quote pairing, overtyping and surrounding, plus existing comments, brackets, and abbreviation-leader behavior. |
| `--loogle` | Explicit submission, mock results, Unicode entry, history, abort, and guarded documentation. |
| `--widgets` | Real Lean widget and hash import, selected locations, checked native clipboard and widget-edit review, isolated window transitions. |
| `--widgets-start-visible` | Persisted widget opt-in activates after trust with auto-open on. |
| `--widgets-start-hidden` | Persisted widget opt-in activates after trust with auto-open off; Show Goal reveals it. |
| `--detached-infoview` | The detached view receives live proofs, remains scoped to its window, and closes cleanly. |

Build the fallback case separately, because the failure is a test-only frontend build flag. Restore the normal E2E build before running other driver cases after it:

```sh
VITE_IRON_LEAN_E2E=1 VITE_IRON_LEAN_HIGHLIGHT_FAIL=1 npm run build
cargo build --manifest-path src-tauri/Cargo.toml --features e2e
node tests/native/proof.mjs --highlighting-fallback
VITE_IRON_LEAN_E2E=1 npm run build
cargo build --manifest-path src-tauri/Cargo.toml --features e2e
```

**Manual InfoView checks:** In the test build, add `#check 0` on its own line to a disposable proof buffer, move to another line, and expand **All Messages**. Use **Go to Source Location of Message** on the resulting `Nat` message. Check the original file and the diagnostic's source range are selected; the caret can be at the end of the range. For the widget walkthrough, prepare `Mathlib.Tactic.Widget.Conv` in the same disposable pinned consumer: if that module is not cached, run `lake exe cache get Mathlib.Tactic.Widget.Conv` from the consumer before opening it. With widgets enabled and trust granted, try this in an unsaved proof buffer:

```lean
import Mathlib.Tactic.Widget.Conv

example (n : Nat) : n + 0 = n := by
  conv?
  simp
```

Place the caret at `conv?`, Shift-click `n + 0` in the goal, and use **Generate conv**. The workbench shows the proposed `conv =>` edit. Confirm it, check the text appears in the buffer, and close without saving. Record each observation or mark it unverified.

**Production package:**

```sh
APPLE_SIGNING_IDENTITY=- npm run tauri build -- --bundles app
codesign --verify --deep --strict "src-tauri/target/release/bundle/macos/Iron Lean.app"
swift tests/native/picker.swift "src-tauri/target/release/bundle/macos/Iron Lean.app" tests/fixtures/proof
```

The picker runner checks Launch Services, the native File menu, selection, cancel, save, and guarded close; its trust step declines. For live proof, separately open the same bundle through Launch Services, choose a disposable copy of `tests/fixtures/proof`, open `Proof.lean`, and approve trust. After `intro hp hq`, check `hp : P`, `hq : Q`, and `⊢ P ∧ Q` in the package's InfoView. Record the package checks separately from the debug driver runs.

### Closeout correction: Lean string quote colors

The final `--highlighting` run found that Monaco marked the two valid quotes in `#eval "hello"` as unexpected closing brackets. The TextMate grammar returned the correct string token; the bracket decoration applied afterward was the mismatch. Keep plain and interpolated quotes in the auto-closing pairs and preserve the existing string surrounding pair and abbreviation-leader checks. Leave string quote delimiters out of Monaco's structural bracket table so the ordinary TextMate string color applies to both delimiters and content. This removes quote delimiters from Monaco's structural bracket navigation; Lean's other ASCII, Unicode, and syntax-quotation brackets keep their matching behavior. The native color check reads the computed foreground of the opening quote, `hello`, and closing quote across any rendered span boundaries in both Modern appearances. Neither delimiter has the unexpected-closing-bracket decoration. Extend `--editor-defaults` to check plain and interpolated quote auto-closing, overtyping the generated closer, and surrounding selected text with quotes. Rebuild and recheck the package after this correction.

### Closeout correction: packaged picker test input

Two picker runs opened the real Go to Folder sheet but still showed a stale recent path after the test supplied its disposable project folder. Replace fixed delays and the application-wide focused-element guess within the packaged runner's Go to Folder step with a bounded wait for the sheet and its own path field. Enter the path into that field, verify the displayed path matches the fixture, and wait for the Go to Folder sheet to close before confirming the native Open button. Before typing or saving, verify that the trust dialog names the canonical path of the disposable fixture. A mismatched field, project path, or unconfirmed sheet fails the check. Run the picker twice consecutively with its distinct temporary paths to exercise stale history. Keep Launch Services, the actual File menu and key gestures, native picker cancellation/selection, separate trust, save, and close acceptance. The application picker workflow does not change.

## Verification record

- **Platform and pin:** arm64, macOS 27.2.1, Elan 4.4.0, Lean 4.36.0 (`611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9`), and Mathlib v4.36.0 (`fc4f59e577feb1a4956671bc04ac18aaaf8cd842`). macOS 15 is the bundle deployment target, not a second tested platform.
- **Static checks:** `npm run check` passed with 150 JavaScript and 104 Rust tests; E2E Clippy passed. Both production and test builds completed. The production widget bundle contained no test script endpoint.
- **Final native rerun:** All 17 normal-build invocations in the table passed on the corrected checkout. The local proof and Mathlib smoke tests checked live proof, diagnostics, recovery, and process cleanup. Startup/recovery and recorded AX menu routes passed; Loogle, all three widgets modes, and detached InfoView passed. Actual compact Dark Modern and Light Modern images showed legible editor text, proof state, widget controls, and status; the ordinary workbench captures also showed Output, focus and a deliberately triggered recovery notification.
- **Syntax:** The original native check failed with the two valid quotes rendered as unexpected closing brackets. After the correction, `--highlighting` passed in both Modern appearances and `--editor-defaults` passed with quote and interpolated-quote auto-closing and overtyping, quote surrounding, and the other pairing and comment actions. `--highlighting-fallback` passed with the documented injection and the normal test build was restored.
- **Manual InfoView:** The actual Mathlib `conv?` panel generated `conv =>` with `enter [1]` after selecting `n + 0`. The workbench reviewed and applied it in the buffer, and discarding left the file unchanged. **Go to Source Location of Message** selected the `#check 0` range in `Proof.lean` from All Messages, leaving the caret at the end of the range.
- **Production package:** The arm64 `.app` was ad hoc signed and passed strict signature verification. Two consecutive runs of the native picker test passed with distinct disposable paths. The runner inspected the native panel's own controls and used `realpath` to compare against the trust dialog's `/private/var` path. Independent code review led to explicit path-field focus checks before keyboard input and Return, and confirmation of sheet dismissal through a successful accessibility read. Both consecutive runs passed again with those checks. A separate Launch Services run with approved trust displayed `hp : P`, `hq : Q`, and `⊢ P ∧ Q` at line 2, column 14, then quit normally.
