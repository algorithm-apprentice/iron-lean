use super::{
    editable_file_name, identity, invalid, open_at, regular, revision, Entry, EntryKind, Identity,
    Workspace, CONFIGURATION_FILES, MAX_FILE_BYTES,
};
use objc2::rc::autoreleasepool;
use objc2_foundation::{NSComparisonResult, NSFileManager, NSString, NSURL};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    ffi::{CString, OsStr},
    fs::{File, Metadata},
    io::{self, Read},
    os::{fd::AsRawFd, unix::ffi::OsStrExt},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileChange {
    CreateFile {
        path: String,
    },
    CreateFolder {
        path: String,
    },
    Move {
        source: String,
        destination: String,
        expected: String,
    },
    Trash {
        source: String,
        expected: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileOutcome {
    Created { path: String, directory: bool },
    Moved { path: String },
    Trashed,
    Restored { revision: String, error: String },
    Unverified { path: PathBuf, error: String },
}

// Use the kernel's spelling when checking admitted names on a case-insensitive volume.
pub(super) fn descriptor_path(file: &File) -> io::Result<PathBuf> {
    let mut buffer = [0u8; libc::PATH_MAX as usize];
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, buffer.as_mut_ptr()) } < 0 {
        return Err(io::Error::last_os_error());
    }
    let end = buffer
        .iter()
        .position(|byte| *byte == 0)
        .ok_or_else(|| invalid("Invalid workspace path."))?;
    Ok(PathBuf::from(OsStr::from_bytes(&buffer[..end])))
}

