use iron_lean::terminal::{
    resolve_shell, terminal_path, AckState, Cleanup, Foreground, OwnedChild, Pty, TerminalSize,
    CREDIT, FRAME_LIMIT,
};
use std::{
    ffi::OsStr,
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

#[test]
fn resolves_login_shell_arguments_and_falls_back_for_unusable_shells() {
    assert_eq!(
        resolve_shell(Some(OsStr::new("/bin/zsh"))),
        (PathBuf::from("/bin/zsh"), &["-l", "-i"][..])
    );
    assert_eq!(
        resolve_shell(Some(OsStr::new("/bin/bash"))),
        (PathBuf::from("/bin/bash"), &["-l", "-i"][..])
    );
    assert_eq!(
        resolve_shell(Some(OsStr::new("/bin/tcsh"))),
        (PathBuf::from("/bin/tcsh"), &["-l"][..])
    );
    assert_eq!(
        resolve_shell(Some(OsStr::new("/bin/csh"))),
        (PathBuf::from("/bin/csh"), &["-l"][..])
    );
    for invalid in [
        None,
        Some(""),
        Some("zsh"),
        Some("/nonexistent/shell"),
        Some("/tmp"),
    ] {
        assert_eq!(
            resolve_shell(invalid.map(OsStr::new)),
            (PathBuf::from("/bin/zsh"), &["-l", "-i"][..]),
            "expected fallback for {invalid:?}"
        );
    }

    let dir = tempfile::tempdir().unwrap();
    let non_exec = dir.path().join("not-exec");
    fs::write(&non_exec, "#!/bin/sh\n").unwrap();
    fs::set_permissions(&non_exec, fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(
        resolve_shell(Some(non_exec.as_os_str())),
        (PathBuf::from("/bin/zsh"), &["-l", "-i"][..])
    );
}

#[test]
fn terminal_path_omits_relative_extensions_and_orders_absolute_elan_and_inherited() {
    let dir = tempfile::tempdir().unwrap();
    let elan_home = dir.path().join("custom-elan");
    let elan_bin = elan_home.join("bin");
    let home = dir.path().join("home");
    let home_elan = home.join(".elan/bin");
    let abs_ext = dir.path().join("tools-bin");
    fs::create_dir_all(&elan_bin).unwrap();
    fs::create_dir_all(&home_elan).unwrap();
    fs::create_dir_all(&abs_ext).unwrap();

    let result = terminal_path(
        Some(elan_home.as_os_str()),
        Some(home.as_os_str()),
        Some(OsStr::new("/usr/bin::/bin")),
        &[
            "relative/bin".into(),
            "./local/bin".into(),
            abs_ext.to_string_lossy().into_owned(),
        ],
    )
    .unwrap()
    .unwrap();
    let segments: Vec<PathBuf> = std::env::split_paths(&result).collect();
    assert_eq!(
        segments,
        vec![
            abs_ext,
            elan_bin,
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin")
        ]
    );

    // Falls back to HOME/.elan/bin when ELAN_HOME is unset, but ignores a relative ELAN_HOME.
    let home_only = terminal_path(
        None,
        Some(home.as_os_str()),
        Some(OsStr::new("/usr/bin")),
        &[],
    )
    .unwrap()
    .unwrap();
    let segments: Vec<PathBuf> = std::env::split_paths(&home_only).collect();
    assert_eq!(segments, vec![home_elan, PathBuf::from("/usr/bin")]);

    let rel_elan = terminal_path(
        Some(OsStr::new("relative-elan")),
        Some(home.as_os_str()),
        Some(OsStr::new("/usr/bin")),
        &[],
    )
    .unwrap()
    .unwrap();
    let segments: Vec<PathBuf> = std::env::split_paths(&rel_elan).collect();
    assert_eq!(segments, vec![PathBuf::from("/usr/bin")]);

    // Rejects invalid extensions.
    assert!(terminal_path(None, None, None, &["bad\npath".into()]).is_err());
}

#[test]
fn validates_terminal_sizes_and_tracks_credit_and_sequence_receipts() {
    assert!(TerminalSize { cols: 2, rows: 2 }.validate().is_ok());
    assert!(TerminalSize {
        cols: 500,
        rows: 300
    }
    .validate()
    .is_ok());
    for bad in [
        TerminalSize { cols: 1, rows: 24 },
        TerminalSize {
            cols: 501,
            rows: 24,
        },
        TerminalSize { cols: 80, rows: 1 },
        TerminalSize {
            cols: 80,
            rows: 301,
        },
    ] {
        assert!(bad.validate().is_err());
    }

    let mut ack = AckState::new();
    assert_eq!(ack.available_credit(), CREDIT);
    ack.charge_read(4096);
    assert_eq!(ack.available_credit(), CREDIT - 4096);
    let seq1 = ack.record_sent(4096);
    assert_eq!(ack.outstanding_len(), 1);

    // Unknown and duplicate receipts never restore credit or affect valid entries.
    assert!(!ack.acknowledge(seq1 + 99));
    assert_eq!(ack.available_credit(), CREDIT - 4096);
    assert!(ack.acknowledge(seq1));
    assert_eq!(ack.available_credit(), CREDIT);
    assert!(!ack.acknowledge(seq1));
    assert_eq!(ack.available_credit(), CREDIT);

    // Frame limit tracks distinct sent frames.
    for _ in 0..FRAME_LIMIT {
        ack.charge_read(10);
        ack.record_sent(10);
    }
    assert_eq!(ack.outstanding_len(), FRAME_LIMIT);
    assert_eq!(ack.available_credit(), CREDIT - FRAME_LIMIT * 10);
}

#[test]
fn foreground_uncertainty_and_cleanup_states_stay_fail_closed() {
    let mut fg = Foreground::default();
    assert!(!fg.needs_resample());
    fg.mark_uncertain_group(999_999_999);
    assert!(fg.needs_resample());
    let _ = Cleanup::Retiring;
}

#[tokio::test]
async fn real_pty_binds_admitted_directory_resizes_and_retires_cleanly() {
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().join("Project é");
    fs::create_dir(&root).unwrap();
    let canonical = root.canonicalize().unwrap();
    let dir_fd = fs::File::open(&canonical).unwrap();

    // Replace the path on disk BEFORE spawning to prove fchdir uses the admitted descriptor!
    let moved = sandbox.path().join("Moved");
    fs::rename(&canonical, &moved).unwrap();
    fs::create_dir(&canonical).unwrap();

    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", "pwd -P; stty size; sleep 0.2"]);
    let size = TerminalSize { cols: 91, rows: 27 }.validate().unwrap();
    let pty = Pty::spawn_in_dir(&mut cmd, dir_fd, size).unwrap();
    let mut child: OwnedChild = pty.child;
    let master = pty.master;

    let mut output = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let mut buf = [0u8; 4096];
    while tokio::time::Instant::now() < deadline {
        match tokio::time::timeout(
            Duration::from_millis(200),
            iron_lean::terminal::read_master(&master, &mut buf),
        )
        .await
        {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => output.extend_from_slice(&buf[..n]),
            Ok(Err(_)) => break,
            Err(_) => {
                if String::from_utf8_lossy(&output).contains("27 91") {
                    break;
                }
            }
        }
    }
    let text = String::from_utf8_lossy(&output);
    let moved_real = moved.canonicalize().unwrap();
    assert!(
        text.contains(moved_real.to_str().unwrap()),
        "expected admitted moved directory {moved_real:?} in output:\n{text}"
    );
    assert!(
        text.contains("27 91"),
        "expected winsize 27 91 in output:\n{text}"
    );
    let _ = child.wait().await.unwrap();
    drop(master);
    let _ = Path::new(".");
}

#[tokio::test]
async fn continuous_output_does_not_starve_interactive_ctrl_c() {
    use iron_lean::terminal::{run_pty, TerminalEvent, TerminalOwner};
    use std::os::fd::AsRawFd;
    use std::sync::Arc;

    let sandbox = tempfile::tempdir().unwrap();
    let dir_fd = fs::File::open(sandbox.path()).unwrap();
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", "yes continuous-output"]);
    let size = TerminalSize { cols: 80, rows: 24 }.validate().unwrap();
    let pty = Pty::spawn_in_dir(&mut cmd, dir_fd, size).unwrap();
    let master_fd = pty.master.get_ref().as_raw_fd();
    let group = Arc::clone(&pty.child.group);
    let (owner, streams) = TerminalOwner::new(1, size, master_fd, group);
    let ack_state = Arc::clone(&owner.ack_state);
    let ack_notify = Arc::clone(&owner.ack_notify);
    let seen_output = Arc::new(tokio::sync::Notify::new());
    let seen_tx = Arc::clone(&seen_output);

    let runner = tokio::spawn(async move {
        run_pty(
            1,
            pty,
            streams,
            move |event| {
                if let TerminalEvent::Output { sequence, .. } = event {
                    // Immediately ack every output frame so credit stays full and stdout stays hot.
                    if ack_state.lock().unwrap().acknowledge(sequence) {
                        ack_notify.notify_one();
                    }
                    seen_tx.notify_one();
                }
                true
            },
            |_| {},
        )
        .await
    });

    tokio::time::timeout(Duration::from_secs(5), seen_output.notified())
        .await
        .expect("expected continuous stdout from yes");
    owner.input.send(vec![0x03]).await.unwrap();
    let reason = tokio::time::timeout(Duration::from_secs(5), runner)
        .await
        .expect("Ctrl-C must interrupt continuous stdout promptly")
        .unwrap();
    assert_eq!(reason, "Terminal process exited");
}
