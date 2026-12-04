use super::{
    admitted_file_path, excluded, identity, invalid, open_at, project_toolchain::read_toolchain_at,
    regular, selected_lakefile, Entry, EntryKind, Identity, Snapshot, ToolchainPin, Workspace,
    CONFIGURATION_FILES,
};
use std::{
    collections::HashMap,
    fs::File,
    io,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub struct LeanFileSelection {
    path: PathBuf,
    parent: File,
    file: File,
}

pub(super) struct Standalone {
    pub(super) relative: String,
    boundary: Option<(PathBuf, Identity)>,
}

impl LeanFileSelection {
    pub fn open(path: &Path) -> io::Result<Self> {
        let leaf = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| name.ends_with(".lean"))
            .ok_or_else(|| invalid("Select an existing .lean file."))?;
        let parent_path = path.parent().unwrap().canonicalize()?;
        for path in [path, &parent_path] {
            if path
                .components()
                .any(|part| part.as_os_str().to_str().is_some_and(excluded))
            {
                return Err(invalid(
                    "Select a Lean file outside private project directories.",
                ));
            }
        }
        let parent = Workspace::open_root(&parent_path)?;
        let file = open_at(&parent, leaf, libc::O_NONBLOCK)
            .map_err(|error| invalid(&format!("Cannot open the selected Lean file: {error}")))?;
        regular(&file)?;
        Ok(Self {
            path: parent_path.join(leaf),
            parent,
            file,
        })
    }

    pub fn admit(&self) -> io::Result<Workspace> {
        let parent = self.path.parent().unwrap();
        let workspace = match Workspace::nearest_lean_boundary(parent)? {
            Some((root, anchor)) if selected_lakefile(&anchor)?.is_some() => {
                Workspace::open_anchored_project(root, anchor)?
            }
            nearest => {
                let boundary = nearest
                    .map(|(root, anchor)| Ok::<_, io::Error>((root, identity(&anchor.metadata()?))))
                    .transpose()?;
                let relative = self.path.file_name().unwrap().to_str().unwrap().to_owned();
                let entry = Entry {
                    parents: Vec::new(),
                    file: identity(&regular(&self.file)?),
                    kind: EntryKind::File,
                };
                let workspace = Workspace {
                    root: parent.to_path_buf(),
                    anchor: self.parent.try_clone()?,
                    root_identity: identity(&self.parent.metadata()?),
                    entries: Mutex::new(HashMap::from([(relative.clone(), entry)])),
                    standalone: Some(Standalone { relative, boundary }),
                };
                workspace.standalone_pin()?;
                workspace
            }
        };
        self.snapshot_in(&workspace)?;
        Ok(workspace)
    }

    pub fn relative_in(&self, workspace: &Workspace) -> io::Result<String> {
        let outside = || invalid("The selected file was not admitted by this workspace.");
        let changed = || invalid("The selected file was replaced before opening.");
        let selected = identity(&regular(&self.file)?);
        let relative = self
            .path
            .strip_prefix(&workspace.root)
            .ok()
            .and_then(Path::to_str)
            .ok_or_else(outside)?;
        let relative = if let Some(standalone) = &workspace.standalone {
            if self.path.parent() != Some(workspace.root()) {
                return Err(outside());
            }
            if relative != standalone.relative {
                // A differently spelled leaf may be a filesystem alias. Verify the
                // actual selection before reusing the workspace's canonical name.
                let leaf = open_at(&self.parent, relative, libc::O_NONBLOCK)?;
                if identity(&regular(&leaf)?) != selected {
                    return Err(changed());
                }
            }
            &standalone.relative
        } else {
            workspace.launch_pin()?;
            relative
        };
        let entries = workspace
            .entries
            .lock()
            .map_err(|_| invalid("Workspace state is unavailable."))?;
        let (parent, parents, file) = workspace.resolve(relative)?;
        let info = regular(&file)?;
        if identity(&parent.metadata()?) != identity(&self.parent.metadata()?)
            || identity(&info) != selected
        {
            return Err(changed());
        }
        Ok(admitted_file_path(&entries, &parents, &info)?.clone())
    }

    pub fn snapshot_in(&self, workspace: &Workspace) -> io::Result<Snapshot> {
        workspace.read(&self.relative_in(workspace)?)
    }
}

impl Workspace {
    pub fn standalone_file(&self) -> Option<PathBuf> {
        self.standalone
            .as_ref()
            .map(|file| self.root.join(&file.relative))
    }

    pub(super) fn verify_standalone_boundary(
        &self,
        admitted: &Standalone,
    ) -> io::Result<Option<(PathBuf, File)>> {
        let nearest = Self::nearest_lean_boundary(&self.root)?;
        let same = match (&nearest, &admitted.boundary) {
            (None, None) => true,
            (Some((root, anchor)), Some((path, expected))) => {
                root == path
                    && identity(&anchor.metadata()?) == *expected
                    && selected_lakefile(anchor)?.is_none()
            }
            _ => false,
        };
        if !same {
            return Err(invalid(
                "The file's Lean project or toolchain boundary changed. Reopen the file.",
            ));
        }
        Ok(nearest)
    }

    pub(super) fn standalone_pin(&self) -> io::Result<Option<ToolchainPin>> {
        self.verify_root()?;
        let standalone = self.standalone.as_ref().expect("standalone workspace");
        let Some((root, anchor)) = self.verify_standalone_boundary(standalone)? else {
            return Ok(None);
        };
        let (snapshot, _) = read_toolchain_at(&root, &anchor).map_err(|error| {
            invalid(&format!(
                "Cannot read the enclosing lean-toolchain: {error}"
            ))
        })?;
        if snapshot.text.trim().is_empty() {
            return Err(invalid("Invalid lean-toolchain file."));
        }
        self.verify_standalone_boundary(standalone)?;
        Ok(Some(ToolchainPin {
            path: root.join(CONFIGURATION_FILES[0]),
            snapshot,
        }))
    }
}
