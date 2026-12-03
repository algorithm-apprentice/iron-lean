use std::collections::BTreeSet;

const RELEASE_ORIGIN: &str = "leanprover/lean4";
const NIGHTLY_ORIGIN: &str = "leanprover/lean4-nightly";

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
