use iron_lean::download_job::DownloadSlot;
use iron_lean::lake_job::{run_lake_step, LakeJobResult, LakeOperation};
use iron_lean::lake_manifest::{parse_manifest, validate_package_name, DependencyToolchainInfo};
use iron_lean::workspace::{LeanFileSelection, Workspace};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

fn real_sysroot() -> PathBuf {
    let elan = std::env::var_os("ELAN_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap()).join(".elan"));
    elan.join("toolchains/leanprover--lean4---v4.36.0")
}

fn real_git() -> PathBuf {
    let out = Command::new("/usr/bin/xcode-select")
        .arg("-p")
        .output()
        .unwrap();
    assert!(out.status.success());
    PathBuf::from(String::from_utf8(out.stdout).unwrap().trim()).join("usr/bin/git")
}

fn git_commit_all(dir: &Path, message: &str) -> String {
    let git = real_git();
    let run = |args: &[&str]| {
        let out = Command::new(&git)
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    if !dir.join(".git").exists() {
        run(&["init", "--quiet", "--template=", "--initial-branch=main"]);
    }
    run(&["add", "--all"]);
    run(&[
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@localhost",
        "commit",
        "--quiet",
        "--no-gpg-sign",
        "-m",
        message,
    ]);
    run(&["rev-parse", "HEAD"]).trim().to_owned()
}

#[test]
fn parses_supported_manifest_versions_filters_entries_and_sanitizes_fields() {
    // 1. Legacy numeric v5 and v6 wrapped formats with inputRev? and subDir?, inherited, and path entry with ./
    let v5 = r#"{
        "version": 5,
        "packagesDir": "lake-packages",
        "packages": [
            {
                "git": {
                    "name": "legacy",
                    "url": "git@example.com:org@tag/repo.git",
                    "rev": "aaaa",
                    "inherited": false,
                    "inputRev?": "   \u001b[31m  "
                }
            }
        ]
    }"#;
    let parsed_v5 = parse_manifest(v5).unwrap();
    assert_eq!(parsed_v5.direct_git_dependencies.len(), 1);
    assert_eq!(
        parsed_v5.direct_git_dependencies[0].url,
        "[redacted]@example.com:org@tag/repo.git"
    );
    assert_eq!(parsed_v5.direct_git_dependencies[0].input_rev, "master");

    let v6 = r#"{
        "version": 6,
        "packagesDir": "lake-packages",
        "packages": [
            {
                "git": {
                    "name": "mathlib",
                    "url": "https://user:secret@github.com/org/mathlib4.git?token=abc#frag",
                    "rev": "abcdef0123456789\u001b[31m\u202e",
                    "inherited": false,
                    "inputRev?": null,
                    "subDir?": "pkg/sub"
                }
            },
            {
                "git": {
                    "name": "std",
                    "url": "https://github.com/leanprover/std4",
                    "rev": "111111",
                    "inherited": true,
                    "inputRev?": "main"
                }
            },
            {
                "path": {
                    "name": "local",
                    "dir": "./local/./pkg",
                    "inherited": false
                }
            }
        ]
    }"#;
    let parsed_v6 = parse_manifest(v6).unwrap();
    assert_eq!(parsed_v6.packages_dir, "lake-packages");
    assert_eq!(parsed_v6.direct_git_dependencies.len(), 1);
    let dep = &parsed_v6.direct_git_dependencies[0];
    assert_eq!(dep.name, "mathlib");
    assert!(!dep.url.contains("secret"));
    assert!(!dep.url.contains("token=abc"));
    assert!(!dep.url.contains("#frag"));
    assert!(dep.url.contains("[redacted]@github.com/org/mathlib4.git"));
    assert_eq!(dep.rev, "abcdef0123456789");
    assert_eq!(dep.input_rev, "master");
    assert_eq!(dep.sub_dir.as_deref(), Some("pkg/sub"));

    // 2. Numeric v7 flat format with SCP URL (@ in password) and scheme URL (quote/space in userinfo) sanitization.
    let v7 = r#"{
        "version": 7,
        "packagesDir": null,
        "packages": [
            {
                "type": "git",
                "name": "DepScp",
                "url": "git:p@ssword@example.com:org/repo.git",
                "rev": "1234",
                "inherited": false,
                "inputRev": "v1.0\u202e"
            },
            {
                "type": "git",
                "name": "DepQuoted",
                "url": "https://user:sec'ret@github.com/org/repo.git",
                "rev": "5678",
                "inherited": false
            },
            {
                "type": "git",
                "name": "DepSpace",
                "url": "https://user:pa ss@github.com/org/repo2.git",
                "rev": "9012",
                "inherited": false
            },
            { "type": "path", "name": "LocalPath", "dir": "./sub" }
        ]
    }"#;
    let parsed_v7 = parse_manifest(v7).unwrap();
    assert_eq!(parsed_v7.packages_dir, ".lake/packages");
    assert_eq!(parsed_v7.direct_git_dependencies.len(), 3);
    let scp = &parsed_v7.direct_git_dependencies[0];
    assert!(!scp.url.contains("ssword"));
    assert_eq!(scp.url, "[redacted]@example.com:org/repo.git");
    assert_eq!(scp.input_rev, "v1.0");
    assert_eq!(
        parsed_v7.direct_git_dependencies[1].url,
        "https://[redacted]@github.com/org/repo.git"
    );
    assert_eq!(
        parsed_v7.direct_git_dependencies[2].url,
        "https://[redacted]@github.com/org/repo2.git"
    );

    // 3. SemVer 1.3.0 with omitted packagesDir and optional -prerelease.
    let v1 = r#"{
        "version": "1.3.0-rc1",
        "name": "App",
        "packages": [
            {
                "type": "git",
                "name": "DepA",
                "url": "https://example.com/DepA",
                "rev": "aaaa",
                "inherited": false,
                "inputRev": "main",
                "subDir": null
            }
        ]
    }"#;
    let parsed_v1 = parse_manifest(v1).unwrap();
    assert_eq!(parsed_v1.packages_dir, ".lake/packages");
    assert_eq!(parsed_v1.direct_git_dependencies.len(), 1);
    assert_eq!(parsed_v1.direct_git_dependencies[0].sub_dir, None);

    // 4. Rejections: non-object, invalid versions (<5, >7, 2.0.0, +build), bad packagesDir/subDir,
    // case-insensitive duplicates, and bad package names.
    for invalid_json in [
        "[]",
        r#"{"version": 4, "packages": []}"#,
        r#"{"version": 8, "packages": []}"#,
        r#"{"version": "2.0.0", "packages": []}"#,
        r#"{"version": "1.3.0+build1", "packages": []}"#,
        r#"{"version": "1.3.0-.", "packages": []}"#,
        r#"{"version": "1.3.0-a..b", "packages": []}"#,
        r#"{"version": "1.3", "packages": []}"#,
        r#"{"version": "1.3.0", "packagesDir": "/etc", "packages": []}"#,
        r#"{"version": "1.3.0", "packagesDir": "../escape", "packages": []}"#,
        r#"{"version": "1.3.0", "packagesDir": ".git/hooks", "packages": []}"#,
        r#"{"version": "1.3.0", "packagesDir": ".iron-lean-download-1", "packages": []}"#,
        r#"{"version": "1.3.0", "packagesDir": "a\\b", "packages": []}"#,
        r#"{"version": "1.3.0", "packages": [
            {"type": "git", "name": "Foo", "url": "https://x/y", "rev": "1", "inherited": false},
            {"type": "git", "name": "foo", "url": "https://x/z", "rev": "2", "inherited": false}
        ]}"#,
        r#"{"version": "1.3.0", "packages": [
            {"type": "git", "name": "--all", "url": "https://x/y", "rev": "1", "inherited": false}
        ]}"#,
        r#"{"version": "1.3.0", "packages": [
            {"type": "git", "name": "a/b", "url": "https://x/y", "rev": "1", "inherited": false}
        ]}"#,
        r#"{"version": "1.3.0", "packages": [
            {"type": "git", "name": "ok", "url": "https://x/y", "rev": "1", "inherited": false, "subDir": "../up"}
        ]}"#,
        r#"{"version": "1.3.0", "packages": [
            {"type": "git", "name": "ok\u202e", "url": "https://x/y", "rev": "1", "inherited": false}
        ]}"#,
    ] {
        assert!(parse_manifest(invalid_json).is_err(), "{invalid_json}");
    }

    for bad_name in [
        "",
        "-",
        "-v",
        "--keep",
        ".",
        "..",
        ".git",
        ".iron-lean-tmp",
        "a/b",
        "a\\b",
        "a b",
        "x\u{202e}y",
    ] {
        assert!(validate_package_name(bad_name).is_err(), "{bad_name:?}");
    }

    // Reject manifests with > 4,096 packages.
    let mut too_many = String::from(r#"{"version":"1.3.0","packages":["#);
    for i in 0..4097 {
        if i > 0 {
            too_many.push(',');
        }
        too_many.push_str(r#"{"type":"path","name":"p","dir":"./p"}"#);
    }
    too_many.push_str("]}");
    assert!(parse_manifest(&too_many).is_err());
}

#[test]
fn inspects_dependency_toolchains_safely_with_no_follow_and_subdir_rules() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    let proj = root.join("Project");
    fs::create_dir_all(&proj).unwrap();
    fs::write(proj.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    fs::write(proj.join("lakefile.toml"), "name = \"App\"\n").unwrap();

    let ws = Workspace::open(&proj).unwrap();
    // Missing lake-manifest.json returns actionable error.
    let missing_err = ws.read_lake_manifest().unwrap_err().to_string();
    assert!(missing_err
        .to_ascii_lowercase()
        .contains("lake-manifest.json"));

    // Symlinked lake-manifest.json refused.
    let outside_manifest = root.join("OutsideManifest.json");
    fs::write(&outside_manifest, r#"{"version":"1.3.0","packages":[]}"#).unwrap();
    symlink(&outside_manifest, proj.join("lake-manifest.json")).unwrap();
    assert!(ws.read_lake_manifest().is_err());
    fs::remove_file(proj.join("lake-manifest.json")).unwrap();

    // Hard-linked lake-manifest.json refused.
    fs::hard_link(&outside_manifest, proj.join("lake-manifest.json")).unwrap();
    assert!(ws.read_lake_manifest().is_err());
    fs::remove_file(proj.join("lake-manifest.json")).unwrap();

    // Oversize lake-manifest.json (> 2 MiB) refused with clear manifest error.
    let huge = vec![b' '; (2 * 1024 * 1024) + 16];
    fs::write(proj.join("lake-manifest.json"), huge).unwrap();
    let huge_err = ws.read_lake_manifest().unwrap_err().to_string();
    assert!(huge_err.contains("lake-manifest.json"), "{huge_err}");
    fs::remove_file(proj.join("lake-manifest.json")).unwrap();

    // Standalone workspace refused by both read_lake_manifest and inspect_dependency_toolchain.
    let solo_file = root.join("Solo.lean");
    fs::write(&solo_file, "example : True := trivial\n").unwrap();
    let solo = LeanFileSelection::open(&solo_file)
        .unwrap()
        .admit()
        .unwrap();
    assert!(solo.read_lake_manifest().is_err());
    assert!(solo.inspect_dependency_toolchain("DepMatch").is_err());

    // Populate packages for Matches, Differs, Unsupported, Unreadable (symlink/missing/hardlink/multiline/bidi/symlink-dirs),
    // SubDir fallback vs symlink/missing subDir.
    let pkgs = proj.join(".lake/packages");
    for name in [
        "DepMatch",
        "DepDiff",
        "DepUnsupported",
        "DepMultiline",
        "DepBidi",
        "DepMissingFile",
        "DepHardLink",
        "DepSubFallback/sub",
        "DepSubSymlink/sub",
        "DepSubMissing",
        "DepSubDirLink",
        "DepLinkFile",
    ] {
        fs::create_dir_all(pkgs.join(name)).unwrap();
    }
    fs::write(pkgs.join("DepMatch/lean-toolchain"), "v4.36.0\n").unwrap();
    fs::write(pkgs.join("DepDiff/lean-toolchain"), "v4.35.0\n").unwrap();
    fs::write(
        pkgs.join("DepUnsupported/lean-toolchain"),
        "leanprover/lean4:stable\n",
    )
    .unwrap();
    fs::write(
        pkgs.join("DepMultiline/lean-toolchain"),
        "leanprover/lean4:v4.35.0\nextra-line\n",
    )
    .unwrap();
    fs::write(
        pkgs.join("DepBidi/lean-toolchain"),
        "leanprover/lean4:v4.35.0\u{202e}\n",
    )
    .unwrap();
    // DepSubFallback has lean-toolchain only at package root (sub/lean-toolchain is NotFound).
    fs::write(
        pkgs.join("DepSubFallback/lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    // DepSubSymlink has a symlink at sub/lean-toolchain AND a valid root lean-toolchain: MUST NOT fall back!
    let secret = root.join("secret-toolchain");
    fs::write(&secret, "leanprover/lean4:v4.35.0\n").unwrap();
    symlink(&secret, pkgs.join("DepSubSymlink/sub/lean-toolchain")).unwrap();
    fs::write(
        pkgs.join("DepSubSymlink/lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    // DepSubMissing has a valid root lean-toolchain, but its declared subDir does not exist: MUST NOT fall back!
    fs::write(
        pkgs.join("DepSubMissing/lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    // DepSubDirLink has a symlinked subDir AND a valid root lean-toolchain: MUST NOT fall back!
    let outside_dir = root.join("OutsideSubDir");
    fs::create_dir(&outside_dir).unwrap();
    fs::write(
        outside_dir.join("lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    symlink(&outside_dir, pkgs.join("DepSubDirLink/sub")).unwrap();
    fs::write(
        pkgs.join("DepSubDirLink/lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    // Symlinked <package> directory and hard-linked lean-toolchain file.
    symlink(&outside_dir, pkgs.join("DepLinkDir")).unwrap();
    fs::hard_link(&secret, pkgs.join("DepHardLink/lean-toolchain")).unwrap();
    symlink(&secret, pkgs.join("DepLinkFile/lean-toolchain")).unwrap();

    let manifest = r#"{
        "version": "1.3.0",
        "packagesDir": ".lake/packages",
        "packages": [
            {"type": "git", "name": "DepMatch", "url": "https://example.com/a", "rev": "1", "inherited": false},
            {"type": "git", "name": "DepDiff", "url": "https://example.com/b", "rev": "2", "inherited": false},
            {"type": "git", "name": "DepUnsupported", "url": "https://example.com/c", "rev": "3", "inherited": false},
            {"type": "git", "name": "DepMultiline", "url": "https://example.com/d", "rev": "4", "inherited": false},
            {"type": "git", "name": "DepBidi", "url": "https://example.com/d2", "rev": "42", "inherited": false},
            {"type": "git", "name": "DepMissingFile", "url": "https://example.com/d3", "rev": "43", "inherited": false},
            {"type": "git", "name": "DepHardLink", "url": "https://example.com/d4", "rev": "44", "inherited": false},
            {"type": "git", "name": "DepSubFallback", "url": "https://example.com/e", "rev": "5", "inherited": false, "subDir": "sub"},
            {"type": "git", "name": "DepSubSymlink", "url": "https://example.com/f", "rev": "6", "inherited": false, "subDir": "sub"},
            {"type": "git", "name": "DepSubMissing", "url": "https://example.com/f2", "rev": "62", "inherited": false, "subDir": "sub"},
            {"type": "git", "name": "DepSubDirLink", "url": "https://example.com/f3", "rev": "63", "inherited": false, "subDir": "sub"},
            {"type": "git", "name": "DepLinkDir", "url": "https://example.com/f4", "rev": "64", "inherited": false},
            {"type": "git", "name": "DepLinkFile", "url": "https://example.com/g", "rev": "7", "inherited": false}
        ]
    }"#;
    fs::write(proj.join("lake-manifest.json"), manifest).unwrap();

    assert!(matches!(
        ws.inspect_dependency_toolchain("DepMatch").unwrap(),
        DependencyToolchainInfo::Matches { .. }
    ));
    match ws.inspect_dependency_toolchain("DepDiff").unwrap() {
        DependencyToolchainInfo::Differs {
            current,
            dependency,
            snapshot,
        } => {
            assert_eq!(current, "leanprover/lean4:v4.36.0");
            assert_eq!(dependency, "leanprover/lean4:v4.35.0");
            assert_eq!(snapshot.text, "leanprover/lean4:v4.36.0\n");
        }
        other => panic!("expected Differs, got {other:?}"),
    }
    match ws.inspect_dependency_toolchain("DepUnsupported").unwrap() {
        DependencyToolchainInfo::Unsupported { dependency, .. } => {
            assert_eq!(dependency, "leanprover/lean4:stable");
        }
        other => panic!("expected Unsupported, got {other:?}"),
    }
    for unreadable in [
        "DepMultiline",
        "DepBidi",
        "DepMissingFile",
        "DepHardLink",
        "DepSubSymlink",
        "DepSubMissing",
        "DepSubDirLink",
        "DepLinkDir",
        "DepLinkFile",
    ] {
        assert!(
            matches!(
                ws.inspect_dependency_toolchain(unreadable).unwrap(),
                DependencyToolchainInfo::Unreadable { .. }
            ),
            "expected Unreadable for {unreadable}"
        );
    }
    assert!(matches!(
        ws.inspect_dependency_toolchain("DepSubFallback").unwrap(),
        DependencyToolchainInfo::Differs { dependency, .. } if dependency == "leanprover/lean4:v4.35.0"
    ));
    assert!(matches!(
        ws.inspect_dependency_toolchain("RemovedDep").unwrap(),
        DependencyToolchainInfo::Removed { .. }
    ));

    // Exact moving-channel Matches (both declare leanprover/lean4:stable).
    fs::write(proj.join("lean-toolchain"), "leanprover/lean4:stable\n").unwrap();
    assert!(matches!(
        ws.inspect_dependency_toolchain("DepUnsupported").unwrap(),
        DependencyToolchainInfo::Matches { .. }
    ));
    fs::write(proj.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();

    // Symlinked packagesDir returns Unreadable without escaping workspace root.
    let link_pkg_manifest = r#"{
        "version": "1.3.0",
        "packagesDir": "linked-pkgs",
        "packages": [
            {"type": "git", "name": "DepMatch", "url": "https://example.com/a", "rev": "1", "inherited": false}
        ]
    }"#;
    symlink(&outside_dir, proj.join("linked-pkgs")).unwrap();
    fs::write(proj.join("lake-manifest.json"), link_pkg_manifest).unwrap();
    assert!(matches!(
        ws.inspect_dependency_toolchain("DepMatch").unwrap(),
        DependencyToolchainInfo::Unreadable { .. }
    ));
    fs::remove_file(proj.join("linked-pkgs")).unwrap();
    fs::write(proj.join("lake-manifest.json"), manifest).unwrap();

    // Empty project lean-toolchain fails closed (Err), not Ok(Unreadable).
    fs::write(proj.join("lean-toolchain"), "   \n").unwrap();
    assert!(ws.inspect_dependency_toolchain("DepMatch").is_err());

    // Replaced root fails closed (Err).
    fs::write(proj.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    let retired = root.join("Retired");
    fs::rename(&proj, &retired).unwrap();
    fs::create_dir(&proj).unwrap();
    fs::write(proj.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    fs::write(proj.join("lakefile.toml"), "name = \"App\"\n").unwrap();
    fs::write(proj.join("lake-manifest.json"), manifest).unwrap();
    assert!(ws.inspect_dependency_toolchain("DepMatch").is_err());
}

#[tokio::test]
async fn update_dependency_enforces_version_guard_and_updates_only_selected_package() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();

    // 1. Mock sysroot checks: fail closed on lean_version = None, omit --keep-toolchain on < 4.14,
    // pass `--keep-toolchain update DepA` (no `--`) + MATHLIB_NO_CACHE_ON_UPDATE=1 on >= 4.14,
    // reject unlisted or option-like package names.
    let mock_proj = root.join("MockProj");
    fs::create_dir_all(&mock_proj).unwrap();
    fs::write(
        mock_proj.join("lean-toolchain"),
        "leanprover/lean4:v4.36.0\n",
    )
    .unwrap();
    fs::write(mock_proj.join("lakefile.toml"), "name = \"MockProj\"\n").unwrap();
    fs::write(
        mock_proj.join("lake-manifest.json"),
        r#"{"version":"1.3.0","packages":[{"type":"git","name":"DepA","url":"https://example.com/a","rev":"111","inherited":false}]}"#,
    )
    .unwrap();
    let mock_ws = Workspace::open(&mock_proj).unwrap();

    let fake_sysroot = root.join("FakeSysroot");
    fs::create_dir_all(fake_sysroot.join("bin")).unwrap();
    fs::write(fake_sysroot.join("bin/lean"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(
        fake_sysroot.join("bin/lean"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let args_log = root.join("update.args");
    let fake_lake = fake_sysroot.join("bin/lake");
    fs::write(
        &fake_lake,
        format!(
            "#!/bin/sh\n\
if [ \"$1\" = warmup ]; then exit 0; fi\n\
printf '%s\\n' \"$@\" > '{}'\n\
printf 'NO_CACHE=%s\\nGIT_PROMPT=%s\\n' \"$MATHLIB_NO_CACHE_ON_UPDATE\" \"$GIT_TERMINAL_PROMPT\" >> '{}'\n\
exit 0\n",
            args_log.display(),
            args_log.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&fake_lake, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(Command::new(&fake_lake)
        .arg("warmup")
        .status()
        .unwrap()
        .success());

    let slot = DownloadSlot::new();

    // Unlisted and option-like packages refused.
    for bad_pkg in ["UnknownDep", "--all", "-v"] {
        let lease = slot
            .reserve_checked(match bad_pkg {
                "UnknownDep" => 1,
                "--all" => 2,
                _ => 3,
            })
            .unwrap();
        assert!(run_lake_step(
            &mock_ws,
            &fake_sysroot,
            Some("4.36.0"),
            &LakeOperation::UpdateDependency {
                package: bad_pkg.to_owned()
            },
            &[],
            &lease,
            Duration::from_secs(5),
            |_| {},
            |_| {},
        )
        .await
        .is_err());
        drop(lease);
    }

    // lean_version = None or unparseable fails closed (must NOT spawn lake update without --keep-toolchain).
    for (job, bad_ver) in [(4, None), (5, Some("invalid"))] {
        let lease = slot.reserve_checked(job).unwrap();
        assert!(run_lake_step(
            &mock_ws,
            &fake_sysroot,
            bad_ver,
            &LakeOperation::UpdateDependency {
                package: "DepA".to_owned()
            },
            &[],
            &lease,
            Duration::from_secs(5),
            |_| {},
            |_| {},
        )
        .await
        .is_err());
        drop(lease);
    }

    // Verified < 4.14.0 omits --keep-toolchain.
    let lease = slot.reserve_checked(6).unwrap();
    assert_eq!(
        run_lake_step(
            &mock_ws,
            &fake_sysroot,
            Some("4.13.0"),
            &LakeOperation::UpdateDependency {
                package: "DepA".to_owned()
            },
            &[],
            &lease,
            Duration::from_secs(5),
            |_| {},
            |_| {},
        )
        .await
        .unwrap(),
        LakeJobResult::Completed
    );
    let old_log = fs::read_to_string(&args_log).unwrap();
    assert_eq!(old_log, "update\nDepA\nNO_CACHE=1\nGIT_PROMPT=0\n");
    drop(lease);

    // Verified >= 4.14.0 passes `--keep-toolchain update DepA` (WITHOUT `--`).
    let lease = slot.reserve_checked(7).unwrap();
    assert_eq!(
        run_lake_step(
            &mock_ws,
            &fake_sysroot,
            Some("4.36.0"),
            &LakeOperation::UpdateDependency {
                package: "DepA".to_owned()
            },
            &[],
            &lease,
            Duration::from_secs(5),
            |_| {},
            |_| {},
        )
        .await
        .unwrap(),
        LakeJobResult::Completed
    );
    let new_log = fs::read_to_string(&args_log).unwrap();
    assert_eq!(
        new_log,
        "--keep-toolchain\nupdate\nDepA\nNO_CACHE=1\nGIT_PROMPT=0\n"
    );
    drop(lease);

    // 2. Real Lean 4.36.0 two-dependency project: updating DepA advances ONLY DepA while DepB stays pinned
    // and lean-toolchain is preserved even when DepA declares a different Lean version.
    let sysroot = real_sysroot();
    if sysroot.join("bin/lake").is_file() {
        let dep_a = root.join("DepA");
        let dep_b = root.join("DepB");
        fs::create_dir_all(&dep_a).unwrap();
        fs::create_dir_all(&dep_b).unwrap();
        fs::write(dep_a.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
        fs::write(
            dep_a.join("lakefile.toml"),
            "name = \"DepA\"\n\n[[lean_lib]]\nname = \"DepA\"\n",
        )
        .unwrap();
        fs::write(dep_a.join("DepA.lean"), "def depAVal := 1\n").unwrap();
        let dep_a_rev1 = git_commit_all(&dep_a, "DepA v1");

        fs::write(dep_b.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
        fs::write(
            dep_b.join("lakefile.toml"),
            "name = \"DepB\"\n\n[[lean_lib]]\nname = \"DepB\"\n",
        )
        .unwrap();
        fs::write(dep_b.join("DepB.lean"), "def depBVal := 1\n").unwrap();
        let dep_b_rev1 = git_commit_all(&dep_b, "DepB v1");

        let app = root.join("TwoDepApp");
        fs::create_dir_all(&app).unwrap();
        fs::write(app.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
        fs::write(
            app.join("lakefile.toml"),
            format!(
                "name = \"TwoDepApp\"\n\n[[require]]\nname = \"DepA\"\ngit = \"file://{}\"\nrev = \"main\"\n\n[[require]]\nname = \"DepB\"\ngit = \"file://{}\"\nrev = \"main\"\n",
                dep_a.display(),
                dep_b.display()
            ),
        )
        .unwrap();
        let app_ws = Workspace::open(&app).unwrap();

        let lease = slot.reserve_checked(8).unwrap();
        assert_eq!(
            run_lake_step(
                &app_ws,
                &sysroot,
                Some("4.36.0"),
                &LakeOperation::ResolveDeps,
                &[],
                &lease,
                Duration::from_secs(60),
                |_| {},
                |_| {},
            )
            .await
            .unwrap(),
            LakeJobResult::Completed
        );
        drop(lease);

        let before = app_ws.read_lake_manifest().unwrap();
        assert_eq!(
            before
                .direct_git_dependencies
                .iter()
                .find(|d| d.name == "DepA")
                .unwrap()
                .rev,
            dep_a_rev1
        );
        assert_eq!(
            before
                .direct_git_dependencies
                .iter()
                .find(|d| d.name == "DepB")
                .unwrap()
                .rev,
            dep_b_rev1
        );

        // Advance BOTH DepA (with a different toolchain) and DepB upstream.
        fs::write(dep_a.join("DepA.lean"), "def depAVal := 2\n").unwrap();
        fs::write(dep_a.join("lean-toolchain"), "leanprover/lean4:v4.35.0\n").unwrap();
        let dep_a_rev2 = git_commit_all(&dep_a, "DepA v2");
        fs::write(dep_b.join("DepB.lean"), "def depBVal := 2\n").unwrap();
        let _dep_b_rev2 = git_commit_all(&dep_b, "DepB v2");

        let lease = slot.reserve_checked(9).unwrap();
        assert_eq!(
            run_lake_step(
                &app_ws,
                &sysroot,
                Some("4.36.0"),
                &LakeOperation::UpdateDependency {
                    package: "DepA".to_owned()
                },
                &[],
                &lease,
                Duration::from_secs(60),
                |_| {},
                |_| {},
            )
            .await
            .unwrap(),
            LakeJobResult::Completed
        );
        drop(lease);

        // Only DepA advanced; DepB stayed pinned; project lean-toolchain was NOT overwritten by Lake!
        let after = app_ws.read_lake_manifest().unwrap();
        assert_eq!(
            after
                .direct_git_dependencies
                .iter()
                .find(|d| d.name == "DepA")
                .unwrap()
                .rev,
            dep_a_rev2
        );
        assert_eq!(
            after
                .direct_git_dependencies
                .iter()
                .find(|d| d.name == "DepB")
                .unwrap()
                .rev,
            dep_b_rev1
        );
        assert_eq!(
            fs::read_to_string(app.join("lean-toolchain")).unwrap(),
            "leanprover/lean4:v4.36.0\n"
        );
        assert!(matches!(
            app_ws.inspect_dependency_toolchain("DepA").unwrap(),
            DependencyToolchainInfo::Differs { dependency, .. } if dependency == "leanprover/lean4:v4.35.0"
        ));
    }
}
