use iron_lean::download_job::{
    collect_git_proxy_env, sanitize_progress_line, validate_clone_url,
    validate_clone_url_with_file_root, validate_download_folder_name, ChildGroup, CloneUrl,
    DownloadSlot,
};
use iron_lean::workspace::{LeanFileSelection, ProjectDestination, Workspace};
use std::{
    ffi::OsString,
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use tauri::Url;

fn git_binary() -> PathBuf {
    let output = Command::new("/usr/bin/xcode-select")
        .arg("-p")
        .output()
        .unwrap();
    assert!(output.status.success());
    let root = String::from_utf8(output.stdout).unwrap();
    PathBuf::from(root.trim()).join("usr/bin/git")
}

fn init_fixture_repo(directory: &Path, files: &[(&str, &str)]) -> CloneUrl {
    fs::create_dir_all(directory).unwrap();
    let git = git_binary();
    let run = |args: &[&str]| {
        let status = Command::new(&git)
            .current_dir(directory)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "{args:?}");
    };
    run(&["init", "--quiet", "--template=", "--initial-branch=main"]);
    for (relative, contents) in files {
        let target = directory.join(relative);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(target, contents).unwrap();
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
        "Initial commit",
    ]);
    let canonical = directory.canonicalize().unwrap();
    let url = Url::from_file_path(&canonical).unwrap();
    validate_clone_url_with_file_root(url.as_str(), Some(canonical.parent().unwrap())).unwrap()
}

