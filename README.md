# Iron Lean

Iron Lean is a macOS workbench for writing Lean 4 proofs in existing Lake projects. It uses Monaco for editing, the project's elan-managed Lean toolchain for language features, and the official InfoView for goals, hypotheses, and messages.

Choose **File → Open Project…** (`Command-O`) and select the Lake root containing `lean-toolchain` and `lakefile.lean` or `lakefile.toml`. Open a `.lean` file and grant trust in InfoView to start Lean. Editing, syntax highlighting, and **File → Save** (`Command-S`) remain available if Lean cannot start. **Dark Modern** and **Light Modern** follow the macOS appearance.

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
