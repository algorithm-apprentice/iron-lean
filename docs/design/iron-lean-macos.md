# Iron Lean: macOS Proof Workbench Design

- **Status:** Implementation may begin when independent design review passes.
- **Target release:** 0.1, for local editing and proving in existing Lean 4 / Lake projects.
- **Development workflow:** Follow [the repository workflow](../../AGENTS.md) for technical English, design-first development, TDD, and independent review. This includes Milestone A: pass independent design review, write and observe the expected test failure, implement and verify the behavior, then request independent code review.

## 1. Product Positioning

Iron Lean is a standalone macOS app for writing proofs. Open a Lake project and edit a `.lean` file while a side panel follows the cursor and displays the current goals, local hypotheses, and messages. Lean checks the in-memory document so users can see feedback before saving.

The [Lean website recommends VS Code with the official Lean extension](https://lean-lang.org/install/). Iron Lean offers a focused alternative for people learning Lean and working on small projects: open a project, write a proof, and understand errors. The project is worth pursuing if the proof panel can show the right state promptly as users edit and navigate.

## 2. Scope for 0.1

| In scope for 0.1 | Deferred |
| --- | --- |
| Launch from Finder and open one existing Lake project through the native folder picker | Standalone files, project creation, multi-root workspaces, nested projects |
| File tree, tabs, editing, saving, and prompts for unsaved changes | Workspace-wide refactoring, Git UI, terminal, run, and debug |
| Errors and warnings, completion, hover, and go to definition | Proof history, goal comparison, and teaching modes |
| InfoView with cursor-dependent goals, local hypotheses, and messages | Custom Lean widgets and cross-file edits initiated from the panel |
| Toolchain status, startup output, and a Lean server restart action | Automatic Mathlib cache and dependency management, and full Lean Unicode abbreviation input |

The selected directory must contain `lakefile.lean` or `lakefile.toml`, along with a project-level `lean-toolchain` file. If the user selects a subdirectory or the configuration is incomplete, explain which folder to choose or which file is missing. Do not silently analyze the project with the global `stable` toolchain. Use a Mathlib project with dependencies and build artifacts already available as a compatibility smoke test; provisioning arbitrary Mathlib projects from a cold cache is outside the 0.1 scope.

## 3. Workbench and Code Reuse

- **Frontend:** TypeScript and Monaco. The file tree sits on the left, the editor and tabs in the center, and InfoView on the right. The status area reports when Lean is starting, checking, or has failed. An output panel shows stderr.
- **Host:** Tauri 2 and Rust. The host owns native menus and dialogs, filesystem operations, tool discovery, and the Lean server process and transport. The proposed release baseline matches Iron Go: macOS 15 or later. Initial validation runs on the development Mac.
- **Reuse:** Use Iron Go as the reference for file operations, Monaco document management, and desktop interactions. For language server transport and process ownership, start with `../iron-go/src/lsp.ts`, `../iron-go/src-tauri/src/tool_transport.rs`, and `../iron-go/src-tauri/src/process_owner.rs`. For saves and unsaved changes, refer to `../iron-go/src-tauri/src/workspace_disk.rs`, `../iron-go/src-tauri/src/workspace_files.rs`, and `../iron-go/src/save-batch.ts`. Evaluate each component's interfaces before porting it. Use Iron C++ as an additional reference for the menu and keyboard shortcut experience. A shared framework across the Iron IDEs is outside the 0.1 scope.

## 4. Toolchain and Project Lifecycle

1. **Open a project.** Validate and canonicalize the root, then show the file tree and editor. Before the first Lean server launch for a project, ask the user to confirm that they trust it. Explain that Lake runs with the user's privileges and may execute project configuration and dependency code. The user can still edit and save if they decline.
2. **Discover tools.** Find the `elan` executable using `ELAN_HOME`, `~/.elan/bin`, or the `PATH` available to the app. Use its installed-toolchain records to locate the actual `lean` and `lake` binaries. A Finder launch must work without interactive shell initialization. Record the paths used for detection and launch, and pass the project path as a separate process argument.
3. **Check the toolchain before launching Lake.** Use a non-installing preflight in the actual project directory and elan environment. Honor elan's selection rules, including overrides, and distinguish the declared and effective toolchains in the UI when they differ. Do not impose an IDE-specific version or rewrite `lean-toolchain`. If the effective toolchain is missing or its installation status cannot be established, block launch. For a confirmed missing toolchain, offer an explicit install action and show progress, then rerun the same preflight. Opening a project, declining installation, and retrying an unprovisioned project must not trigger a download without explicit installation consent.
4. **Start the server for a trusted project with a verified toolchain.** Verify that both `lake` and its sibling `lean` are present. Launch `lake` by absolute path with arguments `serve -- <project-root>` and use the project root as the working directory. Pin `LEAN_SYSROOT` to the verified toolchain so Lake itself cannot fall back to searching `PATH` for Lean if the sibling disappears. The Lake arguments follow the [official extension's launch pattern](https://github.com/leanprover/vscode-lean4/blob/master/vscode-lean4/src/leanclient.ts). Report missing binaries without falling back to an elan shim or `elan run`, both of which can install a missing toolchain. The trust prompt covers Lake fetching or building dependencies at startup or when a source file opens; it does not authorize toolchain installation. LSP initialization establishes transport readiness only: `lake serve` can fall back to a plain Lean server after failing to load the Lake workspace. Surface that failure rather than treating a successful handshake as project readiness. Validate the signals used to distinguish these states against the pinned toolchain in Milestone A.
5. **Recover and shut down.** A missing toolchain, dependency failure, initialization timeout, or unexpected server exit leaves editor buffers available. Show the relevant status, output, and a way to retry. Prompt for a restart when `lean-toolchain`, the Lake configuration, or the manifest changes; leave dependency updates to the user. Resolve unsaved changes before switching projects. Close the old server and RPC sessions on project switch, window close, or restart. Attempt bounded LSP shutdown first. The host closes the input pipe, which lets the pinned Lean watchdog clean up its workers, before terminating the remaining Lake process group if it times out. Lean workers can start separate process groups, so group termination alone cannot guarantee cleanup of a hung worker; verify normal close and the forced-stop case with the pinned fixture. After restart, reopen documents with `didOpen` using the current editor buffers.

On the development Mac, `elan show` found elan and resolved the default `stable` alias to `leanprover/lean4:v4.36.0`. The toolchain was not installed at the time of the check. The initial validation project can pin this version in its `lean-toolchain` file for reproducibility. This pin does not set an app-wide default or establish compatibility with other versions.

The host reserves a server session before checking the toolchain. Only the current `Starting` session can launch a child; stopping cancels that reservation, and closing the app permanently rejects new starts. The lifecycle lock guards ownership and these transitions, but never a pipe write.

## 5. Lean Language Server and InfoView

```text
Monaco documents and cursor ──→ TypeScript Lean client ──→ Tauri/Rust ──→ Lake + Lean server
             ↑                           ↕               JSON-RPC over stdio
  Diagnostics and navigation          InfoView
```

### Documents and Protocol

Rust owns transport and process lifetime. Reserve stdout for LSP and route stderr separately to the output panel. TypeScript owns initialization, document synchronization, request cancellation, diagnostics, and Monaco providers. Send in-memory text with `didOpen`, `didChange`, and `didClose`, using the document synchronization mode advertised by the server. Proof checking must work without saving the file. Encode file URIs consistently and convert positions using the negotiated encoding (UTF-16 by default in LSP). Acceptance checks cover paths containing spaces and non-ASCII characters, as well as Unicode source text.

Assign a new session identifier each time the server starts. Late responses must not replace the current view after a restart, file switch, edit, or rapid cursor movement. The client discards messages from old sessions, stale versioned diagnostics, and outdated editor request results. During integration, verify how InfoView handles out-of-order cursor responses and in-progress checks; address any gaps in the host adapter. Use current-document, current-version `$/lean/fileProgress` and the goal response together to distinguish processing, fatal checking failures, and completed checks with no goals at the cursor. An empty progress notification alone does not mean there are no goals.

A proof query belongs to one editor selection: `(server session, document URI, document version, cursor position)`. Moving the cursor or changing the document invalidates pending goal results from that selection; opening a new server invalidates every result from the previous session. Document-wide diagnostics and progress omit the cursor from this rule. A position is only reported as having no goals after a current query completes without goals and no processing or fatal range covers that position.

Each editor version must trigger a new proof query, even when the cursor does not move. Invalidate the panel's cached document data at server session boundaries. Keep pipe writes cancellable independently of process shutdown so an unresponsive reader cannot block closing the app.

### InfoView Integration

Prefer bundling [`@leanprover/infoview`](https://github.com/leanprover/vscode-lean4/tree/master/lean4-infoview) locally. Implement the upstream [`EditorApi` and `InfoviewApi`](https://github.com/leanprover/vscode-lean4/blob/master/lean4-infoview-api/src/infoviewApi.ts) interfaces for cursor and selection changes, server initialization and restart, progress and diagnostics notifications, and Lean RPC sessions and keep-alives. Use the validation results to pin the InfoView and companion API versions and record the Lean versions tested with them.

The bundled app must prevent InfoView from executing project-supplied widget JavaScript while allowing its built-in goals and messages to render. Treat the pinned, locally bundled InfoView library as trusted application code in the same WebView as Monaco; this is not a sandbox for running widgets. Block widget JavaScript at the Lean RPC boundary and disallow `blob:`, `data:`, and remote origins for scripts in the bundled WebView policy. The InfoView adapter exposes only the protocol requests and notifications used by the built-in panel, including read-only navigation and copy actions. It exposes no filesystem or process commands and rejects panel-initiated writes and filesystem resource operations. If go to definition resolves to toolchain or dependency sources outside the workspace, open those files read-only through controlled paths.

**Technical gate after design review:** In a real Tauri WebView, use a minimal Lake project to verify live goals, local hypotheses, diagnostics, and recovery after a server restart. If InfoView's host assumptions, widget loading, or packaging prevent reliable operation, document the blocker and revise the design before writing any fallback code. A read-only fallback requires a fresh passing independent design review and must use goal and message APIs verified against the actual Lean server. Pause workbench expansion if neither route can display the correct goals reliably.

## 6. Milestones and Acceptance Criteria

| Milestone | Acceptance criteria |
| --- | --- |
| A · Technical validation | Start a Lake project with a pinned Lean version inside Tauri. Unsaved proof changes drive InfoView. Run the technical gate checks below. Record the tested versions, server command, and integration gaps. Review the result before expanding the workbench. |
| B · Minimum workbench | Launch from Finder, select a project, and open and save files. Completion, hover, go to definition, diagnostics, and InfoView work together. |
| C · Recovery and compatibility | Check missing toolchains, dependency failures, server exit and restart, switching projects with unsaved edits, Unicode paths, and an already prepared Mathlib project. Recheck normal shutdown across supported toolchains and retain the documented limits of the forced-stop fallback. |

**Technical gate checks:**

- **Widget and host boundary:** Directly test that the adapter rejects the nested `Lean.Widget.getWidgetSource` in `$/lean/rpc/call` and permits the built-in goal and message procedures. Separately check effective CSP enforcement in bundled WKWebView: harmless `blob:`, `data:`, and remote scripts must be blocked. Open a fixture containing a harmless project widget, confirm it reached the widget loader, and verify that the execution marker never appears while built-in goals and messages still render. Assert that panel-initiated edit and resource requests leave files and editor buffers unchanged.
- **Toolchain preflight:** Use an isolated elan installation and a project whose effective toolchain is missing, including a case where an override changes the effective selection. Assert that opening, declining installation, and retrying do not launch the shim or start a toolchain download. Verify that explicit installation consent allows installation and that a successful preflight then permits trusted startup. Remove `lake` between preflight and launch, then repeat with only its sibling `lean` removed. Assert that both runs fail without executing a shim or starting a download.
- **Lake readiness:** Use a broken project fixture where the LSP handshake succeeds despite a Lake configuration or dependency failure. Assert that the failure is visible, the workspace is not shown as ready, and unsaved buffers remain available. Repair the fixture and retry; the workspace should become ready and the proof state should recover without losing edits.
- **Process shutdown:** Observe Lake, the Lean watchdog, and the fixture worker PIDs before closing a real app window. After normal close, all three must exit. Stall the LSP shutdown response and verify the host closes the input pipe, gives the watchdog a bounded interval to clean up, and terminates the remaining Lake group within its deadline. Record detached-worker behavior separately from the group termination result.
- **Ordering and positions:** In a deterministic adapter test, delay responses and notifications until after editing, moving the cursor, switching files, or restarting. Assert that stale results cannot become current and that current-version progress and goal responses distinguish processing, fatal failure, and a completed position with no goals. With UTF-16 negotiated, place the Monaco cursor immediately before the `s` in `Nat.succ` on the first line `#check ("😀", Nat.succ)` (line 1, column 19). Assert that the outgoing definition request carries the exact zero-based LSP position `{ "line": 0, "character": 18 }`; a successful jump alone does not verify the offset.

**Primary acceptance scenario:** Launch from Finder, open an existing Lake project, enter this proof in a `.lean` file included in the project's default build, and move the cursor to the end of each tactic:

```lean
example (P Q : Prop) : P → Q → P ∧ Q := by
  intro hp hq
  constructor
  · exact hp
  · exact hq
```

After `intro`, InfoView should show `hp : P`, `hq : Q`, and the goal `P ∧ Q`. After `constructor`, it should show the two resulting goals. Without saving, replace the first `exact hp` with `exact hq`; the editor should report a type mismatch at the corresponding location. Move the cursor quickly between tactics, restore the correct text, and restart the server. Old diagnostics and goals must not appear as current, and unsaved text must survive the restart. Save the file and run `lake build` from the project root to verify the on-disk result. An in-app build action is outside the 0.1 scope.

## 7. Decisions for This Review

1. **Product scope:** Should 0.1 focus on a proof workbench for existing Lake projects? Recommendation: defer standalone files and project creation until the proof workflow is reliable.
2. **InfoView gate:** Should we try the official component first and return to design review if it cannot meet the acceptance criteria? Recommendation: yes; settle how to show reliable proof state before expanding the workbench.
3. **Platform and compatibility:** Should we follow Iron Go's macOS 15+ baseline, verify the release against one pinned Lean toolchain, and smoke-test an already prepared Mathlib project? Recommendation: yes, as the initial compatibility commitment.
