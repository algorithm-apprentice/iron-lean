use iron_lean::project_toolchain::{
    canonical_project_toolchain, installed_project_toolchains, published_project_toolchains,
    MAX_RELEASE_CATALOG_BYTES,
};
use iron_lean::{
    effective_toolchain, elan_selection_matches, extended_path, find_elan_in, lake_command,
    lake_reported_fallback, lean_file_command, parse_lean_short_version, validate_server_options,
    Toolchain,
};
use serde_json::json;
use std::{
    env,
    ffi::OsStr,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[test]
fn nested_preflight_requires_its_own_pin_or_an_explicit_elan_override() {
    let pin = Path::new("/Projects/Outer/Child/lean-toolchain");
    for (reason, allowed) in [
        (json!({"ToolchainFile": pin}), true),
        (
            json!({"ToolchainFile": "/Projects/Outer/lean-toolchain"}),
            false,
        ),
        (json!("Environment"), true),
        (json!({"OverrideDB": "/Projects/Outer"}), true),
        (serde_json::Value::Null, false),
    ] {
        assert_eq!(
            elan_selection_matches(
                &json!({ "toolchains": { "active_override": { "reason": reason } } }),
                Some(pin)
            ),
            allowed
        );
    }
}

#[test]
fn an_unpinned_file_accepts_only_the_default_or_an_explicit_override() {
    for (active_override, allowed) in [
        (json!(null), true),
        (json!({"reason": "Environment"}), true),
        (json!({"reason": {"OverrideDB": "/Files"}}), true),
        (
            json!({"reason": {"ToolchainFile": "/Files/lean-toolchain"}}),
            false,
        ),
        (json!({"reason": "Unknown"}), false),
    ] {
        assert_eq!(
            elan_selection_matches(
                &json!({"toolchains": {"active_override": active_override}}),
                None
            ),
            allowed
        );
    }
}

#[test]
fn a_standalone_launch_uses_lean_and_drains_one_setup_header() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let bin = root.join("bin");
    fs::create_dir(&bin).unwrap();
    fs::write(bin.join("lean"), "").unwrap();
    let (launch, lifetime) = lean_file_command(root, root, &["-q".into()], &[]).unwrap();
    assert_eq!(launch.get_program(), bin.join("lean"));
    assert_eq!(launch.get_args().collect::<Vec<_>>(), ["--server", "-q"]);
    assert_eq!(launch.get_current_dir(), Some(root));
    let helper = PathBuf::from(
        launch
            .get_envs()
            .find(|(key, _)| *key == "LAKE")
            .unwrap()
            .1
            .unwrap(),
    );
    assert_eq!(
        Command::new(&helper)
            .arg("available-imports")
            .stdin(Stdio::null())
            .status()
            .unwrap()
            .code(),
        Some(2)
    );
    let mut setup = Command::new(&helper)
        .arg("setup-file")
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = setup.stdin.take().unwrap();
    let header = format!("{{\"imports\":[\"{}\"]}}\n", "a".repeat(1024 * 1024));
    let written = input.write_all(header.as_bytes());
    let deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        if let Some(status) = setup.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            setup.kill().unwrap();
            break setup.wait().unwrap();
        }
        thread::sleep(Duration::from_millis(10));
    };
    drop(input);
    written.unwrap();
    assert_eq!(status.code(), Some(2));
    drop(lifetime);
    assert!(!helper.exists());
}

#[test]
fn project_picker_accepts_only_exact_official_pins() {
    for (input, expected) in [
        ("v4.36.0", "leanprover/lean4:v4.36.0"),
        (
            "leanprover/lean4:v4.37.0-rc2",
            "leanprover/lean4:v4.37.0-rc2",
        ),
        ("v4.0.0-m5", "leanprover/lean4:v4.0.0-m5"),
        (
            "nightly-2024-02-29",
            "leanprover/lean4-nightly:nightly-2024-02-29",
        ),
        (
            "leanprover/lean4:nightly-2026-03-29-rev1",
            "leanprover/lean4-nightly:nightly-2026-03-29-rev1",
        ),
    ] {
        assert_eq!(
            canonical_project_toolchain(input).as_deref(),
            Some(expected)
        );
    }
    for invalid in [
        "stable",
        "nightly",
        "leanprover/lean4:stable",
        "v4.36",
        "v4.36.0-rc",
        "v4.36.0-rc0",
        "leanprover/lean4:v4.36.0 (default)",
        "v5.0.0",
        "nightly-2026-02-29",
        "nightly-2026-01-00",
        "--install",
        "../v4.36.0",
        "/tmp/lean",
        "https://example.com/v4.36.0",
        ":v4.36.0",
        "other/lean4:v4.36.0",
        "v4.36.0\nnightly-2026-12-02",
    ] {
        assert_eq!(canonical_project_toolchain(invalid), None, "{invalid}");
    }
    assert_eq!(installed_project_toolchains("v4.37.0\nleanprover/lean4:v4.36.0 (default)\nleanprover/lean4:nightly-2026-03-29-rev1\nleanprover/lean4-nightly:nightly-2026-03-29-rev1\nleanprover/lean4:v4.38.0 (unknown)\nlocal-debug\n"),
        ["leanprover/lean4-nightly:nightly-2026-03-29-rev1", "leanprover/lean4:v4.36.0"]);
}

