use iron_lean::{effective_toolchain, lake_command, lake_reported_fallback, Toolchain};
use serde_json::json;
use std::{fs, io::ErrorKind};

#[test]
fn launch_pins_the_toolchain_and_fails_if_lake_disappears() {
    let sandbox = tempfile::tempdir().unwrap();
    let sysroot = sandbox.path();
    let bin = sysroot.join("bin");
    fs::create_dir(&bin).unwrap();
    fs::write(bin.join("lake"), "").unwrap();
    assert!(lake_command(sysroot, sysroot).is_err());
    fs::write(bin.join("lean"), "").unwrap();
    let mut launch = lake_command(sysroot, sysroot).unwrap();
    assert_eq!(launch.get_program(), bin.join("lake"));
    assert!(launch
        .get_envs()
        .any(|(key, value)| { key == "LEAN_SYSROOT" && value == Some(sysroot.as_os_str()) }));
    fs::remove_file(bin.join("lake")).unwrap();
    assert_eq!(launch.spawn().unwrap_err().kind(), ErrorKind::NotFound);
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
