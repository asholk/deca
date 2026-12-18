// Catalog logic: same results as the reference catalog/test/helpers.ts on catalog/fixtures/*.json,
// implicit prompt, and the server catalog cache (ETag revalidation, stale fallback).
use std::path::PathBuf;
use std::sync::Mutex;

use argolink::catalog::{self, Catalog, CatalogCache};
use argolink::client::ServerApi;
use argolink::error::{ApiError, ErrorCode};
use argolink::wire::*;
use serde_json::{json, Map, Value};

fn fixture(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("catalog").join("fixtures").join(name);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// Fixture requests omit the prompt (catalog parameters only); add one like a real caller does.
fn with_prompt(request: &Value) -> Map<String, Value> {
    let mut m = request.as_object().unwrap().clone();
    m.entry("prompt").or_insert(json!("тестовый промпт"));
    m
}

#[test]
fn valid_fixtures_match_reference() {
    let cat = catalog::embedded().unwrap();
    let mut n = 0;
    for file in ["image.json", "video.json"] {
        let fx = fixture(file);
        for c in fx["valid"].as_array().unwrap() {
            let id = c["id"].as_str().unwrap();
            let model = cat.model(c["model"].as_str().unwrap()).unwrap_or_else(|| panic!("{id}: model"));
            let params = with_prompt(&c["request"]);
            let v = catalog::validate(model, &params).unwrap();
            assert!(v.is_ok(), "{id}: {v:?}");
            let micros = catalog::estimate_micros(model, &params).unwrap();
            assert_eq!(micros, c["expected_max_cost_micro"].as_i64().unwrap(), "{id}");
            assert_eq!(argolink::money::format(micros), c["expected_max_cost"].as_str().unwrap(), "{id}");
            if let Some(ep) = c["expected_endpoint"].as_str() {
                assert_eq!(catalog::resolve_endpoint(model, &params), ep, "{id}");
            }
            n += 1;
        }
    }
    assert!(n >= 16, "expected a valid sample per model, got {n}");
}

#[test]
fn invalid_fixtures_match_reference_codes() {
    let cat = catalog::embedded().unwrap();
    let mut n = 0;
    for file in ["image.json", "video.json"] {
        let fx = fixture(file);
        for c in fx["invalid"].as_array().unwrap() {
            let id = c["id"].as_str().unwrap();
            let want = c["error"].as_str().unwrap();
            let Some(model) = cat.model(c["model"].as_str().unwrap()) else {
                assert_eq!(want, "unknown_model", "{id}");
                continue;
            };
            let params = with_prompt(&c["request"]);
            let issues = catalog::validate(model, &params).unwrap().expect_err(id);
            assert_eq!(issues[0].code, want, "{id}: {issues:?}");
            n += 1;
        }
    }
    assert!(n >= 10, "got {n}");
}

#[test]
fn prompt_is_implicitly_required_string() {
    let cat = catalog::embedded().unwrap();
    let model = cat.model("gpt-image-2").unwrap();

    let none = Map::new();
    let issues = catalog::validate(model, &none).unwrap().unwrap_err();
    assert_eq!(issues[0].code, "missing_required");
    assert_eq!(issues[0].param.as_deref(), Some("prompt"));

    let mut p = Map::new();
    p.insert("prompt".into(), json!(42));
    assert_eq!(catalog::validate(model, &p).unwrap().unwrap_err()[0].code, "type_mismatch");

    p.insert("prompt".into(), json!("x".repeat(40_001)));
    assert_eq!(catalog::validate(model, &p).unwrap().unwrap_err()[0].code, "out_of_range");

    p.insert("prompt".into(), json!("ok"));
    assert!(catalog::validate(model, &p).unwrap().is_ok());
    // prompt is not a priced parameter
    assert_eq!(catalog::estimate_micros(model, &p).unwrap(), catalog::estimate_micros(model, &Map::new()).unwrap());
}

#[test]
fn effective_values_apply_rule_defaults_then_param_defaults() {
    let cat = catalog::embedded().unwrap();
    // seedance-2.5: start_image implies aspect_ratio=adaptive via rules[].then.defaultTo.
    let model = cat.model("seedance-2.5").unwrap();
    let mut p = Map::new();
    p.insert("start_image".into(), json!("https://example.com/a.png"));
    let eff = catalog::effective_values(model, &p).unwrap();
    assert_eq!(eff.get("aspect_ratio"), Some(&json!("adaptive")));
    // plain defaults still fill in
    let eff = catalog::effective_values(model, &Map::new()).unwrap();
    assert!(eff.get("duration").is_some());
    // explicit request value wins
    p.insert("aspect_ratio".into(), json!("16:9"));
    assert_eq!(catalog::effective_values(model, &p).unwrap().get("aspect_ratio"), Some(&json!("16:9")));
}

#[test]
fn typed_catalog_from_server_response() {
    let resp: CatalogResponse = serde_json::from_str(catalog::MODELS_JSON).unwrap();
    assert_eq!(resp.models.len(), 21);
    let typed = Catalog::from_response(&resp).unwrap();
    assert_eq!(typed.models.len(), 21);
    assert_eq!(typed, catalog::embedded().unwrap());
}

// ----------------------------------------------------------------------- CatalogCache

/// Test double: only `catalog()` is scripted; everything else is unreachable.
struct FakeApi {
    script: Mutex<Vec<Result<Option<CatalogResponse>, ApiError>>>,
    seen_etags: Mutex<Vec<Option<String>>>,
}

#[async_trait::async_trait]
impl ServerApi for FakeApi {
    async fn token_exchange(&self, _: &str, _: &str) -> Result<TokenResponse, ApiError> {
        unreachable!()
    }
    async fn refresh(&self, _: &str) -> Result<TokenResponse, ApiError> {
        unreachable!()
    }
    async fn logout(&self, _: &str) -> Result<(), ApiError> {
        unreachable!()
    }
    async fn create_device_session(&self, _: &str, _: &DeviceRequest) -> Result<TokenResponse, ApiError> {
        unreachable!()
    }
    async fn me(&self, _: &str) -> Result<MeResponse, ApiError> {
        unreachable!()
    }
    async fn catalog(&self, _: &str, if_none_match: Option<&str>) -> Result<Option<CatalogResponse>, ApiError> {
        self.seen_etags.lock().unwrap().push(if_none_match.map(str::to_string));
        self.script.lock().unwrap().remove(0)
    }
    async fn quote(&self, _: &str, _: &QuoteRequest) -> Result<QuoteResponse, ApiError> {
        unreachable!()
    }
    async fn upload(&self, _: &str, _: Vec<u8>, _: &str, _: Option<&str>) -> Result<Upload, ApiError> {
        unreachable!()
    }
    async fn submit_job(&self, _: &str, _: &JobSubmitRequest, _: &str) -> Result<(Job, bool), ApiError> {
        unreachable!()
    }
    async fn get_job(&self, _: &str, _: &str) -> Result<Job, ApiError> {
        unreachable!()
    }
    async fn list_jobs(&self, _: &str, _: &JobListQuery) -> Result<JobListResponse, ApiError> {
        unreachable!()
    }
    async fn cancel_job(&self, _: &str, _: &str) -> Result<Job, ApiError> {
        unreachable!()
    }
    async fn cancel_by_key(&self, _at: &str, _r: &JobSubmitRequest, _k: &str) -> Result<Job, ApiError> {
        unreachable!()
    }
    async fn download_asset(&self, _: &str, _: &str, _: u32, _: u64, _: &mut tokio::fs::File) -> Result<u64, ApiError> {
        unreachable!()
    }
    async fn ack_job(&self, _: &str, _: &str) -> Result<AckResponse, ApiError> {
        unreachable!()
    }
    async fn usage(&self, _: &str, _: &UsageQuery) -> Result<UsageListResponse, ApiError> {
        unreachable!()
    }
}

#[tokio::test]
async fn cache_refresh_etag_persist_and_stale_fallback() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("catalog.json");
    let mut resp: CatalogResponse = serde_json::from_str(catalog::MODELS_JSON).unwrap();
    resp.version = "v1".into();

    let api = FakeApi {
        script: Mutex::new(vec![
            Ok(Some(resp.clone())),
            Ok(None),
            Err(ApiError::unreachable("нет сети")),
            Err(ApiError::new(ErrorCode::Unauthorized, "401")),
        ]),
        seen_etags: Mutex::new(vec![]),
    };
    let cache = CatalogCache::new(path.clone());
    assert!(cache.cached().is_none());
    // Without a fetch we still get the embedded catalog, marked stale.
    assert!(cache.cached_or_embedded().unwrap().stale);

    let first = cache.refresh(&api, "tok").await.unwrap();
    assert!(!first.stale);
    assert_eq!(first.catalog.version, "v1");
    assert!(path.is_file());

    let second = cache.refresh(&api, "tok").await.unwrap(); // 304
    assert!(!second.stale);
    assert_eq!(second.catalog.version, "v1");

    let third = cache.refresh(&api, "tok").await.unwrap(); // offline -> stale copy
    assert!(third.stale);

    let err = cache.refresh(&api, "tok").await.unwrap_err(); // auth errors propagate
    assert_eq!(err.code, ErrorCode::Unauthorized);

    let etags = api.seen_etags.lock().unwrap().clone();
    assert_eq!(etags, vec![None, Some("\"v1\"".to_string()), Some("\"v1\"".to_string()), Some("\"v1\"".to_string())]);

    // A new cache instance reads the persisted file.
    let reloaded = CatalogCache::new(path);
    assert_eq!(reloaded.cached().unwrap().catalog.version, "v1");
}
