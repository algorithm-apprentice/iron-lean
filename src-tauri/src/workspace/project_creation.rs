use super::{
    excluded,
    file_changes::{descriptor_path, mkdir, move_exclusively},
    identity, invalid, marker_exists, open_at,
    project_download::DOWNLOAD_STAGE_PREFIX,
    project_toolchain::read_toolchain_at,
    regular, Workspace,
};
use crate::{
    download_job::validate_download_folder_name, project_toolchain::canonical_project_toolchain,
};
use serde::Deserialize;
use std::{
    env,
    ffi::{c_void, CString},
    fs::File,
    io,
    mem::MaybeUninit,
    os::{
        fd::AsRawFd,
        unix::{fs::MetadataExt, process::CommandExt},
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use tokio::io::AsyncReadExt;

pub(super) const STAGE_PREFIX: &str = ".iron-lean-create-";
pub(super) const STAGED_PROJECT: &str = "project";
const STEP_DEADLINE: Duration = Duration::from_secs(10);
const MAX_STEP_OUTPUT: usize = 32 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectTemplate {
    Lean,
    Mathlib,
}

impl ProjectTemplate {
    pub fn supports(self, version: &str) -> bool {
        let minimum = match self {
            Self::Lean => 23,
            Self::Mathlib => 26,
        };
        version
            .strip_prefix("leanprover/lean4:v4.")
            .and_then(|tag| tag.split_once('.'))
            .is_some_and(|(minor, patch)| {
                minor.parse::<u32>().is_ok_and(|minor| minor >= minimum)
                    && patch.bytes().all(|byte| byte.is_ascii_digit())
                    && canonical_project_toolchain(version).as_deref() == Some(version)
            })
    }

    fn lake_template(self) -> &'static str {
        match self {
            Self::Lean => "std.toml",
            Self::Mathlib => "math.toml",
        }
    }
}

#[derive(Clone, Deserialize)]
pub struct NewProject {
    pub name: String,
    pub template: ProjectTemplate,
    pub version: String,
}

impl NewProject {
    pub fn validate(&self) -> io::Result<()> {
        let name = &self.name;
        if name.len() > 64
            || !name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err(invalid(
                "Use up to 64 letters, digits, hyphens, and underscores, starting with a letter.",
            ));
        }
        // Lake removes separators and capitalizes their following letters for the library root.
        let module = name.replace(['-', '_'], "").to_ascii_lowercase();
        if matches!(module.as_str(), "main" | "init" | "lean" | "lake")
            || self.template == ProjectTemplate::Mathlib && module == "mathlib"
        {
            return Err(invalid(
                "Choose a project name that does not generate a reserved Lean module.",
            ));
        }
        if !self.template.supports(&self.version) {
            return Err(invalid(
                "Choose an installed stable Lean release supported by the selected starter.",
            ));
        }
        Ok(())
    }
}

pub(super) fn refuse_staging_path(path: &Path) -> io::Result<()> {
    if path.components().any(|part| {
        part.as_os_str().to_str().is_some_and(|part| {
            let lower = part.to_ascii_lowercase();
            lower.starts_with(STAGE_PREFIX) || lower.starts_with(DOWNLOAD_STAGE_PREFIX)
        })
    }) {
        return Err(invalid(
            "Open the completed project, not its private staging directory.",
        ));
    }
    Ok(())
}

fn verified_descriptor_path(file: &File) -> io::Result<PathBuf> {
    let path = descriptor_path(file)?;
    Workspace::verify_anchor(&path, identity(&file.metadata()?))?;
    Ok(path)
}

pub(crate) fn open_picked_directory(
    path: &Path,
    before_leaf: impl FnOnce() -> io::Result<()>,
) -> io::Result<(PathBuf, File)> {
    if path == Path::new("/") {
        return Ok((path.to_path_buf(), Workspace::open_root(path)?));
    }
    let leaf = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|_| path.is_absolute())
        .ok_or_else(|| invalid("Choose an absolute UTF-8 parent folder."))?;
    let containing = path.parent().unwrap().canonicalize()?;
    let directory = Workspace::open_root(&containing)?;
    before_leaf()?;
    let picked = open_at(&directory, leaf, libc::O_DIRECTORY)?;
    Workspace::verify_anchor(&containing.join(leaf), identity(&picked.metadata()?))?;
    Ok((verified_descriptor_path(&picked)?, picked))
}

pub(super) struct StagingNamespace {
    pub(super) path: PathBuf,
    pub(super) directory: File,
}

impl StagingNamespace {
    pub(super) fn verify(&self) -> io::Result<()> {
        Workspace::verify_anchor(&self.path, identity(&self.directory.metadata()?))?;
        verify_controlled_directory(&self.directory)
    }
}

