use iron_lean::{
    setup_diagnostics::{
        build_workspace_setup_context, classify_lean_version, collect_setup_information_with,
        export_markdown_to_path, format_setup_markdown, resolve_log_directory,
        validate_initialize_log_cfg, validate_log_dir_syntax, validate_test_export_path,
        ExportSlot, HelpResource, LeanVersionKind, SetupEnvironment, SetupIssue,
        WorkspaceSetupContext,
    },
    workspace::{LeanFileSelection, Workspace},
};
use lsp_server::{Message, Request, RequestId};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::PathBuf,
};

#[test]
fn classifies_lean_versions_and_help_resources_strictly() {
    assert_eq!(
        classify_lean_version("Lean (version 4.36.0, arm64-apple-darwin25.0.0)"),
        LeanVersionKind::UpToDate("4.36.0".into())
    );
    assert_eq!(
        classify_lean_version("Lean (version 4.36.0-rc1, arm64-apple-darwin)"),
        LeanVersionKind::UpToDate("4.36.0-rc1".into())
    );
    assert_eq!(
        classify_lean_version("Lean (version 4.0.0-m5, commit abc)"),
        LeanVersionKind::PreStableLean4("4.0.0-m5".into())
    );
    assert_eq!(
        classify_lean_version("Lean (version 4.0.0-nightly-2023-01-01)"),
        LeanVersionKind::PreStableLean4("4.0.0-nightly-2023-01-01".into())
    );
    assert_eq!(
        classify_lean_version("Lean (version 3.51.1, commit xyz)"),
        LeanVersionKind::Lean3("3.51.1".into())
    );

    // Every HelpResource maps to a fixed HTTPS URL.
    for resource in [
        HelpResource::Learn,
        HelpResource::LeanManual,
        HelpResource::ExtensionManual,
        HelpResource::MathlibDocs,
        HelpResource::Zulip,
    ] {
        assert!(resource.url().starts_with("https://"));
    }
}