pub(super) fn mkdir(parent: &File, name: &str, mode: libc::mode_t) -> io::Result<()> {
    let name = CString::new(name)?;
    if unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), mode) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn move_exclusively(
    from: &File,
    leaf: &str,
    to: &File,
    destination: &str,
) -> io::Result<()> {
    let leaf = CString::new(leaf)?;
    let destination = CString::new(destination)?;
    if unsafe {
        libc::renameatx_np(
            from.as_raw_fd(),
            leaf.as_ptr(),
            to.as_raw_fd(),
            destination.as_ptr(),
            libc::RENAME_EXCL,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn name_matches(name: &NSString, other: &str, case_sensitive: bool) -> bool {
    let other = NSString::from_str(other).precomposedStringWithCanonicalMapping();
    if case_sensitive {
        name == &*other
    } else {
        name.caseInsensitiveCompare(&other) == NSComparisonResult::Same
    }
}

struct Location<'a> {
    workspace: &'a Workspace,
    relative: &'a str,
    path: PathBuf,
    leaf: &'a str,
    parent: File,
    ancestors: Vec<Identity>,
    case_sensitive: bool,
}

impl<'a> Location<'a> {
    fn new(
        workspace: &'a Workspace,
        relative: &'a str,
        entries: &HashMap<String, Entry>,
    ) -> io::Result<Self> {
        if relative.len() > 1024 || relative.chars().any(char::is_control) {
            return Err(invalid("Choose an editable project path."));
        }
        let (parent, ancestors, leaf) = workspace.resolve_parent(relative)?;
        let case_sensitive =
            unsafe { libc::fpathconf(parent.as_raw_fd(), libc::_PC_CASE_SENSITIVE) } == 1;
        if autoreleasepool(|_| {
            let name = NSString::from_str(leaf).precomposedStringWithCanonicalMapping();
            CONFIGURATION_FILES
                .iter()
                .any(|marker| name_matches(&name, marker, case_sensitive))
        }) {
            return Err(invalid(
                "Choose a path other than a project configuration file.",
            ));
        }
        let path = workspace.root.join(relative);
        if let Some((parent_path, _)) = relative.rsplit_once('/') {
            let id = identity(&parent.metadata()?);
            if !entries.get(parent_path).is_some_and(|entry| {
                entry.kind == EntryKind::Directory
                    && entry.file == id
                    && entry.parents.as_slice() == &ancestors[..ancestors.len() - 1]
            }) {
                return Err(invalid("The parent was not admitted or was replaced."));
            }
        }
        if descriptor_path(&parent)? != path.parent().unwrap() {
            return Err(invalid("Use the project's actual path spelling."));
        }
        Ok(Self {
            workspace,
            relative,
            path,
            leaf,
            parent,
            ancestors,
            case_sensitive,
        })
    }

    fn verify_parent(&self) -> io::Result<()> {
        let (parent, ancestors, _) = self.workspace.resolve_parent(self.relative)?;
        if ancestors != self.ancestors
            || identity(&parent.metadata()?) != identity(&self.parent.metadata()?)
            || descriptor_path(&self.parent)? != self.path.parent().unwrap()
        {
            return Err(invalid(
                "The workspace parent changed during the operation.",
            ));
        }
        Ok(())
    }

    fn open(&self) -> io::Result<File> {
        self.verify_parent()?;
        let file = open_at(&self.parent, self.leaf, libc::O_NONBLOCK)?;
        if descriptor_path(&file)? != self.path {
            return Err(invalid("Use the project's actual file spelling."));
        }
        Ok(file)
    }

    fn index(&self, entries: &mut HashMap<String, Entry>, info: &Metadata, directory: bool) {
        entries.insert(
            self.relative.to_owned(),
            Entry {
                parents: self.ancestors.clone(),
                file: identity(info),
                kind: if directory {
                    EntryKind::Directory
                } else {
                    EntryKind::File
                },
            },
        );
    }

    fn destination_claimed(
        &self,
        entries: &HashMap<String, Entry>,
        reserved_paths: &[String],
    ) -> bool {
        if entries.contains_key(self.relative) {
            return true;
        }
        autoreleasepool(|_| {
            let leaf = NSString::from_str(self.leaf).precomposedStringWithCanonicalMapping();
            let indexed = entries
                .iter()
                .filter(|(_, entry)| entry.parents == self.ancestors)
                .map(|(path, _)| path.rsplit('/').next().unwrap());
            let parent = self
                .relative
                .rsplit_once('/')
                .map_or("", |(parent, _)| parent);
            let open = reserved_paths.iter().filter_map(|path| {
                let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
                (folder == parent).then_some(name)
            });
            indexed
                .chain(open)
                .any(|name| name_matches(&leaf, name, self.case_sensitive))
        })
    }
}

struct ReviewedFile {
    file: File,
    id: Identity,
    bytes: Vec<u8>,
}

fn read_bytes(file: &File) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    Ok(bytes)
}

impl ReviewedFile {
    fn capture(
        location: &Location<'_>,
        entries: &HashMap<String, Entry>,
        expected: &str,
    ) -> io::Result<Self> {
        let file = location.open()?;
        let info = regular(&file)?;
        let id = identity(&info);
        if !entries.get(location.relative).is_some_and(|entry| {
            entry.kind == EntryKind::File && entry.file == id && entry.parents == location.ancestors
        }) || revision(&info) != expected
        {
            return Err(invalid(
                "The file changed on disk. Review the operation again.",
            ));
        }
        let bytes = read_bytes(&file)?;
        if revision(&regular(&location.open()?)?) != expected || bytes.len() as u64 > MAX_FILE_BYTES
        {
            return Err(invalid("The file changed while reviewing it."));
        }
        Ok(Self { file, id, bytes })
    }

    fn verify(&self, file: &File) -> io::Result<Metadata> {
        let info = regular(file)?;
        if identity(&info) != self.id
            || read_bytes(file)? != self.bytes
            || revision(&info) != revision(&regular(file)?)
        {
            return Err(invalid(
                "Could not verify the reviewed file after moving it.",
            ));
        }
        Ok(info)
    }

    fn unverified(&self, fallback: &Path, error: io::Error) -> FileOutcome {
        FileOutcome::Unverified {
            path: descriptor_path(&self.file).unwrap_or_else(|_| fallback.to_owned()),
            error: error.to_string(),
        }
    }
}

impl Workspace {
    pub fn apply_file_change(
        &self,
        change: FileChange,
        reserved_paths: &[String],
    ) -> io::Result<FileOutcome> {
        self.require_lake_project()?;
        self.change_file(change, reserved_paths, platform_trash)
    }

    fn change_file(
        &self,
        change: FileChange,
        reserved_paths: &[String],
        trash: impl FnOnce(&Path) -> io::Result<()>,
    ) -> io::Result<FileOutcome> {
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| invalid("Project state is unavailable."))?;
        match change {
            FileChange::CreateFile { ref path } | FileChange::CreateFolder { ref path } => {
                let directory = matches!(change, FileChange::CreateFolder { .. });
                let loc = Location::new(self, path, &entries)?;
                if loc.destination_claimed(&entries, reserved_paths)
                    || (!directory && !editable_file_name(loc.leaf))
                {
                    return Err(invalid(
                        "Choose an unused path and a supported file extension.",
                    ));
                }
                loc.verify_parent()?;
                let created = if directory {
                    mkdir(&loc.parent, loc.leaf, 0o755)?;
                    open_at(&loc.parent, loc.leaf, libc::O_DIRECTORY)
                } else {
                    open_at(
                        &loc.parent,
                        loc.leaf,
                        libc::O_CREAT | libc::O_EXCL | libc::O_WRONLY | libc::O_NONBLOCK,
                    )
                }?;
                let info = created.metadata()?;
                if identity(&loc.open()?.metadata()?) != identity(&info) {
                    return Err(invalid("The new workspace item was replaced."));
                }
                loc.index(&mut entries, &info, directory);
                Ok(FileOutcome::Created {
                    path: path.clone(),
                    directory,
                })
            }
            FileChange::Move {
                source,
                destination,
                expected,
            } => {
                let from = Location::new(self, &source, &entries)?;
                let to = Location::new(self, &destination, &entries)?;
                if to.destination_claimed(&entries, reserved_paths) || !editable_file_name(to.leaf)
                {
                    return Err(invalid(
                        "Choose an unused destination with a supported file extension.",
                    ));
                }
                let reviewed = ReviewedFile::capture(&from, &entries, &expected)?;
                to.verify_parent()?;
                if revision(&regular(&from.open()?)?) != expected {
                    return Err(invalid("The file changed before moving it."));
                }
                move_exclusively(&from.parent, from.leaf, &to.parent, to.leaf)?;
                entries.remove(&source);
                let Ok(info) = to.open().and_then(|file| reviewed.verify(&file)) else {
                    return Ok(reviewed.unverified(
                        &to.path,
                        invalid("Could not verify the file at its new path."),
                    ));
                };
                to.index(&mut entries, &info, false);
                Ok(FileOutcome::Moved { path: destination })
            }
            FileChange::Trash { source, expected } => {
                let from = Location::new(self, &source, &entries)?;
                let reviewed = ReviewedFile::capture(&from, &entries, &expected)?;
                let outcome = trash_reviewed(&from, &reviewed, &expected, trash)?;
                if !matches!(outcome, FileOutcome::Restored { .. }) {
                    entries.remove(&source);
                }
                Ok(outcome)
            }
        }
    }
}

