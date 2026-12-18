// Wire types: every valid contract fixture must deserialize into the Rust type and serialize back to
// the same JSON (null and absent optional fields are treated alike, numbers compare by value).
use std::path::PathBuf;

use argolink::wire::*;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("contracts").join("fixtures")
}

struct Case {
    file: String,
    name: String,
    def: String,
    data: Value,
}

fn valid_cases() -> Vec<Case> {
    let mut out = Vec::new();
    for file in ["common", "server-auth", "server-user", "server-jobs", "daemon"] {
        let path = fixtures_dir().join(format!("{file}.json"));
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let doc: Value = serde_json::from_str(&text).unwrap();
        for c in doc["cases"].as_array().unwrap() {
            if c["valid"].as_bool() != Some(true) {
                continue;
            }
            out.push(Case {
                file: file.to_string(),
                name: c["name"].as_str().unwrap().to_string(),
                def: c["schema"].as_str().unwrap().rsplit('/').next().unwrap().to_string(),
                data: c["data"].clone(),
            });
        }
    }
    out
}

/// Removes nulls and turns every number into f64 so that equivalent JSON compares equal.
fn norm(v: &Value) -> Value {
    match v {
        Value::Null => Value::Null,
        Value::Number(n) => json!(n.as_f64()),
        Value::Array(a) => Value::Array(a.iter().map(norm).collect()),
        Value::Object(o) => Value::Object(o.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), norm(v))).collect()),
        other => other.clone(),
    }
}

fn rt<T: Serialize + DeserializeOwned>(c: &Case) {
    let parsed: T = serde_json::from_value(c.data.clone()).unwrap_or_else(|e| panic!("{}/{}: deserialize: {e}", c.file, c.name));
    let back = serde_json::to_value(&parsed).unwrap();
    assert_eq!(norm(&back), norm(&c.data), "{}/{} ({}): roundtrip differs", c.file, c.name, c.def);
}

/// Contract definitions that are plain strings / handled elsewhere (no struct to roundtrip).
const SKIPPED: &[&str] = &[
    "Money",
    "MoneyPositive",
    "MoneyNonNegative",
    "Timestamp",
    "JobId",
    "DaemonConfig",
    "AuthRedirectParams",
    "DevLoginQuery",
    "DevLoginForm",
];

#[test]
fn valid_fixtures_roundtrip() {
    let cases = valid_cases();
    assert!(cases.len() > 50, "fixtures not found?");
    let mut covered = 0;
    for c in &cases {
        match c.def.as_str() {
            "ErrorEnvelope" => rt::<ErrorEnvelope>(c),
            "OkResponse" => rt::<OkResponse>(c),
            "JobError" => rt::<JobError>(c),
            "ServerHealth" => rt::<ServerHealth>(c),
            "AuthStartQuery" => rt::<AuthStartQuery>(c),
            "AuthCallbackQuery" => rt::<AuthCallbackQuery>(c),
            "TokenRequest" => rt::<TokenRequest>(c),
            "TokenResponse" => rt::<TokenResponse>(c),
            "RefreshRequest" => rt::<RefreshRequest>(c),
            "DeviceRequest" => rt::<DeviceRequest>(c),
            "MeResponse" => rt::<MeResponse>(c),
            "BudgetSummary" => rt::<BudgetSummary>(c),
            "CatalogResponse" => rt::<CatalogResponse>(c),
            "QuoteRequest" => rt::<QuoteRequest>(c),
            "QuoteResponse" => rt::<QuoteResponse>(c),
            "Upload" => rt::<Upload>(c),
            "JobSubmitRequest" => rt::<JobSubmitRequest>(c),
            "JobCancelByKeyRequest" => rt::<JobCancelByKeyRequest>(c),
            "Job" => rt::<Job>(c),
            "JobListQuery" => rt::<JobListQuery>(c),
            "JobListResponse" => rt::<JobListResponse>(c),
            "AckRequest" => rt::<AckRequest>(c),
            "AckResponse" => rt::<AckResponse>(c),
            "UsageQuery" => rt::<UsageQuery>(c),
            "UsageListResponse" => rt::<UsageListResponse>(c),
            "Health" => rt::<DaemonHealth>(c),
            "AuthStatus" => rt::<AuthStatus>(c),
            "AuthHandoverRequest" => rt::<AuthHandOverRequest>(c),
            "SignOutQuery" => rt::<SignOutQuery>(c),
            "CatalogCached" => rt::<CatalogCached>(c),
            "SessionList" => rt::<SessionList>(c),
            "SessionCreateRequest" => rt::<SessionCreateRequest>(c),
            "SessionInfo" => rt::<SessionInfo>(c),
            "SessionUpdateRequest" => rt::<SessionUpdateRequest>(c),
            "SessionDeleteQuery" => rt::<SessionDeleteQuery>(c),
            "SendRequest" => rt::<SendRequest>(c),
            "SendResponse" => rt::<SendResponse>(c),
            "EventsQuery" => rt::<EventsQuery>(c),
            "EventsPage" => rt::<EventsPage>(c),
            "Entry" => rt::<Entry>(c),
            "JobsQuery" => rt::<JobsQuery>(c),
            "LocalJobList" => rt::<LocalJobList>(c),
            "LocalJob" => rt::<LocalJob>(c),
            "Settings" => rt::<DaemonSettings>(c),
            "SettingsUpdate" => rt::<DaemonSettingsUpdate>(c),
            "SettingsUpdateResponse" => rt::<DaemonSettingsUpdateResponse>(c),
            "WsQuery" => rt::<WsQuery>(c),
            "WsMessage" => rt::<WsMessage>(c),
            other if SKIPPED.contains(&other) => continue,
            other => panic!("no Rust type mapped for fixture schema {other} ({}/{})", c.file, c.name),
        }
        covered += 1;
    }
    assert!(covered > 40, "only {covered} cases covered");
}

