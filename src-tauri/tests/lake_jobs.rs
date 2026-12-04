use iron_lean::download_job::{DownloadSlot, ReserveError};
use iron_lean::lake_job::{
    is_unknown_cache_executable, resolve_cache_file_paths, run_lake_step, supports_keep_toolchain,
    LakeJobResult, LakeOperation,
};
use iron_lean::workspace::{LeanFileSelection, Workspace};
use iron_lean::{effective_toolchain, Toolchain};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Url;

fn real_sysroot() -> PathBuf {
    let elan = std::env::var_os("ELAN_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap()).join(".elan"));
    elan.join("toolchains/leanprover--lean4---v4.36.0")
}

fn fixture_lake_project(dir: &Path) -> Workspace {
    fs::create_dir_all(dir.join("Sources")).unwrap();
    fs::write(dir.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    fs::write(
        dir.join("lakefile.toml"),
        "name = \"LakeJobFixture\"\ndefaultTargets = [\"Proof\"]\n\n[[lean_lib]]\nname = \"Proof\"\n",
    )
    .unwrap();
    fs::write(dir.join("Proof.lean"), "example : True := trivial\n").unwrap();
    fs::write(dir.join("Sources/Extra.lean"), "def extra := 1\n").unwrap();
    fs::write(dir.join("Guide.md"), "# Notes\n").unwrap();
    Workspace::open(dir).unwrap()
}

#[test]
fn validates_keep_toolchain_floor_and_strict_unknown_cache_matching() {
    for (ver, expected) in [
        (Some("4.13.0"), false),
        (Some("4.14.0"), true),
        (Some("4.36.0"), true),
        (Some("v4.26.0-rc1"), true),
        (Some("5.0.0"), true),
        (Some("custom"), false),
        (None, false),
    ] {
        assert_eq!(supports_keep_toolchain(ver), expected, "{ver:?}");
    }

    for positive in [
        vec!["error: unknown executable cache".to_string()],
        vec!["error: unknown executable `cache`".to_string()],
        vec!["error: unknown executable 'cache'".to_string()],
        vec!["Error: Unknown Executable CACHE!".to_string()],
    ] {
        assert!(is_unknown_cache_executable(&positive), "{positive:?}");
    }

    for negative in [
        vec![
            "error: unknown executable foo".to_string(),
            "note: cache dir".to_string(),
        ],
        vec!["error: unknown executable cachetool".to_string()],
        vec!["lakefile.toml:1:1: syntax error near cache".to_string()],
    ] {
        assert!(!is_unknown_cache_executable(&negative), "{negative:?}");
    }
}

#[test]
fn cache_file_resolution_rejects_bad_paths_and_deduplicates_valid_sources() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    let proj = root.join("Project");
    fs::create_dir(&proj).unwrap();
    fs::write(proj.join("--unsafe.lean"), "def bad := 1\n").unwrap();
    fs::write(proj.join("Hard.lean"), "def hard := 1\n").unwrap();
    let other_hard = root.join("HardTarget.lean");
    fs::remove_file(proj.join("Hard.lean")).unwrap();
    fs::write(&other_hard, "def hard := 1\n").unwrap();
    fs::hard_link(&other_hard, proj.join("Hard.lean")).unwrap();

    let ws = fixture_lake_project(&proj);
    let proof_uri = Url::from_file_path(ws.root().join("Proof.lean"))
        .unwrap()
        .to_string();
    let extra_uri = Url::from_file_path(ws.root().join("Sources/Extra.lean"))
        .unwrap()
        .to_string();
    let md_uri = Url::from_file_path(ws.root().join("Guide.md"))
        .unwrap()
        .to_string();
    let dash_uri = Url::from_file_path(ws.root().join("--unsafe.lean"))
        .unwrap()
        .to_string();
    let hard_uri = Url::from_file_path(ws.root().join("Hard.lean"))
        .unwrap()
        .to_string();
    let outside_uri = Url::from_file_path(&other_hard).unwrap().to_string();
    let missing_uri = Url::from_file_path(ws.root().join("Missing.lean"))
        .unwrap()
        .to_string();
    let lakefile_uri = Url::from_file_path(ws.root().join("lakefile.toml"))
        .unwrap()
        .to_string();

    // Valid URIs deduplicated in order.
    assert_eq!(
        resolve_cache_file_paths(
            &ws,
            &[extra_uri.clone(), proof_uri.clone(), extra_uri.clone()]
        )
        .unwrap(),
        vec!["Sources/Extra.lean", "Proof.lean"]
    );
    // Reject empty and >256.
    assert!(resolve_cache_file_paths(&ws, &[]).is_err());
    assert!(resolve_cache_file_paths(&ws, &vec![proof_uri.clone(); 257]).is_err());
    // Reject non-.lean (including root lakefile.toml), - prefix, hard-linked, outside, missing.
    for bad in [
        md_uri,
        lakefile_uri,
        dash_uri,
        hard_uri,
        outside_uri,
        missing_uri,
    ] {
        assert!(resolve_cache_file_paths(&ws, &[bad]).is_err());
    }
    // Reject symlinked replacement and newly introduced nested boundary.
    let link_target = root.join("LinkTarget.lean");
    fs::write(&link_target, "def t := 1\n").unwrap();
    fs::remove_file(ws.root().join("Proof.lean")).unwrap();
    symlink(&link_target, ws.root().join("Proof.lean")).unwrap();
    assert!(resolve_cache_file_paths(&ws, &[proof_uri]).is_err());
    fs::write(
        ws.root().join("Sources/lean-toolchain"),
        "leanprover/lean4:v4.35.0\n",
    )
    .unwrap();
    assert!(resolve_cache_file_paths(&ws, &[extra_uri]).is_err());

    // Standalone workspace refused.
    let standalone_file = root.join("Solo.lean");
    fs::write(&standalone_file, "example : True := trivial\n").unwrap();
    let solo = LeanFileSelection::open(&standalone_file)
        .unwrap()
        .admit()
        .unwrap();
    let solo_uri = Url::from_file_path(&standalone_file).unwrap().to_string();
    assert!(resolve_cache_file_paths(&solo, &[solo_uri]).is_err());
}

#[test]
fn job_slot_distinguishes_early_cancellation_from_busy_and_stale() {
    let slot = DownloadSlot::new();
    slot.cancel(2);
    assert!(matches!(
        slot.reserve_checked(2),
        Err(ReserveError::Cancelled)
    ));
    assert!(matches!(slot.reserve_checked(1), Err(ReserveError::Stale)));
    let lease = slot.reserve_checked(3).unwrap();
    // Cancelling next job 4 while job 3 is still active records early cancel for job 4
    // without cancelling job 3.
    slot.cancel(4);
    assert!(!lease.is_cancelled());
    assert!(matches!(slot.reserve_checked(4), Err(ReserveError::Busy)));
    // Cancelling active job 3 marks it cancelled while keeping the slot occupied until drop.
    slot.cancel(3);
    assert!(lease.is_cancelled());
    assert!(matches!(slot.reserve_checked(5), Err(ReserveError::Busy)));
    drop(lease);
    // Early-cancelled job 4 returns Cancelled once, then advances latest so a duplicate is Stale.
    assert!(matches!(
        slot.reserve_checked(4),
        Err(ReserveError::Cancelled)
    ));
    assert!(matches!(slot.reserve_checked(4), Err(ReserveError::Stale)));
    let lease5 = slot.reserve_checked(5).unwrap();
    slot.close();
    drop(lease5);
    assert!(matches!(slot.reserve_checked(6), Err(ReserveError::Closed)));
}

#[tokio::test]
async fn lake_step_proves_keep_toolchain_probe_classification_and_process_group_reaping() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    let proj = root.join("Project");
    fs::create_dir(&proj).unwrap();
    let ws = fixture_lake_project(&proj);
    let slot = DownloadSlot::new();

    // 1. Real Lean 4.36.0: manifestless ResolveDeps keeps lean-toolchain untouched,
    // ProbeCache -> CacheUnavailable, Build -> creates .lake/build, Clean -> removes it.
    let sysroot = real_sysroot();
    if sysroot.join("bin/lake").is_file() {
        let original_pin = fs::read(proj.join("lean-toolchain")).unwrap();
        let lease = slot.reserve_checked(1).unwrap();
        let resolved = run_lake_step(
            &ws,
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
        .unwrap();
        assert_eq!(resolved, LakeJobResult::Completed);
        assert_eq!(fs::read(proj.join("lean-toolchain")).unwrap(), original_pin);
        drop(lease);

        let lease = slot.reserve_checked(2).unwrap();
        let probe = run_lake_step(
            &ws,
            &sysroot,
            Some("4.36.0"),
            &LakeOperation::ProbeCache,
            &[],
            &lease,
            Duration::from_secs(60),
            |_| {},
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(probe, LakeJobResult::CacheUnavailable);
        drop(lease);

        let lease = slot.reserve_checked(3).unwrap();
        let built = run_lake_step(
            &ws,
            &sysroot,
            Some("4.36.0"),
            &LakeOperation::Build,
            &[],
            &lease,
            Duration::from_secs(60),
            |_| {},
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(built, LakeJobResult::Completed);
        assert!(proj.join(".lake/build").is_dir());
        drop(lease);

        let lease = slot.reserve_checked(4).unwrap();
        let cleaned = run_lake_step(
            &ws,
            &sysroot,
            Some("4.36.0"),
            &LakeOperation::Clean,
            &[],
            &lease,
            Duration::from_secs(60),
            |_| {},
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(cleaned, LakeJobResult::Completed);
        assert!(!proj.join(".lake/build").exists());
        drop(lease);
    }

    // 2. Mock sysroot verifying --keep-toolchain, MATHLIB_NO_CACHE_ON_UPDATE=1,
    // GIT_TERMINAL_PROMPT=0, genuine Lakefile error classification, and grandchild reaping on timeout/cancel/drop.
    let fake_sysroot = root.join("FakeSysroot");
    fs::create_dir_all(fake_sysroot.join("bin")).unwrap();
    fs::write(fake_sysroot.join("bin/lean"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(
        fake_sysroot.join("bin/lean"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();

    let args_log = root.join("lake.args");
    let pid_log = root.join("lake.pids");
    let mode_file = root.join("lake.mode");
    let fake_lake = fake_sysroot.join("bin/lake");
    fs::write(
        &fake_lake,
        format!(
            "#!/bin/sh\n\
if [ \"$1\" = warmup ]; then exit 0; fi\n\
printf '%s\\n' \"$@\" > '{}'\n\
printf 'NO_CACHE=%s\\nGIT_PROMPT=%s\\n' \"$MATHLIB_NO_CACHE_ON_UPDATE\" \"$GIT_TERMINAL_PROMPT\" >> '{}'\n\
mode=$(cat '{}' 2>/dev/null || echo ok)\n\
if [ \"$mode\" = broken ]; then\n\
  printf 'error: lakefile.toml syntax error near cache\\n' >&2\n\
  exit 1\n\
fi\n\
if [ \"$mode\" = hang ]; then\n\
  /bin/sleep 30 & child=$!\n\
  printf '%s %s' $$ \"$child\" > '{}'\n\
  printf 'Building http://user:secret@host/a\\n'\n\
  wait\n\
fi\n\
exit 0\n",
            args_log.display(),
            args_log.display(),
            mode_file.display(),
            pid_log.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&fake_lake, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(Command::new(&fake_lake)
        .arg("warmup")
        .status()
        .unwrap()
        .success());

    // UpdateAll passes --keep-toolchain and MATHLIB_NO_CACHE_ON_UPDATE=1.
    fs::write(&mode_file, "ok").unwrap();
    let lease = slot.reserve_checked(10).unwrap();
    let res = run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::UpdateAll,
        &[],
        &lease,
        Duration::from_secs(10),
        |_| {},
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(res, LakeJobResult::Completed);
    let recorded = fs::read_to_string(&args_log).unwrap();
    assert!(
        recorded.contains("--keep-toolchain\nupdate\n"),
        "{recorded}"
    );
    assert!(recorded.contains("NO_CACHE=1\n"), "{recorded}");
    assert!(recorded.contains("GIT_PROMPT=0\n"), "{recorded}");
    drop(lease);

    // ProbeCache with broken Lakefile returns Err (not CacheUnavailable) and flushes diagnostics.
    fs::write(&mode_file, "broken").unwrap();
    let probe_err_out = Arc::new(Mutex::new(Vec::new()));
    let probe_err_out_ref = Arc::clone(&probe_err_out);
    let lease = slot.reserve_checked(11).unwrap();
    let err = run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::ProbeCache,
        &[],
        &lease,
        Duration::from_secs(10),
        |_| {},
        move |line| probe_err_out_ref.lock().unwrap().push(line),
    )
    .await
    .unwrap_err();
    assert!(err.contains("syntax error"), "{err}");
    assert!(probe_err_out
        .lock()
        .unwrap()
        .iter()
        .any(|line| line.contains("syntax error")));
    drop(lease);

    // Timeout kills wrapper + grandchild and redacts streamed credentials.
    fs::write(&mode_file, "hang").unwrap();
    let lines = Arc::new(Mutex::new(Vec::new()));
    let lines_ref = Arc::clone(&lines);
    let lease = slot.reserve_checked(12).unwrap();
    let err = run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_millis(1500),
        move |line| lines_ref.lock().unwrap().push(line),
        |_| {},
    )
    .await
    .unwrap_err();
    assert!(err.contains("timed out"), "{err}");
    let pids: Vec<libc::pid_t> = fs::read_to_string(&pid_log)
        .unwrap()
        .split_whitespace()
        .map(|s| s.parse().unwrap())
        .collect();
    assert_eq!(pids.len(), 2);
    for pid in pids {
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if unsafe { libc::kill(pid, 0) } == -1
                && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
    }
    {
        let captured = lines.lock().unwrap();
        assert!(captured.iter().all(|l| !l.contains("secret")));
        assert!(captured.iter().any(|l| l.contains("[redacted]@host")));
    }
    drop(lease);

    // Non-executable lake binary refused.
    fs::set_permissions(&fake_lake, fs::Permissions::from_mode(0o600)).unwrap();
    let lease = slot.reserve_checked(13).unwrap();
    assert!(run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(5),
        |_| {},
        |_| {},
    )
    .await
    .is_err());
    drop(lease);

    // Cancel and early future drop kill process group including grandchild.
    fs::set_permissions(&fake_lake, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(&mode_file, "hang").unwrap();
    async fn read_pids(path: &Path) -> Vec<libc::pid_t> {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Ok(text) = fs::read_to_string(path) {
                let parts: Vec<_> = text
                    .split_whitespace()
                    .filter_map(|p| p.parse::<libc::pid_t>().ok())
                    .collect();
                if parts.len() == 2 {
                    return parts;
                }
            }
            assert!(Instant::now() < deadline);
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
    let wait_gone = |pids: Vec<libc::pid_t>| {
        for pid in pids {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if unsafe { libc::kill(pid, 0) } == -1
                    && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
                {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        }
    };

    let _ = fs::remove_file(&pid_log);
    let lease = slot.reserve_checked(14).unwrap();
    let slot_cancel = slot.clone();
    let pid_log_cancel = pid_log.clone();
    let canceller = tokio::spawn(async move {
        let pids = read_pids(&pid_log_cancel).await;
        slot_cancel.cancel(14);
        pids
    });
    let cancelled = run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(30),
        |_| {},
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(cancelled, LakeJobResult::Cancelled);
    wait_gone(canceller.await.unwrap());
    drop(lease);

    let _ = fs::remove_file(&pid_log);
    let lease = slot.reserve_checked(15).unwrap();
    let dropped_pids = {
        let fut = run_lake_step(
            &ws,
            &fake_sysroot,
            Some("4.36.0"),
            &LakeOperation::Build,
            &[],
            &lease,
            Duration::from_secs(30),
            |_| {},
            |_| {},
        );
        tokio::pin!(fut);
        tokio::select! {
            _ = &mut fut => panic!("hung lake step exited unexpectedly"),
            pids = read_pids(&pid_log) => pids,
        }
    };
    wait_gone(dropped_pids);
    drop(lease);

    // Configurable deadline times out ProbeCache, forwards tail diagnostics, and kills grandchild.
    let _ = fs::remove_file(&pid_log);
    let probe_timeout_out = Arc::new(Mutex::new(Vec::new()));
    let probe_timeout_out_ref = Arc::clone(&probe_timeout_out);
    let lease = slot.reserve_checked(16).unwrap();
    let timeout_err = run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::ProbeCache,
        &[],
        &lease,
        Duration::from_millis(600),
        |_| {},
        move |line| probe_timeout_out_ref.lock().unwrap().push(line),
    )
    .await
    .unwrap_err();
    assert!(timeout_err.contains("timed out"), "{timeout_err}");
    if let Ok(text) = fs::read_to_string(&pid_log) {
        let pids: Vec<_> = text
            .split_whitespace()
            .filter_map(|p| p.parse::<libc::pid_t>().ok())
            .collect();
        wait_gone(pids);
    }
    assert!(probe_timeout_out
        .lock()
        .unwrap()
        .iter()
        .any(|line| line.contains("[redacted]@host")));
    drop(lease);

    // Replaced root refused via verify_root before spawning Lake.
    fs::write(&mode_file, "ok").unwrap();
    let retired = root.join("RetiredProject");
    fs::rename(&proj, &retired).unwrap();
    fs::create_dir(&proj).unwrap();
    fs::write(proj.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    fs::write(proj.join("lakefile.toml"), "name = \"Replaced\"\n").unwrap();
    let lease = slot.reserve_checked(17).unwrap();
    assert!(run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(5),
        |_| {},
        |_| {},
    )
    .await
    .is_err());
    drop(lease);

    // RunEvent::Exit close kills an active process group and transitions the slot to Closed.
    fs::remove_dir_all(&proj).unwrap();
    fs::rename(&retired, &proj).unwrap();
    let ws = Workspace::open(&proj).unwrap();
    fs::write(&mode_file, "hang").unwrap();
    let _ = fs::remove_file(&pid_log);
    let lease = slot.reserve_checked(18).unwrap();
    let slot_close = slot.clone();
    let pid_log_close = pid_log.clone();
    let closer = tokio::spawn(async move {
        let pids = read_pids(&pid_log_close).await;
        slot_close.close();
        pids
    });
    let closed_result = run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(30),
        |_| {},
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(closed_result, LakeJobResult::Cancelled);
    wait_gone(closer.await.unwrap());
    drop(lease);
    assert_eq!(slot.reserve_checked(19).err(), Some(ReserveError::Closed));
}

#[tokio::test]
async fn lake_step_enforces_guardrails_keep_toolchain_and_bounded_streaming() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().canonicalize().unwrap();
    let proj = root.join("Project");
    fs::create_dir(&proj).unwrap();
    let ws = fixture_lake_project(&proj);
    let slot = DownloadSlot::new();

    // Unverified Elan channels remain Unverified without network access.
    assert_eq!(
        effective_toolchain(&serde_json::json!({
            "toolchains": {
                "resolved_active": { "live": { "Err": "offline" } },
                "installed": []
            }
        })),
        Toolchain::Unverified
    );

    let fake_sysroot = root.join("FakeSysroot");
    fs::create_dir_all(fake_sysroot.join("bin")).unwrap();
    let fake_lean = fake_sysroot.join("bin/lean");
    fs::write(&fake_lean, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&fake_lean, fs::Permissions::from_mode(0o700)).unwrap();

    let args_log = root.join("args.log");
    let pwd_log = root.join("pwd.log");
    let mode_file = root.join("mode.txt");
    let fake_lake = fake_sysroot.join("bin/lake");
    fs::write(
        &fake_lake,
        format!(
            "#!/bin/sh\n\
if [ \"$1\" = warmup ]; then exit 0; fi\n\
printf '%s' \"$PWD\" > '{}'\n\
printf '%s\\n' \"$@\" > '{}'\n\
mode=$(cat '{}' 2>/dev/null || echo ok)\n\
if [ \"$mode\" = cache_ok ]; then\n\
  printf 'Mathlib4 caching CLI help text\\n'\n\
  exit 0\n\
fi\n\
if [ \"$mode\" = flood ]; then\n\
  big=$(printf '%05000d' 0 | tr '0' 'A')\n\
  printf '  LONG_PREFIX_%s_END\\n' \"$big\"\n\
  i=1\n\
  while [ \"$i\" -le 45 ]; do\n\
    printf 'stdout-line-%02d\\n' \"$i\"\n\
    printf 'stderr-line-%02d\\n' \"$i\" >&2\n\
    i=$((i + 1))\n\
  done\n\
  exit 1\n\
fi\n\
exit 0\n",
            pwd_log.display(),
            args_log.display(),
            mode_file.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&fake_lake, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(Command::new(&fake_lake)
        .arg("warmup")
        .status()
        .unwrap()
        .success());

    // 1. ProbeCache exit 0 -> CacheAvailable and suppresses normal help stdout from output & progress.
    fs::write(&mode_file, "cache_ok").unwrap();
    let out_lines = Arc::new(Mutex::new(Vec::new()));
    let prog_lines = Arc::new(Mutex::new(Vec::new()));
    let out_ref = Arc::clone(&out_lines);
    let prog_ref = Arc::clone(&prog_lines);
    let lease = slot.reserve_checked(1).unwrap();
    let probe = run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::ProbeCache,
        &[],
        &lease,
        Duration::from_secs(10),
        move |line| prog_ref.lock().unwrap().push(line),
        move |line| out_ref.lock().unwrap().push(line),
    )
    .await
    .unwrap();
    assert_eq!(probe, LakeJobResult::CacheAvailable);
    assert!(out_lines.lock().unwrap().is_empty());
    assert!(prog_lines.lock().unwrap().is_empty());
    // fchdir anchors Lake cwd directly to the canonical workspace root.
    assert_eq!(
        PathBuf::from(fs::read_to_string(&pwd_log).unwrap())
            .canonicalize()
            .unwrap(),
        ws.root()
    );
    drop(lease);

    // 2. --keep-toolchain omitted for ResolveDeps on < 4.14.0, unconditionally forced on UpdateAll.
    fs::write(&mode_file, "ok").unwrap();
    let lease = slot.reserve_checked(2).unwrap();
    assert_eq!(
        run_lake_step(
            &ws,
            &fake_sysroot,
            Some("4.13.0"),
            &LakeOperation::ResolveDeps,
            &[],
            &lease,
            Duration::from_secs(10),
            |_| {},
            |_| {},
        )
        .await
        .unwrap(),
        LakeJobResult::Completed
    );
    assert_eq!(fs::read_to_string(&args_log).unwrap(), "resolve-deps\n");
    drop(lease);

    let lease = slot.reserve_checked(3).unwrap();
    assert_eq!(
        run_lake_step(
            &ws,
            &fake_sysroot,
            None,
            &LakeOperation::UpdateAll,
            &[],
            &lease,
            Duration::from_secs(10),
            |_| {},
            |_| {},
        )
        .await
        .unwrap(),
        LakeJobResult::Completed
    );
    assert_eq!(
        fs::read_to_string(&args_log).unwrap(),
        "--keep-toolchain\nupdate\n"
    );
    drop(lease);

    // 3. Bounded stdout/stderr streaming caps lines at 4 KiB and modal progress at 256 bytes.
    fs::write(&mode_file, "flood").unwrap();
    let flood_out = Arc::new(Mutex::new(Vec::new()));
    let flood_prog = Arc::new(Mutex::new(Vec::new()));
    let flood_out_ref = Arc::clone(&flood_out);
    let flood_prog_ref = Arc::clone(&flood_prog);
    let lease = slot.reserve_checked(4).unwrap();
    let flood_err = run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(10),
        move |line| flood_prog_ref.lock().unwrap().push(line),
        move |line| flood_out_ref.lock().unwrap().push(line),
    )
    .await
    .unwrap_err();
    assert!(flood_err.contains("Lake exited with"), "{flood_err}");
    {
        let out = flood_out.lock().unwrap();
        let prog = flood_prog.lock().unwrap();
        let long_out = out
            .iter()
            .find(|line| line.starts_with("  LONG_PREFIX_"))
            .expect("long output line preserved with indentation");
        assert!(long_out.len() > 256 && long_out.len() <= 4096);
        assert!(prog.iter().all(|line| line.len() <= 256));
    }
    drop(lease);

    // 4. Standalone workspace refused by run_lake_step.
    let solo_file = root.join("Solo.lean");
    fs::write(&solo_file, "example : True := trivial\n").unwrap();
    let solo = LeanFileSelection::open(&solo_file)
        .unwrap()
        .admit()
        .unwrap();
    let lease = slot.reserve_checked(5).unwrap();
    assert!(run_lake_step(
        &solo,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(5),
        |_| {},
        |_| {},
    )
    .await
    .is_err());
    drop(lease);

    // 5. Missing/non-executable bin/lean refused.
    fs::set_permissions(&fake_lean, fs::Permissions::from_mode(0o600)).unwrap();
    let lease = slot.reserve_checked(6).unwrap();
    assert!(run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(5),
        |_| {},
        |_| {},
    )
    .await
    .is_err());
    drop(lease);
    fs::set_permissions(&fake_lean, fs::Permissions::from_mode(0o700)).unwrap();

    // 6. Invalid launch_pin (empty lean-toolchain or symlinked lakefile.lean) refused.
    fs::write(&mode_file, "ok").unwrap();
    fs::write(proj.join("lean-toolchain"), "   \n").unwrap();
    let lease = slot.reserve_checked(7).unwrap();
    assert!(run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(5),
        |_| {},
        |_| {},
    )
    .await
    .is_err());
    drop(lease);

    fs::write(proj.join("lean-toolchain"), "leanprover/lean4:v4.36.0\n").unwrap();
    let link_target = root.join("ForeignLakefile.lean");
    fs::write(&link_target, "-- external\n").unwrap();
    symlink(&link_target, proj.join("lakefile.lean")).unwrap();
    let lease = slot.reserve_checked(8).unwrap();
    assert!(run_lake_step(
        &ws,
        &fake_sysroot,
        Some("4.36.0"),
        &LakeOperation::Build,
        &[],
        &lease,
        Duration::from_secs(5),
        |_| {},
        |_| {},
    )
    .await
    .is_err());
}
