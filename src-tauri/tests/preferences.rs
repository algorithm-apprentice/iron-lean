use iron_lean::preferences::Preferences;
use std::{fs, os::unix::fs::PermissionsExt};

const FIRST: &str = r#"{"version":1,"unicode":{"enabled":true}}"#;
const SECOND: &str = r#"{"version":1,"unicode":{"enabled":false}}"#;

#[test]
fn saves_only_the_expected_record_and_loads_it_after_reopening() {
    let fixture = tempfile::tempdir().unwrap();
    let file = fixture.path().join("preferences.json");
    let prefs = Preferences::new(file.clone());
    assert_eq!(prefs.load().unwrap(), None);
    prefs.save(FIRST, None, false).unwrap();
    assert!(prefs.save(SECOND, None, false).is_err());
    assert_eq!(
        Preferences::new(file.clone()).load().unwrap().as_deref(),
        Some(FIRST)
    );
    prefs.save(SECOND, Some(FIRST), false).unwrap();
    assert_eq!(
        Preferences::new(file).load().unwrap().as_deref(),
        Some(SECOND)
    );
}

#[test]
fn does_not_overwrite_malformed_or_newer_records_without_an_explicit_reset() {
    let fixture = tempfile::tempdir().unwrap();
    let file = fixture.path().join("preferences.json");
    let prefs = Preferences::new(file.clone());
    for existing in ["not JSON", r#"{"version":90,"future":true}"#] {
        fs::write(&file, existing).unwrap();
        assert!(prefs.save(FIRST, Some(existing), false).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), existing);
        prefs.save(FIRST, Some(existing), true).unwrap();
        assert_eq!(prefs.load().unwrap().as_deref(), Some(FIRST));
    }
}

#[test]
fn reset_refuses_a_replacement_record_and_failed_writes_keep_the_previous_data() {
    let fixture = tempfile::tempdir().unwrap();
    let file = fixture.path().join("preferences.json");
    let prefs = Preferences::new(file.clone());
    fs::write(&file, SECOND).unwrap();
    assert!(prefs
        .save(FIRST, Some("old malformed record"), true)
        .is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), SECOND);

    if unsafe { libc::geteuid() } != 0 {
        let original = fs::metadata(fixture.path()).unwrap().permissions();
        fs::set_permissions(fixture.path(), fs::Permissions::from_mode(0o500)).unwrap();
        let result = prefs.save(FIRST, Some(SECOND), false);
        fs::set_permissions(fixture.path(), original).unwrap();
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), SECOND);
    }
}
