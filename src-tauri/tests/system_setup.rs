use iron_lean::{
    download_job::DownloadSlot,
    elan_manager::{ActiveSessionState, ElanEnvironment},
    system_setup::{
        install_apple_clt_with, install_elan_with, resolve_elan_home,
        resolve_xcode_select_from_override, uninstall_elan_with, update_elan_with,
        validate_archive_override_path, CltInstallOutcome, ElanInstallOutcome, ElanInstallSource,
        ElanUninstallOutcome, ElanUpdateOutcome,
    },
};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::Path,
    process::Command,
    thread,
    time::Duration,
};

fn build_tar_gz(archive_path: &Path, work_dir: &Path, args: &[&str]) {
    let status = Command::new("/usr/bin/tar")
        .arg("-czf")
        .arg(archive_path)
        .args(args)
        .current_dir(work_dir)
        .status()
        .unwrap();
    assert!(status.success(), "tar -czf failed");
}

#[test]
fn resolves_elan_home_and_validates_e2e_overrides_fail_closed() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    fs::create_dir(&home).unwrap();

    // Relative ELAN_HOME fails closed (must NEVER silently fall back to $HOME/.elan!).
    assert!(resolve_elan_home(Some("relative/elan".as_ref()), Some(home.as_os_str())).is_err());
    // Missing HOME when ELAN_HOME is unset fails closed.
    assert!(resolve_elan_home(None, None).is_err());
    // Empty ELAN_HOME falls back to absolute HOME/.elan.
    assert_eq!(
        resolve_elan_home(Some("".as_ref()), Some(home.as_os_str())).unwrap(),
        home.join(".elan")
    );
    // Absolute ELAN_HOME returns normalized path directly.
    let abs = dir.path().join("custom-elan");
    assert_eq!(
        resolve_elan_home(Some(abs.as_os_str()), Some(home.as_os_str())).unwrap(),
        abs
    );

    // E2E overrides fail closed on invalid/non-temp/symlink paths.
    assert!(resolve_xcode_select_from_override(Some("/usr/bin/xcode-select".as_ref())).is_err());
    assert!(resolve_xcode_select_from_override(Some("relative/tool".as_ref())).is_err());
    let stub = dir.path().join("xcode-stub");
    fs::write(&stub, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(resolve_xcode_select_from_override(Some(stub.as_os_str())).is_ok());
    let link_stub = dir.path().join("xcode-link");
    symlink(&stub, &link_stub).unwrap();
    assert!(resolve_xcode_select_from_override(Some(link_stub.as_os_str())).is_err());

    let archive = dir.path().join("ok.tar.gz");
    fs::write(&archive, b"fake").unwrap();
    assert!(validate_archive_override_path(&archive).is_ok());
    let link_archive = dir.path().join("link.tar.gz");
    symlink(&archive, &link_archive).unwrap();
    assert!(validate_archive_override_path(&link_archive).is_err());
    assert!(validate_archive_override_path(Path::new("/etc/hosts")).is_err());
}

