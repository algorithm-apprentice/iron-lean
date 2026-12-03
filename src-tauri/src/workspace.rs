use serde::Serialize;
use std::{
    collections::HashMap,
    ffi::CString,
    fs::{self, File, Metadata},
    io::{self, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::MetadataExt},
    },
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::Url;

mod file_changes;
mod project_toolchain;
pub use file_changes::{FileChange, FileOutcome};
pub use project_toolchain::{ProjectToolchainChange, ProjectToolchainSnapshot};

type Identity = (u64, u64);
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub const CONFIGURATION_FILES: [&str; 4] = [
    "lean-toolchain",
    "lakefile.lean",
    "lakefile.toml",
    "lake-manifest.json",
];

pub struct Configuration([Option<Vec<u8>>; 4]);

impl Configuration {
    pub fn declared(&self) -> io::Result<&str> {
        self.0[0]
            .as_deref()
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| invalid("Invalid lean-toolchain file."))
    }
    pub fn changes(&self, current: &Self) -> Vec<&'static str> {
        CONFIGURATION_FILES
            .into_iter()
            .enumerate()
            .filter_map(|(index, name)| (self.0[index] != current.0[index]).then_some(name))
            .collect()
    }

    pub fn adopt_initial_manifest(&mut self, current: &Self, lake_reported_creation: bool) {
        const MANIFEST: usize = 3;
        if lake_reported_creation
            && self.0[MANIFEST].is_none()
            && current.0[MANIFEST].is_some()
            && self.changes(current) == [CONFIGURATION_FILES[MANIFEST]]
        {
            self.0[MANIFEST] = current.0[MANIFEST].clone();
        }
    }
}

fn invalid(message: &str) -> io::Error {
    io::Error::other(message)
}

fn identity(info: &Metadata) -> Identity {
    (info.dev(), info.ino())
}

fn revision(info: &Metadata) -> String {
    format!(
        "{}:{}:{}:{}:{}:{}:{}:{}",
        info.dev(),
        info.ino(),
        info.len(),
        info.mode(),
        info.mtime(),
        info.mtime_nsec(),
        info.ctime(),
        info.ctime_nsec()
    )
}

// Adapted from Iron Go's workspace_disk.rs: resolve only relative to open descriptors.
fn open_at(parent: &File, name: &str, flags: i32) -> io::Result<File> {
    let name = CString::new(name)?;
    // On success the new descriptor belongs exclusively to the returned File.
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_NOFOLLOW | libc::O_CLOEXEC | flags,
            0o600,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn parts(relative: &str) -> io::Result<Vec<&str>> {
    let parts: Vec<_> = relative.split('/').collect();
    if parts
        .iter()
        .any(|part| part.is_empty() || matches!(*part, "." | "..") || excluded(part))
    {
        return Err(invalid("The path is outside the editable project."));
    }
    Ok(parts)
}

fn excluded(name: &str) -> bool {
    name.eq_ignore_ascii_case(".git")
        || name.eq_ignore_ascii_case(".lake")
        || name.to_ascii_lowercase().starts_with(".iron-lean-trash-")
}

fn editable_file_name(name: &str) -> bool {
    [".lean", ".md", ".markdown", ".lean4markdown"]
        .iter()
        .any(|extension| name.ends_with(extension))
}

fn regular(file: &File) -> io::Result<Metadata> {
    let info = file.metadata()?;
    if !info.is_file() || info.nlink() != 1 || info.len() > MAX_FILE_BYTES {
        return Err(invalid(
            "Expected an unlinked regular Lean file no larger than 2 MiB.",
        ));
    }
    Ok(info)
}

#[derive(Clone)]
struct Entry {
    parents: Vec<Identity>,
    file: Identity,
    directory: bool,
}

#[derive(Serialize)]
pub struct Snapshot {
    pub relative: String,
    pub uri: String,
    pub text: String,
    pub revision: String,
}

pub struct Workspace {
    root: PathBuf,
    anchor: File,
    root_identity: Identity,
    entries: Mutex<HashMap<String, Entry>>,
}

pub struct ReadOnlyRoot {
    path: PathBuf,
    anchor: File,
    identity: Identity,
}

impl ReadOnlyRoot {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let anchor = Workspace::open_root(&path)?;
        Self::from_anchor(path, anchor)
    }

    fn from_anchor(path: PathBuf, anchor: File) -> io::Result<Self> {
        let identity = identity(&anchor.metadata()?);
        Ok(Self {
            path,
            anchor,
            identity,
        })
    }

    fn check(&self) -> io::Result<()> {
        if identity(&Workspace::open_root(&self.path)?.metadata()?) != self.identity {
            return Err(invalid("The read-only source root was replaced."));
        }
        Ok(())
    }

    pub fn read(&self, path: &Path) -> io::Result<Snapshot> {
        self.check()?;
        let relative = path
            .strip_prefix(&self.path)
            .ok()
            .and_then(Path::to_str)
            .filter(|value| value.ends_with(".lean"))
            .ok_or_else(|| invalid("The definition is outside the available sources."))?;
        let parts = parts(relative)?;
        let (leaf, parents) = parts.split_last().unwrap();
        let open = || {
            let mut directory = self.anchor.try_clone()?;
            let mut identities = Vec::new();
            for name in parents {
                directory = open_at(&directory, name, libc::O_DIRECTORY)?;
                identities.push(identity(&directory.metadata()?));
            }
            Ok::<_, io::Error>((identities, open_at(&directory, leaf, libc::O_NONBLOCK)?))
        };
        let (parents, file) = open()?;
        let expected = revision(&regular(&file)?);
        let mut text = String::new();
        file.take(MAX_FILE_BYTES + 1).read_to_string(&mut text)?;
        let (current_parents, current) = open()?;
        self.check()?;
        if current_parents != parents
            || revision(&regular(&current)?) != expected
            || text.as_bytes().contains(&0)
            || text.len() as u64 > MAX_FILE_BYTES
        {
            return Err(invalid("The definition source changed while opening it."));
        }
        let uri = Url::from_file_path(path).map_err(|_| invalid("Invalid document URI."))?;
        Ok(Snapshot {
            relative: relative.into(),
            uri: uri.into(),
            text,
            revision: expected,
        })
    }
}