fn release_response(catalog: &serde_json::Value, status: u16) -> Vec<u8> {
    format!("{catalog}\n{status}").into_bytes()
}

#[test]
fn published_toolchains_validate_families_and_retain_feed_order() {
    let response = release_response(
        &json!({
            "version": "1",
            "stable": [
                { "name": "v4.39.0", "assets": [{ "browser_download_url": "https://example.com/a" }] },
                { "name": "v4.36.0" }, { "name": "v4.39.0" },
                { "name": "v4.37.0-rc2" }, { "name": "leanprover/lean4:v4.38.0" },
                { "name": "stable" }
            ],
            "beta": [{ "name": "v4.37.0-rc2" }, { "name": "v4.0.0-m5" }, { "name": "v4.35.0" }],
            "nightly": [
                { "name": "nightly-2026-03-29-rev1" }, { "name": "nightly-2026-03-30" },
                { "name": "nightly-2026-02-29" }, { "name": "v4.0.0-m5" }
            ]
        }),
        200,
    );
    let catalog = published_project_toolchains(&response).unwrap();
    assert_eq!(
        serde_json::to_value(catalog).unwrap(),
        json!([
            { "version": "leanprover/lean4:v4.39.0", "kind": "stable" },
            { "version": "leanprover/lean4:v4.36.0", "kind": "stable" },
            { "version": "leanprover/lean4:v4.37.0-rc2", "kind": "prerelease" },
            { "version": "leanprover/lean4:v4.0.0-m5", "kind": "prerelease" },
            { "version": "leanprover/lean4-nightly:nightly-2026-03-29-rev1", "kind": "nightly" },
            { "version": "leanprover/lean4-nightly:nightly-2026-03-30", "kind": "nightly" }
        ])
    );
}

#[test]
fn published_toolchains_reject_unavailable_and_oversized_catalogs() {
    let valid =
        json!({ "version": "1", "stable": [{ "name": "v4.36.0" }], "beta": [], "nightly": [] });
    assert!(published_project_toolchains(&release_response(&valid, 302)).is_err());
    assert!(published_project_toolchains(b"not JSON\n200").is_err());
    for (field, invalid) in [
        ("version", json!(1)),
        ("version", json!("2")),
        ("nightly", json!(null)),
        ("stable", json!([{"name": 7}])),
        ("stable", json!([{"name": "stable"}])),
        ("stable", json!(vec![json!({"name": "v4.36.0"}); 8193])),
    ] {
        let mut catalog = valid.clone();
        catalog[field] = invalid;
        assert!(
            published_project_toolchains(&release_response(&catalog, 200)).is_err(),
            "{field}"
        );
    }
    let mut oversized = vec![b' '; MAX_RELEASE_CATALOG_BYTES + 1];
    oversized.extend_from_slice(b"\n200");
    assert!(published_project_toolchains(&oversized)
        .unwrap_err()
        .contains("too large"));
}

#[test]
fn published_toolchains_require_utf8_and_named_objects() {
    let positional_catalog = b"[\"1\",[{\"name\":\"v4.36.0\"}],[],[]]\n200";
    let positional_tag =
        b"{\"version\":\"1\",\"stable\":[[\"v4.36.0\"]],\"beta\":[],\"nightly\":[]}\n200";
    let invalid_asset = b"{\"version\":\"1\",\"stable\":[{\"name\":\"v4.36.0\",\"assets\":[\"\xff\"]}],\"beta\":[],\"nightly\":[]}\n200";
    for (response, reason) in [
        (positional_catalog.as_slice(), "positional catalog"),
        (positional_tag.as_slice(), "positional tag"),
        (
            invalid_asset.as_slice(),
            "invalid UTF-8 in ignored metadata",
        ),
    ] {
        assert!(published_project_toolchains(response).is_err(), "{reason}");
    }
}

