// Config: load_or_create / save (atomic, preserves unknown keys), listen_addr.
use argolink::config::{Config, DEFAULT_PORT};

fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[test]
fn creates_config_with_defaults() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("nested").join(".argolink");
    let cfg = Config::load_or_create(&dir).unwrap();
    assert!(is_hex(&cfg.token, 64));
    assert!(is_hex(&cfg.machine_id, 16));
    assert_eq!(cfg.port, DEFAULT_PORT);
    assert_eq!(cfg.bind, "127.0.0.1");
    assert!(!cfg.allow_remote);
    assert!(cfg.server_url.is_none());
    assert!(dir.join("config.json").is_file());
    assert!(!dir.join("config.json.tmp").exists());

    // Second load returns the same identity.
    let again = Config::load_or_create(&dir).unwrap();
    assert_eq!(again, cfg);
}

#[test]
fn file_uses_camel_case_keys() {
    let tmp = tempfile::tempdir().unwrap();
    let mut cfg = Config::load_or_create(tmp.path()).unwrap();
    cfg.server_url = Some("https://gw.example.com".into());
    cfg.save(tmp.path()).unwrap();
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(tmp.path().join("config.json")).unwrap()).unwrap();
    assert_eq!(v["machineId"], cfg.machine_id);
    assert_eq!(v["allowRemote"], false);
    assert_eq!(v["serverUrl"], "https://gw.example.com");
    assert_eq!(v["port"], 47851);
}

#[test]
fn unknown_keys_are_preserved_and_missing_fields_defaulted() {
    let tmp = tempfile::tempdir().unwrap();
    let token = "a".repeat(64);
    std::fs::write(
        tmp.path().join("config.json"),
        format!(r#"{{"token":"{token}","machineId":"0123456789abcdef","custom":{{"x":1}},"port":50000}}"#),
    )
    .unwrap();
    let mut cfg = Config::load_or_create(tmp.path()).unwrap();
    assert_eq!(cfg.token, token);
    assert_eq!(cfg.port, 50000);
    assert_eq!(cfg.bind, "127.0.0.1");
    assert_eq!(cfg.extra["custom"]["x"], 1);

    cfg.allow_remote = true;
    cfg.save(tmp.path()).unwrap();
    let again = Config::load_or_create(tmp.path()).unwrap();
    assert!(again.allow_remote);
    assert_eq!(again.extra["custom"]["x"], 1);
}

#[test]
fn missing_token_is_generated_and_written_back() {
    let tmp = tempfile::tempdir().unwrap();
    std::fs::write(tmp.path().join("config.json"), r#"{"machineId":"0123456789abcdef","serverUrl":null}"#).unwrap();
    let cfg = Config::load_or_create(tmp.path()).unwrap();
    assert!(is_hex(&cfg.token, 64));
    assert_eq!(cfg.machine_id, "0123456789abcdef");
    let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(tmp.path().join("config.json")).unwrap()).unwrap();
    assert_eq!(stored["token"], cfg.token);
}

#[test]
fn invalid_files_are_errors_and_not_overwritten() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("config.json");

    std::fs::write(&path, "{ not json").unwrap();
    assert!(Config::load_or_create(tmp.path()).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");

    let bad = r#"{"token":"short","machineId":"0123456789abcdef"}"#;
    std::fs::write(&path, bad).unwrap();
    assert!(Config::load_or_create(tmp.path()).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), bad);
}

#[cfg(unix)]
#[test]
fn config_file_is_private_on_unix() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    Config::load_or_create(tmp.path()).unwrap();
    let mode = std::fs::metadata(tmp.path().join("config.json")).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[test]
fn listen_addr_respects_allow_remote() {
    let mut cfg = Config::generate();
    cfg.bind = "0.0.0.0".into();
    cfg.port = 50001;
    assert_eq!(cfg.listen_addr().to_string(), "127.0.0.1:50001");
    cfg.allow_remote = true;
    assert_eq!(cfg.listen_addr().to_string(), "0.0.0.0:50001");
    cfg.bind = "garbage".into();
    assert_eq!(cfg.listen_addr().to_string(), "127.0.0.1:50001");
}

#[test]
fn dir_override() {
    let p = std::path::Path::new("/x/y");
    assert_eq!(Config::dir(Some(p)), p);
    assert!(Config::dir(None).ends_with(".argolink"));
}