pub struct ProjectDestination {
    pub(super) parent: File,
    pub(super) directory: PathBuf,
    pub(super) folder_name: String,
    stage_prefix: &'static str,
    request: Option<NewProject>,
}

impl ProjectDestination {
    pub fn open(path: &Path, request: NewProject) -> io::Result<Self> {
        request.validate()?;
        let folder_name = request.name.clone();
        Self::open_inner(path, folder_name, STAGE_PREFIX, Some(request))
    }

    pub fn open_for_download(path: &Path, name: String) -> io::Result<Self> {
        validate_download_folder_name(&name)?;
        Self::open_inner(path, name, DOWNLOAD_STAGE_PREFIX, None)
    }

    fn open_inner(
        path: &Path,
        folder_name: String,
        stage_prefix: &'static str,
        request: Option<NewProject>,
    ) -> io::Result<Self> {
        let (directory, parent) = open_picked_directory(path, || Ok(()))?;
        if [path, &directory].iter().any(|path| {
            path.components()
                .any(|part| part.as_os_str().to_str().is_some_and(excluded))
        }) {
            return Err(invalid(
                "Choose a location outside private workspace directories.",
            ));
        }
        let destination = Self {
            parent,
            directory,
            folder_name,
            stage_prefix,
            request,
        };
        destination.verify_available()?;
        Ok(destination)
    }

    pub fn path(&self) -> PathBuf {
        self.directory.join(&self.folder_name)
    }

    pub(super) fn verify_available(&self) -> io::Result<()> {
        Workspace::verify_anchor(&self.directory, identity(&self.parent.metadata()?))?;
        if marker_exists(&self.parent, &self.folder_name)? {
            return Err(self.already_exists());
        }
        Ok(())
    }

    pub(super) fn already_exists(&self) -> io::Error {
        io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!(
                "A file or folder already exists at {}.",
                self.path().display()
            ),
        )
    }

    pub fn stage(self) -> io::Result<ProjectStage> {
        self.stage_with_fallback(&env::temp_dir())
    }

    fn stage_with_fallback(self, fallback: &Path) -> io::Result<ProjectStage> {
        self.verify_available()?;
        let namespace = self.staging_namespace(fallback)?;
        namespace.verify()?;
        let temporary = tempfile::Builder::new()
            .prefix(self.stage_prefix)
            .disable_cleanup(true)
            .make_in(&namespace.path, |path| {
                let name = path.file_name().unwrap().to_str().unwrap();
                mkdir(&namespace.directory, name, 0o700)?;
                open_at(&namespace.directory, name, libc::O_DIRECTORY)
            })?;
        let (container, path) = temporary.into_parts();
        let container_path = path.to_path_buf();
        let create_child = || {
            Workspace::verify_anchor(&container_path, identity(&container.metadata()?))?;
            verify_private_container(&container)?;
            mkdir(&container, STAGED_PROJECT, 0o755)?;
            open_at(&container, STAGED_PROJECT, libc::O_DIRECTORY)
        };
        let project = create_child().map_err(|error| {
            invalid(&format!(
                "Cannot prepare {}: {error}",
                container_path.display()
            ))
        })?;
        Ok(ProjectStage {
            path: container_path.join(STAGED_PROJECT),
            namespace,
            container,
            project,
            destination: self,
        })
    }

    fn staging_namespace(&self, fallback: &Path) -> io::Result<StagingNamespace> {
        if verify_controlled_directory(&self.parent).is_ok() {
            return Ok(StagingNamespace {
                path: self.directory.clone(),
                directory: self.parent.try_clone()?,
            });
        }
        let fallback = || {
            let (path, directory) = open_picked_directory(fallback, || Ok(()))?;
            if directory.metadata()?.dev() != self.parent.metadata()?.dev() {
                return Err(invalid("The temporary directory is on a different volume."));
            }
            verify_controlled_directory(&directory)?;
            Ok(StagingNamespace { path, directory })
        };
        fallback().map_err(|error| {
            invalid(&format!(
                "No protected project staging location is available: {error}"
            ))
        })
    }
}

pub struct ProjectStage {
    pub(super) destination: ProjectDestination,
    pub(super) namespace: StagingNamespace,
    pub(super) path: PathBuf,
    pub(super) container: File,
    pub(super) project: File,
}

impl ProjectStage {
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn recovery_path(&self) -> io::Result<PathBuf> {
        verified_descriptor_path(&self.project)
    }

