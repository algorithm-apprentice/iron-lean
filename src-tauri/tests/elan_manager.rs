use iron_lean::{
    download_job::DownloadSlot,
    elan_manager::{
        inspect_elan_toolchains_with, set_default_toolchain_with, uninstall_toolchains_with,
        update_release_channel_with, validate_toolchain_name, ActiveSessionState,
        ChannelUpdateOutcome, DefaultTarget, DefaultToolchainOutcome, ElanEnvironment,
        ElanJobEvent, ReleaseChannel, ToolchainUsage, UninstallOutcome,
    },
};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

fn real_elan_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    let p = PathBuf::from(home).join(".elan/bin/elan");
    p.is_file().then_some(p)
}

#[test]
fn validates_toolchain_names_strictly_and_rejects_reserved_channels_in_exact() {
    assert!(validate_toolchain_name("leanprover/lean4:v4.36.0").is_ok());
    assert!(validate_toolchain_name("my-local_build.1").is_ok());

    for bad in [
        "",
        "-flag",
        "--help",
        "/abs",
        "trailing/",
        "a\\b",
        ".",
        "..",
        "a/../b",
        "a/./b",
        "a//b",
        "bad name",
        "bad\nname",
        "bad\u{202e}bidi",
        &"x".repeat(129),
    ] {
        assert!(
            validate_toolchain_name(bad).is_err(),
            "expected rejection for {bad:?}"
        );
    }
}

