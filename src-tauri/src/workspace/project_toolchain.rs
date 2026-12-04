use super::{
    identity, invalid, open_at, regular, revision, SaveStage, Workspace, CONFIGURATION_FILES,
};
use crate::project_toolchain::canonical_project_toolchain;
use serde::{Deserialize, Serialize};
use std::{
    ffi::CString,
    fs::{File, Permissions},
    io::{self, Read, Write},
    path::Path,
};

const DECLARATION: &str = CONFIGURATION_FILES[0];
const MAX_BYTES: u64 = 4096;
const CHANGED: &str = "The lean-toolchain file changed on disk. Select the version again.";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ProjectToolchainSnapshot {
    pub text: String,
    pub revision: String,
}

#[derive(Serialize)]
pub struct ProjectToolchainChange {
    pub name: String,
    pub changed: bool,
}

pub(super) fn read_toolchain_at(
    root: &Path,
    anchor: &File,
) -> io::Result<(ProjectToolchainSnapshot, Permissions)> {
    let root_identity = identity(&anchor.metadata()?);
    Workspace::verify_anchor(root, root_identity)?;
    let file = open_at(anchor, DECLARATION, libc::O_NONBLOCK)?;
    let before = regular(&file)?;
    if before.len() > MAX_BYTES {
        return Err(invalid("The lean-toolchain file is too large."));
    }
    let mut text = String::new();
    file.take(MAX_BYTES + 1).read_to_string(&mut text)?;
    let expected = revision(&before);
    let current = open_at(anchor, DECLARATION, libc::O_NONBLOCK)?;
    if text.len() as u64 > MAX_BYTES
        || text.contains('\0')
        || revision(&regular(&current)?) != expected
    {
        return Err(invalid(CHANGED));
    }
    Workspace::verify_anchor(root, root_identity)?;
    Ok((
        ProjectToolchainSnapshot {
            text,
            revision: expected,
        },
        before.permissions(),
    ))
}

impl Workspace {
    fn read_project_toolchain(&self) -> io::Result<(ProjectToolchainSnapshot, Permissions)> {
        self.require_lake_project()?;
        read_toolchain_at(&self.root, &self.anchor)
    }

    pub fn project_toolchain(&self) -> io::Result<ProjectToolchainSnapshot> {
        self.read_project_toolchain().map(|(snapshot, _)| snapshot)
    }

    pub fn set_project_toolchain(
        &self,
        expected: &ProjectToolchainSnapshot,
        version: &str,
    ) -> io::Result<ProjectToolchainChange> {
        self.set_project_toolchain_checked(expected, version, || Ok(()))
    }

    fn set_project_toolchain_checked(
        &self,
        expected: &ProjectToolchainSnapshot,
        version: &str,
        staged: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<ProjectToolchainChange> {
        let name = canonical_project_toolchain(version)
            .ok_or_else(|| invalid("Choose an exact official Lean release or dated nightly."))?;
        let (original, permissions) = self.read_project_toolchain()?;
        if original != *expected {
            return Err(invalid(CHANGED));
        }
        if original.text.trim() == name {
            return Ok(ProjectToolchainChange {
                name,
                changed: false,
            });
        }
        let mut stage = SaveStage::new(self.anchor.try_clone()?, &self.root)?;
        writeln!(stage.file, "{name}")?;
        stage.file.set_permissions(permissions)?;
        staged()?;
        if self.project_toolchain()? != *expected {
            return Err(invalid(CHANGED));
        }
        stage.commit(&CString::new(DECLARATION)?)?;
        Ok(ProjectToolchainChange {
            name,
            changed: true,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn rejects_external_edit_while_toolchain_write_is_staged() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        let path = root.join(DECLARATION);
        fs::write(&path, "leanprover/lean4:v4.36.0\n").unwrap();
        fs::write(root.join("lakefile.toml"), "name = \"Example\"").unwrap();
        let workspace = Workspace::open(root).unwrap();
        let original = workspace.project_toolchain().unwrap();
        assert!(workspace
            .set_project_toolchain_checked(&original, "v4.35.0", || {
                fs::write(&path, "leanprover/lean4:v4.34.0\n")
            })
            .is_err());
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            "leanprover/lean4:v4.34.0\n"
        );
        assert_eq!(fs::read_dir(root).unwrap().count(), 2);
    }
}
