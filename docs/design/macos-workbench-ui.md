# macOS Workbench UI

**Status:** Implemented. Independent design, code, and visual review passed. This document refines the presentation of the [minimum workbench](milestone-b-workbench.md) without changing its project or proof model.

## Layout

```text
macOS menu bar    Iron Lean    File    Edit    View    Go    Lean    Window

Iron Lean window
┌───────────────────────────────────────────────────────────────────┐
│ Project name                                                       │
│ Configuration notice, when present                                 │
├─────────────────┬──────────────────────────┬──────────────────────┤
│ Project files   │ Open document tabs       │ Lean InfoView        │
│                 ├──────────────────────────┤                      │
│ Folder tree     │ Monaco editor            │ Goals and messages   │
│ and Lean files  │                          │ for the active tab   │
├─────────────────┴──────────────────────────┴──────────────────────┤
│ Problems   Lean output                     [Operation notification]│
├───────────────────────────────────────────────────────────────────┤
│ Lean status                                         Ln 12, Col 8  │
└───────────────────────────────────────────────────────────────────┘
```

The macOS title bar and menu are native. Use the VS Code workbench layout: primary sidebar on the left, editor groups in the center, proof information in a secondary sidebar on the right, and an output panel above the bottom status bar. There is only one primary sidebar view in 0.1, so it does not need an Activity Bar. The sidebar identifies the project by name; the full path is available in a tooltip. The file tree and tabs scroll independently. With no project open, show the existing **Open Project…** command in the empty workbench. With no active document, the status bar omits the cursor position. The [menu and startup design](macos-menu-and-startup.md) defines contextual trust, installation, and recovery actions, without permanent Lean lifecycle buttons.

## File menu

| Item | Key | Availability |
| --- | --- | --- |
| Open Project… | Command-O | Enabled unless a project transition is in progress. Opens the native folder picker. |
| Save | Command-S | Enabled for an editable active tab that has unsaved changes or a pending write, unless a project transition is in progress. |
| Close Editor | Command-W | Uses the active tab's unsaved-changes workflow. |
| Close Window | Shift-Command-W | Uses the window's unsaved-changes workflow. |

Remove the permanent **Open Project…** and **Save** toolbar buttons. The menu and its accelerators invoke the existing project and save operations; there is no second keyboard handler or save workflow. The app submenu keeps **Quit Iron Lean** (`Command-Q`), which uses the same unsaved-changes workflow. Save All continues to appear in the existing prompt when closing or switching projects with unsaved edits.

Project the current workbench state into the native menu whenever the active tab, dirty or pending-write state, or project transition changes. Disable both commands while the native picker or unsaved-changes prompt owns the transition. Guard actions against the same state when commands reach the workbench, even if a menu update is still in flight. A second Save is allowed while an earlier write is pending and uses the existing save queue.

## Feedback and appearance

- Keep the status bar fixed to the bottom of the window. Show Lean and proof progress on the left and the active editor's one-based line and column on the right. Expanding **Lean output** reduces the main area's height without moving the status bar. Keep configuration notices below the header and show file-operation errors in the bottom-right notification so server progress cannot hide a save conflict.
- Use only VS Code's **Dark Modern** and **Light Modern** palettes, following the macOS appearance. These include the editor's Lean syntax colors as well as workbench surfaces. Use a border and a distinct surface for the active tab and expose it as current to accessibility tools. Add a visible **Read-only** label and include that wording in the source tab's accessible name.
- Keyboard and accessibility labels use the visible command names. The project tree and tabs remain usable without relying on pointer hover or color alone. Give the unsaved-changes dialog the accessible name **Save changes before continuing?**, focus **Cancel** initially, and restore the previously focused workbench control after cancelling. If that control is no longer available, return focus to the active editor when one is open.

## Acceptance and review