#[test]
fn inspects_real_elan_4_with_symlinked_home_gc_classification_and_active_session() {
    let Some(real_elan) = real_elan_path() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let real_home = dir.path().join("real-elan");
    let link_home = dir.path().join("linked-elan");
    fs::create_dir_all(real_home.join("bin")).unwrap();
    fs::create_dir_all(real_home.join("toolchains")).unwrap();
    symlink(&real_elan, real_home.join("bin/elan")).unwrap();
    symlink(&real_home, &link_home).unwrap();

    // Populate two lightweight fake toolchain directories + one linked local build.
    let tc1 = real_home.join("toolchains/leanprover--lean4---v4.36.0");
    let tc2 = real_home.join("toolchains/leanprover--lean4---v4.35.0");
    let local_src = dir.path().join("local-lean-build");
    fs::create_dir_all(tc1.join("bin")).unwrap();
    fs::create_dir_all(tc2.join("bin")).unwrap();
    fs::create_dir_all(local_src.join("bin")).unwrap();
    symlink(&local_src, real_home.join("toolchains/my-custom")).unwrap();
    fs::write(
        real_home.join("settings.toml"),
        "default_toolchain = \"leanprover/lean4:v4.36.0\"\nversion = \"12\"\n",
    )
    .unwrap();

    let env = ElanEnvironment {
        elan_home: Some(link_home.clone().into_os_string()),
        home: Some(dir.path().as_os_str().to_owned()),
        path: Some("/usr/bin:/bin".into()),
    };

    // include_usage = false skips gc and lists all 3 installed toolchains.
    let fast = inspect_elan_toolchains_with(false, &[], ActiveSessionState::Idle, &env).unwrap();
    assert!(fast.elan_version.starts_with("4."));
    assert_eq!(fast.installed.len(), 3);
    assert_eq!(
        fast.default_toolchain.as_ref().unwrap().display,
        "leanprover/lean4:v4.36.0"
    );
    assert!(fast.default_toolchain.as_ref().unwrap().channel.is_none());

    // include_usage = true runs real `elan toolchain gc --json` and merges active session state.
    // Pretend v4.35.0 (which gc calls unused!) is active in the current Iron Lean session.
    let with_usage = inspect_elan_toolchains_with(
        true,
        &[],
        ActiveSessionState::Running("leanprover/lean4:v4.35.0".into()),
        &env,
    )
    .unwrap();
    let e436 = with_usage
        .installed
        .iter()
        .find(|e| e.name == "leanprover/lean4:v4.36.0")
        .unwrap();
    assert!(e436.is_default);
    assert_eq!(e436.usage, ToolchainUsage::InUse);

    let e435 = with_usage
        .installed
        .iter()
        .find(|e| e.name == "leanprover/lean4:v4.35.0")
        .unwrap();
    assert!(e435.active_in_session);
    assert_eq!(e435.usage, ToolchainUsage::InUse);
    assert!(e435
        .used_by
        .iter()
        .any(|u| u.contains("Active Iron Lean session")));

    let custom = with_usage
        .installed
        .iter()
        .find(|e| e.name == "my-custom")
        .unwrap();
    assert!(custom.is_linked);
    assert_eq!(custom.usage, ToolchainUsage::Custom);

    // Real Elan 4 switch to installed exact toolchain with allow_install = false succeeds!
    let slot = DownloadSlot::new();
    let outcome = set_default_toolchain_with(
        1,
        DefaultTarget::Exact {
            version: "leanprover/lean4:v4.35.0".into(),
        },
        false,
        &[],
        &env,
        &slot,
        |_| {},
    )
    .unwrap();
    assert!(matches!(outcome, DefaultToolchainOutcome::Completed { .. }));
    let after = inspect_elan_toolchains_with(false, &[], ActiveSessionState::Idle, &env).unwrap();
    assert_eq!(
        after.default_toolchain.as_ref().unwrap().display,
        "leanprover/lean4:v4.35.0"
    );

    // Real Elan 4 uninstall removes only selected installed toolchain and refuses active-session / busy-lake.
    let lake_slot = DownloadSlot::new();
    let _lake_guard = lake_slot.reserve_checked(1).unwrap();
    assert!(uninstall_toolchains_with(
        2,
        vec!["leanprover/lean4:v4.36.0".into()],
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || lake_slot.is_busy(),
        |_| {},
    )
    .is_err());
    drop(_lake_guard);

    assert!(uninstall_toolchains_with(
        3,
        vec!["leanprover/lean4:v4.36.0".into()],
        &[],
        &env,
        &slot,
        || ActiveSessionState::Running("leanprover/lean4:v4.36.0".into()),
        || false,
        |_| {},
    )
    .is_err());

    let removed = uninstall_toolchains_with(
        4,
        vec![
            "leanprover/lean4:v4.36.0".into(),
            "leanprover/lean4:v4.36.0".into(),
        ],
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .unwrap();
    match removed {
        UninstallOutcome::Completed {
            removed, remaining, ..
        } => {
            assert_eq!(removed, vec!["leanprover/lean4:v4.36.0".to_owned()]);
            assert_eq!(remaining, 2);
        }
        UninstallOutcome::Cancelled { .. } => panic!("unexpected cancel"),
    }
    assert!(!tc1.exists());
    assert!(tc2.exists());
    assert!(local_src.exists());
}

#[test]
fn enforces_consent_reserved_names_two_step_rollback_offline_fallback_and_pgid_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let elan_home = dir.path().join("elan");
    let tc1 = elan_home.join("toolchains/leanprover--lean4---v4.36.0");
    let fake_stable = elan_home.join("toolchains/stable");
    fs::create_dir_all(elan_home.join("bin")).unwrap();
    fs::create_dir_all(&tc1).unwrap();
    fs::create_dir_all(&fake_stable).unwrap();

    let log_file = dir.path().join("elan.log");
    let dump_json = serde_json::json!({
        "elan_version": { "current": "4.4.0", "newest": { "Err": "offline" } },
        "toolchains": {
            "installed": [
                { "resolved_name": "leanprover/lean4:v4.36.0", "path": tc1 },
                { "resolved_name": "stable", "path": fake_stable }
            ],
            "default": {
                "unresolved": { "Local": { "name": "my-local" } },
                "resolved": { "live": { "Ok": "leanprover/lean4:v4.36.0" }, "cached": "leanprover/lean4:v4.36.0" }
            },
            "active_override": null,
            "resolved_active": { "live": { "Ok": "leanprover/lean4:v4.36.0" }, "cached": "leanprover/lean4:v4.36.0" }
        }
    });

    let script = format!(
        r#"#!/bin/sh
printf '%s\n' "$*" >> '{log}'
if [ "$1" = '--version' ]; then printf 'elan 4.4.0 (stub)\n'; exit 0; fi
if [ "$1" = 'dump-state' ] && [ "$2" = '--no-net' ]; then printf '%s\n' '{dump}'; exit 0; fi
if [ "$1" = 'toolchain' ] && [ "$2" = 'install' ]; then
  if [ -f '{fail_install}' ]; then
    printf 'error: simulated download failure\n' >&2
    exit 1
  fi
  if [ -f '{offline_warn}' ]; then
    printf 'downloading...\rprogress 50%%\r' >&2
    printf 'warning: failed to query latest release, using existing version\n' >&2
    exit 0
  fi
  if [ -f '{hang_install}' ]; then
    sh -c 'sleep 30' &
    printf '%s\n' "$!" > '{grandchild_pid}'
    wait
    exit 0
  fi
  exit 0
fi
if [ "$1" = 'default' ]; then exit 0; fi
exit 1
"#,
        log = log_file.display(),
        dump = dump_json.to_string().replace('\'', "'\"'\"'"),
        fail_install = dir.path().join("fail-install").display(),
        offline_warn = dir.path().join("offline-warn").display(),
        hang_install = dir.path().join("hang-install").display(),
        grandchild_pid = dir.path().join("grandchild.pid").display(),
    );
    fs::write(elan_home.join("bin/elan"), script).unwrap();
    fs::set_permissions(
        elan_home.join("bin/elan"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();

    let env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: Some(dir.path().as_os_str().to_owned()),
        path: Some("/usr/bin:/bin".into()),
    };
    let slot = DownloadSlot::new();

    // 1. Local { name } object schema parses cleanly.
    let inv = inspect_elan_toolchains_with(false, &[], ActiveSessionState::Idle, &env).unwrap();
    assert_eq!(inv.default_toolchain.as_ref().unwrap().display, "my-local");

    // 2. Rejects reserved channel name "stable" via Exact even though "stable" is in installed!
    assert!(set_default_toolchain_with(
        1,
        DefaultTarget::Exact {
            version: "stable".into()
        },
        false,
        &[],
        &env,
        &slot,
        |_| {},
    )
    .is_err());

    // 3. Rejects Channel and uninstalled Exact when allow_install == false.
    assert!(set_default_toolchain_with(
        2,
        DefaultTarget::Channel {
            channel: ReleaseChannel::Stable
        },
        false,
        &[],
        &env,
        &slot,
        |_| {},
    )
    .is_err());
    assert!(set_default_toolchain_with(
        3,
        DefaultTarget::Exact {
            version: "v4.34.0".into()
        },
        false,
        &[],
        &env,
        &slot,
        |_| {},
    )
    .is_err());

    // 4. Two-step rollback: when install fails, `elan default` is NOT executed!
    fs::write(dir.path().join("fail-install"), "1").unwrap();
    let _ = fs::remove_file(&log_file);
    assert!(set_default_toolchain_with(
        4,
        DefaultTarget::Exact {
            version: "v4.34.0".into()
        },
        true,
        &[],
        &env,
        &slot,
        |_| {},
    )
    .is_err());
    let log_after_fail = fs::read_to_string(&log_file).unwrap();
    assert!(log_after_fail.contains("toolchain install -- leanprover/lean4:v4.34.0"));
    assert!(!log_after_fail.contains("default --"));
    fs::remove_file(dir.path().join("fail-install")).unwrap();

    // 5. Two-step success: install then default!
    let _ = fs::remove_file(&log_file);
    let ok = set_default_toolchain_with(
        5,
        DefaultTarget::Channel {
            channel: ReleaseChannel::Stable,
        },
        true,
        &[],
        &env,
        &slot,
        |_| {},
    )
    .unwrap();
    assert!(matches!(ok, DefaultToolchainOutcome::Completed { .. }));
    let log_ok = fs::read_to_string(&log_file).unwrap();
    assert!(log_ok.contains("toolchain install -- stable"));
    assert!(log_ok.contains("default -- stable"));

    // 6. update_release_channel detects offline fallback and separates \r progress vs \n output!
    fs::write(dir.path().join("offline-warn"), "1").unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let ev_clone = Arc::clone(&events);
    let ch =
        update_release_channel_with(6, ReleaseChannel::Stable, &[], &env, &slot, move |event| {
            ev_clone.lock().unwrap().push(event)
        })
        .unwrap();
    match ch {
        ChannelUpdateOutcome::Completed {
            offline_fallback, ..
        } => assert!(offline_fallback),
        ChannelUpdateOutcome::Cancelled => panic!("unexpected cancel"),
    }
    let captured = events.lock().unwrap();
    assert!(captured
        .iter()
        .any(|e| matches!(e, ElanJobEvent::Progress { .. })));
    assert!(captured
        .iter()
        .any(|e| matches!(e, ElanJobEvent::Output { line } if line.contains("failed to query latest release"))));
    assert!(!captured
        .iter()
        .any(|e| matches!(e, ElanJobEvent::Output { line } if line.contains("downloading"))));
    fs::remove_file(dir.path().join("offline-warn")).unwrap();

    // 7. Live cancellation reaps child process group including grandchild, and reserve_internal does not advance latest!
    let internal = slot.reserve_internal().unwrap();
    assert!(slot.is_busy());
    assert!(slot.reserve_checked(7).is_err());
    drop(internal);
    assert!(!slot.is_busy());

    fs::write(dir.path().join("hang-install"), "1").unwrap();
    let slot_bg = slot.clone();
    let env_bg = env.clone();
    let handle = thread::spawn(move || {
        update_release_channel_with(7, ReleaseChannel::Beta, &[], &env_bg, &slot_bg, |_| {})
    });
    let gpid_path = dir.path().join("grandchild.pid");
    let mut gpid = None;
    for _ in 0..100 {
        if let Ok(text) = fs::read_to_string(&gpid_path) {
            if let Ok(pid) = text.trim().parse::<libc::pid_t>() {
                gpid = Some(pid);
                break;
            }
        }
        thread::sleep(Duration::from_millis(30));
    }
    let gpid = gpid.expect("grandchild pid recorded");
    slot.cancel(7);
    let res = handle.join().unwrap().unwrap();
    assert!(matches!(res, ChannelUpdateOutcome::Cancelled));
    // Verify grandchild process was reaped/killed by process-group SIGKILL.
    let mut alive = true;
    for _ in 0..40 {
        if unsafe { libc::kill(gpid, 0) } != 0 {
            alive = false;
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    assert!(!alive, "grandchild pid {gpid} should have been killed");
}

#[test]
fn covers_limits_versions_channels_gc_precedence_uninstall_guards_and_early_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let elan_home = dir.path().join("elan");
    fs::create_dir_all(elan_home.join("bin")).unwrap();

    // 1. Missing Elan fails clearly; relative ELAN_HOME and relative env_path_extensions are ignored.
    let empty_dir = dir.path().join("empty");
    fs::create_dir_all(&empty_dir).unwrap();
    let missing_env = ElanEnvironment {
        elan_home: Some("relative/elan".into()),
        home: Some(empty_dir.into_os_string()),
        path: Some("/usr/bin:/bin".into()),
    };
    let err = inspect_elan_toolchains_with(
        false,
        &["relative/bin".into()],
        ActiveSessionState::Idle,
        &missing_env,
    )
    .unwrap_err();
    assert!(err.contains("Elan is not installed"), "got: {err}");

    // 2. Outdated Elan < 4.0.0 rejected.
    fs::write(
        elan_home.join("bin/elan"),
        "#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf 'elan 3.1.1 (old)\\n'; exit 0; fi\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(
        elan_home.join("bin/elan"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let env = ElanEnvironment {
        elan_home: Some(elan_home.clone().into_os_string()),
        home: Some(dir.path().as_os_str().to_owned()),
        path: Some("/usr/bin:/bin".into()),
    };
    let old_err =
        inspect_elan_toolchains_with(false, &[], ActiveSessionState::Idle, &env).unwrap_err();
    assert!(old_err.contains("outdated"), "got: {old_err}");

    // 3. Oversized stdout (> 256 KiB) triggers explicit size-limit error even if child receives SIGPIPE.
    fs::write(
        elan_home.join("bin/elan"),
        "#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf 'elan 4.4.0\\n'; exit 0; fi\nif [ \"$1\" = 'dump-state' ]; then dd if=/dev/zero bs=1024 count=400 2>/dev/null | tr '\\0' 'a'; exit 0; fi\nexit 1\n",
    )
    .unwrap();
    let cap_err =
        inspect_elan_toolchains_with(false, &[], ActiveSessionState::Idle, &env).unwrap_err();
    assert!(
        cap_err.contains("exceeded the"),
        "expected size-limit error, got: {cap_err}"
    );

    // 4. Malformed / non-zero gc --json fails closed; Remote channels, Path default,
    //    Unused classification, non-installed GC entry filtering, inUse > unused precedence,
    //    and 20-user cap with totalUsers == 25.
    let tc_a = elan_home.join("toolchains/a");
    let tc_b = elan_home.join("toolchains/b");
    fs::create_dir_all(&tc_a).unwrap();
    fs::create_dir_all(&tc_b).unwrap();

    let mut used_entries = Vec::new();
    for i in 0..25 {
        used_entries.push(serde_json::json!({
            "user": format!("/proj/{i}"),
            "toolchain": "leanprover/lean4:v4.36.0"
        }));
    }
    used_entries.push(serde_json::json!({
        "user": "/ghost/proj",
        "toolchain": "leanprover/lean4:v4.99.0"
    }));
    let gc_good = serde_json::json!({
        // Put v4.36.0 in BOTH unused and used to verify fail-safe inUse > unused precedence!
        "unused_toolchains": ["leanprover/lean4:v4.36.0", "leanprover/lean4:v4.35.0", "ghost"],
        "used_toolchains": used_entries
    });

    let dump_remote_channel = serde_json::json!({
        "elan_version": { "current": "4.4.0", "newest": { "Err": "offline" } },
        "toolchains": {
            "installed": [
                { "resolved_name": "leanprover/lean4:v4.36.0", "path": tc_a },
                { "resolved_name": "leanprover/lean4:v4.35.0", "path": tc_b }
            ],
            "default": {
                "unresolved": { "Remote": { "origin": "leanprover/lean4-nightly", "release": "nightly", "from_channel": "nightly" } },
                "resolved": { "live": { "Err": "offline" }, "cached": "leanprover/lean4:v4.36.0" }
            },
            "active_override": null,
            "resolved_active": { "live": { "Err": "offline" }, "cached": "leanprover/lean4:v4.36.0" }
        }
    });
    let dump_path_default = serde_json::json!({
        "elan_version": { "current": "4.4.0", "newest": { "Err": "offline" } },
        "toolchains": {
            "installed": [{ "resolved_name": "leanprover/lean4:v4.36.0", "path": tc_a }],
            "default": {
                "unresolved": { "Path": { "path": "/opt/lean-custom" } },
                "resolved": { "live": { "Ok": "/opt/lean-custom" }, "cached": null }
            },
            "active_override": null,
            "resolved_active": { "live": { "Ok": "/opt/lean-custom" }, "cached": null }
        }
    });
    let dump_bad_channel = serde_json::json!({
        "elan_version": { "current": "4.4.0", "newest": { "Err": "offline" } },
        "toolchains": {
            "installed": [{ "resolved_name": "leanprover/lean4:v4.36.0", "path": tc_a }],
            "default": {
                "unresolved": { "Remote": { "origin": "fork/lean4", "release": "stable", "from_channel": "stable" } },
                "resolved": { "live": { "Err": "offline" }, "cached": null }
            },
            "active_override": null,
            "resolved_active": { "live": { "Err": "offline" }, "cached": null }
        }
    });

    let mode_file = dir.path().join("mode");
    let log_file = dir.path().join("stub.log");
    let started_file = dir.path().join("started");
    let script = format!(
        r#"#!/bin/sh
printf '%s\n' "$*" >> '{log}'
if [ "$1" = '--version' ]; then printf 'elan 4.4.0\n'; exit 0; fi
mode=$(cat '{mode}' 2>/dev/null || echo 'channel')
if [ "$1" = 'dump-state' ]; then
  if [ "$mode" = 'path' ]; then printf '%s\n' '{dump_path}'; exit 0; fi
  if [ "$mode" = 'bad-channel' ]; then printf '%s\n' '{dump_bad}'; exit 0; fi
  printf '%s\n' '{dump_ch}'; exit 0
fi
if [ "$1" = 'toolchain' ] && [ "$2" = 'gc' ]; then
  if [ "$mode" = 'gc-bad-json' ]; then printf 'not json\n'; exit 0; fi
  if [ "$mode" = 'gc-fail' ]; then printf 'gc boom\n' >&2; exit 2; fi
  printf '%s\n' '{gc_ok}'; exit 0
fi
if [ "$1" = 'toolchain' ] && [ "$2" = 'install' ]; then
  printf 'started\n' > '{started}'
  sleep 30
  exit 0
fi
if [ "$1" = 'toolchain' ] && [ "$2" = 'uninstall' ]; then
  printf 'started\n' > '{started}'
  sleep 30
  exit 0
fi
if [ "$1" = 'default' ]; then exit 0; fi
exit 1
"#,
        log = log_file.display(),
        mode = mode_file.display(),
        started = started_file.display(),
        dump_ch = dump_remote_channel.to_string().replace('\'', "'\"'\"'"),
        dump_path = dump_path_default.to_string().replace('\'', "'\"'\"'"),
        dump_bad = dump_bad_channel.to_string().replace('\'', "'\"'\"'"),
        gc_ok = gc_good.to_string().replace('\'', "'\"'\"'"),
    );
    fs::write(elan_home.join("bin/elan"), script).unwrap();

    // Official nightly channel + gc classification + 20-user cap + non-installed filtered + inUse > unused.
    fs::write(&mode_file, "channel").unwrap();
    let inv = inspect_elan_toolchains_with(true, &[], ActiveSessionState::Idle, &env).unwrap();
    assert_eq!(
        inv.default_toolchain.as_ref().unwrap().channel,
        Some(ReleaseChannel::Nightly)
    );
    assert_eq!(inv.installed.len(), 2);
    let e436 = inv
        .installed
        .iter()
        .find(|e| e.name == "leanprover/lean4:v4.36.0")
        .unwrap();
    assert_eq!(e436.usage, ToolchainUsage::InUse);
    assert_eq!(e436.used_by.len(), 20);
    assert_eq!(e436.total_users, 25);
    let e435 = inv
        .installed
        .iter()
        .find(|e| e.name == "leanprover/lean4:v4.35.0")
        .unwrap();
    assert_eq!(e435.usage, ToolchainUsage::Unused);

    // Path { path } default and non-official fork origin channel mismatch.
    fs::write(&mode_file, "path").unwrap();
    let inv_path =
        inspect_elan_toolchains_with(false, &[], ActiveSessionState::Idle, &env).unwrap();
    assert_eq!(
        inv_path.default_toolchain.as_ref().unwrap().display,
        "/opt/lean-custom"
    );
    fs::write(&mode_file, "bad-channel").unwrap();
    let inv_bad = inspect_elan_toolchains_with(false, &[], ActiveSessionState::Idle, &env).unwrap();
    assert!(inv_bad
        .default_toolchain
        .as_ref()
        .unwrap()
        .channel
        .is_none());

    // Malformed & non-zero gc --json fail closed.
    fs::write(&mode_file, "gc-bad-json").unwrap();
    assert!(inspect_elan_toolchains_with(true, &[], ActiveSessionState::Idle, &env).is_err());
    fs::write(&mode_file, "gc-fail").unwrap();
    assert!(inspect_elan_toolchains_with(true, &[], ActiveSessionState::Idle, &env).is_err());

    // 5. Uninstall validation: empty, > 64, invalid name, non-installed, ActiveSessionState::Starting.
    fs::write(&mode_file, "channel").unwrap();
    let slot = DownloadSlot::new();
    assert!(uninstall_toolchains_with(
        1,
        vec![],
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());
    let over64: Vec<String> = (0..65)
        .map(|i| format!("leanprover/lean4:v4.{i}.0"))
        .collect();
    assert!(uninstall_toolchains_with(
        2,
        over64,
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());
    assert!(uninstall_toolchains_with(
        3,
        vec!["--bad".into()],
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());
    assert!(uninstall_toolchains_with(
        4,
        vec!["leanprover/lean4:v4.1.0".into()],
        &[],
        &env,
        &slot,
        || ActiveSessionState::Idle,
        || false,
        |_| {},
    )
    .is_err());
    assert!(uninstall_toolchains_with(
        5,
        vec!["leanprover/lean4:v4.35.0".into()],
        &[],
        &env,
        &slot,
        || ActiveSessionState::Starting,
        || false,
        |_| {},
    )
    .is_err());

    // 6. Early cancellation before reserve_checked returns Cancelled immediately.
    slot.cancel(10);
    let early = set_default_toolchain_with(
        10,
        DefaultTarget::Exact {
            version: "leanprover/lean4:v4.36.0".into(),
        },
        false,
        &[],
        &env,
        &slot,
        |_| {},
    )
    .unwrap();
    assert!(matches!(early, DefaultToolchainOutcome::Cancelled));

    // 7. set_default_toolchain rollback when install is cancelled (default NOT invoked!).
    let _ = fs::remove_file(&log_file);
    let _ = fs::remove_file(&started_file);
    let slot_bg = slot.clone();
    let env_bg = env.clone();
    let handle = thread::spawn(move || {
        set_default_toolchain_with(
            11,
            DefaultTarget::Channel {
                channel: ReleaseChannel::Stable,
            },
            true,
            &[],
            &env_bg,
            &slot_bg,
            |_| {},
        )
    });
    for _ in 0..100 {
        if started_file.exists() {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    slot.cancel(11);
    let cancelled_def = handle.join().unwrap().unwrap();
    assert!(matches!(cancelled_def, DefaultToolchainOutcome::Cancelled));
    let log_text = fs::read_to_string(&log_file).unwrap();
    assert!(log_text.contains("toolchain install -- stable"));
    assert!(!log_text.contains("default --"));

    // 8. uninstall_toolchains mid-run cancellation returns partial-removal warning message.
    let _ = fs::remove_file(&started_file);
    let slot_u = slot.clone();
    let env_u = env.clone();
    let u_handle = thread::spawn(move || {
        uninstall_toolchains_with(
            12,
            vec!["leanprover/lean4:v4.35.0".into()],
            &[],
            &env_u,
            &slot_u,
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
    slot.cancel(12);
    match u_handle.join().unwrap().unwrap() {
        UninstallOutcome::Cancelled { message } => {
            assert!(message.contains("Earlier selections may already have been removed"));
        }
        UninstallOutcome::Completed { .. } => panic!("expected cancelled"),
    }
}
