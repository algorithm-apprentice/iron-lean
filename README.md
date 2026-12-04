# Iron Lean

Iron Lean is a macOS workbench for writing Lean 4 proofs in Lake projects and standalone Lean files. It uses Monaco for editing, an elan-managed toolchain for language features, and the official InfoView for goals, hypotheses, and messages.

Choose **File → Open Project…** (`Command-O`) to open a Lake project. Nested projects appear as separate entries in Explorer. Use **File → Open Lean File…** to open a `.lean` file in its owning project, or by itself when it has no Lake project. Grant trust to start Lean. Editing, syntax highlighting, and **File → Save** (`Command-S`) remain available without a running Lean session. **Dark Modern** and **Light Modern** follow the macOS appearance.

Use **File → New Lean Project…** to create a Lean or Mathlib starter with an installed stable Lean version and an initial Git commit, or **File → Download Lean Project…** to clone an HTTPS Git repository (including the Mathlib and Mathematics in Lean presets) without running Lake or Lean until you grant trust. Dependencies, builds, and caches are separate from project acquisition; once trusted, newly created Mathlib starters and downloaded projects fetch their Mathlib build cache automatically, and the **Lean** menu provides **Build Project**, **Clean Project…**, **Update Dependency…** (with guarded `lean-toolchain` synchronization and post-update cache fetch), and Mathlib cache fetch commands for the whole project, current file, all open files, or selected open files.

## Build on macOS

Install Node.js 24 LTS, Rust, the Xcode Command Line Tools, and elan. From the repository:

```sh
npm ci
npm run check
npm run tauri build -- --bundles app
```

Open `src-tauri/target/release/bundle/macos/Iron Lean.app`. The deployment target is macOS 15 or later. See the [recovery and compatibility record](docs/design/milestone-c-recovery.md) for the OS, toolchain, and Mathlib versions actually tested.

## Development

- [Development workflow](AGENTS.md): design first, test-driven development, and independent review.
- [Proof workbench design](docs/design/iron-lean-macos.md), [macOS user interface](docs/design/macos-workbench-ui.md), and [Milestone B](docs/design/milestone-b-workbench.md).
- [Official extension parity roadmap](docs/design/official-extension-roadmap.md).
- Run `npm run test:native` with the Lean toolchain pinned in `tests/fixtures/proof/lean-toolchain` installed. This opens a temporary test app and closes it afterward.
