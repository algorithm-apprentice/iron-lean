use super::{invalid, open_at, regular, revision, Workspace, CONFIGURATION_FILES, MAX_FILE_BYTES};
use crate::{
    download_job::is_bidi_control,
    lake_manifest::{
        parse_manifest, sanitize_display_field, validate_package_name, DependencyToolchainInfo,
        LakeManifestInfo, MAX_DISPLAY_TOOLCHAIN_BYTES,
    },
    project_toolchain::canonical_project_toolchain,
};
use std::{
    fs::File,
    io::{self, Read},
};

const MANIFEST_FILE: &str = CONFIGURATION_FILES[3];
const TOOLCHAIN_FILE: &str = CONFIGURATION_FILES[0];
const MAX_TOOLCHAIN_BYTES: u64 = 4096;

fn open_dir_chain(anchor: &File, relative: &str) -> io::Result<File> {
    let mut current = anchor.try_clone()?;
    for segment in relative.split('/') {
        current = open_at(&current, segment, libc::O_DIRECTORY)?;
    }
    Ok(current)
}

enum DepToolchainRead {
    Text(String),
    NotFound,
    Invalid(String),
}

fn read_regular_toolchain(dir: &File) -> DepToolchainRead {
    let file = match open_at(dir, TOOLCHAIN_FILE, libc::O_NONBLOCK) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return DepToolchainRead::NotFound,
        Err(error) => return DepToolchainRead::Invalid(error.to_string()),
    };
    let before = match regular(&file) {
        Ok(meta) => meta,
        Err(error) => return DepToolchainRead::Invalid(error.to_string()),
    };
    if before.len() > MAX_TOOLCHAIN_BYTES {
        return DepToolchainRead::Invalid(
            "The dependency lean-toolchain file is too large.".into(),
        );
    }
    let mut text = String::new();
    if let Err(error) = file.take(MAX_TOOLCHAIN_BYTES + 1).read_to_string(&mut text) {
        return DepToolchainRead::Invalid(error.to_string());
    }
    let expected = revision(&before);
    let current = match open_at(dir, TOOLCHAIN_FILE, libc::O_NONBLOCK) {
        Ok(file) => file,
        Err(error) => return DepToolchainRead::Invalid(error.to_string()),
    };
    let after = match regular(&current) {
        Ok(meta) => meta,
        Err(error) => return DepToolchainRead::Invalid(error.to_string()),
    };
    if text.len() as u64 > MAX_TOOLCHAIN_BYTES || revision(&after) != expected {
        return DepToolchainRead::Invalid(
            "The dependency lean-toolchain file changed while reading it.".into(),
        );
    }
    if text.contains('\0') {
        return DepToolchainRead::Invalid(
            "The dependency lean-toolchain file contains invalid bytes.".into(),
        );
    }
    let trimmed = text.trim();
    if trimmed.is_empty()
        || trimmed.contains(['\r', '\n'])
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || is_bidi_control(ch))
    {
        return DepToolchainRead::Invalid(
            "The dependency lean-toolchain file is empty or malformed.".into(),
        );
    }
    DepToolchainRead::Text(trimmed.to_owned())
}

impl Workspace {
    pub fn read_lake_manifest(&self) -> io::Result<LakeManifestInfo> {
        self.require_lake_project()?;
        self.verify_root()?;
        let file = match open_at(&self.anchor, MANIFEST_FILE, libc::O_NONBLOCK) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Err(invalid(
                    "Cannot read 'lake-manifest.json': run Build Project first to materialize dependencies.",
                ));
            }
            Err(error) => {
                return Err(invalid(&format!(
                    "Cannot read 'lake-manifest.json': {error}"
                )));
            }
        };
        let raw_meta = file
            .metadata()
            .map_err(|error| invalid(&format!("Cannot read 'lake-manifest.json': {error}")))?;
        if raw_meta.len() > MAX_FILE_BYTES {
            return Err(invalid("The lake-manifest.json file is too large."));
        }
        let before = regular(&file)
            .map_err(|error| invalid(&format!("Cannot read 'lake-manifest.json': {error}")))?;
        let mut text = String::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_string(&mut text)
            .map_err(|error| invalid(&format!("Cannot read 'lake-manifest.json': {error}")))?;
        let expected = revision(&before);
        let current = open_at(&self.anchor, MANIFEST_FILE, libc::O_NONBLOCK)
            .map_err(|error| invalid(&format!("Cannot read 'lake-manifest.json': {error}")))?;
        if text.len() as u64 > MAX_FILE_BYTES || revision(&regular(&current)?) != expected {
            return Err(invalid(
                "The lake-manifest.json file changed while reading it.",
            ));
        }
        self.verify_root()?;
        parse_manifest(&text)
    }

    pub fn inspect_dependency_toolchain(
        &self,
        package: &str,
    ) -> io::Result<DependencyToolchainInfo> {
        self.require_lake_project()?;
        validate_package_name(package)?;
        self.verify_root()?;
        let snapshot = self.launch_pin()?;
        let current = sanitize_display_field(snapshot.text.trim(), MAX_DISPLAY_TOOLCHAIN_BYTES);
        let manifest = self.read_lake_manifest()?;
        let Some(dep) = manifest
            .direct_git_dependencies
            .iter()
            .find(|entry| entry.name == package)
        else {
            self.verify_root()?;
            return Ok(DependencyToolchainInfo::Removed { current, snapshot });
        };

        let dep_read = match open_dir_chain(&self.anchor, &manifest.packages_dir)
            .and_then(|packages_dir| open_at(&packages_dir, package, libc::O_DIRECTORY))
        {
            Ok(pkg_dir) => {
                if let Some(sub_dir) = &dep.sub_dir {
                    match open_dir_chain(&pkg_dir, sub_dir) {
                        Ok(sub_handle) => match read_regular_toolchain(&sub_handle) {
                            DepToolchainRead::NotFound => read_regular_toolchain(&pkg_dir),
                            other => other,
                        },
                        Err(error) => DepToolchainRead::Invalid(error.to_string()),
                    }
                } else {
                    read_regular_toolchain(&pkg_dir)
                }
            }
            Err(error) => DepToolchainRead::Invalid(error.to_string()),
        };
        self.verify_root()?;

        let dep_raw = match dep_read {
            DepToolchainRead::Text(text) => text,
            DepToolchainRead::NotFound => {
                return Ok(DependencyToolchainInfo::Unreadable {
                    current,
                    reason: "lean-toolchain was not found in the dependency.".into(),
                    snapshot,
                });
            }
            DepToolchainRead::Invalid(reason) => {
                return Ok(DependencyToolchainInfo::Unreadable {
                    current,
                    reason,
                    snapshot,
                });
            }
        };

        let current_trimmed = snapshot.text.trim();
        let current_canon = canonical_project_toolchain(current_trimmed);
        let dep_canon = canonical_project_toolchain(&dep_raw);

        if dep_raw == current_trimmed || (current_canon.is_some() && current_canon == dep_canon) {
            return Ok(DependencyToolchainInfo::Matches { current, snapshot });
        }

        if let Some(dependency) = dep_canon {
            return Ok(DependencyToolchainInfo::Differs {
                current,
                dependency,
                snapshot,
            });
        }

        Ok(DependencyToolchainInfo::Unsupported {
            current,
            dependency: sanitize_display_field(&dep_raw, MAX_DISPLAY_TOOLCHAIN_BYTES),
            snapshot,
        })
    }
}