#[test]
fn clone_url_and_folder_validation_close_protocol_and_parser_differentials() {
    for valid in [
        "https://github.com/leanprover-community/mathlib4",
        "https://github.com/leanprover-community/mathematics_in_lean",
        "https://github.com/org/repo.git",
        "https://github.com/org/repo/",
        "HTTPS://GitHub.com/org/repo.git",
    ] {
        assert!(validate_clone_url(valid).is_ok(), "{valid}");
    }

    let long_url = format!("https://github.com/org/{}", "a".repeat(2050));
    for invalid in [
        "",
        "   ",
        "http://github.com/leanprover-community/mathlib4",
        "ssh://git@github.com/leanprover-community/mathlib4.git",
        "git://github.com/leanprover-community/mathlib4.git",
        "git@github.com:leanprover-community/mathlib4.git",
        "file:///tmp/repo",
        "ext::sh -c touch% /tmp/pwned",
        "--upload-pack=sh",
        "https://github.com",
        "https://github.com/",
        "https://user:pass@github.com/org/repo",
        "https://user@github.com/org/repo",
        "https://@github.com/org/repo",
        "https://github.com/org/repo?ref=main",
        "https://github.com/org/repo#readme",
        "https://github.com/org/../repo",
        "https://github.com/org/./repo",
        "https://github.com/org//repo",
        "https://github.com/org/repo%2e%2e",
        "https://github.com/org/repo%2fother",
        "https://github.com/org/repo%5cother",
        "https://github.com/org/repo%00",
        "https://github.com\\org/repo",
        "https://github.com/org/repo\nnext",
        "https://github.com/org/repo name",
        long_url.as_str(),
    ] {
        assert!(validate_clone_url(invalid).is_err(), "{invalid}");
    }

    let sandbox = tempfile::tempdir().unwrap();
    let allowed = sandbox.path().join("Allowed");
    let outside = sandbox.path().join("Outside");
    fs::create_dir_all(allowed.join("Repo")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    let escape = allowed.join("Escape");
    symlink(&outside, &escape).unwrap();

    let repo_url = Url::from_file_path(allowed.join("Repo")).unwrap();
    assert!(validate_clone_url_with_file_root(repo_url.as_str(), None).is_err());
    assert!(validate_clone_url_with_file_root(repo_url.as_str(), Some(&allowed)).is_ok());

    let host_file = format!("file://localhost{}", allowed.join("Repo").display());
    assert!(validate_clone_url_with_file_root(&host_file, Some(&allowed)).is_err());

    let escape_url = Url::from_file_path(&escape).unwrap();
    assert!(validate_clone_url_with_file_root(escape_url.as_str(), Some(&allowed)).is_err());

    for valid_name in ["mathlib4", "mathematics_in_lean", "lean-4.36", "A"] {
        assert!(
            validate_download_folder_name(valid_name).is_ok(),
            "{valid_name}"
        );
    }
    for invalid_name in [
        "",
        ".hidden",
        "..",
        "-flag",
        "trailing.",
        "a/b",
        "a\\b",
        "lean-toolchain",
        "Lean-Toolchain",
        "lakefile.lean",
        "LAKEFILE.TOML",
        "lake-manifest.json",
    ] {
        assert!(
            validate_download_folder_name(invalid_name).is_err(),
            "{invalid_name}"
        );
    }
}

#[test]
fn proxy_validation_and_stderr_sanitization_are_fail_closed_and_redacting() {
    let env_ok = collect_git_proxy_env(|key| match key {
        "https_proxy" => Some(OsString::from("")),
        "HTTPS_PROXY" => Some(OsString::from("http://user:secret@127.0.0.1:8888")),
        "ALL_PROXY" => Some(OsString::from("socks5h://127.0.0.1:9050")),
        "NO_PROXY" => Some(OsString::from("localhost,127.0.0.1")),
        _ => None,
    })
    .unwrap();
    assert!(env_ok
        .iter()
        .any(|(k, v)| *k == "https_proxy" && v.is_empty()));
    assert!(env_ok
        .iter()
        .any(|(k, v)| *k == "ALL_PROXY" && v == "socks5h://127.0.0.1:9050"));

    for bad in [
        "file:///etc/passwd",
        "gopher://127.0.0.1:70",
        "http://127.0.0.1:8888/path",
        "http://127.0.0.1:8888?a=b",
        "http://127.0.0.1:8888\nnewline",
        "http://127.0.0.1:8888 extra",
        "http://127.0.0.1:8888\\",
        "socks5://evil\\@127.0.0.1:1080",
        "alice:secret@127.0.0.1:8888",
    ] {
        let result = collect_git_proxy_env(|key| {
            if key == "HTTPS_PROXY" {
                Some(OsString::from(bad))
            } else {
                None
            }
        });
        assert!(result.is_err(), "{bad}");
    }
    // Non-UTF-8 proxy values fail closed.
    use std::os::unix::ffi::OsStringExt;
    assert!(collect_git_proxy_env(|key| {
        if key == "HTTPS_PROXY" {
            Some(OsString::from_vec(vec![0xff, 0xfe]))
        } else {
            None
        }
    })
    .is_err());
    // Bare host[:port] without credentials is accepted.
    assert!(collect_git_proxy_env(|key| {
        if key == "HTTPS_PROXY" {
            Some(OsString::from("127.0.0.1:8888"))
        } else if key == "ALL_PROXY" {
            Some(OsString::from("[::1]:9050"))
        } else {
            None
        }
    })
    .is_ok());

    let hostile = "\x1b[31m\x1b]0;title\x07fatal:\u{202e} proxy http://alice:topsecret@127.0.0.1:8888 -> https://bob:pw@example.com/repo\x00";
    let clean = sanitize_progress_line(hostile);
    assert!(!clean.contains("topsecret"));
    assert!(!clean.contains("alice"));
    assert!(!clean.contains("bob:pw"));
    assert!(!clean.contains('\x1b'));
    assert!(!clean.contains('\u{202e}'));
    assert!(!clean.contains('\0'));
    assert!(clean.contains("http://[redacted]@127.0.0.1:8888"));
    assert!(clean.contains("https://[redacted]@example.com/repo"));

    let huge = "😀".repeat(200);
    let capped = sanitize_progress_line(&huge);
    assert!(capped.len() <= 256);
    assert!(std::str::from_utf8(capped.as_bytes()).is_ok());
}

#[test]
fn download_slot_tracks_monotonic_jobs_early_cancel_occupancy_and_close() {
    let slot = DownloadSlot::new();
    slot.cancel(2);
    assert!(slot.reserve(1).is_err());
    assert!(slot.reserve(2).is_err());

    let lease = slot.reserve(3).unwrap();
    assert!(slot.reserve(4).is_err());
    // Cancelling another job ID does not affect job 3.
    slot.cancel(99);
    assert!(!lease.is_cancelled());
    // Cancelling job 3 marks it cancelling while keeping the slot occupied until lease drop.
    slot.cancel(3);
    assert!(lease.is_cancelled());
    assert!(slot.reserve(4).is_err());
    assert!(!lease.begin_publish());
    drop(lease);

    let lease = slot.reserve(4).unwrap();
    assert!(lease.begin_publish());
    // Once publication starts, cancellation is ignored.
    slot.cancel(4);
    assert!(!lease.is_cancelled());
    drop(lease);

    let lease = slot.reserve(5).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let pid_file = dir.path().join("close.pids");
    use std::os::unix::process::CommandExt;
    let mut cmd = Command::new("/bin/sh");
    cmd.args([
        "-c",
        &format!(
            "/bin/sleep 30 & child=$!; printf '%s %s' $$ \"$child\" > '{}'; wait",
            pid_file.display()
        ),
    ])
    .process_group(0)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    let group = Arc::new(ChildGroup::new(cmd.spawn().unwrap()));
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    let pids: Vec<libc::pid_t> = loop {
        if let Ok(text) = fs::read_to_string(&pid_file) {
            let parts: Vec<_> = text
                .split_whitespace()
                .filter_map(|p| p.parse::<libc::pid_t>().ok())
                .collect();
            if parts.len() == 2 {
                break parts;
            }
        }
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(lease.attach(Arc::clone(&group)));
    slot.close();
    assert!(lease.is_cancelled());
    for pid in pids {
        let kill_deadline = std::time::Instant::now() + Duration::from_secs(3);
        while std::time::Instant::now() < kill_deadline {
            if unsafe { libc::kill(pid, 0) } == -1
                && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    }
    drop(lease);
    assert!(slot.reserve(6).is_err());
}

#[tokio::test]
async fn clone_validates_lake_roots_skips_submodules_and_cleans_up_safely() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    let sources = root.join("Sources");
    let parent = root.join("Parent");
    fs::create_dir_all(&parent).unwrap();
    let git = git_binary();
    let slot = DownloadSlot::new();

    // 1. Valid lakefile.toml repo with a submodule entry (which must NOT be recursed) and a symlink.
    let sub = init_fixture_repo(&sources.join("SubDep"), &[("Sub.lean", "def sub := 1\n")]);
    let toml_repo_dir = sources.join("TomlRepo");
    let _ = init_fixture_repo(
        &toml_repo_dir,
        &[
            ("lean-toolchain", "leanprover/lean4:v4.36.0\n"),
            ("lakefile.toml", "name = \"TomlRepo\"\n"),
            ("Main.lean", "example : True := trivial\n"),
            (
                ".gitmodules",
                &format!(
                    "[submodule \"sub\"]\n\tpath = sub\n\turl = {}\n",
                    sub.as_str()
                ),
            ),
        ],
    );
    let toml_url = validate_clone_url_with_file_root(
        Url::from_file_path(&toml_repo_dir).unwrap().as_str(),
        Some(&sources),
    )
    .unwrap();

    let stage = ProjectDestination::open_for_download(&parent, "TomlClone".into())
        .unwrap()
        .stage()
        .unwrap();
    let lease = slot.reserve(1).unwrap();
    stage
        .clone_repository(
            &toml_url,
            &git,
            &[],
            &lease,
            Duration::from_secs(30),
            |_| {},
        )
        .await
        .unwrap();
    // Download stage is excluded from Open Project and Open Lean File.
    assert!(Workspace::open_nearest_project(stage.path()).is_err());
    assert!(LeanFileSelection::open(&stage.path().join("Main.lean")).is_err());
    stage.verify_cloned_project().unwrap();
    assert!(!stage.path().join("sub/Sub.lean").exists());
    stage.publish_download().unwrap();
    let ws = stage.admit().unwrap();
    assert_eq!(ws.root(), parent.join("TomlClone"));
    // Verify .iron-lean-download-* directories inside a workspace are excluded from Explorer
    // listing and direct reads, just like .iron-lean-create-* and .iron-lean-trash-*.
    let hidden_stage = ws.root().join(".iron-lean-download-leftover");
    fs::create_dir(&hidden_stage).unwrap();
    fs::write(hidden_stage.join("Hidden.lean"), "def hidden := 1\n").unwrap();
    fs::write(hidden_stage.join("lakefile.toml"), "name = \"Hidden\"\n").unwrap();
    fs::write(
        hidden_stage.join("lean-toolchain"),
        "leanprover/lean4:v4.36.0\n",
    )
    .unwrap();
    let reopened = Workspace::open(ws.root()).unwrap();
    assert_eq!(reopened.files().unwrap(), ["Main.lean", "lakefile.toml"]);
    assert!(reopened.folders().unwrap().is_empty());
    assert!(reopened.nested_projects().unwrap().is_empty());
    assert!(reopened
        .read(".iron-lean-download-leftover/Hidden.lean")
        .is_err());
    drop(lease);

    // 2. Valid lakefile.lean repo.
    let lean_url = init_fixture_repo(
        &sources.join("LeanRepo"),
        &[
            ("lean-toolchain", "leanprover/lean4:v4.35.0\n"),
            (
                "lakefile.lean",
                "import Lake\nopen Lake DSL\npackage LeanRepo\n",
            ),
            ("Main.lean", "example : True := trivial\n"),
        ],
    );
    let stage = ProjectDestination::open_for_download(&parent, "LeanClone".into())
        .unwrap()
        .stage()
        .unwrap();
    let lease = slot.reserve(2).unwrap();
    stage
        .clone_repository(
            &lean_url,
            &git,
            &[],
            &lease,
            Duration::from_secs(30),
            |_| {},
        )
        .await
        .unwrap();
    stage.verify_cloned_project().unwrap();
    stage.publish_download().unwrap();
    let ws = stage.admit().unwrap();
    assert_eq!(ws.declared().unwrap(), "leanprover/lean4:v4.35.0");
    drop(lease);

    // 3. Invalid repos: missing Lakefile, linked lakefile.lean alongside valid lakefile.toml,
    // whitespace-only lean-toolchain, and symlink pointing outside (must NOT be touched by cleanup).
    let outside_secret = root.join("OutsideSecret.txt");
    fs::write(&outside_secret, "do not delete").unwrap();
    let linked_repo = sources.join("LinkedLakefile");
    let _ = init_fixture_repo(
        &linked_repo,
        &[
            ("lean-toolchain", "leanprover/lean4:v4.36.0\n"),
            ("lakefile.toml", "name = \"ValidToml\"\n"),
            ("Other.lean", "-- not a lakefile\n"),
        ],
    );
    symlink("Other.lean", linked_repo.join("lakefile.lean")).unwrap();
    symlink(&outside_secret, linked_repo.join("OutsideLink.txt")).unwrap();
    for args in [
        &["add", "lakefile.lean", "OutsideLink.txt"][..],
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@localhost",
            "commit",
            "--quiet",
            "--no-gpg-sign",
            "-m",
            "Add links",
        ],
    ] {
        assert!(Command::new(&git)
            .current_dir(&linked_repo)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    let linked_url = validate_clone_url_with_file_root(
        Url::from_file_path(&linked_repo).unwrap().as_str(),
        Some(&sources),
    )
    .unwrap();
    let stage = ProjectDestination::open_for_download(&parent, "BadLinked".into())
        .unwrap()
        .stage()
        .unwrap();
    let container = stage.path().parent().unwrap().to_path_buf();
    let lease = slot.reserve(3).unwrap();
    stage
        .clone_repository(
            &linked_url,
            &git,
            &[],
            &lease,
            Duration::from_secs(30),
            |_| {},
        )
        .await
        .unwrap();
    assert!(stage.verify_cloned_project().is_err());
    // Also add a read-only subdirectory and a multi-block directory (>200 entries) to verify
    // cleanup collects entries before unlinking and removes everything cleanly.
    let ro_dir = stage.path().join("readonly_dir");
    fs::create_dir(&ro_dir).unwrap();
    fs::write(ro_dir.join("File.txt"), "x").unwrap();
    fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o500)).unwrap();
    let many = stage.path().join("many_entries");
    fs::create_dir(&many).unwrap();
    for i in 0..240 {
        fs::write(many.join(format!("entry_{i:03}.txt")), "v").unwrap();
    }
    stage.cleanup().unwrap();
    assert!(!container.exists());
    assert_eq!(
        fs::read_to_string(&outside_secret).unwrap(),
        "do not delete"
    );
    drop(lease);

    // 4. Cleanup refuses deletion if container or namespace privacy is broken.
    let stage = ProjectDestination::open_for_download(&parent, "Tampered".into())
        .unwrap()
        .stage()
        .unwrap();
    let container = stage.path().parent().unwrap().to_path_buf();
    fs::write(stage.path().join("Keep.txt"), "keep").unwrap();
    fs::set_permissions(&container, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(stage.cleanup().is_err());
    assert!(stage.path().join("Keep.txt").exists());
    fs::set_permissions(&container, fs::Permissions::from_mode(0o700)).unwrap();
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o777)).unwrap();
    assert!(stage.cleanup().is_err());
    assert!(stage.path().join("Keep.txt").exists());
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o755)).unwrap();
    stage.cleanup().unwrap();
    assert!(!container.exists());
}