// Adapted from Iron Go: stage under a private held directory so the URL passed
// to NSFileManager cannot refer to an unrelated item at the original name.
fn trash_reviewed(
    from: &Location<'_>,
    reviewed: &ReviewedFile,
    expected: &str,
    trash: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<FileOutcome> {
    let (stage, path) = tempfile::Builder::new()
        .prefix(".iron-lean-trash-")
        .disable_cleanup(true)
        .make_in(from.path.parent().unwrap(), |candidate| {
            let name = candidate.file_name().unwrap().to_str().unwrap();
            mkdir(&from.parent, name, 0o700)?;
            open_at(&from.parent, name, libc::O_DIRECTORY)
        })?
        .into_parts();
    let name = path.file_name().unwrap().to_str().unwrap();
    let moved_path = path.join(from.leaf);
    let check_stage = || -> io::Result<()> {
        from.verify_parent()?;
        let current = open_at(&from.parent, name, libc::O_DIRECTORY)?;
        if identity(&current.metadata()?) != identity(&stage.metadata()?)
            || descriptor_path(&stage)? != *path
        {
            return Err(invalid("The private Trash stage was replaced."));
        }
        Ok(())
    };
    let cleanup = || {
        if check_stage().is_ok() {
            let name = CString::new(name).unwrap();
            unsafe { libc::unlinkat(from.parent.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR) };
        }
    };
    let staged = (|| {
        check_stage()?;
        if revision(&regular(&from.open()?)?) != expected {
            return Err(invalid("The file changed before moving it to Trash."));
        }
        move_exclusively(&from.parent, from.leaf, &stage, from.leaf)
    })();
    if let Err(error) = staged {
        cleanup();
        return Err(error);
    }
    let verify_item = || {
        check_stage()?;
        reviewed.verify(&open_at(&stage, from.leaf, libc::O_NONBLOCK)?)
    };
    let outcome = match verify_item().and_then(|_| trash(&moved_path)) {
        Ok(()) => FileOutcome::Trashed,
        Err(error) => {
            let restore = verify_item()
                .and_then(|_| move_exclusively(&stage, from.leaf, &from.parent, from.leaf))
                .and_then(|()| reviewed.verify(&from.open()?));
            match restore {
                Ok(info) => FileOutcome::Restored {
                    revision: revision(&info),
                    error: error.to_string(),
                },
                Err(_) => reviewed.unverified(&moved_path, error),
            }
        }
    };
    cleanup();
    Ok(outcome)
}

fn platform_trash(path: &Path) -> io::Result<()> {
    autoreleasepool(|_| {
        let source = NSURL::fileURLWithPath(&NSString::from_str(
            path.to_str()
                .ok_or_else(|| invalid("The Trash path must be UTF-8."))?,
        ));
        let manager = NSFileManager::defaultManager();
        #[cfg(feature = "e2e")]
        {
            use objc2_foundation::{NSSearchPathDirectory, NSSearchPathDomainMask};
            let expected = std::env::var_os("IRON_LEAN_E2E_TRASH_ROOT")
                .map(PathBuf::from)
                .ok_or_else(|| invalid("Native Trash tests require a disposable Trash volume."))?;
            let url = manager
                .URLForDirectory_inDomain_appropriateForURL_create_error(
                    NSSearchPathDirectory::TrashDirectory,
                    NSSearchPathDomainMask::UserDomainMask,
                    Some(&source),
                    false,
                )
                .map_err(|error| invalid(&error.to_string()))?;
            let actual = PathBuf::from(
                url.path()
                    .ok_or_else(|| invalid("The Trash directory is unavailable."))?
                    .to_string(),
            );
            if actual.canonicalize()? != expected.canonicalize()? {
                return Err(invalid(
                    "macOS resolved Trash outside the disposable volume.",
                ));
            }
        }
        manager
            .trashItemAtURL_resultingItemURL_error(&source, None)
            .map_err(|error| invalid(&error.to_string()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixture() -> (tempfile::TempDir, Workspace) {
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join("lakefile.toml"), "name = \"Test\"").unwrap();
        fs::write(
            directory.path().join("lean-toolchain"),
            "leanprover/lean4:v4.36.0",
        )
        .unwrap();
        fs::write(directory.path().join("Source.lean"), "original").unwrap();
        let project = Workspace::open(directory.path()).unwrap();
        (directory, project)
    }

    #[test]
    fn failed_trash_verifies_the_restored_revision_without_overwriting_an_external_edit() {
        let (_directory, project) = fixture();
        let original = project.read("Source.lean").unwrap();
        fs::write(project.root().join("Source.lean"), "external edit").unwrap();
        let reviewed = project.read("Source.lean").unwrap();
        let outcome = project
            .change_file(
                FileChange::Trash {
                    source: reviewed.relative,
                    expected: reviewed.revision,
                },
                &[],
                |stage| {
                    assert_eq!(fs::read_to_string(stage)?, "external edit");
                    Err(invalid("fixture Trash failure"))
                },
            )
            .unwrap();
        let restored = project.read("Source.lean").unwrap();
        assert!(
            matches!(outcome, FileOutcome::Restored { revision, .. } if revision == restored.revision)
        );
        assert_eq!(restored.text, "external edit");
        assert!(project
            .save("Source.lean", &original.revision, "draft")
            .is_err());
    }

    #[test]
    fn failed_trash_preserves_the_staged_file_when_the_original_name_is_reused() {
        let (_directory, project) = fixture();
        let reviewed = project.read("Source.lean").unwrap();
        let outcome = project
            .change_file(
                FileChange::Trash {
                    source: reviewed.relative,
                    expected: reviewed.revision,
                },
                &[],
                |_| {
                    fs::write(project.root().join("Source.lean"), "another writer")?;
                    Err(invalid("fixture Trash failure"))
                },
            )
            .unwrap();
        let FileOutcome::Unverified { path, .. } = outcome else {
            panic!("expected a recovery path");
        };
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
        assert_eq!(
            fs::read_to_string(project.root().join("Source.lean")).unwrap(),
            "another writer"
        );
        assert!(project.read("Source.lean").is_err());
        assert!(!project.files().unwrap().contains(&"Source.lean".into()));
    }
}
