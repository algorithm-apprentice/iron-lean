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
mod lake_manifest;
mod lean_file;
mod project_creation;
mod project_download;
mod project_toolchain;
pub use file_changes::{FileChange, FileOutcome};
pub use lean_file::LeanFileSelection;
use lean_file::Standalone;
pub(crate) use project_creation::open_picked_directory;
pub use project_creation::{NewProject, ProjectDestination, ProjectStage, ProjectTemplate};
pub use project_download::{CloneError, CloneProject};
pub use project_toolchain::{ProjectToolchainChange, ProjectToolchainSnapshot};

type Identity = (u64, u64);
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub const CONFIGURATION_FILES: [&str; 4] = [
    "lean-toolchain",
    "lakefile.lean",
    "lakefile.toml",
    "lake-manifest.json",
];
const PROJECT_ROOT_REQUIRED: &str =
    "Select a Lake project root containing a Lake file and lean-toolchain.";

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

    pub fn matches_pin(&self, pin: Option<&ToolchainPin>) -> bool {
        self.0[0].as_deref() == pin.map(|pin| pin.snapshot.text.as_bytes())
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
pub(crate) fn open_at(parent: &File, name: &str, flags: i32) -> io::Result<File> {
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

fn marker_exists(directory: &File, name: &str) -> io::Result<bool> {
    let name = CString::new(name)?;
    let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe {
        libc::fstatat(
            directory.as_raw_fd(),
            name.as_ptr(),
            info.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } == 0
    {
        return Ok(true);
    }
    let error = io::Error::last_os_error();
    if error.kind() == io::ErrorKind::NotFound {
        Ok(false)
    } else {
        Err(error)
    }
}

pub(crate) fn has_lean_boundary(directory: &File) -> io::Result<bool> {
    for name in &CONFIGURATION_FILES[..3] {
        if marker_exists(directory, name)? {
            return Ok(true);
        }
    }
    Ok(false)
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
    let name = name.to_lowercase();
    matches!(name.as_str(), ".git" | ".lake")
        || name.starts_with(".iron-lean-trash-")
        || name.starts_with(project_creation::STAGE_PREFIX)
        || name.starts_with(project_download::DOWNLOAD_STAGE_PREFIX)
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum EntryKind {
    File,
    Directory,
    NestedProject,
}

#[derive(Clone)]
struct Entry {
    parents: Vec<Identity>,
    file: Identity,
    kind: EntryKind,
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
    standalone: Option<Standalone>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ToolchainPin {
    pub path: PathBuf,
    pub snapshot: ProjectToolchainSnapshot,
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
        project_creation::refuse_staging_path(&root)?;
        let anchor = Self::open_root(&root)?;
        Self::open_anchored_project(root, anchor)
    }

    pub fn open_nearest_project(path: &Path) -> io::Result<Self> {
        let directory = path.canonicalize()?;
        project_creation::refuse_staging_path(&directory)?;
        let (root, anchor) = Self::nearest_lean_boundary(&directory)?
            .ok_or_else(|| invalid(PROJECT_ROOT_REQUIRED))?;
        Self::open_anchored_project(root, anchor)
    }

    fn nearest_lean_boundary(directory: &Path) -> io::Result<Option<(PathBuf, File)>> {
        for root in directory.ancestors() {
            let anchor = Self::open_root(root)?;
            if has_lean_boundary(&anchor)? {
                return Ok(Some((root.to_path_buf(), anchor)));
            }
        }
        Ok(None)
    }

    fn open_anchored_project(root: PathBuf, anchor: File) -> io::Result<Self> {
        let root_identity = identity(&anchor.metadata()?);
        let mut workspace = Self {
            root,
            anchor,
            root_identity,
            entries: Mutex::default(),
            standalone: None,
        };
        workspace.launch_pin()?;
        let mut entries = HashMap::new();
        Self::scan(&workspace.root, &workspace.anchor, "", &[], &mut entries)?;
        workspace.entries = Mutex::new(entries);
        workspace.verify_root()?;
        Ok(workspace)
    }

    fn nested_anchor(&self, relative: &str) -> io::Result<(PathBuf, File)> {
        self.require_lake_project()?;
        let entry = self
            .entries
            .lock()
            .map_err(|_| invalid("Project state is unavailable."))?
            .get(relative)
            .filter(|entry| entry.kind == EntryKind::NestedProject)
            .cloned()
            .ok_or_else(|| {
                invalid("The nested project was not admitted. Reopen the outer project.")
            })?;
        let (parent, parents, name) = self.resolve_parent(relative)?;
        let anchor = open_at(&parent, name, libc::O_DIRECTORY)?;
        if entry.parents != parents || identity(&anchor.metadata()?) != entry.file {
            return Err(invalid(
                "The nested project directory was replaced. Reopen the outer project.",
            ));
        }
        Ok((self.root.join(relative), anchor))
    }

    pub fn open_nested_project(&self, relative: &str) -> io::Result<Self> {
        let (root, anchor) = self.nested_anchor(relative)?;
        Self::open_anchored_project(root, anchor)
    }

    pub fn verify_nested_candidate(&self, relative: &str, candidate: &Self) -> io::Result<()> {
        let (root, anchor) = self.nested_anchor(relative)?;
        if root != candidate.root || identity(&anchor.metadata()?) != candidate.root_identity {
            return Err(invalid(
                "The selected nested project changed before opening.",
            ));
        }
        Ok(())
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
                let nested = has_lean_boundary(&child)?;
                entries.insert(
                    relative.clone(),
                    Entry {
                        parents: parents.to_vec(),
                        file: id,
                        kind: if nested {
                            EntryKind::NestedProject
                        } else {
                            EntryKind::Directory
                        },
                    },
                );
                if nested {
                    continue;
                }
                ancestors.push(id);
                Self::scan(
                    &item.path(),
                    &child,
                    &format!("{relative}/"),
                    &ancestors,
                    entries,
                )?;
            } else if kind.is_file()
                && (editable_file_name(&name) || (prefix.is_empty() && name == "lakefile.toml"))
            {
                let file = open_at(directory, &name, libc::O_NONBLOCK)?;
                if let Ok(info) = regular(&file) {
                    entries.insert(
                        relative,
                        Entry {
                            parents: parents.to_vec(),
                            file: identity(&info),
                            kind: EntryKind::File,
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

    pub fn anchor_clone(&self) -> io::Result<File> {
        self.anchor.try_clone()
    }

    pub fn is_lake_project(&self) -> bool {
        self.standalone.is_none()
    }

    fn require_lake_project(&self) -> io::Result<()> {
        if !self.is_lake_project() {
            return Err(invalid("This operation requires a Lake project."));
        }
        Ok(())
    }

    pub fn read_dependency(&self, path: &Path) -> io::Result<Snapshot> {
        self.require_lake_project()?;
        self.verify_root()?;
        let lake = open_at(&self.anchor, ".lake", libc::O_DIRECTORY)?;
        let packages = open_at(&lake, "packages", libc::O_DIRECTORY)?;
        let source =
            ReadOnlyRoot::from_anchor(self.root.join(".lake/packages"), packages)?.read(path)?;
        self.verify_root()?;
        Ok(source)
    }

    pub fn declared(&self) -> io::Result<String> {
        Ok(self.launch_pin()?.text.trim().to_owned())
    }

    pub fn launch_pin(&self) -> io::Result<ProjectToolchainSnapshot> {
        self.require_lake_project()?;
        let lakefile =
            selected_lakefile(&self.anchor)?.ok_or_else(|| invalid(PROJECT_ROOT_REQUIRED))?;
        open_at(&self.anchor, lakefile, libc::O_NONBLOCK)
            .and_then(|file| regular(&file))
            .map_err(|error| invalid(&format!("Cannot use {lakefile}: {error}")))?;
        let pin = self.project_toolchain().map_err(|error| {
            invalid(&format!(
                "Cannot read the project's lean-toolchain: {error}"
            ))
        })?;
        if pin.text.trim().is_empty() {
            return Err(invalid("Invalid lean-toolchain file."));
        }
        Ok(pin)
    }

    pub fn toolchain_pin(&self) -> io::Result<Option<ToolchainPin>> {
        if let Some(file) = self.standalone_file() {
            let uri = Url::from_file_path(file).map_err(|_| invalid("Invalid document URI."))?;
            self.verify_file_scope(uri.as_str())?;
            return self.standalone_pin();
        }
        Ok(Some(ToolchainPin {
            path: self.root.join(CONFIGURATION_FILES[0]),
            snapshot: self.launch_pin()?,
        }))
    }

    pub fn configuration(&self) -> io::Result<Configuration> {
        if !self.is_lake_project() {
            let pin = self
                .standalone_pin()?
                .map(|pin| pin.snapshot.text.into_bytes());
            return Ok(Configuration([pin, None, None, None]));
        }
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
        Self::verify_anchor(&self.root, self.root_identity)
    }

    pub fn verify_ownership(&self) -> io::Result<()> {
        if let Some(file) = self.standalone_file() {
            let uri = Url::from_file_path(file).map_err(|_| invalid("Invalid document URI."))?;
            return self.verify_file_scope(uri.as_str());
        }
        self.verify_root()
    }

    fn verify_anchor(path: &Path, expected: Identity) -> io::Result<()> {
        if identity(&Self::open_root(path)?.metadata()?) != expected {
            return Err(invalid(
                "The project root has been replaced. Reopen it to continue.",
            ));
        }
        Ok(())
    }

    pub fn files(&self) -> io::Result<Vec<String>> {
        self.list_paths(EntryKind::File)
    }

    pub fn folders(&self) -> io::Result<Vec<String>> {
        self.list_paths(EntryKind::Directory)
    }

    pub fn nested_projects(&self) -> io::Result<Vec<String>> {
        self.list_paths(EntryKind::NestedProject)
    }

    fn list_paths(&self, kind: EntryKind) -> io::Result<Vec<String>> {
        let mut files: Vec<_> = self
            .entries
            .lock()
            .map_err(|_| invalid("Project state is unavailable."))?
            .iter()
            .filter(|(_, entry)| entry.kind == kind)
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
        if let Some(standalone) = &self.standalone {
            if relative != standalone.relative {
                return Err(invalid(
                    "The path was not admitted by the active workspace.",
                ));
            }
            self.verify_standalone_boundary(standalone)?;
        }
        let (leaf, parents) = parts.split_last().unwrap();
        let mut dir = self.anchor.try_clone()?;
        let mut identities = Vec::new();
        for parent in parents {
            dir = open_at(&dir, parent, libc::O_DIRECTORY)?;
            if has_lean_boundary(&dir)? {
                return Err(invalid("This path crosses a nested Lean project boundary. Reopen or switch projects to continue."));
            }
            identities.push(identity(&dir.metadata()?));
        }
        Ok((dir, identities, leaf))
    }

    fn resolve(&self, relative: &str) -> io::Result<(File, Vec<Identity>, File)> {
        let (dir, identities, leaf) = self.resolve_parent(relative)?;
        let file = open_at(&dir, leaf, libc::O_NONBLOCK)?;
        Ok((dir, identities, file))
    }

    pub fn verify_file_scope(&self, uri: &str) -> io::Result<()> {
        let invalid_uri = || invalid("The document was not admitted by the active workspace.");
        let url = Url::parse(uri).map_err(|_| invalid_uri())?;
        if url.host_str().is_some() || url.query().is_some() || url.fragment().is_some() {
            return Err(invalid_uri());
        }
        let path = url.to_file_path().map_err(|_| invalid_uri())?;
        if !Url::from_file_path(&path).is_ok_and(|canonical| canonical.as_str() == uri) {
            return Err(invalid_uri());
        }
        let relative = path
            .strip_prefix(&self.root)
            .ok()
            .and_then(Path::to_str)
            .ok_or_else(invalid_uri)?;
        let entries = self
            .entries
            .lock()
            .map_err(|_| invalid("Project state is unavailable."))?;
        let (_, parents, file) = self.resolve(relative)?;
        let file_identity = identity(&regular(&file)?);
        if !entries.get(relative).is_some_and(|entry| {
            entry.kind == EntryKind::File && entry.parents == parents && entry.file == file_identity
        }) {
            return Err(invalid_uri());
        }
        Ok(())
    }

    pub fn read(&self, relative: &str) -> io::Result<Snapshot> {
        let entries = self
            .entries
            .lock()
            .map_err(|_| invalid("Project state is unavailable."))?;
        let (_, parents, file) = self.resolve(relative)?;
        let info = regular(&file)?;
        let canonical = admitted_file_path(&entries, &parents, &info)?;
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

fn selected_lakefile(directory: &File) -> io::Result<Option<&'static str>> {
    // Lake prefers the Lean configuration when both names exist.
    for name in ["lakefile.lean", "lakefile.toml"] {
        if marker_exists(directory, name)? {
            return Ok(Some(name));
        }
    }
    Ok(None)
}

fn admitted_file_path<'a>(
    entries: &'a HashMap<String, Entry>,
    parents: &[Identity],
    info: &Metadata,
) -> io::Result<&'a String> {
    entries
        .iter()
        .find_map(|(path, entry)| {
            (entry.kind == EntryKind::File
                && entry.parents == parents
                && entry.file == identity(info))
            .then_some(path)
        })
        .ok_or_else(|| invalid("The file was not admitted or was replaced. Reopen the workspace."))
}

// Adapted from Iron Go's SaveStage. Cleanup and rename use the held parent descriptor.
pub(crate) struct SaveStage {
    parent: File,
    pub(crate) file: File,
    name: CString,
    committed: bool,
}

impl SaveStage {
    pub(crate) fn new(parent: File, path: &Path) -> io::Result<Self> {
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

    pub(crate) fn commit(&mut self, leaf: &CString) -> io::Result<()> {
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
