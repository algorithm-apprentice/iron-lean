use iron_lean::workspace::Workspace;
use std::{fs, os::unix::fs::symlink};

fn fixture() -> (tempfile::TempDir, Workspace) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    fs::create_dir_all(root.join("Sources é")).unwrap();
    fs::write(root.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    fs::write(root.join("lakefile.toml"), "name = \"Fixture\"\n").unwrap();
    fs::write(
        root.join("Sources é/Main.lean"),
        "example : True := trivial\n",
    )
    .unwrap();
    (dir, Workspace::open(&root).unwrap())
}

#[test]
fn opens_and_saves_a_single_admitted_snapshot() {
    let (_dir, workspace) = fixture();
    let first = workspace.read("Sources é/Main.lean").unwrap();
    assert_eq!(first.text, "example : True := trivial\n");
    assert_eq!(first.relative, "Sources é/Main.lean");
    let second = workspace
        .save(&first.relative, &first.revision, "-- replacement\n")
        .unwrap();
    assert_ne!(first.revision, second);
    let reopened = workspace.read(&first.relative).unwrap();
    assert_eq!(reopened.revision, second);
    assert_eq!(reopened.text, "-- replacement\n");
    assert!(workspace
        .save(&first.relative, &first.revision, "-- stale\n")
        .is_err());
}

#[test]
fn admits_markdown_as_guarded_workspace_text_without_trimming() {
    let (_dir, existing) = fixture();
    let root = existing.root();
    let text = "# Heading  \nFinal line";
    for name in ["Guide.md", "Notes.markdown", "Lean.lean4markdown"] {
        fs::write(root.join(name), text).unwrap();
    }
    symlink(root.join("Guide.md"), root.join("Alias.md")).unwrap();
    let workspace = Workspace::open(root).unwrap();
    for name in ["Guide.md", "Notes.markdown", "Lean.lean4markdown"] {
        let opened = workspace.read(name).unwrap();
        assert_eq!(opened.relative, name);
        assert_eq!(opened.text, text);
        workspace
            .save(name, &opened.revision, "Change  \n\n")
            .unwrap();
        assert_eq!(fs::read_to_string(root.join(name)).unwrap(), "Change  \n\n");
    }
    assert!(workspace.read("Alias.md").is_err());
}

#[test]
fn a_replaced_parent_or_root_is_not_admitted() {
    let (dir, workspace) = fixture();
    let root = workspace.root();
    let first = workspace.read("Sources é/Main.lean").unwrap();
    fs::rename(root.join("Sources é"), root.join("Old Sources")).unwrap();
    fs::create_dir(root.join("Sources é")).unwrap();
    fs::write(root.join(&first.relative), "-- external replacement\n").unwrap();
    assert!(workspace.read(&first.relative).is_err());
    assert!(workspace
        .save(&first.relative, &first.revision, "-- overwrite")
        .is_err());
    fs::rename(root, dir.path().join("old project")).unwrap();
    fs::create_dir(root).unwrap();
    assert!(workspace.read(&first.relative).is_err());
}

#[test]
fn refuses_links_even_when_their_target_is_inside_the_project() {
    let (_dir, workspace) = fixture();
    let first = workspace.read("Sources é/Main.lean").unwrap();
    let root = workspace.root();
    symlink(root.join(&first.relative), root.join("Alias.lean")).unwrap();
    assert!(workspace.read("Alias.lean").is_err());
    fs::hard_link(root.join(&first.relative), root.join("Hard.lean")).unwrap();
    assert!(workspace.read(&first.relative).is_err());
    assert!(workspace
        .save(&first.relative, &first.revision, "-- overwrite")
        .is_err());
}

#[test]
fn dependency_navigation_reads_only_anchored_lean_sources() {
    let (dir, workspace) = fixture();
    let packages = workspace.root().join(".lake/packages");
    fs::create_dir_all(packages.join("dependency")).unwrap();
    let source = packages.join("dependency/Module.lean");
    fs::write(&source, "def dependency := 1\n").unwrap();
    assert_eq!(
        workspace.read_dependency(&source).unwrap().text,
        "def dependency := 1\n"
    );
    assert!(workspace
        .read(".lake/packages/dependency/Module.lean")
        .is_err());
    fs::write(dir.path().join("Outside.lean"), "def outside := 1").unwrap();
    symlink(dir.path(), packages.join("escape")).unwrap();
    assert!(workspace
        .read_dependency(&packages.join("escape/Outside.lean"))
        .is_err());
    assert!(workspace
        .read_dependency(&dir.path().join("Outside.lean"))
        .is_err());
}

#[test]
fn configuration_startup_compares_the_original_snapshot() {
    let (_dir, workspace) = fixture();
    let mut baseline = workspace.configuration().unwrap();
    let root = workspace.root();
    fs::write(root.join("lake-manifest.json"), "{}").unwrap();
    let current = workspace.configuration().unwrap();
    assert_eq!(baseline.changes(&current), ["lake-manifest.json"]);
    baseline.adopt_initial_manifest(&current, true);
    assert!(baseline.changes(&current).is_empty());

    let mut starting = workspace.configuration().unwrap();
    fs::write(root.join("lean-toolchain"), "changed during startup").unwrap();
    fs::write(root.join("lake-manifest.json"), "{\"new\": true}").unwrap();
    let current = workspace.configuration().unwrap();
    starting.adopt_initial_manifest(&current, true);
    assert_eq!(
        starting.changes(&current),
        ["lean-toolchain", "lake-manifest.json"]
    );
}