impl Workspace {
    pub fn open(path: &Path) -> io::Result<Self> {
        let root = path.canonicalize()?;
        let anchor = Self::open_root(&root)?;
        let root_identity = identity(&anchor.metadata()?);
        if !anchor.metadata()?.is_dir()
            || !open_at(&anchor, "lean-toolchain", libc::O_NONBLOCK)
                .is_ok_and(|file| file.metadata().is_ok_and(|metadata| metadata.is_file()))
            || !["lakefile.toml", "lakefile.lean"].iter().any(|name| {
                open_at(&anchor, name, libc::O_NONBLOCK)
                    .is_ok_and(|file| file.metadata().is_ok_and(|metadata| metadata.is_file()))
            })
        {
            return Err(invalid(
                "Select a Lake project root containing a Lake file and lean-toolchain.",
            ));
        }
        let mut entries = HashMap::new();
        Self::scan(&root, &anchor, "", &[], &mut entries)?;
        let workspace = Self {
            root,
            anchor,
            root_identity,
            entries: Mutex::new(entries),
        };
        workspace.verify_root()?;
        Ok(workspace)
    }

    fn open_root(path: &Path) -> io::Result<File> {
        let mut directory = File::open("/")?;
        for component in path.components().skip(1) {
            let Component::Normal(name) = component else {
                return Err(invalid("Invalid project path."));
            };
            directory = open_at(
                &directory,
                name.to_str()
                    .ok_or_else(|| invalid("Expected a UTF-8 project path."))?,
                libc::O_DIRECTORY,
            )?;
        }
        Ok(directory)
    }

