use crate::{
    download_job::{is_bidi_control, strip_terminal_sequences},
    workspace::ProjectToolchainSnapshot,
};
use serde::Serialize;
use serde_json::{Map, Value};
use std::{collections::HashSet, io};

const MAX_PACKAGE_NAME_BYTES: usize = 128;
const MAX_RELATIVE_DIR_BYTES: usize = 512;
const MAX_MANIFEST_PACKAGES: usize = 4096;
const MAX_DISPLAY_URL_BYTES: usize = 256;
const MAX_DISPLAY_REV_BYTES: usize = 64;
const MAX_DISPLAY_INPUT_REV_BYTES: usize = 128;
pub const MAX_DISPLAY_TOOLCHAIN_BYTES: usize = 128;
const DEFAULT_PACKAGES_DIR: &str = ".lake/packages";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectGitDependency {
    pub name: String,
    pub url: String,
    pub rev: String,
    pub input_rev: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sub_dir: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LakeManifestInfo {
    pub packages_dir: String,
    pub direct_git_dependencies: Vec<DirectGitDependency>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DependencyToolchainInfo {
    Matches {
        current: String,
        snapshot: ProjectToolchainSnapshot,
    },
    Differs {
        current: String,
        dependency: String,
        snapshot: ProjectToolchainSnapshot,
    },
    Unsupported {
        current: String,
        dependency: String,
        snapshot: ProjectToolchainSnapshot,
    },
    Unreadable {
        current: String,
        reason: String,
        snapshot: ProjectToolchainSnapshot,
    },
    Removed {
        current: String,
        snapshot: ProjectToolchainSnapshot,
    },
}

fn invalid(message: &str) -> io::Error {
    io::Error::other(message)
}

fn truncate_utf8(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    input[..end].to_owned()
}

pub fn sanitize_display_field(raw: &str, max_bytes: usize) -> String {
    let stripped = strip_terminal_sequences(raw);
    let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_utf8(&collapsed, max_bytes)
}

fn redact_scheme_url_userinfo(raw: &str) -> String {
    let Some(pos) = raw.find("://") else {
        return raw.to_owned();
    };
    let prefix_end = pos + 3;
    let after = &raw[prefix_end..];
    let authority_end = after.find('/').unwrap_or(after.len());
    let authority = &after[..authority_end];
    if let Some(at) = authority.rfind('@') {
        format!("{}[redacted]@{}", &raw[..prefix_end], &after[at + 1..])
    } else {
        raw.to_owned()
    }
}

fn redact_scp_userinfo(raw: &str) -> String {
    if raw.contains("://") {
        return raw.to_owned();
    }
    let slash_pos = raw.find('/').unwrap_or(raw.len());
    let prefix = &raw[..slash_pos];
    // Find the last `@` before any `/` whose trailing host:path slice still contains `:`.
    for (idx, _) in prefix.rmatch_indices('@') {
        if raw[idx + 1..slash_pos].contains(':') {
            return format!("[redacted]@{}", &raw[idx + 1..]);
        }
    }
    raw.to_owned()
}

pub fn sanitize_manifest_url(raw: &str) -> String {
    let stripped = strip_terminal_sequences(raw);
    let trimmed = stripped.trim();
    let without_query = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    let scheme_redacted = redact_scheme_url_userinfo(without_query);
    let redacted = redact_scp_userinfo(&scheme_redacted);
    let collapsed = redacted.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_utf8(&collapsed, MAX_DISPLAY_URL_BYTES)
}

pub fn validate_package_name(name: &str) -> io::Result<()> {
    if name.is_empty() || name.len() > MAX_PACKAGE_NAME_BYTES {
        return Err(invalid("Invalid dependency package name."));
    }
    if name.starts_with('-')
        || name == "."
        || name == ".."
        || name.eq_ignore_ascii_case(".git")
        || name.to_ascii_lowercase().starts_with(".iron-lean-")
    {
        return Err(invalid("Invalid dependency package name."));
    }
    if name.chars().any(|ch| {
        ch == '/'
            || ch == '\\'
            || ch == '\0'
            || ch.is_whitespace()
            || ch.is_control()
            || is_bidi_control(ch)
    }) {
        return Err(invalid("Invalid dependency package name."));
    }
    Ok(())
}

pub fn validate_relative_dir(raw: &str, field: &str) -> io::Result<String> {
    if raw.is_empty()
        || raw.len() > MAX_RELATIVE_DIR_BYTES
        || raw.starts_with('/')
        || raw.ends_with('/')
        || raw.contains('\\')
        || raw
            .chars()
            .any(|ch| ch == '\0' || ch.is_control() || is_bidi_control(ch))
    {
        return Err(invalid(&format!("Invalid {field} in lake-manifest.json.")));
    }
    for segment in raw.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.eq_ignore_ascii_case(".git")
            || segment.to_ascii_lowercase().starts_with(".iron-lean-")
        {
            return Err(invalid(&format!("Invalid {field} in lake-manifest.json.")));
        }
    }
    Ok(raw.to_owned())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ManifestFormat {
    LegacyWrappedV5To6,
    FlatV7Plus,
}

fn is_valid_semver_uint(part: &str) -> bool {
    if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    part.len() == 1 || !part.starts_with('0')
}

fn parse_manifest_version(value: &Value) -> io::Result<ManifestFormat> {
    if let Some(num) = value.as_u64() {
        return match num {
            5..=6 => Ok(ManifestFormat::LegacyWrappedV5To6),
            7 => Ok(ManifestFormat::FlatV7Plus),
            _ => Err(invalid("Unsupported lake-manifest.json version.")),
        };
    }
    let Some(raw) = value.as_str() else {
        return Err(invalid(
            "Cannot parse 'lake-manifest.json': invalid version.",
        ));
    };
    if raw.contains('+') {
        return Err(invalid("Unsupported lake-manifest.json version."));
    }
    let (core, pre) = match raw.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (raw, None),
    };
    if let Some(suffix) = pre {
        if suffix.is_empty()
            || !suffix.split('.').all(|ident| {
                !ident.is_empty()
                    && ident
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
        {
            return Err(invalid("Unsupported lake-manifest.json version."));
        }
    }
    let mut parts = core.split('.');
    let (Some(major), Some(minor), Some(patch), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(invalid("Unsupported lake-manifest.json version."));
    };
    if !is_valid_semver_uint(major) || !is_valid_semver_uint(minor) || !is_valid_semver_uint(patch)
    {
        return Err(invalid("Unsupported lake-manifest.json version."));
    }
    if major != "1" {
        return Err(invalid("Unsupported lake-manifest.json version."));
    }
    Ok(ManifestFormat::FlatV7Plus)
}

fn parse_optional_string<'a>(
    obj: &'a Map<String, Value>,
    key: &str,
) -> io::Result<Option<&'a str>> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(_) => Err(invalid("Cannot parse 'lake-manifest.json'.")),
    }
}