    pub async fn scaffold(&self, sysroot: &Path, git: &Path) -> io::Result<()> {
        let path = env::join_paths([
            git.parent().unwrap(),
            Path::new("/usr/bin"),
            Path::new("/bin"),
        ])
        .map_err(io::Error::other)?;
        let base = |program: &Path| {
            let mut command = Command::new(program);
            command
                .env_clear()
                .env("PATH", &path)
                .env("LC_ALL", "C")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_ATTR_NOSYSTEM", "1")
                .env("GIT_TERMINAL_PROMPT", "0");
            command
        };
        let git_command = |args: &[&str]| {
            let mut command = base(git);
            command
                .args([
                    "-c",
                    "core.hooksPath=/dev/null",
                    "-c",
                    "core.attributesFile=/dev/null",
                ])
                .args(args);
            command
        };
        self.run(
            git_command(&["init", "--quiet", "--template=", "--initial-branch=main"]),
            "Git initialization",
        )
        .await?;
        let request = self
            .destination
            .request
            .as_ref()
            .ok_or_else(|| invalid("Missing new project details."))?;
        let mut lake = base(&sysroot.join("bin/lake"));
        lake.env("LEAN_SYSROOT", sysroot)
            .env("ELAN_TOOLCHAIN", &request.version)
            .args([
                "--offline",
                "init",
                &request.name,
                request.template.lake_template(),
            ]);
        self.run(lake, "Lake starter generation").await?;
        self.verify_starter()?;
        self.run(git_command(&["add", "--all"]), "Staging the starter in Git")
            .await?;
        self.run(
            git_command(&[
                "-c",
                "user.name=Iron Lean",
                "-c",
                "user.email=iron-lean@localhost",
                "commit",
                "--quiet",
                "--no-gpg-sign",
                "-m",
                "Initial commit",
            ]),
            "Creating the initial Git commit",
        )
        .await
    }

    async fn run(&self, command: Command, operation: &str) -> io::Result<()> {
        self.verify_stage()?;
        run_step(command, &self.project, STEP_DEADLINE)
            .await
            .map_err(|error| invalid(&format!("{operation} failed: {error}")))
    }

    pub(super) fn verify_stage(&self) -> io::Result<()> {
        self.namespace.verify()?;
        Workspace::verify_anchor(
            self.path.parent().unwrap(),
            identity(&self.container.metadata()?),
        )?;
        verify_private_container(&self.container)?;
        Workspace::verify_anchor(&self.path, identity(&self.project.metadata()?))
    }

    fn verify_starter(&self) -> io::Result<()> {
        let request = self
            .destination
            .request
            .as_ref()
            .ok_or_else(|| invalid("Missing new project details."))?;
        open_at(&self.project, "lakefile.toml", libc::O_NONBLOCK)
            .and_then(|file| regular(&file))?;
        let (pin, _) = read_toolchain_at(&self.path, &self.project)?;
        if pin.text != format!("{}\n", request.version) {
            return Err(invalid(
                "Lake did not generate the selected lean-toolchain pin.",
            ));
        }
        Ok(())
    }

    pub fn publish(&self) -> io::Result<()> {
        self.verify_starter()?;
        self.destination.verify_available()?;
        self.verify_stage()?;
        move_exclusively(
            &self.container,
            STAGED_PROJECT,
            &self.destination.parent,
            &self.destination.folder_name,
        )
        .map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                self.destination.already_exists()
            } else {
                error
            }
        })
    }

    pub fn admit(&self) -> io::Result<Workspace> {
        let root = self.destination.path();
        let workspace = Workspace::open_anchored_project(root, self.project.try_clone()?)?;
        let container = self.path.parent().unwrap();
        if self.namespace.verify().is_ok()
            && Workspace::verify_anchor(container, identity(&self.container.metadata()?)).is_ok()
        {
            let name = CString::new(container.file_name().unwrap().to_str().unwrap())?;
            // Only remove an empty staging container; retain any changed or incomplete paths.
            unsafe {
                libc::unlinkat(
                    self.namespace.directory.as_raw_fd(),
                    name.as_ptr(),
                    libc::AT_REMOVEDIR,
                )
            };
        }
        Ok(workspace)
    }
}

fn verify_private_container(directory: &File) -> io::Result<()> {
    verify_controlled_directory(directory)?;
    if directory.metadata()?.mode() & 0o777 != 0o700 {
        return Err(invalid("The project staging folder is not private."));
    }
    Ok(())
}

