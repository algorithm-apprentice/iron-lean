use iron_lean::workspace::{FileChange, LeanFileSelection, Workspace};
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
fn outer_projects_do_not_admit_files_past_a_lean_root_marker() {
    let (_directory, first) = fixture();
    let root = first.root();
    let child = root.join("Group/Nested Project");
    let incomplete = root.join("Group/Incomplete");
    for boundary in [&child, &incomplete] {
        fs::create_dir_all(boundary.join("Sources")).unwrap();
        fs::write(boundary.join("Sources/ChildOnly.lean"), "def child := 42\n").unwrap();
        fs::write(boundary.join("lakefile.toml"), "name = \"Child\"\n").unwrap();
    }
    fs::write(child.join("lean-toolchain"), "leanprover/lean4:v4.35.0\n").unwrap();
    let workspace = Workspace::open(root).unwrap();
    assert_eq!(
        workspace.files().unwrap(),
        ["Sources é/Main.lean", "lakefile.toml"]
    );
    assert_eq!(workspace.folders().unwrap(), ["Group", "Sources é"]);
    assert_eq!(
        workspace.nested_projects().unwrap(),
        ["Group/Incomplete", "Group/Nested Project"]
    );
    assert!(workspace
        .read("Group/Nested Project/Sources/ChildOnly.lean")
        .is_err());
    assert!(workspace
        .read("Group/Incomplete/Sources/ChildOnly.lean")
        .is_err());
    let nearest = Workspace::open_nearest_project(&child.join("Sources")).unwrap();
    assert_eq!(nearest.root(), child);
    assert_eq!(nearest.declared().unwrap(), "leanprover/lean4:v4.35.0");
    assert!(Workspace::open_nearest_project(&incomplete.join("Sources")).is_err());
    let candidate = workspace
        .open_nested_project("Group/Nested Project")
        .unwrap();
    fs::rename(&child, root.join("Group/Replaced")).unwrap();
    fs::create_dir(&child).unwrap();
    fs::write(child.join("lakefile.toml"), "name = \"Child\"\n").unwrap();
    fs::write(child.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    assert!(workspace
        .open_nested_project("Group/Nested Project")
        .is_err());
    assert!(workspace
        .verify_nested_candidate("Group/Nested Project", &candidate)
        .is_err());
}

#[test]
fn a_marker_added_after_admission_blocks_existing_path_operations() {
    let (_directory, workspace) = fixture();
    let snapshot = workspace.read("Sources é/Main.lean").unwrap();
    workspace.verify_file_scope(&snapshot.uri).unwrap();
    assert!(workspace
        .apply_file_change(
            FileChange::CreateFile {
                path: "Sources é/lakefile.lean".into()
            },
            &[]
        )
        .is_err());
    fs::write(
        workspace.root().join("Sources é/lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    assert!(workspace.verify_file_scope(&snapshot.uri).is_err());
    assert!(workspace.read(&snapshot.relative).is_err());
    assert!(workspace
        .save(&snapshot.relative, &snapshot.revision, "stale")
        .is_err());
    assert!(workspace
        .apply_file_change(
            FileChange::CreateFile {
                path: "Sources é/New.lean".into()
            },
            &[]
        )
        .is_err());
    assert!(!workspace.root().join("Sources é/New.lean").exists());
    assert_eq!(
        fs::read_to_string(workspace.root().join(snapshot.relative)).unwrap(),
        snapshot.text
    );
}

#[test]
fn explicit_dependency_admission_uses_its_own_root() {
    let (_directory, first) = fixture();
    let root = first.root();
    let dependency = root.join(".lake/packages/Dep");
    fs::create_dir_all(dependency.join("Sources")).unwrap();
    fs::write(dependency.join("lakefile.toml"), "name = \"Dep\"\n").unwrap();
    fs::write(
        dependency.join("lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    fs::write(dependency.join("Sources/Dep.lean"), "def dep := 1\n").unwrap();
    let outer = Workspace::open(root).unwrap();
    assert!(outer.nested_projects().unwrap().is_empty());
    assert!(outer
        .read_dependency(&dependency.join("Sources/Dep.lean"))
        .is_ok());
    let explicit = Workspace::open_nearest_project(&dependency.join("Sources")).unwrap();
    assert_eq!(explicit.root(), dependency);
    assert_eq!(explicit.declared().unwrap(), "leanprover/lean4:v4.35.0");
}

#[test]
fn a_selected_lean_file_admits_its_nearest_lake_project() {
    let (_directory, outer) = fixture();
    let child = outer.root().join("Child");
    fs::create_dir_all(child.join("Sources")).unwrap();
    let path = child.join("Sources/Proof.lean");
    fs::write(&path, "example : True := trivial\n").unwrap();
    fs::write(child.join("lakefile.toml"), "name = \"Child\"\n").unwrap();
    let selection = LeanFileSelection::open(&path).unwrap();
    assert!(selection.admit().is_err());
    fs::write(child.join("lean-toolchain"), "leanprover/lean4:v4.35.0\n").unwrap();
    let workspace = selection.admit().unwrap();
    assert_eq!(workspace.root(), child);
    assert_eq!(
        selection.relative_in(&workspace).unwrap(),
        "Sources/Proof.lean"
    );
    assert!(selection.relative_in(&outer).is_err());
    fs::write(
        child.join("Sources/lean-toolchain"),
        "leanprover/lean4:v4.36.0\n",
    )
    .unwrap();
    assert!(selection.relative_in(&workspace).is_err());
    fs::remove_file(child.join("Sources/lean-toolchain")).unwrap();
    fs::rename(&path, child.join("Sources/Replaced.lean")).unwrap();
    fs::write(&path, "example : True := trivial\n").unwrap();
    assert!(selection.relative_in(&workspace).is_err());
}

#[test]
fn a_standalone_file_uses_its_enclosing_pin_and_never_admits_siblings() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let parent = root.join("Sources");
    let path = parent.join("Only.lean");
    fs::create_dir(&parent).unwrap();
    fs::write(&path, "example : True := trivial\n").unwrap();
    fs::write(parent.join("Sibling.lean"), "def n := 1\n").unwrap();
    let selection = LeanFileSelection::open(&path).unwrap();
    let plain = selection.admit().unwrap();
    assert!(plain.toolchain_pin().unwrap().is_none());
    assert_eq!(plain.files().unwrap(), ["Only.lean"]);
    let lakefile = parent.join("lakefile.toml");
    fs::write(&lakefile, "name = \"NewProject\"\n").unwrap();
    assert!(plain.read("lakefile.toml").is_err());
    fs::remove_file(lakefile).unwrap();

    let pin = root.join("lean-toolchain");
    fs::write(&pin, "leanprover/lean4:v4.35.0\n").unwrap();
    assert!(plain.read("Only.lean").is_err());
    let workspace = selection.admit().unwrap();
    let relative = selection.relative_in(&workspace).unwrap();
    assert_eq!(workspace.root(), parent);
    assert_eq!(workspace.standalone_file().as_deref(), Some(path.as_path()));
    assert_eq!(workspace.toolchain_pin().unwrap().unwrap().path, pin);
    assert!(workspace.read("Sibling.lean").is_err());
    assert!(workspace.project_toolchain().is_err());
    assert!(workspace
        .apply_file_change(
            FileChange::CreateFile {
                path: "Other.lean".into()
            },
            &[]
        )
        .is_err());
    let dependency = parent.join(".lake/packages/Dep.lean");
    fs::create_dir_all(dependency.parent().unwrap()).unwrap();
    fs::write(&dependency, "def dependency := 1\n").unwrap();
    assert!(workspace.read_dependency(&dependency).is_err());
    let snapshot = workspace.read(&relative).unwrap();
    workspace
        .save(&relative, &snapshot.revision, "-- saved\n")
        .unwrap();
    workspace.verify_file_scope(&snapshot.uri).unwrap();
    let saved = workspace.read(&relative).unwrap();
    fs::write(parent.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    assert!(workspace.verify_file_scope(&snapshot.uri).is_err());
    assert!(workspace.toolchain_pin().is_err());
    assert!(workspace
        .save(&relative, &saved.revision, "-- refused\n")
        .is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "-- saved\n");
}

#[test]
fn standalone_selection_refuses_linked_files_markers_and_private_paths() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Proof.lean");
    fs::write(&path, "example : True := trivial\n").unwrap();
    let link = dir.path().join("Link.lean");
    symlink(&path, &link).unwrap();
    assert!(LeanFileSelection::open(&link).is_err());
    for dirname in [".git", ".lake", ".iron-lean-trash-fixture"] {
        let hidden = dir.path().join(dirname);
        fs::create_dir(&hidden).unwrap();
        let file = hidden.join("Hidden.lean");
        fs::write(&file, "-- excluded\n").unwrap();
        assert!(LeanFileSelection::open(&file).is_err());
    }
    let selection = LeanFileSelection::open(&path).unwrap();
    let pin = dir.path().join("lean-toolchain");
    symlink(&path, &pin).unwrap();
    assert!(selection.admit().is_err());
    fs::remove_file(&pin).unwrap();
    fs::write(&pin, "leanprover/lean4:v4.36.0\n").unwrap();
    symlink(&path, dir.path().join("lakefile.lean")).unwrap();
    assert!(selection.admit().is_err());
}

#[test]
fn standalone_reuse_checks_the_leaf_the_user_selected() {
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().join("Plain.lean");
    let moved = dir.path().join("Moved.lean");
    fs::write(&plain, "def original := 1\n").unwrap();
    let workspace = LeanFileSelection::open(&plain).unwrap().admit().unwrap();
    let alias = dir.path().join("plain.lean");
    if alias.exists() {
        let selected = LeanFileSelection::open(&alias).unwrap();
        assert_eq!(
            selected.snapshot_in(&workspace).unwrap().relative,
            "Plain.lean"
        );
    }

    fs::rename(&plain, &moved).unwrap();
    let selection = LeanFileSelection::open(&moved).unwrap();
    fs::rename(&moved, &plain).unwrap();
    fs::write(&moved, "def replacement := 2\n").unwrap();

    assert!(selection.snapshot_in(&workspace).is_err());
    assert!(selection.admit().is_err());
    assert_eq!(
        workspace.read("Plain.lean").unwrap().text,
        "def original := 1\n"
    );
}

#[test]
fn cached_scope_checks_refuse_a_leaf_replaced_with_a_symlink() {
    let (_directory, workspace) = fixture();
    let root = workspace.root();
    let admitted = workspace.read("Sources é/Main.lean").unwrap();
    let outside = root.join("Nested/Outside.lean");
    fs::create_dir(outside.parent().unwrap()).unwrap();
    fs::write(&outside, "def nested := 3\n").unwrap();
    fs::write(
        outside.parent().unwrap().join("lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    let path = root.join(&admitted.relative);
    fs::remove_file(&path).unwrap();
    symlink(outside, path).unwrap();
    assert!(workspace.verify_file_scope(&admitted.uri).is_err());
}

#[test]
fn a_linked_lean_lakefile_cannot_hide_behind_a_valid_toml() {
    let (_directory, workspace) = fixture();
    workspace.launch_pin().unwrap();
    let target = workspace.root().join("Other.lean");
    fs::write(&target, "-- invalid as a Lake project\n").unwrap();
    symlink(target, workspace.root().join("lakefile.lean")).unwrap();
    assert!(workspace
        .launch_pin()
        .unwrap_err()
        .to_string()
        .contains("lakefile.lean"));
}

#[test]
fn a_filesystem_alias_for_a_project_marker_cannot_be_created_or_moved() {
    for moving in [false, true] {
        let (_directory, workspace) = fixture();
        let root = workspace.root();
        let marker = root.join("Sources é/lakefile.lean");
        let alias = "Sources é/laKefile.lean";
        fs::write(&marker, "probe").unwrap();
        let aliases = root.join(alias).exists();
        fs::remove_file(marker).unwrap();
        if !aliases {
            return;
        }
        let source = workspace.read("Sources é/Main.lean").unwrap();
        let operation = if moving {
            FileChange::Move {
                source: source.relative.clone(),
                destination: alias.into(),
                expected: source.revision,
            }
        } else {
            FileChange::CreateFile { path: alias.into() }
        };
        let refused = workspace.apply_file_change(operation, &[]);
        assert!(!root.join(alias).exists());
        assert_eq!(
            fs::read_to_string(root.join(source.relative)).unwrap(),
            source.text
        );
        assert!(refused.is_err());
    }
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
fn admits_root_lakefile_toml_for_editing_without_allowing_file_changes_or_links() {
    let (_dir, existing) = fixture();
    let root = existing.root();
    fs::write(root.join("Other.toml"), "x = 1\n").unwrap();
    fs::create_dir_all(root.join("Sub")).unwrap();
    fs::write(root.join("Sub/lakefile.toml"), "name = \"Sub\"\n").unwrap();
    let workspace = Workspace::open(root).unwrap();
    assert_eq!(
        workspace.files().unwrap(),
        ["Sources é/Main.lean", "lakefile.toml"]
    );
    let opened = workspace.read("lakefile.toml").unwrap();
    assert_eq!(opened.relative, "lakefile.toml");
    assert_eq!(opened.text, "name = \"Fixture\"\n");
    let revision = workspace
        .save("lakefile.toml", &opened.revision, "name = \"Fixture\"  \n")
        .unwrap();
    assert_eq!(
        fs::read_to_string(root.join("lakefile.toml")).unwrap(),
        "name = \"Fixture\"  \n"
    );
    assert!(workspace.read("Other.toml").is_err());
    assert!(workspace.read("Sub/lakefile.toml").is_err());

    // apply_file_change still forbids creating, moving/renaming, or trashing lakefile.toml.
    assert!(workspace
        .apply_file_change(
            FileChange::CreateFile {
                path: "lakefile.toml".into()
            },
            &[],
        )
        .is_err());
    assert!(workspace
        .apply_file_change(
            FileChange::Move {
                source: "lakefile.toml".into(),
                destination: "Renamed.lean".into(),
                expected: revision.clone(),
            },
            &[],
        )
        .is_err());
    assert!(workspace
        .apply_file_change(
            FileChange::Trash {
                source: "lakefile.toml".into(),
                expected: revision,
            },
            &[],
        )
        .is_err());

    // Symlinked or hard-linked root lakefile.toml is not admitted into files() or readable.
    let outside = tempfile::tempdir().unwrap();
    let ext = outside.path().join("external.toml");
    fs::write(&ext, "name = \"External\"\n").unwrap();
    fs::write(root.join("lakefile.lean"), "import Lake\n").unwrap();
    fs::remove_file(root.join("lakefile.toml")).unwrap();
    symlink(&ext, root.join("lakefile.toml")).unwrap();
    let linked_ws = Workspace::open(root).unwrap();
    assert!(!linked_ws
        .files()
        .unwrap()
        .iter()
        .any(|f| f == "lakefile.toml"));
    assert!(linked_ws.read("lakefile.toml").is_err());

    fs::remove_file(root.join("lakefile.toml")).unwrap();
    fs::hard_link(&ext, root.join("lakefile.toml")).unwrap();
    let hard_ws = Workspace::open(root).unwrap();
    assert!(!hard_ws
        .files()
        .unwrap()
        .iter()
        .any(|f| f == "lakefile.toml"));
    assert!(hard_ws.read("lakefile.toml").is_err());

    fs::remove_file(root.join("lakefile.toml")).unwrap();
    fs::File::create(root.join("lakefile.toml"))
        .unwrap()
        .set_len(2 * 1024 * 1024 + 1)
        .unwrap();
    let oversized = Workspace::open(root).unwrap();
    assert_eq!(
        oversized.files().unwrap(),
        ["Sources é/Main.lean", "lakefile.lean"]
    );
    assert!(oversized.read("lakefile.toml").is_err());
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