    fn scan(
        path: &Path,
        directory: &File,
        prefix: &str,
        parents: &[Identity],
        entries: &mut HashMap<String, Entry>,
    ) -> io::Result<()> {
        let observed = identity(&directory.metadata()?);
        for item in fs::read_dir(path)? {
            let item = item?;
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            let kind = item.file_type()?;
            if excluded(&name) || kind.is_symlink() {
                continue;
            }
            let relative = format!("{prefix}{name}");
            if kind.is_dir() {
                let child = open_at(directory, &name, libc::O_DIRECTORY)?;
                let mut ancestors = parents.to_vec();
                let id = identity(&child.metadata()?);
                entries.insert(
                    relative.clone(),
                    Entry {
                        parents: parents.to_vec(),
                        file: id,
                        directory: true,
                    },
                );
                ancestors.push(id);
                Self::scan(
                    &item.path(),
                    &child,
                    &format!("{relative}/"),
                    &ancestors,
                    entries,
                )?;
            } else if kind.is_file() && editable_file_name(&name) {
                let file = open_at(directory, &name, libc::O_NONBLOCK)?;
                if let Ok(info) = regular(&file) {
                    entries.insert(
                        relative,
                        Entry {
                            parents: parents.to_vec(),
                            file: identity(&info),
                            directory: false,
                        },
                    );
                }
            }
        }
        if identity(&Self::open_root(path)?.metadata()?) != observed {
            return Err(invalid(
                "A project directory was replaced while opening it.",
            ));
        }
        Ok(())
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn read_dependency(&self, path: &Path) -> io::Result<Snapshot> {
        self.verify_root()?;
        let lake = open_at(&self.anchor, ".lake", libc::O_DIRECTORY)?;
        let packages = open_at(&lake, "packages", libc::O_DIRECTORY)?;
        let source =
            ReadOnlyRoot::from_anchor(self.root.join(".lake/packages"), packages)?.read(path)?;
        self.verify_root()?;
        Ok(source)
    }

    pub fn declared(&self) -> io::Result<String> {
        self.verify_root()?;
        let file = open_at(&self.anchor, "lean-toolchain", libc::O_NONBLOCK)?;
        if !file.metadata()?.is_file() {
            return Err(invalid("Invalid lean-toolchain file."));
        }
        let mut text = String::new();
        file.take(4097).read_to_string(&mut text)?;
        if text.len() > 4096 || text.trim().is_empty() {
            return Err(invalid("Invalid lean-toolchain file."));
        }
        Ok(text.trim().to_owned())
    }

    pub fn configuration(&self) -> io::Result<Configuration> {
        self.verify_root()?;
        let mut contents = [const { None }; 4];
        for (index, name) in CONFIGURATION_FILES.into_iter().enumerate() {
            let file = match open_at(&self.anchor, name, libc::O_NONBLOCK) {
                Ok(file) => file,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            let before = revision(&regular(&file)?);
            let mut bytes = Vec::new();
            file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
            let current = open_at(&self.anchor, name, libc::O_NONBLOCK)?;
            if bytes.len() as u64 > MAX_FILE_BYTES || before != revision(&regular(&current)?) {
                return Err(invalid(
                    "The project configuration changed while reading it.",
                ));
            }
            contents[index] = Some(bytes);
        }
        self.verify_root()?;
        Ok(Configuration(contents))
    }

    pub fn verify_root(&self) -> io::Result<()> {
        if identity(&Self::open_root(&self.root)?.metadata()?) != self.root_identity {
            return Err(invalid(
                "The project root has been replaced. Reopen it to continue.",
            ));
        }
        Ok(())
    }

    pub fn files(&self) -> io::Result<Vec<String>> {
        self.list_paths(false)
    }

    pub fn folders(&self) -> io::Result<Vec<String>> {
        self.list_paths(true)
    }

    fn list_paths(&self, directory: bool) -> io::Result<Vec<String>> {
        let mut files: Vec<_> = self
            .entries
            .lock()
            .map_err(|_| invalid("Project state is unavailable."))?
            .iter()
            .filter(|(_, entry)| entry.directory == directory)
            .map(|(path, _)| path.clone())
            .collect();
        files.sort();
        Ok(files)
    }

    fn resolve_parent<'path>(
        &self,
        relative: &'path str,
    ) -> io::Result<(File, Vec<Identity>, &'path str)> {
        self.verify_root()?;
        let parts = parts(relative)?;
        let (leaf, parents) = parts.split_last().unwrap();
        let mut dir = self.anchor.try_clone()?;
        let mut identities = Vec::new();
        for parent in parents {
            dir = open_at(&dir, parent, libc::O_DIRECTORY)?;
            identities.push(identity(&dir.metadata()?));
        }
        Ok((dir, identities, leaf))
    }

    fn resolve(&self, relative: &str) -> io::Result<(File, Vec<Identity>, File)> {
        let (dir, identities, leaf) = self.resolve_parent(relative)?;
        let file = open_at(&dir, leaf, libc::O_NONBLOCK)?;
        Ok((dir, identities, file))
    }

    pub fn read(&self, relative: &str) -> io::Result<Snapshot> {
        let entries = self
            .entries
            .lock()
            .map_err(|_| invalid("Project state is unavailable."))?;
        let (_, parents, file) = self.resolve(relative)?;
        let info = regular(&file)?;
        let (canonical, _) = entries
            .iter()
            .find(|(_, entry)| {
                !entry.directory && entry.file == identity(&info) && entry.parents == parents
            })
            .ok_or_else(|| {
                invalid("The file was not admitted or was replaced. Reopen the project.")
            })?;
        let expected = revision(&info);
        let mut text = String::new();
        file.take(MAX_FILE_BYTES + 1).read_to_string(&mut text)?;
        let (_, current_parents, current) = self.resolve(canonical)?;
        if current_parents != parents
            || revision(&regular(&current)?) != expected
            || text.as_bytes().contains(&0)
            || text.len() as u64 > MAX_FILE_BYTES
        {
            return Err(invalid("The file changed while opening it."));
        }
        let uri = Url::from_file_path(self.root.join(canonical))
            .map_err(|_| invalid("Invalid document URI."))?;
        Ok(Snapshot {
            relative: canonical.clone(),
            uri: uri.into(),
            text,
            revision: expected,
        })
    }

    pub fn save(&self, relative: &str, expected: &str, text: &str) -> io::Result<String> {
        self.save_checked(relative, expected, text, || Ok(()))
    }

    fn save_checked(
        &self,
        relative: &str,
        expected: &str,
        text: &str,
        staged: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<String> {
        if text.len() as u64 > MAX_FILE_BYTES || text.as_bytes().contains(&0) {
            return Err(invalid("Save a UTF-8 file no larger than 2 MiB."));
        }
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| invalid("Project state is unavailable."))?;
        let entry = entries
            .get_mut(relative)
            .ok_or_else(|| invalid("The file was not admitted."))?;
        let (dir, parents, file) = self.resolve(relative)?;
        let info = regular(&file)?;
        if entry.parents != parents || entry.file != identity(&info) || revision(&info) != expected
        {
            return Err(invalid(
                "The file changed on disk. Reopen the project before saving.",
            ));
        }
        let path = self.root.join(relative);
        let mut stage = SaveStage::new(dir, path.parent().unwrap())?;
        stage.file.write_all(text.as_bytes())?;
        stage.file.set_permissions(info.permissions())?;
        staged()?;
        let (_, current_parents, current) = self.resolve(relative)?;
        if current_parents != parents || revision(&regular(&current)?) != expected {
            return Err(invalid("The file changed on disk while saving."));
        }
        let leaf = CString::new(path.file_name().unwrap().as_bytes())?;
        stage.commit(&leaf)?;
        let committed = stage.file.metadata()?;
        entry.file = identity(&committed);
        Ok(revision(&committed))
    }
}

// Adapted from Iron Go's SaveStage. Cleanup and rename use the held parent descriptor.
struct SaveStage {
    parent: File,
    file: File,
    name: CString,
    committed: bool,
}

impl SaveStage {
    fn new(parent: File, path: &Path) -> io::Result<Self> {
        let temporary = tempfile::Builder::new()
            .prefix(".iron-lean-")
            .disable_cleanup(true)
            .make_in(path, |candidate| {
                open_at(
                    &parent,
                    candidate.file_name().unwrap().to_str().unwrap(),
                    libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NONBLOCK,
                )
            })?;
        let (file, path) = temporary.into_parts();
        let name = CString::new(path.file_name().unwrap().as_bytes())?;
        Ok(Self {
            parent,
            file,
            name,
            committed: false,
        })
    }

