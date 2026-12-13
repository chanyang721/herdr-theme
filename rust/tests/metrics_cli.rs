//! Exercise the public command, including its argument validation and routing.
use serde_json::Value;

#[test]
fn remote_detail_request_cannot_return_local_counters() {
    let home = tempfile::tempdir().unwrap();
    let output = herdr_theme::common::command(env!("CARGO_BIN_EXE_herdr-theme"))
        .args([
            "pinned_system_metrics",
            "--machine",
            "bad/name",
            "--details",
        ])
        .env("HERDR_APP_HOME", home.path())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["error"], "Invalid machine name");
    assert_eq!(value["details"]["available"], false);
    assert!(value.get("cpu").is_none());
}

#[test]
#[cfg(target_os = "macos")]
fn public_command_returns_live_details_without_a_preexisting_sample() {
    let home = tempfile::tempdir().unwrap();
    let output = herdr_theme::common::command(env!("CARGO_BIN_EXE_herdr-theme"))
        .args(["pinned_system_metrics", "--details"])
        .env("HERDR_APP_HOME", home.path())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(value.get("error").is_none(), "{value}");
    assert!((0.0..=100.0).contains(&value["cpu"].as_f64().unwrap()));
    assert_eq!(value["details"]["available"], true);
    assert!(!value["details"]["cores"].as_array().unwrap().is_empty());
    assert!(value["details"]["processes"].as_array().unwrap().len() <= 20);
    assert!(value["details"]["swap"]["used"].as_u64().is_some());
    let coverage = &value["details"]["processCoverage"];
    assert_eq!(coverage["scope"], "readable_processes");
    assert_eq!(coverage["snapshot"], "after");
    assert_eq!(
        coverage["listed"].as_u64().unwrap(),
        coverage["read"].as_u64().unwrap() + coverage["unread"].as_u64().unwrap()
    );
    assert_eq!(
        value["details"]["processCoverageBefore"]["snapshot"],
        "before"
    );
    if let Some(sessions) = value["details"]["sessionCoverage"].as_object() {
        assert_eq!(
            sessions["listed"].as_u64().unwrap(),
            sessions["verified"].as_u64().unwrap() + sessions["unverified"].as_u64().unwrap()
        );
    } else {
        assert_eq!(value["details"]["sessionStatus"], "unavailable");
        assert!(value["details"]["processes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row.get("session").is_none()));
    }
    assert!(!value.to_string().contains("argv"));
}
