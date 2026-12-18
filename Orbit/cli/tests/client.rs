// HttpServerApi against a wiremock server: request shape, error mapping, Retry-After, Idempotency-Key,
// If-None-Match, uploads, query strings, Range-resumed downloads, transport failures.
use std::path::PathBuf;

use argolink::client::{HttpServerApi, ServerApi};
use argolink::error::ErrorCode;
use argolink::wire::*;
use serde_json::{json, Value};
use url::Url;
use wiremock::matchers::{body_bytes, body_json, header, header_exists, method, path, query_param};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

const AT: &str = "access-token";
const JOB_ID: &str = "job_01JBXK6Z8Q4T3M2N1P0R9S0001";

fn fixture(file: &str, def: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("contracts").join("fixtures").join(file);
    let doc: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    doc["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["valid"] == true && c["schema"].as_str().unwrap().ends_with(&format!("#/$defs/{def}")))
        .unwrap_or_else(|| panic!("no valid fixture for {def}"))["data"]
        .clone()
}

async fn setup() -> (MockServer, HttpServerApi) {
    let server = MockServer::start().await;
    let api = HttpServerApi::new(Url::parse(&server.uri()).unwrap(), "cli/test".into()).unwrap();
    (server, api)
}

fn envelope(code: &str, message: &str) -> Value {
    json!({ "error": { "code": code, "message": message } })
}

#[tokio::test]
async fn token_exchange_posts_code_and_verifier_with_client_header() {
    let (server, api) = setup().await;
    Mock::given(method("POST"))
        .and(path("/auth/token"))
        .and(header("x-argolink-client", "cli/test"))
        .and(body_json(json!({ "code": "c0de", "verifier": "v3rifier" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(fixture("server-auth.json", "TokenResponse")))
        .expect(1)
        .mount(&server)
        .await;
    let t = api.token_exchange("c0de", "v3rifier").await.unwrap();
    assert_eq!(t.token_type, "Bearer");
    assert!(t.expires_in > 0);
}

#[tokio::test]
async fn refresh_logout_and_device_session() {
    let (server, api) = setup().await;
    let token = fixture("server-auth.json", "TokenResponse");
    Mock::given(method("POST"))
        .and(path("/auth/refresh"))
        .and(body_json(json!({ "refreshToken": "r1" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(&token))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/auth/logout"))
        .and(body_json(json!({ "refreshToken": "r1" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "ok": true })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/auth/device"))
        .and(header("authorization", "Bearer access-token"))
        .and(body_json(json!({ "machineId": "0123456789abcdef", "hostname": "pc", "clientVersion": "0.1.0" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(&token))
        .expect(1)
        .mount(&server)
        .await;

    api.refresh("r1").await.unwrap();
    api.logout("r1").await.unwrap();
    let req = DeviceRequest { machine_id: "0123456789abcdef".into(), hostname: "pc".into(), client_version: Some("0.1.0".into()) };
    api.create_device_session(AT, &req).await.unwrap();
}

#[tokio::test]
async fn error_envelope_maps_to_api_error_keeping_status() {
    let (server, api) = setup().await;
    Mock::given(method("POST"))
        .and(path("/auth/refresh"))
        .respond_with(ResponseTemplate::new(400).set_body_json(envelope("invalid_grant", "Сессия недействительна")))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/me"))
        .respond_with(ResponseTemplate::new(401).set_body_json(envelope("unauthorized", "Токен просрочен")))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/quote"))
        .respond_with(ResponseTemplate::new(402).set_body_json(json!({
            "error": { "code": "insufficient_balance", "message": "Недостаточно средств",
                       "details": { "required": "1.000000", "available": "0.500000" } }
        })))
        .mount(&server)
        .await;

    let e = api.refresh("x").await.unwrap_err();
    assert_eq!((e.code, e.status), (ErrorCode::InvalidGrant, 400));
    assert_eq!(e.message, "Сессия недействительна");

    let e = api.me(AT).await.unwrap_err();
    assert_eq!((e.code, e.status), (ErrorCode::Unauthorized, 401));

    let req = QuoteRequest { model: "gpt-image-2".into(), params: Default::default(), catalog_version: None };
    let e = api.quote(AT, &req).await.unwrap_err();
    assert_eq!((e.code, e.status), (ErrorCode::InsufficientBalance, 402));
    assert_eq!(e.details.unwrap()["available"], "0.500000");
}

#[tokio::test]
async fn unknown_error_code_and_non_json_error_bodies() {
    let (server, api) = setup().await;
    Mock::given(method("GET"))
        .and(path(format!("/api/jobs/{JOB_ID}")))
        .respond_with(ResponseTemplate::new(418).set_body_json(envelope("brand_new_code", "Из будущего")))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/me"))
        .respond_with(ResponseTemplate::new(502).set_body_string("<html>Bad gateway</html>"))
        .mount(&server)
        .await;
    let e = api.get_job(AT, JOB_ID).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::Unknown);
    assert_eq!(e.status, 418);
    let e = api.me(AT).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::ServerUnreachable);
    assert_eq!(e.status, 502);
}

#[tokio::test]
async fn rate_limited_exposes_retry_after() {
    let (server, api) = setup().await;
    Mock::given(method("GET"))
        .and(path("/api/me"))
        .respond_with(
            ResponseTemplate::new(429)
                .insert_header("Retry-After", "7")
                .set_body_json(json!({ "error": { "code": "rate_limited", "message": "Слишком часто", "retryAfter": 3 } })),
        )
        .mount(&server)
        .await;
    let e = api.me(AT).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::RateLimited);
    assert_eq!(e.status, 429);
    assert_eq!(e.retry_after, Some(7), "header wins over body");
}

#[tokio::test]
async fn submit_job_sends_idempotency_key_and_reports_replay() {
    let (server, api) = setup().await;
    let job = fixture("server-jobs.json", "Job");
    Mock::given(method("POST"))
        .and(path("/api/jobs"))
        .and(header("idempotency-key", "lj_FIRST000000000000000000000"))
        .respond_with(ResponseTemplate::new(202).set_body_json(&job))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/jobs"))
        .and(header("idempotency-key", "lj_REPLAY00000000000000000000"))
        .respond_with(ResponseTemplate::new(200).insert_header("Idempotent-Replayed", "true").set_body_json(&job))
        .expect(1)
        .mount(&server)
        .await;

    let req = JobSubmitRequest {
        model: "nano-banana-pro".into(),
        params: serde_json::from_value(json!({ "prompt": "кот" })).unwrap(),
        catalog_version: Some("v".into()),
        client: None,
    };
    let (j, replayed) = api.submit_job(AT, &req, "lj_FIRST000000000000000000000").await.unwrap();
    assert!(!replayed);
    assert_eq!(j.id, job["id"]);
    let (_, replayed) = api.submit_job(AT, &req, "lj_REPLAY00000000000000000000").await.unwrap();
    assert!(replayed);
}

#[tokio::test]
async fn cancel_by_key_posts_the_submit_body_with_the_key() {
    let (server, api) = setup().await;
    let job = fixture("server-jobs.json", "Job");
    Mock::given(method("POST"))
        .and(path("/api/jobs/cancel-by-key"))
        .and(header("authorization", format!("Bearer {AT}").as_str()))
        .and(body_json(json!({
            "idempotencyKey": "lj_FIRST000000000000000000000",
            "model": "nano-banana-pro",
            "params": { "prompt": "кот" },
            "catalogVersion": "v",
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(&job))
        .expect(1)
        .mount(&server)
        .await;
    let req = JobSubmitRequest {
        model: "nano-banana-pro".into(),
        params: serde_json::from_value(json!({ "prompt": "кот" })).unwrap(),
        catalog_version: Some("v".into()),
        client: None,
    };
    let j = api.cancel_by_key(AT, &req, "lj_FIRST000000000000000000000").await.unwrap();
    assert_eq!(j.id, job["id"]);
}

#[tokio::test]
async fn catalog_conditional_get() {
    let (server, api) = setup().await;
    let cat = fixture("server-user.json", "CatalogResponse");
    Mock::given(method("GET"))
        .and(path("/api/catalog"))
        .and(header("if-none-match", "\"v1\""))
        .respond_with(ResponseTemplate::new(304))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/catalog"))
        .respond_with(ResponseTemplate::new(200).insert_header("ETag", "\"v1\"").set_body_json(&cat))
        .mount(&server)
        .await;
    assert!(api.catalog(AT, Some("\"v1\"")).await.unwrap().is_none());
    let got = api.catalog(AT, None).await.unwrap().unwrap();
    assert_eq!(got.version, cat["version"]);
}

#[tokio::test]
async fn upload_sends_raw_body_with_encoded_filename() {
    let (server, api) = setup().await;
    let bytes = vec![0x89, b'P', b'N', b'G', 1, 2, 3];
    Mock::given(method("POST"))
        .and(path("/api/uploads"))
        .and(header("content-type", "image/png"))
        .and(header("x-filename", "%D0%BA%D0%BE%D1%82%20a.png"))
        .and(body_bytes(bytes.clone()))
        .respond_with(ResponseTemplate::new(201).set_body_json(fixture("server-user.json", "Upload")))
        .expect(1)
        .mount(&server)
        .await;
    let up = api.upload(AT, bytes, "image/png", Some("кот a.png")).await.unwrap();
    assert!(up.r#ref.starts_with("upload:upl_"));
}

#[tokio::test]
async fn list_jobs_and_usage_serialize_query() {
    let (server, api) = setup().await;
    Mock::given(method("GET"))
        .and(path("/api/jobs"))
        .and(query_param("state", "queued,pending"))
        .and(query_param("kind", "video"))
        .and(query_param("limit", "5"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [], "nextCursor": null })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/usage"))
        .and(query_param("month", "2026-10"))
        .respond_with(ResponseTemplate::new(200).set_body_json(fixture("server-jobs.json", "UsageListResponse")))
        .expect(1)
        .mount(&server)
        .await;
    let q = JobListQuery { state: Some("queued,pending".into()), kind: Some(JobKind::Video), cursor: None, limit: Some(5) };
    assert!(api.list_jobs(AT, &q).await.unwrap().items.is_empty());
    let u = UsageQuery { month: Some("2026-10".into()), ..Default::default() };
    api.usage(AT, &u).await.unwrap();
}

#[tokio::test]
async fn cancel_and_ack() {
    let (server, api) = setup().await;
    Mock::given(method("POST"))
        .and(path(format!("/api/jobs/{JOB_ID}/cancel")))
        .respond_with(ResponseTemplate::new(200).set_body_json(fixture("server-jobs.json", "Job")))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(format!("/api/jobs/{JOB_ID}/ack")))
        .and(body_json(json!({})))
        .respond_with(ResponseTemplate::new(200).set_body_json(fixture("server-jobs.json", "AckResponse")))
        .expect(1)
        .mount(&server)
        .await;
    api.cancel_job(AT, JOB_ID).await.unwrap();
    assert!(api.ack_job(AT, JOB_ID).await.unwrap().ok);
}

// ------------------------------------------------------------------ downloads

/// Serves `data`, honouring `Range: bytes=a-` with 206 / 416 like the gateway.
struct RangeServer {
    data: Vec<u8>,
    honor_range: bool,
}

impl Respond for RangeServer {
    fn respond(&self, req: &Request) -> ResponseTemplate {
        let total = self.data.len();
        let range = req.headers.get("range").and_then(|v| v.to_str().ok()).map(str::to_string);
        match (range, self.honor_range) {
            (Some(r), true) => {
                let start: usize = r.trim_start_matches("bytes=").trim_end_matches('-').parse().unwrap();
                if start >= total {
                    ResponseTemplate::new(416)
                        .insert_header("Content-Range", format!("bytes */{total}"))
                        .set_body_json(envelope("range_not_satisfiable", "Неверный диапазон"))
                } else {
                    ResponseTemplate::new(206)
                        .insert_header("Content-Range", format!("bytes {start}-{}/{total}", total - 1))
                        .set_body_bytes(self.data[start..].to_vec())
                }
            }
            _ => ResponseTemplate::new(200).set_body_bytes(self.data.clone()),
        }
    }
}

async fn open_rw(path: &std::path::Path) -> tokio::fs::File {
    tokio::fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path).await.unwrap()
}

fn payload() -> Vec<u8> {
    (0..5000u32).map(|i| (i % 251) as u8).collect()
}

async fn mount_asset(server: &MockServer, honor_range: bool) {
    Mock::given(method("GET"))
        .and(path(format!("/api/jobs/{JOB_ID}/assets/0")))
        .and(header_exists("authorization"))
        .respond_with(RangeServer { data: payload(), honor_range })
        .mount(server)
        .await;
}

#[tokio::test]
async fn download_full_file() {
    let (server, api) = setup().await;
    mount_asset(&server, true).await;
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path().join("a.part");
    let mut f = open_rw(&p).await;
    let total = api.download_asset(AT, JOB_ID, 0, 0, &mut f).await.unwrap();
    assert_eq!(total, 5000);
    assert_eq!(std::fs::read(&p).unwrap(), payload());
}

#[tokio::test]
async fn download_resumes_with_range() {
    let (server, api) = setup().await;
    mount_asset(&server, true).await;
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path().join("a.part");
    std::fs::write(&p, &payload()[..1200]).unwrap();
    let mut f = open_rw(&p).await;
    let total = api.download_asset(AT, JOB_ID, 0, 1200, &mut f).await.unwrap();
    assert_eq!(total, 5000);
    assert_eq!(std::fs::read(&p).unwrap(), payload());

    let reqs = server.received_requests().await.unwrap();
    assert_eq!(reqs[0].headers.get("range").unwrap().to_str().unwrap(), "bytes=1200-");
}

#[tokio::test]
async fn download_restarts_when_server_ignores_range() {
    let (server, api) = setup().await;
    mount_asset(&server, false).await;
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path().join("a.part");
    std::fs::write(&p, vec![0xAAu8; 700]).unwrap(); // stale garbage
    let mut f = open_rw(&p).await;
    let total = api.download_asset(AT, JOB_ID, 0, 700, &mut f).await.unwrap();
    assert_eq!(total, 5000);
    assert_eq!(std::fs::read(&p).unwrap(), payload());
}

#[tokio::test]
async fn download_with_complete_file_and_416_returns_total() {
    let (server, api) = setup().await;
    mount_asset(&server, true).await;
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path().join("a.part");
    std::fs::write(&p, payload()).unwrap();
    let mut f = open_rw(&p).await;
    assert_eq!(api.download_asset(AT, JOB_ID, 0, 5000, &mut f).await.unwrap(), 5000);
    assert_eq!(std::fs::read(&p).unwrap(), payload());

    // Offset beyond the real size is a genuine error.
    let e = api.download_asset(AT, JOB_ID, 0, 9000, &mut f).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::RangeNotSatisfiable);
}

#[tokio::test]
async fn download_error_statuses_are_mapped() {
    let (server, api) = setup().await;
    Mock::given(method("GET"))
        .and(path(format!("/api/jobs/{JOB_ID}/assets/1")))
        .respond_with(ResponseTemplate::new(410).set_body_json(envelope("asset_expired", "Файл удалён")))
        .mount(&server)
        .await;
    let tmp = tempfile::tempdir().unwrap();
    let mut f = open_rw(&tmp.path().join("x")).await;
    let e = api.download_asset(AT, JOB_ID, 1, 0, &mut f).await.unwrap_err();
    assert_eq!((e.code, e.status), (ErrorCode::AssetExpired, 410));
}

#[tokio::test]
async fn unreachable_server_is_status_zero_server_unreachable() {
    // Bind then drop a listener to get a port nobody listens on.
    let port = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let api = HttpServerApi::new(Url::parse(&format!("http://127.0.0.1:{port}")).unwrap(), "daemon/test".into()).unwrap();
    let e = api.me(AT).await.unwrap_err();
    assert_eq!((e.code, e.status), (ErrorCode::ServerUnreachable, 0));
}