1. Launch the packaged app through macOS Launch Services. Verify **File → Open Project…** opens the native picker; test cancellation and successful selection. Verify `Command-O` reaches the same operation.
2. Verify **Save** is disabled in an empty window, a clean document, a read-only source tab, and while the picker or close prompt owns the transition. Click **File → Save** on one edit and save a second edit with `Command-S` while Monaco has focus; each must write its snapshot once. Reuse the milestone's deterministic held-save check for the second save while a write is pending. Verify that a save conflict remains visible while proof progress changes.
3. Exercise **Close Editor** (`Command-W`), **Close Window** (`Shift-Command-W`), the window close button, and `Command-Q`. Check that Cancel leaves the document in place and restores focus. Use a keyboard and accessibility walkthrough to verify menu labels, the current-tab indicator, read-only wording, and the dialog name and actions.
4. Review the rendered workbench at the default 1200 × 780 and at 840 × 600 logical pixels. Copy `tests/fixtures/proof` into a temporary directory with a long project path, add a second Lean source, open both tabs, and place the cursor after `intro hp hq`. In both Modern appearances, expand **Lean output** and show a file-operation error. The project name must fit or truncate within the sidebar, the editor and proof pane should remain usable, and the status bar must stay at the bottom with the correct cursor position. Verify readable text and a clearly visible keyboard focus indicator in the tree, tabs, and unsaved-changes dialog in both appearances. Reuse the live appearance check from [Milestone B](milestone-b-workbench.md#appearance) to verify that switching appearance preserves the open work. Record visual findings separately from native and unit test results.

For a repeatable visual review, set `IRON_LEAN_UI_REVIEW_DIR` to an existing directory and run `npm run test:native` with Lean 4.36.0 installed. The native harness writes workbench and dialog captures to that directory. To exercise the production menus and picker, build the app and run `swift tests/native/picker.swift "src-tauri/target/release/bundle/macos/Iron Lean.app" tests/fixtures/proof` on a Mac with Accessibility permission for the calling terminal.

## Review results

- The independent visual reviewer checked six actual WebView captures: both appearances at both window sizes, plus the unsaved-changes dialog in each appearance. Revisions corrected pane overlap, right-edge clipping, and the InfoView location label's contrast. The status bar and cursor coordinates remain visible when output is expanded, and the captures show focus outlines for the tree, active tab, and Cancel button.
- The native workbench test verified that activating a tab transfers focus into Monaco, and that menu availability follows the selected document and ongoing transitions. The packaged test exercised the real File menu, folder selection and cancellation, Command-O and Command-S, menu and keyboard close, the window close button, and Command-Q. Both save actions wrote the intended snapshots.

## Operation error notifications

Follow the [VS Code workbench notification placement](https://code.visualstudio.com/updates/v1_21#_notifications) for failures such as a refused Quick Fix or a failed save. Replace the workbench's top operation-error banner with one dismissible toast above the right end of the status bar. It overlays the workbench without resizing the editor, opening a bottom panel, or taking keyboard focus. Problems continues to show source diagnostics; Lean Output continues to show server output. A configuration notice or an error handled inside an open settings dialog keeps its own location.

The toast shows the latest reported operation failure, as plain text with an error Codicon and a separately labelled Dismiss button. Use the error's message rather than JavaScript's `Error:` prefix, preserving details such as paths and line breaks. Long content wraps and scrolls inside a bounded message area that becomes a keyboard tab stop when it overflows. The toast uses the active Modern colors and remains visible until dismissed or replaced by a different failure. A repeated currently visible message is one notification. Use an always-mounted alert region to announce each distinct notification without focusing it. Dismissing and then encountering the same message counts as a new notification. If the Dismiss button has focus when activated, return focus to Monaco when a model is open, otherwise to an available workbench control. No notification history, timer, or new shortcut is required.

Acceptance: use `node tests/native/proof.mjs --code-actions` with the native test build to select its injected **Malformed test action**. Verify that the notification is at the bottom right, uses the exact message without `Error:`, and leaves focus, editor geometry, buffer, diagnostics, and the visible bottom panel intact. The harness must check that ordinary invalid Lean source produces a Problem without a notification, that a distinct failure replaces the first, and that repeat, dismissal, and alert-region state match the rules above. Verify a long message retains paths and line breaks, can be scrolled with the keyboard, and can be dismissed with editor focus restored. In a VoiceOver walkthrough with the packaged app, trigger an operation failure while the editor is focused and verify the alert is announced without moving focus; repeat after dismissal. Independently inspect rendered screenshots at the minimum window size in both appearances.

Native and independent visual review passed at the minimum window size in both appearances. The native regression verified physical Page Down on the focused long message, dismissal with editor focus restored, focus recovery when no editor is open and the file tree is collapsed, and duplicate handling before and after dismissal. It verified the live-region content and unchanged focus; spoken VoiceOver output remains unverified.

## macOS app icon

Use the central metal tile and glowing symbol from the owner's artwork. Preserve the rounded rim, remove the surrounding photograph, and center the tile on a transparent square canvas with breathing room at Dock size. Give the symbol the color of molten iron, with red edges and a bright core. At 64 pixels, all three tips must remain visible against the metal so the full inverted A is legible. Keep the original artwork untouched and verify that the packaged app references the new icon resource rather than the prototype asset.

Independent visual review passed at 64 and 256 pixels after brightening the tips. The rebuilt macOS bundle's `CFBundleIconFile` points to the new `icon.icns`, verified against the source asset.

## Lean 4 syntax highlighting follow-up

**Status:** Implemented and independently reviewed. Previous captures checked layout, workbench colors, and focus, but did not check editor syntax colors. Registering the Lean language ID did not provide a tokenizer, so the editor was effectively monochrome. Native token foreground, live palette-switch, and injected fallback checks passed; the follow-up visual review inspected the syntax in the rendered workbench.

Reuse Iron C++'s Shiki-to-Monaco adapter and Shiki's bundled Lean 4 TextMate grammar. Load the Dark+ and Light+ token rules inherited by VS Code's Dark Modern and Light Modern, and merge them with Iron Lean's existing Modern editor colors under the existing two theme IDs. Reuse the existing macOS appearance selector for both the workbench and tokenizer; do not add another theme selector. Load these assets locally with Shiki's JavaScript regex engine. The bundled app does not fetch a grammar, change its Content Security Policy, or require a running Lean server to color a file. Ordinary editor startup does not wait on a successful highlighter initialization. If initialization fails, keep editing and both appearance palettes available and report the error in Lean output.

Test expected computed foregrounds for a keyword, declaration name, a string, a number, and outer comment text after a nested block comment closes. In packaged WKWebView, start in each native appearance and check these rendered Monaco colors before starting Lean. Switch dark → light → dark with an edited model open; after each switch, assert the same tokens have the expected foregrounds for the new palette and that the same model, text, caret, and unsaved state survive. Inject an initialization failure and verify the editor still opens and accepts edits, both palettes still apply, and Lean output reports the failure. Include syntax in the next independent screenshot review; workbench surfaces alone do not satisfy appearance acceptance.