fn parse_git_fields(
    obj: &Map<String, Value>,
    input_rev_key: &str,
    sub_dir_key: &str,
) -> io::Result<Option<DirectGitDependency>> {
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json'."))?;
    let url = obj
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json'."))?;
    let rev = obj
        .get("rev")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json'."))?;
    let inherited = obj
        .get("inherited")
        .and_then(Value::as_bool)
        .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json'."))?;
    let input_rev_opt = parse_optional_string(obj, input_rev_key)?;
    let sub_dir_opt = parse_optional_string(obj, sub_dir_key)?;

    if inherited {
        return Ok(None);
    }
    validate_package_name(name)?;
    let sub_dir = match sub_dir_opt {
        Some(raw) if !raw.is_empty() => Some(validate_relative_dir(raw, "subDir")?),
        _ => None,
    };
    let input_rev = input_rev_opt
        .map(|raw| sanitize_display_field(raw, MAX_DISPLAY_INPUT_REV_BYTES))
        .filter(|clean| !clean.is_empty())
        .unwrap_or_else(|| "master".to_owned());
    Ok(Some(DirectGitDependency {
        name: name.to_owned(),
        url: sanitize_manifest_url(url),
        rev: sanitize_display_field(rev, MAX_DISPLAY_REV_BYTES),
        input_rev,
        sub_dir,
    }))
}

pub fn parse_manifest(raw: &str) -> io::Result<LakeManifestInfo> {
    let parsed: Value =
        serde_json::from_str(raw).map_err(|_| invalid("Cannot parse 'lake-manifest.json'."))?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json'."))?;
    let version = obj
        .get("version")
        .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json': missing version."))?;
    let format = parse_manifest_version(version)?;

    let packages_dir = match obj.get("packagesDir") {
        None | Some(Value::Null) => DEFAULT_PACKAGES_DIR.to_owned(),
        Some(Value::String(dir)) => validate_relative_dir(dir, "packagesDir")?,
        Some(_) => return Err(invalid("Invalid packagesDir in lake-manifest.json.")),
    };

    let packages = obj
        .get("packages")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json': missing packages."))?;
    if packages.len() > MAX_MANIFEST_PACKAGES {
        return Err(invalid("Too many packages in lake-manifest.json."));
    }

    let mut seen_lower = HashSet::new();
    let mut direct_git_dependencies = Vec::new();
    for entry in packages {
        let entry_obj = entry
            .as_object()
            .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json'."))?;
        let parsed_dep = match format {
            ManifestFormat::LegacyWrappedV5To6 => {
                if let Some(git) = entry_obj.get("git") {
                    let git_obj = git
                        .as_object()
                        .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json'."))?;
                    parse_git_fields(git_obj, "inputRev?", "subDir?")?
                } else if let Some(path) = entry_obj.get("path") {
                    if !path.is_object() {
                        return Err(invalid("Cannot parse 'lake-manifest.json'."));
                    }
                    None
                } else {
                    return Err(invalid("Cannot parse 'lake-manifest.json'."));
                }
            }
            ManifestFormat::FlatV7Plus => {
                let kind = entry_obj
                    .get("type")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid("Cannot parse 'lake-manifest.json'."))?;
                match kind {
                    "git" => parse_git_fields(entry_obj, "inputRev", "subDir")?,
                    "path" => None,
                    _ => return Err(invalid("Cannot parse 'lake-manifest.json'.")),
                }
            }
        };
        if let Some(dep) = parsed_dep {
            let key = dep.name.to_ascii_lowercase();
            if !seen_lower.insert(key) {
                return Err(invalid(
                    "Duplicate direct Git dependency name in lake-manifest.json.",
                ));
            }
            direct_git_dependencies.push(dep);
        }
    }

    Ok(LakeManifestInfo {
        packages_dir,
        direct_git_dependencies,
    })
}