#[test]
fn collects_setup_diagnostics_without_installing_or_running_shims() {
    let dir = tempfile::tempdir().unwrap();
    let elan_home = dir.path().join("elan");
    let sysroot = elan_home.join("toolchains/leanprover--lean4---v4.36.0");
    fs::create_dir_all(elan_home.join("bin")).unwrap();
    fs::create_dir_all(sysroot.join("bin")).unwrap();

    // Fake lean & lake binaries inside sysroot (no shim invocation!).
    let shim_marker = dir.path().join("shim-invoked");
    fs::write(
        elan_home.join("bin/lean"),
        format!("#!/bin/sh\ntouch '{}'\nexit 1\n", shim_marker.display()),
    )
    .unwrap();
    fs::set_permissions(
        elan_home.join("bin/lean"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    fs::write(
        sysroot.join("bin/lean"),
        "#!/bin/sh\nif [ -z \"$LEAN_SYSROOT\" ]; then exit 2; fi\nprintf 'Lean (version 4.36.0, arm64-apple-darwin)\\n'\n",
    )
    .unwrap();
    fs::set_permissions(sysroot.join("bin/lean"), fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(sysroot.join("bin/lake"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(sysroot.join("bin/lake"), fs::Permissions::from_mode(0o700)).unwrap();

    // Fake Elan 4.4.0 returning cached default channel under --no-net!
    let dump_json = serde_json::json!({
        "elan_version": { "current": "4.4.0", "newest": { "Err": "offline" } },
        "toolchains": {
            "installed": [{ "resolved_name": "leanprover/lean4:v4.36.0", "path": sysroot }],
            "default": {
                "unresolved": { "Remote": { "origin": "leanprover/lean4", "release": "stable", "from_channel": "stable" } },
                "resolved": { "live": { "Err": "offline" }, "cached": "leanprover/lean4:v4.36.0" }
            },
            "active_override": null,
            "resolved_active": { "live": { "Err": "offline" }, "cached": "leanprover/lean4:v4.36.0" }
        }
    });
    fs::write(
        elan_home.join("bin/elan"),
        format!(
            "#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf 'elan 4.4.0 (abc)\\n'; exit 0; fi\nif [ \"$1\" = 'dump-state' ] && [ \"$2\" = '--no-net' ]; then printf '%s\\n' '{}'; exit 0; fi\nexit 1\n",
            dump_json.to_string().replace('\'', "'\"'\"'")
        ),
    )
    .unwrap();
    fs::set_permissions(
        elan_home.join("bin/elan"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();

    // 1. Installed Elan 4.4.0 + cached default channel + missing CLT -> resolves Lean 4.36.0 without running shims,
    // and produces cached-channel + missing-CLT warnings (zero errors).
    let fake_missing_xcode = dir.path().join("no-xcode-select");
    fs::write(&fake_missing_xcode, "#!/bin/sh\nexit 2\n").unwrap();
    fs::set_permissions(&fake_missing_xcode, fs::Permissions::from_mode(0o700)).unwrap();

    let report = collect_setup_information_with(
        None,
        &[],
        &SetupEnvironment {
            elan_home: Some(elan_home.clone().into_os_string()),
            home: Some(dir.path().as_os_str().to_owned()),
            path: Some("/usr/bin:/bin".into()),
            xcode_select: Some(fake_missing_xcode.clone()),
        },
    )
    .unwrap();
    assert!(!shim_marker.exists(), "must never invoke elan lean shim");
    assert!(report.errors.is_empty(), "errors: {:?}", report.errors);
    assert!(report.warnings.iter().any(|w| w.id == "lean-cached"));
    assert!(report.warnings.iter().any(|w| w.id == "clt"));
    assert!(report.markdown.contains("4.36.0"));
    assert!(report.markdown.contains("elan 4.4.0") || report.markdown.contains("4.4.0"));

    // 2. Outdated Elan 3.1.1 -> Error, does not run dump-state.
    fs::write(
        elan_home.join("bin/elan"),
        "#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf 'elan 3.1.1 (old)\\n'; exit 0; fi\nexit 99\n",
    )
    .unwrap();
    fs::set_permissions(
        elan_home.join("bin/elan"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let old_report = collect_setup_information_with(
        None,
        &[],
        &SetupEnvironment {
            elan_home: Some(elan_home.clone().into_os_string()),
            home: Some(dir.path().as_os_str().to_owned()),
            path: Some("/usr/bin:/bin".into()),
            xcode_select: None,
        },
    )
    .unwrap();
    assert!(old_report.errors.iter().any(|e| e.id == "elan"));
    assert!(old_report.markdown.contains("3.1.1"));

    // 3. Missing Elan + missing CLT -> both are Errors, relative env_path_extensions are omitted,
    // and replaced workspace root reports a workspace error.
    let empty_home = dir.path().join("empty");
    fs::create_dir_all(&empty_home).unwrap();
    let missing_report = collect_setup_information_with(
        Some(WorkspaceSetupContext {
            kind: "Lake project".into(),
            path: dir.path().join("Replaced"),
            valid_root: None,
            declared_toolchain: None,
            error: Some("The active workspace root or file was replaced; reopen it.".into()),
        }),
        &["relative/bin".into()],
        &SetupEnvironment {
            elan_home: Some(empty_home.clone().into_os_string()),
            home: Some(empty_home.into_os_string()),
            path: Some("/usr/bin:/bin".into()),
            xcode_select: Some(fake_missing_xcode),
        },
    )
    .unwrap();
    assert!(missing_report.errors.iter().any(|e| e.id == "elan"));
    assert!(missing_report.errors.iter().any(|e| e.id == "clt"));
    assert!(missing_report.errors.iter().any(|e| e.id == "workspace"));

    // 4. Rejects invalid env_path_extensions.
    assert!(collect_setup_information_with(
        None,
        &["bad\npath".into()],
        &SetupEnvironment::default(),
    )
    .is_err());

    // 5. Markdown sanitization neutralizes ANSI escapes, control/BiDi chars, newlines, and triple backticks.
    let mut dirty = missing_report;
    dirty.summary.workspace_path = Some("/tmp/bad\n```inject```\x1b[31m\u{202e}x".into());
    let md = format_setup_markdown(&dirty.summary, &dirty.errors, &dirty.warnings);
    assert!(!md.contains("\x1b[31m"));
    assert!(!md.contains('\u{202e}'));
    assert!(!md.contains("bad\n```inject```"));
}

#[test]
fn resolves_log_directories_safely_for_lake_standalone_and_absolute_paths() {
    let dir = tempfile::tempdir().unwrap();
    let project_root = dir.path().join("Proj");
    fs::create_dir_all(project_root.join("Nested")).unwrap();
    fs::write(
        project_root.join("lean-toolchain"),
        "leanprover/lean4:v4.36.0\n",
    )
    .unwrap();
    fs::write(project_root.join("lakefile.toml"), "name = \"Proj\"\n").unwrap();
    fs::write(
        project_root.join("Nested/lakefile.toml"),
        "name = \"Nested\"\n",
    )
    .unwrap();
    fs::create_dir_all(project_root.join(".git")).unwrap();
    let ws = Workspace::open(&project_root).unwrap();
    let app_logs = dir.path().join("app-config/logs");

    // Empty dir in Lake project -> .lake/logs inside workspace.
    let lake_default = resolve_log_directory(&ws, "", &app_logs).unwrap();
    assert_eq!(lake_default, ws.root().join(".lake/logs"));
    assert!(lake_default.is_dir());

    // Clean relative dir in Lake project succeeds.
    let rel = resolve_log_directory(&ws, "logs/lsp", &app_logs).unwrap();
    assert_eq!(rel, ws.root().join("logs/lsp"));
    assert!(rel.is_dir());

    // Rejects traversal, .git (including APFS mixed case), .iron-lean-*, partial creation, nested Lean boundary, and symlinks.
    for bad in [
        "..",
        "../escape",
        ".git/logs",
        ".GIT/logs",
        ".iron-lean-stage/logs",
        ".Iron-Lean-stage/logs",
        "fresh/.git",
        "Nested/logs",
        ".",
        "/",
    ] {
        assert!(
            resolve_log_directory(&ws, bad, &app_logs).is_err(),
            "expected error for {bad}"
        );
    }
    assert!(
        !ws.root().join("fresh").exists(),
        "rejected relative path must not create parent directories"
    );

    let outside = tempfile::tempdir().unwrap();
    symlink(outside.path(), ws.root().join("linkdir")).unwrap();
    assert!(resolve_log_directory(&ws, "linkdir", &app_logs).is_err());
    assert!(resolve_log_directory(&ws, "linkdir/sub", &app_logs).is_err());

    // Absolute existing user-owned dir succeeds; symlinked leaf, non-existent, and system roots fail.
    let user_abs = dir.path().join("user-logs");
    fs::create_dir(&user_abs).unwrap();
    assert_eq!(
        resolve_log_directory(&ws, user_abs.to_str().unwrap(), &app_logs).unwrap(),
        user_abs.canonicalize().unwrap()
    );
    let abs_link = dir.path().join("abs-link");
    symlink(&user_abs, &abs_link).unwrap();
    assert!(resolve_log_directory(&ws, abs_link.to_str().unwrap(), &app_logs).is_err());
    assert!(resolve_log_directory(&ws, "/System", &app_logs).is_err());
    assert!(resolve_log_directory(&ws, "/usr", &app_logs).is_err());
    assert!(resolve_log_directory(&ws, "/private/etc", &app_logs).is_err());
    assert!(resolve_log_directory(
        &ws,
        dir.path().join("does-not-exist").to_str().unwrap(),
        &app_logs
    )
    .is_err());

    // Standalone workspace: empty dir uses app-private logs (NOT parent folder!), relative dir rejected.
    let standalone_dir = dir.path().join("Loose");
    fs::create_dir(&standalone_dir).unwrap();
    let loose_file = standalone_dir.join("Only.lean");
    fs::write(&loose_file, "example : True := trivial\n").unwrap();
    let standalone = LeanFileSelection::open(&loose_file)
        .unwrap()
        .admit()
        .unwrap();
    let standalone_default = resolve_log_directory(&standalone, "", &app_logs).unwrap();
    assert_eq!(standalone_default, app_logs.canonicalize().unwrap());
    assert!(!standalone_dir.join(".lake").exists());
    assert!(resolve_log_directory(&standalone, "logs", &app_logs).is_err());

    // Syntax helper matches JS rules.
    assert!(validate_log_dir_syntax("~").is_err());
    assert!(validate_log_dir_syntax("a\\b").is_err());
    assert!(validate_log_dir_syntax(" bad").is_err());
    assert!(validate_log_dir_syntax("./logs").is_err());
    assert!(validate_log_dir_syntax("a/./b").is_err());
    assert!(validate_log_dir_syntax("///").is_err());
}

#[test]
fn enforces_initialize_log_cfg_wire_boundary() {
    let init = |params| {
        Message::Request(Request {
            id: RequestId::from(1),
            method: "initialize".into(),
            params,
        })
    };
    // Omitted or null logCfg is always allowed.
    assert!(validate_initialize_log_cfg(&init(serde_json::json!({})), None).is_ok());
    assert!(validate_initialize_log_cfg(
        &init(serde_json::json!({ "initializationOptions": { "logCfg": null } })),
        None
    )
    .is_ok());

    // Any non-null logCfg is rejected when authorized_log_dir is None.
    for bad in [
        serde_json::json!({}),
        serde_json::json!({ "logDir": "/tmp/logs" }),
        serde_json::json!("bad"),
    ] {
        assert!(validate_initialize_log_cfg(
            &init(serde_json::json!({ "initializationOptions": { "logCfg": bad } })),
            None
        )
        .is_err());
    }

    // With authorized dir, only exact matching object logDir passes.
    assert!(validate_initialize_log_cfg(
        &init(
            serde_json::json!({ "initializationOptions": { "logCfg": { "logDir": "/ok/logs" } } })
        ),
        Some("/ok/logs")
    )
    .is_ok());
    assert!(validate_initialize_log_cfg(
        &init(serde_json::json!({ "initializationOptions": { "logCfg": { "logDir": "/other" } } })),
        Some("/ok/logs")
    )
    .is_err());
    assert!(validate_initialize_log_cfg(
        &init(serde_json::json!({ "initializationOptions": { "logCfg": {} } })),
        Some("/ok/logs")
    )
    .is_err());
}

#[test]
fn exports_setup_markdown_atomically_and_rejects_links_and_oversized_reports() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("iron-lean-setup-info.md");
    export_markdown_to_path(&target, "# Setup\nOK\n").unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "# Setup\nOK\n");
    assert_eq!(
        fs::metadata(&target).unwrap().permissions().mode() & 0o777,
        0o600
    );

    // ExportSlot enforces single concurrent export and releases on Drop.
    let slot = ExportSlot::default();
    let guard = slot.acquire().unwrap();
    assert!(slot.acquire().is_err());
    drop(guard);
    assert!(slot.acquire().is_ok());

    // Overwriting a regular file succeeds atomically.
    export_markdown_to_path(&target, "# Setup\nUpdated\n").unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "# Setup\nUpdated\n");

    // Rejects symlink target, hard-link target, directory target, NUL byte, and >256 KiB.
    let outside = tempfile::tempdir().unwrap();
    let ext = outside.path().join("ext.md");
    fs::write(&ext, "keep").unwrap();
    let link_target = dir.path().join("link.md");
    symlink(&ext, &link_target).unwrap();
    assert!(export_markdown_to_path(&link_target, "# Nope\n").is_err());
    assert_eq!(fs::read_to_string(&ext).unwrap(), "keep");

    let hard_target = dir.path().join("hard.md");
    fs::hard_link(&ext, &hard_target).unwrap();
    assert!(export_markdown_to_path(&hard_target, "# Nope\n").is_err());
    assert_eq!(fs::read_to_string(&ext).unwrap(), "keep");

    let dir_target = dir.path().join("subdir.md");
    fs::create_dir(&dir_target).unwrap();
    assert!(export_markdown_to_path(&dir_target, "# Nope\n").is_err());

    assert!(export_markdown_to_path(&target, "bad\0nul").is_err());
    assert!(export_markdown_to_path(&target, &"x".repeat(256 * 1024 + 1)).is_err());

    // E2E export path validator requires canonical parent inside temp_dir, .md leaf, and non-symlink leaf.
    assert!(validate_test_export_path(&target).is_ok());
    assert!(validate_test_export_path(&link_target).is_err());
    assert!(validate_test_export_path(&PathBuf::from("/etc/setup.md")).is_err());
    assert!(validate_test_export_path(&dir.path().join("setup.txt")).is_err());
}

#[test]
fn handles_stale_workspace_id_replaced_root_override_db_and_prestable_or_lean3() {
    let dir = tempfile::tempdir().unwrap();
    let project_root = dir.path().join("Proj");
    fs::create_dir(&project_root).unwrap();
    fs::write(
        project_root.join("lean-toolchain"),
        "leanprover/lean4:v4.36.0\n",
    )
    .unwrap();
    fs::write(project_root.join("lakefile.toml"), "name = \"Proj\"\n").unwrap();
    let ws = Workspace::open(&project_root).unwrap();

    // Stale workspace ID refusal.
    assert!(build_workspace_setup_context(Some((7, &ws)), Some(8)).is_err());
    assert!(build_workspace_setup_context(None, Some(7)).is_err());
    let ok_ctx = build_workspace_setup_context(Some((7, &ws)), Some(7))
        .unwrap()
        .unwrap();
    assert!(ok_ctx.error.is_none());
    assert_eq!(
        ok_ctx.declared_toolchain.as_deref(),
        Some("leanprover/lean4:v4.36.0")
    );

    // Real replaced workspace root fails verify_ownership() and sets valid_root = None.
    let moved = dir.path().join("ProjOld");
    fs::rename(&project_root, &moved).unwrap();
    fs::create_dir(&project_root).unwrap();
    let replaced_ctx = build_workspace_setup_context(Some((7, &ws)), Some(7))
        .unwrap()
        .unwrap();
    assert!(replaced_ctx.valid_root.is_none());
    assert!(replaced_ctx.error.is_some());

    // PreStableLean4 (Warning), Lean3 (Error), OverrideDB description, and Markdown title escaping.
    let elan_home = dir.path().join("elan");
    let sysroot = elan_home.join("toolchains/custom");
    fs::create_dir_all(elan_home.join("bin")).unwrap();
    fs::create_dir_all(sysroot.join("bin")).unwrap();
    fs::write(sysroot.join("bin/lake"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(sysroot.join("bin/lake"), fs::Permissions::from_mode(0o700)).unwrap();

    let dump_json = serde_json::json!({
        "elan_version": { "current": "4.4.0", "newest": { "Ok": "4.4.0" } },
        "toolchains": {
            "installed": [{ "resolved_name": "custom", "path": sysroot }],
            "default": null,
            "active_override": {
                "unresolved": { "Local": "custom" },
                "reason": { "OverrideDB": "/tmp/ws" }
            },
            "resolved_active": { "live": { "Ok": "custom" }, "cached": null }
        }
    });
    fs::write(
        elan_home.join("bin/elan"),
        format!(
            "#!/bin/sh\nif [ \"$1\" = '--version' ]; then printf 'elan 4.4.0\\n'; exit 0; fi\nif [ \"$1\" = 'dump-state' ] && [ \"$2\" = '--no-net' ]; then printf '%s\\n' '{}'; exit 0; fi\nexit 1\n",
            dump_json.to_string().replace('\'', "'\"'\"'")
        ),
    )
    .unwrap();
    fs::set_permissions(
        elan_home.join("bin/elan"),
        fs::Permissions::from_mode(0o700),
    )
    .unwrap();

    // Pre-stable Lean 4 -> warning
    fs::write(
        sysroot.join("bin/lean"),
        "#!/bin/sh\nprintf 'Lean (version 4.0.0-m5, commit abc)\\n'\n",
    )
    .unwrap();
    fs::set_permissions(sysroot.join("bin/lean"), fs::Permissions::from_mode(0o700)).unwrap();
    let prestable = collect_setup_information_with(
        None,
        &[],
        &SetupEnvironment {
            elan_home: Some(elan_home.clone().into_os_string()),
            home: Some(dir.path().as_os_str().to_owned()),
            path: Some("/usr/bin:/bin".into()),
            xcode_select: None,
        },
    )
    .unwrap();
    assert!(prestable.warnings.iter().any(|w| w.id == "lean-prestable"));
    assert!(prestable
        .summary
        .active_toolchain
        .contains("set by elan override in /tmp/ws"));

    // Lean 3 -> error
    fs::write(
        sysroot.join("bin/lean"),
        "#!/bin/sh\nprintf 'Lean (version 3.51.1, commit xyz)\\n'\n",
    )
    .unwrap();
    let lean3 = collect_setup_information_with(
        None,
        &[],
        &SetupEnvironment {
            elan_home: Some(elan_home.into_os_string()),
            home: Some(dir.path().as_os_str().to_owned()),
            path: Some("/usr/bin:/bin".into()),
            xcode_select: None,
        },
    )
    .unwrap();
    assert!(lean3.errors.iter().any(|e| e.id == "lean"));

    // Markdown issue title escaping & empty detail handling.
    let md = format_setup_markdown(
        &lean3.summary,
        &[SetupIssue {
            id: "test".into(),
            title: "Bad [link](https://evil.invalid) **bold**".into(),
            detail: "".into(),
        }],
        &[],
    );
    assert!(md.contains("\\[link\\](https://evil.invalid) \\*\\*bold\\*\\*"));
    assert!(md.contains("(empty)"));
}