#[test]
fn handles_apple_clt_already_installed_prompt_launched_and_failure() {
    let dir = tempfile::tempdir().unwrap();
    let dev_dir = dir.path().join("Dev");
    fs::create_dir_all(dev_dir.join("usr/bin")).unwrap();
    let git_stub = dev_dir.join("usr/bin/git");
    fs::write(&git_stub, "#!/bin/sh\nprintf 'git version 2.39.0\\n'\n").unwrap();
    fs::set_permissions(&git_stub, fs::Permissions::from_mode(0o700)).unwrap();

    let xcode_present = dir.path().join("xcode-present");
    fs::write(
        &xcode_present,
        format!(
            "#!/bin/sh\nif [ \"$1\" = '-p' ]; then printf '%s\\n' '{}'; exit 0; fi\nexit 99\n",
            dev_dir.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&xcode_present, fs::Permissions::from_mode(0o700)).unwrap();

    let slot = DownloadSlot::new();
    let res = install_apple_clt_with(1, &xcode_present, &slot).unwrap();
    assert!(matches!(res, CltInstallOutcome::AlreadyInstalled { .. }));

    // Missing CLT -> invokes --install and returns PromptLaunched.
    let install_marker = dir.path().join("install-called");
    let xcode_missing = dir.path().join("xcode-missing");
    fs::write(
        &xcode_missing,
        format!(
            "#!/bin/sh\nif [ \"$1\" = '-p' ]; then exit 2; fi\nif [ \"$1\" = '--install' ]; then printf 'ok' > '{}'; printf 'xcode-select: note: install requested\\n' >&2; exit 0; fi\nexit 1\n",
            install_marker.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&xcode_missing, fs::Permissions::from_mode(0o700)).unwrap();

    let launched = install_apple_clt_with(2, &xcode_missing, &slot).unwrap();
    assert!(matches!(launched, CltInstallOutcome::PromptLaunched { .. }));
    assert!(install_marker.exists());

    // Failing --install returns bounded error.
    let xcode_fail = dir.path().join("xcode-fail");
    fs::write(
        &xcode_fail,
        "#!/bin/sh\nif [ \"$1\" = '-p' ]; then exit 2; fi\nprintf 'install failed\\n' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&xcode_fail, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(install_apple_clt_with(3, &xcode_fail, &slot).is_err());
}

#[test]
fn verifies_elan_archive_strictly_installs_cleanly_and_checks_curl_hardening() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let elan_home = dir.path().join("elan-home");
    fs::create_dir(&home).unwrap();

    let env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: Some(home.clone().into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    let slot = DownloadSlot::new();

    // 1. Rejects malicious archives BEFORE extraction (multiple entries, wrong name, symlink, trailing space).
    let bad_work = dir.path().join("bad-work");
    fs::create_dir(&bad_work).unwrap();
    fs::write(bad_work.join("elan-init"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::write(bad_work.join("extra"), "x").unwrap();
    let multi_tar = dir.path().join("multi.tar.gz");
    build_tar_gz(&multi_tar, &bad_work, &["elan-init", "extra"]);
    assert!(install_elan_with(
        1,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(multi_tar),
        |_| {},
    )
    .is_err());

    let wrong_tar = dir.path().join("wrong.tar.gz");
    build_tar_gz(&wrong_tar, &bad_work, &["extra"]);
    assert!(install_elan_with(
        2,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(wrong_tar),
        |_| {},
    )
    .is_err());

    let link_work = dir.path().join("link-work");
    fs::create_dir(&link_work).unwrap();
    symlink("/etc/passwd", link_work.join("elan-init")).unwrap();
    let sym_tar = dir.path().join("sym.tar.gz");
    build_tar_gz(&sym_tar, &link_work, &["elan-init"]);
    assert!(install_elan_with(
        3,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(sym_tar),
        |_| {},
    )
    .is_err());

    let space_work = dir.path().join("space-work");
    fs::create_dir(&space_work).unwrap();
    fs::write(space_work.join("elan-init "), "bad").unwrap();
    let space_tar = dir.path().join("space.tar.gz");
    build_tar_gz(&space_tar, &space_work, &["elan-init "]);
    assert!(install_elan_with(
        4,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(space_tar),
        |_| {},
    )
    .is_err());

    // 2. Valid archive installs stub elan-init with `-y --default-toolchain none` into disposable ELAN_HOME!
    let good_work = dir.path().join("good-work");
    fs::create_dir(&good_work).unwrap();
    let args_log = dir.path().join("elan-init-args.log");
    fs::write(
        good_work.join("elan-init"),
        format!(
            r#"#!/bin/sh
printf '%s\n' "$*" > '{args_log}'
mkdir -p "$ELAN_HOME/bin"
cat <<'EOS' > "$ELAN_HOME/bin/elan"
#!/bin/sh
if [ "$1" = '--version' ]; then printf 'elan 4.4.0 (installed)\n'; exit 0; fi
exit 0
EOS
chmod 700 "$ELAN_HOME/bin/elan"
exit 0
"#,
            args_log = args_log.display()
        ),
    )
    .unwrap();
    fs::set_permissions(
        good_work.join("elan-init"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let good_tar = dir.path().join("good.tar.gz");
    build_tar_gz(&good_tar, &good_work, &["elan-init"]);

    // Verify hardened curl invocation via CustomCurl source (checks --disable first, --no-netrc, env_clear stripping host USER/CARGO_MANIFEST_DIR/CURL_HOME, HOME=/var/empty, LC_ALL=C)!
    let curl_log = dir.path().join("curl-check.log");
    let fake_curl = dir.path().join("fake-curl");
    fs::write(
        &fake_curl,
        format!(
            r#"#!/bin/sh
printf 'FIRST=%s\nHOME=%s\nLC_ALL=%s\nUSER=%s\nCARGO_MANIFEST_DIR=%s\nCURL_HOME=%s\nALL=%s\n' "$1" "$HOME" "$LC_ALL" "$USER" "$CARGO_MANIFEST_DIR" "$CURL_HOME" "$*" > '{curl_log}'
/bin/cat '{good_tar}'
"#,
            curl_log = curl_log.display(),
            good_tar = good_tar.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&fake_curl, fs::Permissions::from_mode(0o700)).unwrap();

    let installed = install_elan_with(
        5,
        &[],
        &env,
        &slot,
        ElanInstallSource::CurlBinary(fake_curl),
        |_| {},
    )
    .unwrap();
    match installed {
        ElanInstallOutcome::Completed {
            version,
            elan_home: out_home,
        } => {
            assert_eq!(version, "4.4.0");
            assert_eq!(out_home, elan_home.to_string_lossy());
        }
        other => panic!("expected Completed, got {other:?}"),
    }
    let curl_meta = fs::read_to_string(&curl_log).unwrap();
    assert!(curl_meta.contains("FIRST=--disable"));
    assert!(curl_meta.contains("HOME=/var/empty"));
    assert!(curl_meta.contains("LC_ALL=C"));
    assert!(curl_meta.contains("USER=\n"));
    assert!(curl_meta.contains("CARGO_MANIFEST_DIR=\n"));
    assert!(curl_meta.contains("CURL_HOME=\n"));
    assert!(curl_meta.contains("--no-netrc"));
    let init_args = fs::read_to_string(&args_log).unwrap();
    assert_eq!(init_args.trim(), "-y --default-toolchain none");

    // 3. Re-running when already installed returns AlreadyInstalled without re-downloading.
    let again = install_elan_with(
        6,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(good_tar),
        |_| {},
    )
    .unwrap();
    assert!(matches!(again, ElanInstallOutcome::AlreadyInstalled { .. }));
}

#[test]
fn guards_update_and_uninstall_elan_against_external_installs_live_sessions_and_dangerous_paths() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let elan_home = dir.path().join("elan-home");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(elan_home.join("bin")).unwrap();

    let ver_file = dir.path().join("elan-ver");
    let started_file = dir.path().join("started");
    let grandchild_pid = dir.path().join("gpid");
    let hang_flag = dir.path().join("hang");
    fs::write(&ver_file, "3.1.1").unwrap();

    fs::write(
        elan_home.join("bin/elan"),
        format!(
            r#"#!/bin/sh
if [ "$1" = '--version' ]; then
  v=$(cat '{ver_file}')
  printf 'elan %s (stub)\n' "$v"
  exit 0
fi
if [ "$1" = 'self' ] && [ "$2" = 'update' ]; then
  if [ -f '{hang_flag}' ]; then
    sh -c 'sleep 30' &
    printf '%s\n' "$!" > '{grandchild_pid}'
    printf '1' > '{started_file}'
    wait
    exit 0
  fi
  printf '4.4.0' > '{ver_file}'
  printf 'info: elan updated to 4.4.0\n'
  exit 0
fi
if [ "$1" = 'self' ] && [ "$2" = 'uninstall' ] && [ "$3" = '-y' ]; then
  rm -rf "$ELAN_HOME"
  exit 0
fi
exit 1
"#,
            ver_file = ver_file.display(),
            hang_flag = hang_flag.display(),
            grandchild_pid = grandchild_pid.display(),
            started_file = started_file.display(),
        ),
    )
    .unwrap();
    fs::set_permissions(
        elan_home.join("bin/elan"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();

    let env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: Some(home.clone().into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    let slot = DownloadSlot::new();

    // 1. Externally managed Elan (e.g., Homebrew outside ELAN_HOME/bin) is refused for update & uninstall.
    let brew_bin = dir.path().join("brew/bin");
    fs::create_dir_all(&brew_bin).unwrap();
    fs::write(brew_bin.join("elan"), "#!/bin/sh\nprintf 'elan 4.4.0\\n'\n").unwrap();
    fs::set_permissions(brew_bin.join("elan"), fs::Permissions::from_mode(0o700)).unwrap();
    let empty_elan = dir.path().join("empty-elan");
    let ext_env = ElanEnvironment {
        elan_home: Some(empty_elan.clone().into_os_string()),
        home: Some(home.clone().into_os_string()),
        path: Some(format!("{}:/usr/bin:/bin", brew_bin.display()).into()),
    };
    assert!(update_elan_with(
        1,
        &[],
        &ext_env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());
    assert!(uninstall_elan_with(
        2,
        empty_elan.to_string_lossy().into_owned(),
        &[],
        &ext_env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());

    // 2. Active server or busy Lake refuses update_elan and uninstall_elan.
    assert!(update_elan_with(
        3,
        &[],
        &env,
        &slot,
        || ActiveSessionState::Running("leanprover/lean4:v4.36.0".into()),
        || false,
        |_| {},
    )
    .is_err());
    assert!(update_elan_with(
        4,
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || true,
        |_| {},
    )
    .is_err());

    // 3. Updating outdated Elan 3.1.1 -> 4.4.0 succeeds!
    let updated = update_elan_with(
        5,
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .unwrap();
    match updated {
        ElanUpdateOutcome::Completed {
            before_version,
            after_version,
        } => {
            assert_eq!(before_version, "3.1.1");
            assert_eq!(after_version, "4.4.0");
        }
        ElanUpdateOutcome::Cancelled => panic!("unexpected cancel"),
    }

    // 4. Live cancellation of update_elan kills grandchild process group.
    fs::write(&hang_flag, "1").unwrap();
    let slot_bg = slot.clone();
    let env_bg = env.clone();
    let handle = thread::spawn(move || {
        update_elan_with(
            6,
            &[],
            &env_bg,
            &slot_bg,
            || ActiveSessionState::Idle,
            || false,
            |_| {},
        )
    });
    for _ in 0..100 {
        if started_file.exists() {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    let gpid: libc::pid_t = fs::read_to_string(&grandchild_pid)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    slot.cancel(6);
    assert!(matches!(
        handle.join().unwrap().unwrap(),
        ElanUpdateOutcome::Cancelled
    ));
    let mut alive = true;
    for _ in 0..40 {
        if unsafe { libc::kill(gpid, 0) } != 0 {
            alive = false;
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    assert!(!alive, "grandchild pid {gpid} should have been reaped");
    fs::remove_file(&hang_flag).unwrap();

    // 5. Uninstall rejects mismatched expected_elan_home, dangerous $HOME target, and active server; succeeds on exact match!
    assert!(uninstall_elan_with(
        7,
        "/tmp/wrong-elan".into(),
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());

    let danger_env = ElanEnvironment {
        elan_home: Some(home.clone().into_os_string()),
        home: Some(home.clone().into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    assert!(uninstall_elan_with(
        8,
        home.to_string_lossy().into_owned(),
        &[],
        &danger_env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());

    assert!(uninstall_elan_with(
        9,
        elan_home.to_string_lossy().into_owned(),
        &[],
        &env,
        &slot,
        || ActiveSessionState::Starting,
        || false,
        |_| {},
    )
    .is_err());

    let removed = uninstall_elan_with(
        10,
        elan_home.to_string_lossy().into_owned(),
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .unwrap();
    assert!(matches!(removed, ElanUninstallOutcome::Completed { .. }));
    assert!(!elan_home.exists());
}

#[test]
fn rejects_zip_bomb_hardlink_oversized_curl_and_handles_symlinked_elan_home_and_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let elan_home = dir.path().join("elan-home");
    fs::create_dir(&home).unwrap();
    let env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: Some(home.clone().into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    let slot = DownloadSlot::new();

    // 1. Zip bomb: 65 MiB of zeros compresses to ~65 KiB .tar.gz, rejected mid-stream on tar -xOzf!
    let bomb_work = dir.path().join("bomb-work");
    fs::create_dir(&bomb_work).unwrap();
    let bomb_file = bomb_work.join("elan-init");
    let f = fs::File::create(&bomb_file).unwrap();
    f.set_len(65 * 1024 * 1024).unwrap();
    drop(f);
    let bomb_tar = dir.path().join("bomb.tar.gz");
    build_tar_gz(&bomb_tar, &bomb_work, &["elan-init"]);
    let bomb_err = install_elan_with(
        1,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(bomb_tar),
        |_| {},
    )
    .unwrap_err();
    assert!(bomb_err.contains("maximum size limit"), "got: {bomb_err}");

    // 2. Directory entry named `elan-init` rejected by tar -tvzf `b'-'` regular-file check.
    let dir_work = dir.path().join("dir-work");
    fs::create_dir_all(dir_work.join("elan-init")).unwrap();
    let dir_tar = dir.path().join("dir.tar.gz");
    build_tar_gz(&dir_tar, &dir_work, &["elan-init"]);
    assert!(install_elan_with(
        2,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(dir_tar),
        |_| {},
    )
    .is_err());

    // 3. Oversized chunked curl stdout (> 64 MiB) rejected mid-stream before SIGPIPE exit error!
    let big_curl = dir.path().join("big-curl");
    fs::write(
        &big_curl,
        "#!/bin/sh\ndd if=/dev/zero bs=1048576 count=66 2>/dev/null\n",
    )
    .unwrap();
    fs::set_permissions(&big_curl, fs::Permissions::from_mode(0o700)).unwrap();
    let curl_err = install_elan_with(
        3,
        &[],
        &env,
        &slot,
        ElanInstallSource::CurlBinary(big_curl),
        |_| {},
    )
    .unwrap_err();
    assert!(curl_err.contains("maximum size limit"), "got: {curl_err}");

    // 4. Early cancellation on install_elan_with.
    slot.cancel(4);
    let early = install_elan_with(
        4,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(dir.path().join("unused.tar.gz")),
        |_| {},
    )
    .unwrap();
    assert!(matches!(early, ElanInstallOutcome::Cancelled));

    // 5. Symlinked ELAN_HOME passes verify_self_managed_elan and uninstall_elan_with cleanly.
    let real_elan = dir.path().join("real-elan");
    let link_elan = dir.path().join("link-elan");
    fs::create_dir_all(real_elan.join("bin")).unwrap();
    fs::write(
        real_elan.join("bin/elan"),
        "#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf 'elan 4.4.0\\n'; exit 0; fi\nif [ \"$1\" = 'self' ] && [ \"$2\" = 'uninstall' ] && [ \"$3\" = '-y' ]; then rm -f \"$ELAN_HOME\"; exit 0; fi\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(
        real_elan.join("bin/elan"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    symlink(&real_elan, &link_elan).unwrap();

    let sym_env = ElanEnvironment {
        elan_home: Some(link_elan.clone().into_os_string()),
        home: Some(home.into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    let res = uninstall_elan_with(
        5,
        link_elan.to_string_lossy().into_owned(),
        &[],
        &sym_env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .unwrap();
    assert!(matches!(res, ElanUninstallOutcome::Completed { .. }));
    assert!(!link_elan.exists());
    assert!(real_elan.exists());
}

#[test]
fn rejects_traversal_abs_hardlink_fifo_dangerous_uninstall_and_verifies_mid_run_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let elan_home = dir.path().join("elan-home");
    fs::create_dir(&home).unwrap();
    let env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: Some(home.clone().into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    let slot = DownloadSlot::new();

    // 1. Direct install_elan_with rejects relative ELAN_HOME.
    let rel_env = ElanEnvironment {
        elan_home: Some("relative/elan".into()),
        home: Some(home.clone().into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    assert!(install_elan_with(
        1,
        &[],
        &rel_env,
        &slot,
        ElanInstallSource::LocalArchive(dir.path().join("nope.tar.gz")),
        |_| {},
    )
    .is_err());

    // 2. Rejects traversal (`../elan-init`), absolute path (`/tmp/...`), hardlink, and FIFO archives!
    let sub_work = dir.path().join("sub/nested");
    fs::create_dir_all(&sub_work).unwrap();
    let parent_file = dir.path().join("sub/elan-init");
    fs::write(&parent_file, "#!/bin/sh\nexit 0\n").unwrap();
    let trav_tar = dir.path().join("trav.tar.gz");
    build_tar_gz(&trav_tar, &sub_work, &["-P", "../elan-init"]);
    assert!(install_elan_with(
        2,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(trav_tar),
        |_| {},
    )
    .is_err());

    let abs_tar = dir.path().join("abs.tar.gz");
    build_tar_gz(&abs_tar, &sub_work, &["-P", parent_file.to_str().unwrap()]);
    assert!(install_elan_with(
        3,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(abs_tar),
        |_| {},
    )
    .is_err());

    let hard_work = dir.path().join("hard-work");
    fs::create_dir(&hard_work).unwrap();
    fs::write(hard_work.join("orig"), "x").unwrap();
    fs::hard_link(hard_work.join("orig"), hard_work.join("elan-init")).unwrap();
    let hard_tar = dir.path().join("hard.tar.gz");
    build_tar_gz(&hard_tar, &hard_work, &["orig", "elan-init"]);
    assert!(install_elan_with(
        4,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(hard_tar),
        |_| {},
    )
    .is_err());

    let fifo_work = dir.path().join("fifo-work");
    fs::create_dir(&fifo_work).unwrap();
    let fifo_path = fifo_work.join("elan-init");
    assert!(Command::new("/usr/bin/mkfifo")
        .arg(&fifo_path)
        .status()
        .unwrap()
        .success());
    let fifo_tar = dir.path().join("fifo.tar.gz");
    build_tar_gz(&fifo_tar, &fifo_work, &["elan-init"]);
    assert!(install_elan_with(
        5,
        &[],
        &env,
        &slot,
        ElanInstallSource::LocalArchive(fifo_tar),
        |_| {},
    )
    .is_err());

    // 3. Mid-execution cancellation of install_elan_with (during elan-init) reaps grandchild PGID!
    let hang_work = dir.path().join("hang-init");
    fs::create_dir(&hang_work).unwrap();
    let gpid_file = dir.path().join("init-gpid");
    let started_file = dir.path().join("init-started");
    fs::write(
        hang_work.join("elan-init"),
        format!(
            "#!/bin/sh\nsh -c 'sleep 30' &\nprintf '%s\\n' \"$!\" > '{}'\nprintf '1' > '{}'\nwait\n",
            gpid_file.display(),
            started_file.display()
        ),
    )
    .unwrap();
    fs::set_permissions(
        hang_work.join("elan-init"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let hang_tar = dir.path().join("hang-init.tar.gz");
    build_tar_gz(&hang_tar, &hang_work, &["elan-init"]);

    let slot_i = slot.clone();
    let env_i = env.clone();
    let i_handle = thread::spawn(move || {
        install_elan_with(
            6,
            &[],
            &env_i,
            &slot_i,
            ElanInstallSource::LocalArchive(hang_tar),
            |_| {},
        )
    });
    for _ in 0..100 {
        if started_file.exists() {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    let init_gpid: libc::pid_t = fs::read_to_string(&gpid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    slot.cancel(6);
    assert!(matches!(
        i_handle.join().unwrap().unwrap(),
        ElanInstallOutcome::Cancelled
    ));
    let mut alive = true;
    for _ in 0..40 {
        if unsafe { libc::kill(init_gpid, 0) } != 0 {
            alive = false;
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    assert!(
        !alive,
        "install_elan grandchild pid {init_gpid} should be killed"
    );

    // 4. Direct uninstall_elan_with rejects `/`, `/usr`, lake_busy: true, and returns partial-removal notice on cancel!
    let root_env = ElanEnvironment {
        elan_home: Some("/".into()),
        home: Some(home.clone().into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    assert!(uninstall_elan_with(
        7,
        "/".into(),
        &[],
        &root_env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());

    let usr_env = ElanEnvironment {
        elan_home: Some("/usr".into()),
        home: Some(home.clone().into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    assert!(uninstall_elan_with(
        8,
        "/usr".into(),
        &[],
        &usr_env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());

    fs::create_dir_all(elan_home.join("bin")).unwrap();
    let un_started = dir.path().join("un-started");
    fs::write(
        elan_home.join("bin/elan"),
        format!(
            "#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf 'elan 4.4.0\\n'; exit 0; fi\nprintf '1' > '{}'\nsleep 30\n",
            un_started.display()
        ),
    )
    .unwrap();
    fs::set_permissions(
        elan_home.join("bin/elan"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();

    assert!(uninstall_elan_with(
        9,
        elan_home.to_string_lossy().into_owned(),
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || true,
        |_| {},
    )
    .is_err());

    let slot_u = slot.clone();
    let env_u = env.clone();
    let eh_str = elan_home.to_string_lossy().into_owned();
    let u_handle = thread::spawn(move || {
        uninstall_elan_with(
            10,
            eh_str,
            &[],
            &env_u,
            &slot_u,
            || ActiveSessionState::Idle,
            || false,
            |_| {},
        )
    });
    for _ in 0..100 {
        if un_started.exists() {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    slot.cancel(10);
    match u_handle.join().unwrap().unwrap() {
        ElanUninstallOutcome::Cancelled { message } => {
            assert!(message.contains("may have been partially removed"));
        }
        ElanUninstallOutcome::Completed { .. } => panic!("expected cancelled"),
    }
}