    fn owns_name(&self) -> bool {
        let Ok(opened) = self.file.metadata() else {
            return false;
        };
        let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
        // Verify the identity of the name without following links.
        if unsafe {
            libc::fstatat(
                self.parent.as_raw_fd(),
                self.name.as_ptr(),
                info.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } != 0
        {
            return false;
        }
        let info = unsafe { info.assume_init() };
        info.st_mode & libc::S_IFMT == libc::S_IFREG
            && identity(&opened) == (info.st_dev as u64, info.st_ino)
    }

    fn commit(&mut self, leaf: &CString) -> io::Result<()> {
        if !self.owns_name() {
            return Err(invalid("The staged save was replaced."));
        }
        let parent = self.parent.as_raw_fd();
        if unsafe { libc::renameat(parent, self.name.as_ptr(), parent, leaf.as_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        self.committed = true;
        Ok(())
    }
}

impl Drop for SaveStage {
    fn drop(&mut self) {
        if !self.committed && self.owns_name() {
            unsafe { libc::unlinkat(self.parent.as_raw_fd(), self.name.as_ptr(), 0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_an_edit_made_after_the_save_is_staged() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        fs::write(root.join("lean-toolchain"), "leanprover/lean4:v4.36.0").unwrap();
        fs::write(root.join("lakefile.toml"), "name = \"Example\"").unwrap();
        let path = root.join("Example.lean");
        fs::write(&path, "old").unwrap();
        let workspace = Workspace::open(root).unwrap();
        let opened = workspace.read("Example.lean").unwrap();
        assert!(workspace
            .save_checked(&opened.relative, &opened.revision, "staged", || fs::write(
                &path,
                "external edit"
            ))
            .is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "external edit");
        assert!(fs::read_dir(root).unwrap().all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".iron-lean-")));
    }
}