#[test]
fn session_project_name_distinguishes_absent_and_null() {
    let absent: SessionUpdateRequest = serde_json::from_value(json!({ "title": "x" })).unwrap();
    assert_eq!(absent.project_name, None);
    assert_eq!(serde_json::to_value(&absent).unwrap(), json!({ "title": "x" }));

    let null: SessionUpdateRequest = serde_json::from_value(json!({ "projectName": null })).unwrap();
    assert_eq!(null.project_name, Some(None));
    assert_eq!(serde_json::to_value(&null).unwrap(), json!({ "projectName": null }));

    let set: SessionUpdateRequest = serde_json::from_value(json!({ "projectName": "p" })).unwrap();
    assert_eq!(set.project_name, Some(Some("p".to_string())));
}

#[test]
fn auth_status_parses_contract_json() {
    // Shape used by cli/src/auth (SessionManager) for AuthStatus.
    let st: AuthStatus = serde_json::from_value(json!({
        "signedIn": true,
        "user": { "id": "usr_01JBXK6Z8Q4T3M2N1P0R9S0001", "email": "a@b.c", "name": "A" },
        "serverUrl": "https://gw.example.com",
        "sessionId": "sid_01JBXK6Z8Q4T3M2N1P0R9S0001",
        "since": "2026-10-27T12:00:00.000Z",
        "lastError": null
    }))
    .unwrap();
    assert!(st.signed_in);
    assert_eq!(st.user.unwrap().email, "a@b.c");
    assert!(st.last_error.is_none());

    let out: AuthStatus = serde_json::from_value(json!({
        "signedIn": false, "user": null, "serverUrl": null, "sessionId": null, "since": null,
        "lastError": { "code": "invalid_grant", "message": "Сессия отозвана", "at": "2026-10-27T12:00:00.000Z" }
    }))
    .unwrap();
    assert!(!out.signed_in);
    assert_eq!(out.last_error.unwrap().code, argolink::error::ErrorCode::InvalidGrant);
}

#[test]
fn job_state_helpers() {
    assert!(JobState::Succeeded.is_terminal());
    assert!(JobState::OutcomeUnknown.is_terminal());
    assert!(!JobState::Pending.is_terminal());
    assert_eq!(JobState::OutcomeUnknown.as_str(), "outcome_unknown");
    assert_eq!(serde_json::to_value(JobState::OutcomeUnknown).unwrap(), json!("outcome_unknown"));
    assert_eq!(serde_json::to_value(LocalPhase::Downloading).unwrap(), json!("downloading"));
}
