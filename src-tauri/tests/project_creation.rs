use iron_lean::workspace::{NewProject, ProjectDestination, ProjectTemplate, Workspace};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::Path,
};

fn lean(name: &str) -> NewProject {
    NewProject {
        name: name.into(),
        template: ProjectTemplate::Lean,
        version: "leanprover/lean4:v4.36.0".into(),
    }
}

fn starter(directory: &Path) {
    fs::write(
        directory.join("lean-toolchain"),
        "leanprover/lean4:v4.36.0\n",
    )
    .unwrap();
    fs::write(directory.join("lakefile.toml"), "name = \"Example\"\n").unwrap();
    fs::write(
        directory.join("Main.lean"),
        "def main : IO Unit := pure ()\n",
    )
    .unwrap();
}

#[test]
fn creation_validates_generated_names_and_template_version_floors() {
    for name in ["main-", "IN_IT", "Le-an", "../Proof", "-Proof", "A B"] {
        assert!(lean(name).validate().is_err(), "{name}");
    }
    let mut project = lean("Hello_Lean-2");
    assert!(project.validate().is_ok());
    project.version = "leanprover/lean4:v4.22.0".into();
    assert!(project.validate().is_err());
    project.version = "leanprover/lean4:v4.23.0".into();
    assert!(project.validate().is_ok());
    project.template = ProjectTemplate::Mathlib;
    assert!(project.validate().is_err());
    project.version = "leanprover/lean4:v4.26.0".into();
    assert!(project.validate().is_ok());
    project.name = "Mathlib_".into();
    assert!(project.validate().is_err());
}

#[test]
fn private_stages_never_open_and_publish_only_to_a_new_destination() {
    let sandbox = tempfile::tempdir().unwrap();
    let parent = sandbox.path().canonicalize().unwrap();
    let name = lean("Example");
    let stage = ProjectDestination::open(&parent, name.clone())
        .unwrap()
        .stage()
        .unwrap();
    starter(stage.path());
    assert!(Workspace::open_nearest_project(stage.path()).is_err());
    let destination = parent.join("Example");
    fs::create_dir(&destination).unwrap();
    fs::write(destination.join("Original.txt"), "preserve me").unwrap();
    assert!(stage.publish().is_err());
    assert_eq!(
        fs::read_to_string(destination.join("Original.txt")).unwrap(),
        "preserve me"
    );
    assert!(!destination.join("Main.lean").exists());
    assert!(ProjectDestination::open(&parent, name).is_err());
    if parent.join("example").exists() {
        assert!(ProjectDestination::open(&parent, lean("example")).is_err());
    }
    let second = ProjectDestination::open(&parent, lean("Second"))
        .unwrap()
        .stage()
        .unwrap();
    starter(second.path());
    second.publish().unwrap();
    let workspace = second.admit().unwrap();
    assert_eq!(workspace.root(), parent.join("Second"));
    assert_eq!(workspace.files().unwrap(), ["Main.lean", "lakefile.toml"]);
}

#[test]
fn directory_changes_cannot_publish_a_stage() {
    let sandbox = tempfile::tempdir().unwrap();
    let base = sandbox.path();
    let parent = base.join("Parent");
    fs::create_dir(&parent).unwrap();
    let link = base.join("Link");
    symlink(&parent, &link).unwrap();
    assert!(ProjectDestination::open(&link, lean("Example")).is_err());
    let hidden = parent.join(".lake");
    fs::create_dir(&hidden).unwrap();
    assert!(ProjectDestination::open(&hidden, lean("Example")).is_err());

    let stage = ProjectDestination::open(&parent, lean("Example"))
        .unwrap()
        .stage()
        .unwrap();
    starter(stage.path());
    fs::rename(stage.path(), stage.path().with_file_name("Retired")).unwrap();
    fs::create_dir(stage.path()).unwrap();
    starter(stage.path());
    assert!(stage.publish().is_err());
    assert!(!parent.join("Example").exists());

    let destination = ProjectDestination::open(&parent, lean("Missing")).unwrap();
    fs::rename(&parent, base.join("Prior")).unwrap();
    fs::create_dir(&parent).unwrap();
    assert!(destination.stage().is_err());
    assert_eq!(fs::read_dir(&parent).unwrap().count(), 0);
}

#[test]
fn recovery_identifies_the_actual_project_when_its_published_name_is_replaced() {
    let sandbox = tempfile::tempdir().unwrap();
    let parent = sandbox.path().canonicalize().unwrap();
    let stage = ProjectDestination::open(&parent, lean("Example"))
        .unwrap()
        .stage()
        .unwrap();
    starter(stage.path());
    stage.publish().unwrap();
    let published = parent.join("Example");
    let relocated = parent.join("Relocated");
    fs::rename(&published, &relocated).unwrap();
    fs::create_dir(&published).unwrap();
    starter(&published);
    assert_eq!(stage.recovery_path().unwrap(), relocated);
    assert!(stage.admit().is_err());
}

#[test]
fn publication_cleanup_does_not_remove_names_in_a_now_shared_namespace() {
    let sandbox = tempfile::tempdir().unwrap();
    let parent = sandbox.path().canonicalize().unwrap();
    let stage = ProjectDestination::open(&parent, lean("Example"))
        .unwrap()
        .stage()
        .unwrap();
    let container = stage.path().parent().unwrap().to_path_buf();
    starter(stage.path());
    stage.publish().unwrap();
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o777)).unwrap();
    assert!(stage.admit().is_ok());
    assert!(container.is_dir());
}