fn verify_controlled_directory(directory: &File) -> io::Result<()> {
    extern "C" {
        fn acl_get_fd(fd: libc::c_int) -> *mut c_void;
        fn acl_free(acl: *mut c_void) -> libc::c_int;
    }
    let fd = directory.as_raw_fd();
    let info = directory.metadata()?;
    if info.uid() != unsafe { libc::geteuid() } || info.mode() & 0o022 != 0 {
        return Err(invalid(
            "Staging requires a folder controlled by the current user.",
        ));
    }
    let mut volume = MaybeUninit::<libc::statfs>::uninit();
    if unsafe { libc::fstatfs(fd, volume.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if unsafe { volume.assume_init() }.f_flags & libc::MNT_IGNORE_OWNERSHIP as u32 != 0 {
        return Err(invalid("Choose a volume that enforces file ownership."));
    }
    // Darwin's acl_get_fd returns ENOENT when the object has no extended ACL.
    let acl = unsafe {
        *libc::__error() = 0;
        acl_get_fd(fd)
    };
    if !acl.is_null() {
        unsafe { acl_free(acl) };
        return Err(invalid(
            "Choose a location without an inherited ACL on the staging folder.",
        ));
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() != Some(libc::ENOENT) {
        return Err(invalid(&format!(
            "Cannot verify the staging folder ACL: {error}"
        )));
    }
    Ok(())
}

async fn run_step(mut command: Command, directory: &File, deadline: Duration) -> io::Result<()> {
    let fd = directory.as_raw_fd();
    // The child inherits the held descriptor until exec; the hook only changes its cwd.
    unsafe {
        command.pre_exec(move || {
            if libc::fchdir(fd) == 0 {
                Ok(())
            } else {
                Err(io::Error::last_os_error())
            }
        });
    }
    command
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = tokio::process::Command::from(command)
        .kill_on_drop(true)
        .spawn()?;
    let stderr = child.stderr.take().expect("piped stderr");
    let output = tokio::time::timeout(deadline, async {
        let mut bytes = Vec::new();
        stderr
            .take(MAX_STEP_OUTPUT as u64 + 1)
            .read_to_end(&mut bytes)
            .await?;
        if bytes.len() > MAX_STEP_OUTPUT {
            return Err(invalid("The command returned too much diagnostic output."));
        }
        let status = child.wait().await?;
        if !status.success() {
            let diagnostics = String::from_utf8_lossy(&bytes);
            return Err(invalid(&format!("{status}: {}", diagnostics.trim())));
        }
        Ok(())
    })
    .await
    .unwrap_or_else(|_| {
        Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "The command timed out.",
        ))
    });
    if output.is_err() {
        if let Some(pid) = child.id() {
            unsafe { libc::kill(-(pid as i32), libc::SIGKILL) };
            let _ = child.wait().await;
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{symlink, PermissionsExt},
    };

    #[test]
    fn acquiring_the_picked_leaf_does_not_follow_a_replacement_link() {
        let folder = tempfile::tempdir().unwrap();
        let selected = folder.path().join("Selected");
        let other = folder.path().join("Other");
        fs::create_dir(&selected).unwrap();
        fs::create_dir(&other).unwrap();
        assert!(open_picked_directory(&selected, || {
            fs::rename(&selected, folder.path().join("Retired"))?;
            symlink(&other, &selected)
        })
        .is_err());
        assert_eq!(fs::read_dir(other).unwrap().count(), 0);
    }

    #[test]
    fn shared_or_acl_parents_use_only_a_protected_staging_namespace() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        let storage = root.join("Private");
        fs::create_dir(&storage).unwrap();
        let request = NewProject {
            name: "Example".into(),
            template: ProjectTemplate::Lean,
            version: "leanprover/lean4:v4.36.0".into(),
        };
        let shared = root.join("Shared");
        let inherited = root.join("Inherited");
        fs::create_dir(&shared).unwrap();
        fs::set_permissions(&shared, fs::Permissions::from_mode(0o777)).unwrap();
        fs::create_dir(&inherited).unwrap();
        assert!(Command::new("/bin/chmod")
            .args([
                "+a",
                "everyone allow search,add_file,add_subdirectory,directory_inherit"
            ])
            .arg(&inherited)
            .status()
            .unwrap()
            .success());
        for parent in [&shared, &inherited] {
            assert!(ProjectDestination::open(parent, request.clone())
                .unwrap()
                .stage_with_fallback(parent)
                .is_err());
            assert_eq!(fs::read_dir(parent).unwrap().count(), 0);
            let stage = ProjectDestination::open(parent, request.clone())
                .unwrap()
                .stage_with_fallback(&storage)
                .unwrap();
            assert!(stage.path().starts_with(&storage));
            assert_eq!(fs::read_dir(parent).unwrap().count(), 0);
        }
    }

    #[tokio::test]
    async fn a_timed_out_creation_step_reaps_its_child() {
        let folder = tempfile::tempdir().unwrap();
        let directory = File::open(folder.path()).unwrap();
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "printf %s $$ > pid; exec /bin/sleep 30"]);
        assert_eq!(
            run_step(command, &directory, Duration::from_millis(500))
                .await
                .unwrap_err()
                .kind(),
            io::ErrorKind::TimedOut
        );
        let pid: libc::pid_t = fs::read_to_string(folder.path().join("pid"))
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
    }
}
