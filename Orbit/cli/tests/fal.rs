// fal client against a mock queue: submit -> status -> result -> file download; key errors.
use argolink::error::ErrorCode;
use argolink::fal::{FalClient, FalState, run_to_end};
use serde_json::json;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[tokio::test]
async fn runs_a_job_and_downloads_the_audio() {
    let server = MockServer::start().await;
    let base = server.uri();
    Mock::given(method("POST"))
        .and(path("/elevenlabs/tts/eleven-v4"))
        .and(header("authorization", "Key test-key-0123456789"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "request_id": "req-1",
            "status_url": format!("{base}/elevenlabs/tts/requests/req-1/status"),
            "response_url": format!("{base}/elevenlabs/tts/requests/req-1"),
        })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/elevenlabs/tts/requests/req-1/status"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "status": "COMPLETED" })))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/elevenlabs/tts/requests/req-1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "audio": { "url": format!("{base}/files/out.mp3"), "file_name": "speech.mp3" }
        })))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/files/out.mp3"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"ID3fake".to_vec()))
        .mount(&server)
        .await;

    let client = FalClient::with_base("test-key-0123456789".into(), &base).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let progress = |_: FalState, _: Option<u64>| {};
    let on_req = |rid: &str| assert_eq!(rid, "req-1");
    let (result, files) = run_to_end(&client, "elevenlabs/tts/eleven-v4", &json!({ "text": "Привет" }), dir.path(), &progress, &on_req)
        .await
        .expect("run");
    assert_eq!(result["audio"]["file_name"], "speech.mp3");
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].name, "01_speech.mp3");
    assert_eq!(std::fs::read(&files[0].path).unwrap(), b"ID3fake");
    assert!(dir.path().join("result.json").exists());
}

#[tokio::test]
async fn rejected_key_is_reported() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(401).set_body_json(json!({ "detail": "Invalid key" })))
        .mount(&server)
        .await;
    let client = FalClient::with_base("bad-key-0123456789".into(), &server.uri()).unwrap();
    let err = client.submit("elevenlabs/sound-effects/v3", &json!({ "text": "door" })).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::UpstreamKeyInvalid);
    assert!(!err.message.contains("bad-key"), "the key must not leak into messages");
}

#[tokio::test]
async fn foreign_status_url_is_refused() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "request_id": "r",
            "status_url": "https://evil.example/status",
            "response_url": "https://evil.example/result",
        })))
        .mount(&server)
        .await;
    let client = FalClient::with_base("test-key-0123456789".into(), &server.uri()).unwrap();
    let err = client.submit("elevenlabs/music/v2.5", &json!({})).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::UpstreamError);
}
