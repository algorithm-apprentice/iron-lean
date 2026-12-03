use serde::{
    de::{value::MapAccessDeserializer, MapAccess, Visitor},
    Deserialize, Deserializer, Serialize,
};
use std::{collections::BTreeSet, fmt, marker::PhantomData};

const RELEASE_ORIGIN: &str = "leanprover/lean4";
const NIGHTLY_ORIGIN: &str = "leanprover/lean4-nightly";
pub const MAX_RELEASE_CATALOG_BYTES: usize = 8 * 1024 * 1024;

fn release_number(digits: &str) -> Option<u32> {
    if !digits.bytes().all(|byte| byte.is_ascii_digit())
        || (digits.len() > 1 && digits.starts_with('0'))
    {
        return None;
    }
    digits.parse().ok()
}

fn is_release(tag: &str) -> bool {
    let Some(version) = tag.strip_prefix("v4.") else {
        return false;
    };
    let (version, suffix) = version.split_once('-').unwrap_or((version, ""));
    let Some((minor, patch)) = version.split_once('.') else {
        return false;
    };
    let valid_suffix = if suffix.is_empty() {
        !tag.ends_with('-')
    } else {
        suffix
            .strip_prefix("rc")
            .or_else(|| suffix.strip_prefix('m'))
            .and_then(release_number)
            .is_some_and(|number| number > 0)
    };
    release_number(minor).is_some() && release_number(patch).is_some() && valid_suffix
}

fn is_nightly(tag: &str) -> bool {
    let Some(date) = tag.strip_prefix("nightly-") else {
        return false;
    };
    let date = if let Some((date, revision)) = date.split_once("-rev") {
        if !release_number(revision).is_some_and(|number| number > 0) {
            return false;
        }
        date
    } else {
        date
    };
    let mut parts = date.split('-');
    let (Some(year), Some(month), Some(day), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    if year.len() != 4
        || month.len() != 2
        || day.len() != 2
        || ![year, month, day]
            .iter()
            .all(|part| part.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return false;
    }
    let year = year.parse::<u32>().unwrap_or_default();
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        "01" | "03" | "05" | "07" | "08" | "10" | "12" => 31,
        "04" | "06" | "09" | "11" => 30,
        "02" if leap => 29,
        "02" => 28,
        _ => return false,
    };
    year > 0
        && day
            .parse::<u32>()
            .is_ok_and(|day| (1..=days).contains(&day))
}

pub fn canonical_project_toolchain(candidate: &str) -> Option<String> {
    if candidate.len() > 80 {
        return None;
    }
    let (origin, tag) = match candidate.split_once(':') {
        Some(("", _)) => return None,
        Some(selection) => selection,
        None => ("", candidate),
    };
    if is_release(tag) && matches!(origin, "" | RELEASE_ORIGIN) {
        Some(format!("{RELEASE_ORIGIN}:{tag}"))
    } else if is_nightly(tag) && matches!(origin, "" | RELEASE_ORIGIN | NIGHTLY_ORIGIN) {
        Some(format!("{NIGHTLY_ORIGIN}:{tag}"))
    } else {
        None
    }
}

pub fn installed_project_toolchains(output: &str) -> Vec<String> {
    output
        .lines()
        .map(str::trim)
        .map(|line| line.strip_suffix(" (default)").unwrap_or(line))
        .filter(|line| line.starts_with("leanprover/"))
        .filter_map(canonical_project_toolchain)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum ReleaseKind {
    Stable,
    Prerelease,
    Nightly,
}

#[derive(Debug, Serialize)]
pub struct PublishedToolchain {
    version: String,
    kind: ReleaseKind,
}

#[derive(Deserialize)]
struct ReleaseCatalog {
    version: String,
    stable: Vec<CatalogObject<ReleaseTag>>,
    beta: Vec<CatalogObject<ReleaseTag>>,
    nightly: Vec<CatalogObject<ReleaseTag>>,
}

#[derive(Deserialize)]
struct ReleaseTag {
    name: String,
}

// Derived Serde structs also accept positional arrays. The catalog requires objects.
struct CatalogObject<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for CatalogObject<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = CatalogObject<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a catalog object")
            }

            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(CatalogObject)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

pub fn published_project_toolchains(
    output: &[u8],
) -> Result<Vec<PublishedToolchain>, &'static str> {
    let body = output
        .strip_suffix(b"\n200")
        .ok_or("The official Lean release service did not return HTTP 200.")?;
    if body.len() > MAX_RELEASE_CATALOG_BYTES {
        return Err("The official Lean release catalog is too large.");
    }
    let text =
        std::str::from_utf8(body).map_err(|_| "The official Lean release catalog is not UTF-8.")?;
    let CatalogObject(catalog) = serde_json::from_str::<CatalogObject<ReleaseCatalog>>(text)
        .map_err(|_| "The official Lean release catalog is invalid.")?;
    if catalog.version != "1" {
        return Err("The official Lean release catalog uses an unsupported format.");
    }
    if catalog.stable.len() + catalog.beta.len() + catalog.nightly.len() > 8192 {
        return Err("The official Lean release catalog contains too many records.");
    }
    let groups = [
        (ReleaseKind::Stable, catalog.stable),
        (ReleaseKind::Prerelease, catalog.beta),
        (ReleaseKind::Nightly, catalog.nightly),
    ];
    let mut releases = Vec::new();
    let mut seen = BTreeSet::new();
    for (kind, tags) in groups {
        for CatalogObject(ReleaseTag { name }) in tags {
            let belongs = match kind {
                ReleaseKind::Stable => name.starts_with("v4.") && !name.contains('-'),
                ReleaseKind::Prerelease => name.starts_with("v4.") && name.contains('-'),
                ReleaseKind::Nightly => name.starts_with("nightly-"),
            };
            if !belongs {
                continue;
            }
            let Some(version) = canonical_project_toolchain(&name) else {
                continue;
            };
            if seen.insert(name) {
                releases.push(PublishedToolchain { version, kind });
            }
        }
    }
    if releases.is_empty() {
        return Err("The official Lean release catalog contains no usable pins.");
    }
    Ok(releases)
}