#[test]
fn launch_pins_the_toolchain_and_fails_if_lake_disappears() {
    let sandbox = tempfile::tempdir().unwrap();
    let sysroot = sandbox.path();
    let bin = sysroot.join("bin");
    fs::create_dir(&bin).unwrap();
    fs::write(bin.join("lake"), "").unwrap();
    assert!(lake_command(sysroot, sysroot, &[], &[]).is_err());
    fs::write(bin.join("lean"), "").unwrap();
    let args = vec![
        "-DwarningAsError=true".to_string(),
        "-M".to_string(),
        "4096".to_string(),
    ];
    let exts = vec!["tools/bin".to_string()];
    let mut launch = lake_command(sysroot, sysroot, &args, &exts).unwrap();
    assert_eq!(launch.get_program(), bin.join("lake"));
    let argv: Vec<_> = launch.get_args().collect();
    assert_eq!(
        argv,
        vec![
            OsStr::new("serve"),
            OsStr::new("--"),
            sysroot.as_os_str(),
            OsStr::new("-DwarningAsError=true"),
            OsStr::new("-M"),
            OsStr::new("4096"),
        ]
    );
    assert!(launch
        .get_envs()
        .any(|(key, value)| { key == "LEAN_SYSROOT" && value == Some(sysroot.as_os_str()) }));
    assert!(launch.get_envs().any(|(key, value)| {
        key == "PATH"
            && value
                .map(|path| env::split_paths(path).next() == Some(sysroot.join("tools/bin")))
                .unwrap_or(false)
    }));
    fs::remove_file(bin.join("lake")).unwrap();
    assert_eq!(launch.spawn().unwrap_err().kind(), ErrorKind::NotFound);
}

#[test]
fn validates_server_args_and_env_path_extensions() {
    assert!(validate_server_options(
        &[
            "-DwarningAsError=true".into(),
            "-Dpp.heavy=true".into(),
            "--profile".into(),
            "--stats".into(),
            "-q".into()
        ],
        &[".".into(), "tools/bin".into(), "/opt/homebrew/bin".into()]
    )
    .is_ok());
    for bad_arg in [
        "",
        "   ",
        " -q",
        "-q ",
        "-q\0",
        "-q\n-q",
        "--",
        "--server",
        "--server=1",
        "--worker",
        "--w",
        "--stdin",
        "--run",
        "--ru",
        "--run=foo.lean",
        "-h",
        "-qh",
        "--help",
        "--help=1",
        "-v",
        "-qv",
        "--version",
        "-V",
        "-qqV",
        "--short-version",
        "-g",
        "-qg",
        "--githash",
        "--features",
        "--print-prefix",
        "--print-libdir",
        "--deps",
        "--src-deps",
        "--json",
        "--setup",
        "--setup=foo.json",
        "--set=foo.json",
        "--incr-save=a",
        "--incr-load=a",
        "--incr-header-save=a",
        "--plugin",
        "--plugin=evil.dylib",
        "--pl=/tmp/evil.dylib",
        "--plug=/tmp/evil.dylib",
        "--load-dynlib",
        "--load-dynlib=/tmp/evil.dylib",
        "--l=/tmp/evil.dylib",
        "--load=/tmp/evil.dylib",
    ] {
        assert!(
            validate_server_options(&[bad_arg.into()], &[]).is_err(),
            "expected rejection for arg: {bad_arg:?}"
        );
    }
    let long_utf8 = "中".repeat(171);
    assert!(validate_server_options(std::slice::from_ref(&long_utf8), &[]).is_err());
    assert!(validate_server_options(&[], std::slice::from_ref(&long_utf8)).is_err());
    assert!(validate_server_options(&vec!["-q".into(); 33], &[]).is_err());
    assert!(validate_server_options(&[], &vec!["bin".into(); 33]).is_err());

    for bad_path in [
        "",
        "  ",
        " /opt/bin",
        "/a:/b",
        "/a\0b",
        "/a\nb",
        "~",
        "~/bin",
        "~user/bin",
        "..",
        "../bin",
        "tools/../bin",
    ] {
        assert!(
            validate_server_options(&[], &[bad_path.into()]).is_err(),
            "expected rejection for PATH entry: {bad_path:?}"
        );
    }
}

