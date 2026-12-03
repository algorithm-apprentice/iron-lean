use iron_lean::workspace::{FileChange, Workspace};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
};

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
fn project_toolchain_change_preserves_mode_and_refuses_old_snapshots() {
    let (_directory, workspace) = fixture();
    let path = workspace.root().join("lean-toolchain");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    fs::write(&path, "leanprover/lean4:v4.36.0\r\n\r\n").unwrap();
    let original = workspace.project_toolchain().unwrap();
    assert!(
        !workspace
            .set_project_toolchain(&original, "v4.36.0")
            .unwrap()
            .changed
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), original.text);
    let changed = workspace
        .set_project_toolchain(&original, "v4.35.0")
        .unwrap();
    assert!(changed.changed);
    assert_eq!(changed.name, "leanprover/lean4:v4.35.0");
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "leanprover/lean4:v4.35.0\n"
    );
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert!(workspace
        .set_project_toolchain(&original, "v4.36.0")
        .is_err());

    let current = workspace.project_toolchain().unwrap();
    let wrong_bytes = iron_lean::workspace::ProjectToolchainSnapshot {
        text: original.text,
        ..current.clone()
    };
    assert!(workspace
        .set_project_toolchain(&wrong_bytes, "v4.36.0")
        .is_err());
    fs::hard_link(&path, workspace.root().join("Pinned.lean")).unwrap();
    assert!(workspace
        .set_project_toolchain(&current, "v4.36.0")
        .is_err());
    fs::remove_file(workspace.root().join("Pinned.lean")).unwrap();
    fs::rename(&path, workspace.root().join("Pinned.lean")).unwrap();
    symlink(workspace.root().join("Pinned.lean"), &path).unwrap();
    assert!(workspace
        .set_project_toolchain(&current, "v4.36.0")
        .is_err());
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "leanprover/lean4:v4.35.0\n"
    );
}

#[test]
fn toolchain_write_rejects_a_replaced_project_root() {
    let (directory, workspace) = fixture();
    let original = workspace.project_toolchain().unwrap();
    let root = workspace.root();
    fs::rename(root, directory.path().join("retired")).unwrap();
    fs::create_dir(root).unwrap();
    let path = root.join("lean-toolchain");
    fs::write(&path, &original.text).unwrap();
    assert!(workspace
        .set_project_toolchain(&original, "v4.35.0")
        .is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), original.text);
}

#[test]
fn admits_created_folders_and_moves_only_the_reviewed_file() {
    let (_dir, workspace) = fixture();
    workspace
        .apply_file_change(
            FileChange::CreateFolder {
                path: "Notes".into(),
            },
            &[],
        )
        .unwrap();
    assert!(Workspace::open(workspace.root())
        .unwrap()
        .folders()
        .unwrap()
        .contains(&"Notes".into()));
    workspace
        .apply_file_change(
            FileChange::CreateFile {
                path: "Notes/Guide.md".into(),
            },
            &[],
        )
        .unwrap();
    assert_eq!(workspace.read("Notes/Guide.md").unwrap().text, "");
    let source = workspace.read("Sources é/Main.lean").unwrap();
    let change = |destination: &str, expected: &str| FileChange::Move {
        source: source.relative.clone(),
        destination: destination.into(),
        expected: expected.into(),
    };
    assert!(workspace
        .apply_file_change(change("Notes/Guide.md", &source.revision), &[])
        .is_err());
    assert!(workspace
        .apply_file_change(change("Notes/Copy.lean", "stale"), &[])
        .is_err());
    assert!(workspace
        .apply_file_change(change("lakefile.lean", &source.revision), &[])
        .is_err());
    workspace
        .apply_file_change(change("Notes/Copy.lean", &source.revision), &[])
        .unwrap();
    assert!(workspace.read(&source.relative).is_err());
    assert_eq!(workspace.read("Notes/Copy.lean").unwrap().text, source.text);
}

#[test]
fn a_missing_indexed_file_still_claims_aliases_of_its_path() {
    let (_directory, first) = fixture();
    let root = first.root();
    fs::write(root.join("Claimed.lean"), "def claimed := 1").unwrap();
    let alias = root.join("claimed.lean");
    if !alias.exists() {
        return;
    }
    let workspace = Workspace::open(root).unwrap();
    fs::remove_file(root.join("Claimed.lean")).unwrap();
    let source = workspace.read("Sources é/Main.lean").unwrap();
    assert!(workspace
        .apply_file_change(
            FileChange::Move {
                source: source.relative.clone(),
                destination: "claimed.lean".into(),
                expected: source.revision,
            },
            &[]
        )
        .is_err());
    assert_eq!(workspace.read(&source.relative).unwrap().text, source.text);
    assert!(!alias.exists());
}

#[test]
fn a_nonindexed_open_recovery_path_claims_its_unicode_aliases() {
    let (_directory, workspace) = fixture();
    let original = workspace.root().join("Sources é/ς.lean");
    let destination = workspace.root().join("Sources é/σ.lean");
    fs::write(&original, "old path").unwrap();
    let aliases = destination.exists();
    fs::remove_file(original).unwrap();
    if !aliases {
        return;
    }
    let reserve = ["Sources é/ς.lean".to_owned()];
    assert!(workspace.read(&reserve[0]).is_err());
    let create = || FileChange::CreateFile {
        path: "Sources é/σ.lean".into(),
    };
    assert!(workspace.apply_file_change(create(), &reserve).is_err());
    assert!(!destination.exists());
    workspace.apply_file_change(create(), &[]).unwrap();
    assert!(destination.exists());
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