#[test]
fn extends_path_safely_and_never_injects_empty_cwd_segments() {
    let root = Path::new("/workspace/proj");
    assert_eq!(
        extended_path(Some(OsStr::new("/usr/bin")), Some(root), &[]),
        None
    );

    let empty_base = extended_path(
        Some(OsStr::new("")),
        Some(root),
        &["tools/bin".into(), "/opt/bin".into(), "tools/bin".into()],
    )
    .unwrap();
    let entries: Vec<PathBuf> = env::split_paths(&empty_base).collect();
    assert_eq!(
        entries,
        vec![
            PathBuf::from("/workspace/proj/tools/bin"),
            PathBuf::from("/opt/bin")
        ]
    );
    assert!(!empty_base.to_string_lossy().ends_with(':'));

    let with_base = extended_path(
        Some(OsStr::new("/usr/bin::/opt/bin:/bin")),
        Some(root),
        &["/opt/bin".into(), "tools/bin".into()],
    )
    .unwrap();
    let entries: Vec<PathBuf> = env::split_paths(&with_base).collect();
    assert_eq!(
        entries,
        vec![
            PathBuf::from("/opt/bin"),
            PathBuf::from("/workspace/proj/tools/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
        ]
    );
}

#[test]
fn find_elan_in_respects_precedence_and_ignores_project_relative_extensions() {
    let sandbox = tempfile::tempdir().unwrap();
    let elan_home = sandbox.path().join("elan_home");
    let home = sandbox.path().join("home");
    let base_dir = sandbox.path().join("base_bin");
    let ext_abs = sandbox.path().join("ext_abs");
    let proj_rel = sandbox.path().join("proj/bin");
    for dir in [
        elan_home.join("bin"),
        home.join(".elan/bin"),
        base_dir.clone(),
        ext_abs.clone(),
        proj_rel.clone(),
    ] {
        fs::create_dir_all(&dir).unwrap();
    }

    // Only project-relative extension has elan -> ignored for find_elan_in.
    fs::write(proj_rel.join("elan"), "").unwrap();
    assert!(find_elan_in(None, None, None, &["bin".into()]).is_none());

    // Absolute extension finds elan when standard dirs do not have it.
    fs::write(ext_abs.join("elan"), "").unwrap();
    assert_eq!(
        find_elan_in(
            None,
            None,
            Some(OsStr::new("")),
            &[ext_abs.to_string_lossy().into_owned()]
        ),
        Some(ext_abs.join("elan"))
    );

    // Inherited PATH beats absolute extension.
    fs::write(base_dir.join("elan"), "").unwrap();
    assert_eq!(
        find_elan_in(
            None,
            None,
            Some(base_dir.as_os_str()),
            &[ext_abs.to_string_lossy().into_owned()]
        ),
        Some(base_dir.join("elan"))
    );

    // $HOME/.elan/bin beats inherited PATH.
    fs::write(home.join(".elan/bin/elan"), "").unwrap();
    assert_eq!(
        find_elan_in(
            None,
            Some(home.as_os_str()),
            Some(base_dir.as_os_str()),
            &[ext_abs.to_string_lossy().into_owned()]
        ),
        Some(home.join(".elan/bin/elan"))
    );

    // $ELAN_HOME/bin beats $HOME/.elan/bin.
    fs::write(elan_home.join("bin/elan"), "").unwrap();
    assert_eq!(
        find_elan_in(
            Some(elan_home.as_os_str()),
            Some(home.as_os_str()),
            Some(base_dir.as_os_str()),
            &[ext_abs.to_string_lossy().into_owned()]
        ),
        Some(elan_home.join("bin/elan"))
    );
}

#[test]
fn parses_lean_short_version_strictly() {
    assert_eq!(parse_lean_short_version("4.36.0\n"), Some("4.36.0".into()));
    assert_eq!(
        parse_lean_short_version("v4.2.0-rc1\r\n"),
        Some("4.2.0-rc1".into())
    );
    assert_eq!(
        parse_lean_short_version("4.1.0-nightly-2023-09-01"),
        Some("4.1.0-nightly-2023-09-01".into())
    );
    assert_eq!(parse_lean_short_version("4.1"), Some("4.1".into()));
    assert_eq!(parse_lean_short_version(""), None);
    assert_eq!(parse_lean_short_version("4.36.0\nextra"), None);
    assert_eq!(parse_lean_short_version("not-a-version"), None);
}

#[test]
fn preflight_uses_the_effective_override_and_never_uses_stale_channel_cache() {
    let mut state = json!({"toolchains": {
        "installed": [{"resolved_name": "leanprover/lean4:v4.36.0", "path": "/known"}],
        "resolved_active": {"live": {"Ok": "leanprover/lean4:v4.35.0"}, "cached": null}
    }});
    assert_eq!(
        effective_toolchain(&state),
        Toolchain::Missing("leanprover/lean4:v4.35.0".into())
    );
    state["toolchains"]["resolved_active"] = json!({
        "live": {"Err": "no network"}, "cached": "leanprover/lean4:v4.36.0"
    });
    assert_eq!(effective_toolchain(&state), Toolchain::Unverified);
    state["toolchains"]["resolved_active"]["live"] = json!({"Ok": "leanprover/lean4:v4.36.0"});
    assert_eq!(
        effective_toolchain(&state),
        Toolchain::Installed("leanprover/lean4:v4.36.0".into(), "/known".into())
    );
}

#[test]
fn recognizes_lake_fallback_without_confusing_arbitrary_warnings_with_failure() {
    assert!(lake_reported_fallback(
        "warning: package configuration has errors, falling back to plain `lean --server`"
    ));
    assert!(!lake_reported_fallback("warning: an unrelated diagnostic"));
}
