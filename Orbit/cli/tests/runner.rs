// Tests of cli/src/runner: the LocalJob driver against a mock ServerApi (no network).
//
// Timings are shortened through RunnerOptions; only the Retry-After test waits a real second.
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use argolink::assets::AssetStore;
use argolink::auth::SessionManager;
use argolink::catalog::CatalogCache;
use argolink::client::ServerApi;
use argolink::error::{ApiError, ErrorCode};
use argolink::runner::{Runner, RunnerOptions};
use argolink::store::Store;
use argolink::wire::*;
use base64::Engine as _;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::broadcast;

// ------------------------------------------------------------------ mock server

type Step = (JobState, u32, Option<u64>);

struct ServerJob {
    job: Job,
    queue: VecDeque<Step>,
    last: Step,
}

#[derive(Default)]
struct State {
    offline: bool,
    /// Errors returned by the next submits (before the job is created).
    submit_errors: VecDeque<ApiError>,
    /// Accept the next submit but answer with a transport error (lost response).
    lose_next_submit_response: bool,
    submit_keys: Vec<String>,
    submit_bodies: Vec<JobSubmitRequest>,
    submit_times: Vec<Instant>,
    by_key: HashMap<String, String>,
    jobs: HashMap<String, ServerJob>,
    /// States returned by successive polls of every new job (the last one sticks).
    plan: Vec<Step>,
    asset_data: Vec<Vec<u8>>,
    /// Remaining download calls that write up to half of the asset and then fail.
    download_failures: u32,
    download_calls: Vec<(u32, u64)>,
    uploads: Vec<(usize, String)>,
    acks: Vec<String>,
    cancels: Vec<String>,
    /// Keys of `cancel_by_key` calls.
    cancel_keys: Vec<String>,
    /// Errors returned by the next `cancel_by_key` calls.
    cancel_by_key_errors: VecDeque<ApiError>,
    /// After the first `succeeded` poll, later polls list only this many assets (spool cleanup).
    listed_assets_later: Option<usize>,
    succeeded_polls: u32,
}

#[derive(Default)]
struct MockApi {
    st: Mutex<State>,
}

fn ts() -> String {
    "2026-10-28T10:00:00.000Z".to_string()
}

fn sha_hex(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

fn token_response() -> TokenResponse {
    serde_json::from_value(json!({
        "tokenType": "Bearer",
        "accessToken": "device-access-token-aaaaaaaaaaaaaaaaaaaa",
        "expiresIn": 3600,
        "refreshToken": "device-refresh-token",
        "refreshExpiresAt": "2027-01-01T00:00:00.000Z",
        "sessionId": "sid_01JTESTTESTTESTTESTTESTTE1",
        "sessionKind": "device",
        "user": { "id": "usr_01JTESTTESTTESTTESTTESTTE1", "email": "a@example.com", "name": "Alice" },
        "isAdmin": false,
    }))
    .expect("TokenResponse")
}

impl MockApi {
    fn with<R>(&self, f: impl FnOnce(&mut State) -> R) -> R {
        f(&mut self.st.lock().unwrap())
    }

    fn set_offline(&self, v: bool) {
        self.with(|s| s.offline = v);
    }

    /// Every known job ends with `succeeded` on its next poll.
    fn finish_all(&self) {
        self.with(|s| {
            for j in s.jobs.values_mut() {
                j.queue.clear();
                j.last = (JobState::Succeeded, 100, None);
            }
        });
    }

    fn submit_count(&self) -> usize {
        self.with(|s| s.submit_keys.len())
    }

    fn render(&self, s: &State, sj: &ServerJob, step: Step) -> Job {
        let mut job = sj.job.clone();
        job.state = step.0;
        job.progress = step.1;
        job.eta_seconds = step.2;
        if step.0 == JobState::Succeeded {
            let mime = if job.kind == JobKind::Video { "video/mp4" } else { "image/png" };
            job.assets = s
                .asset_data
                .iter()
                .enumerate()
                .map(|(n, d)| Asset {
                    n: n as u32,
                    kind: job.kind,
                    mime: mime.into(),
                    width: Some(64),
                    height: Some(64),
                    duration_sec: None,
                    bytes: d.len() as u64,
                    sha256: sha_hex(d),
                    expires_at: ts(),
                    url: format!("/api/jobs/{}/assets/{n}", job.id),
                })
                .collect();
            job.cost = Some("0.040000".into());
        }
        job
    }
}

/// A server job of `req` in `state` (no assets, a 0.04 hold).
fn new_job(id: &str, req: &JobSubmitRequest, state: JobState) -> Job {
    let kind = if req.model.starts_with("seedance") { JobKind::Video } else { JobKind::Image };
    Job {
        id: id.to_string(),
        user_id: "usr_01JTESTTESTTESTTESTTESTTE1".into(),
        company_id: "cmp_01JTESTTESTTESTTESTTESTTE1".into(),
        model: req.model.clone(),
        kind,
        params: req.params.clone(),
        prompt: req.params.get("prompt").and_then(Value::as_str).map(str::to_string),
        state,
        created_at: ts(),
        updated_at: ts(),
        submitted_at: None,
        finished_at: None,
        progress: 0,
        eta_seconds: None,
        estimate: "0.040000".into(),
        hold: Some("0.040000".into()),
        cost: None,
        assets: vec![],
        error: None,
        acked_at: None,
        resolution: None,
        client: req.client.clone(),
    }
}

fn unreachable() -> ApiError {
    ApiError::unreachable("offline")
}

#[async_trait::async_trait]
impl ServerApi for MockApi {
    async fn token_exchange(&self, _code: &str, _verifier: &str) -> Result<TokenResponse, ApiError> {
        Ok(token_response())
    }
    async fn refresh(&self, _refresh_token: &str) -> Result<TokenResponse, ApiError> {
        Ok(token_response())
    }
    async fn logout(&self, _refresh_token: &str) -> Result<(), ApiError> {
        Ok(())
    }
    async fn create_device_session(&self, _at: &str, _req: &DeviceRequest) -> Result<TokenResponse, ApiError> {
        Ok(token_response())
    }
    async fn me(&self, _at: &str) -> Result<MeResponse, ApiError> {
        Err(ApiError::not_implemented("me"))
    }
    async fn catalog(&self, _at: &str, _inm: Option<&str>) -> Result<Option<CatalogResponse>, ApiError> {
        Err(ApiError::not_implemented("catalog"))
    }
    async fn quote(&self, _at: &str, _req: &QuoteRequest) -> Result<QuoteResponse, ApiError> {
        Err(ApiError::not_implemented("quote"))
    }
    async fn upload(&self, _at: &str, bytes: Vec<u8>, mime: &str, _filename: Option<&str>) -> Result<Upload, ApiError> {
        self.with(|s| {
            if s.offline {
                return Err(unreachable());
            }
            s.uploads.push((bytes.len(), mime.to_string()));
            let id = format!("upl_{}", s.uploads.len());
            Ok(Upload {
                r#ref: format!("upload:{id}"),
                id,
                mime: mime.into(),
                bytes: bytes.len() as u64,
                sha256: sha_hex(&bytes),
                width: None,
                height: None,
                created_at: ts(),
                expires_at: ts(),
            })
        })
    }
    async fn submit_job(&self, _at: &str, req: &JobSubmitRequest, key: &str) -> Result<(Job, bool), ApiError> {
        self.with(|s| {
            s.submit_keys.push(key.to_string());
            s.submit_bodies.push(req.clone());
            s.submit_times.push(Instant::now());
            if s.offline {
                return Err(unreachable());
            }
            if let Some(e) = s.submit_errors.pop_front() {
                return Err(e);
            }
            if let Some(id) = s.by_key.get(key).cloned() {
                let sj = &s.jobs[&id];
                return Ok((self.render(s, sj, (sj.job.state, sj.job.progress, sj.job.eta_seconds)), true));
            }
            let id = format!("job_{:026}", s.jobs.len() + 1);
            let job = new_job(&id, req, JobState::Queued);
            let queue: VecDeque<Step> = s.plan.iter().cloned().collect();
            let last = s.plan.last().cloned().unwrap_or((JobState::Succeeded, 100, None));
            s.jobs.insert(id.clone(), ServerJob { job: job.clone(), queue, last });
            s.by_key.insert(key.to_string(), id);
            if s.lose_next_submit_response {
                s.lose_next_submit_response = false;
                return Err(unreachable());
            }
            Ok((job, false))
        })
    }
    async fn get_job(&self, _at: &str, id: &str) -> Result<Job, ApiError> {
        self.with(|s| {
            if s.offline {
                return Err(unreachable());
            }
            let Some(sj) = s.jobs.get_mut(id) else { return Err(ApiError::new(ErrorCode::JobNotFound, "nope")) };
            let step = sj.queue.pop_front().unwrap_or(sj.last);
            sj.job.state = step.0;
            sj.job.progress = step.1;
            sj.job.eta_seconds = step.2;
            let sj = &s.jobs[id];
            let mut job = self.render(s, sj, step);
            if job.state == JobState::Succeeded {
                s.succeeded_polls += 1;
                if let (Some(n), true) = (s.listed_assets_later, s.succeeded_polls > 1) {
                    job.assets.truncate(n);
                }
            }
            Ok(job)
        })
    }
    async fn list_jobs(&self, _at: &str, _q: &JobListQuery) -> Result<JobListResponse, ApiError> {
        Ok(JobListResponse::default())
    }
    async fn cancel_job(&self, _at: &str, id: &str) -> Result<Job, ApiError> {
        self.with(|s| {
            s.cancels.push(id.to_string());
            let Some(sj) = s.jobs.get_mut(id) else { return Err(ApiError::new(ErrorCode::JobNotFound, "nope")) };
            if sj.job.state != JobState::Queued {
                return Err(ApiError::new(ErrorCode::JobStateConflict, "too late"));
            }
            sj.job.state = JobState::Canceled;
            sj.queue.clear();
            sj.last = (JobState::Canceled, 0, None);
            Ok(sj.job.clone())
        })
    }
    /// Server semantics of POST /api/jobs/cancel-by-key: queued -> canceled, other states unchanged, no job ->
    /// a canceled tombstone under the key (a later submit with the key replays it).
    async fn cancel_by_key(&self, _at: &str, req: &JobSubmitRequest, key: &str) -> Result<Job, ApiError> {
        self.with(|s| {
            s.cancel_keys.push(key.to_string());
            if s.offline {
                return Err(unreachable());
            }
            if let Some(e) = s.cancel_by_key_errors.pop_front() {
                return Err(e);
            }
            if let Some(id) = s.by_key.get(key).cloned() {
                let sj = s.jobs.get_mut(&id).unwrap();
                if sj.job.state == JobState::Queued {
                    sj.job.state = JobState::Canceled;
                    sj.queue.clear();
                    sj.last = (JobState::Canceled, 0, None);
                }
                return Ok(sj.job.clone());
            }
            let id = format!("job_{:026}", s.jobs.len() + 1);
            let mut job = new_job(&id, req, JobState::Canceled);
            job.hold = None;
            job.estimate = "0.000000".into();
            job.cost = Some("0.000000".into());
            job.error = Some(JobError { code: ErrorCode::Canceled, message: "отменена".into(), retryable: None, details: None });
            s.jobs.insert(id.clone(), ServerJob { job: job.clone(), queue: VecDeque::new(), last: (JobState::Canceled, 0, None) });
            s.by_key.insert(key.to_string(), id);
            Ok(job)
        })
    }
    async fn download_asset(&self, _at: &str, _id: &str, n: u32, offset: u64, dest: &mut tokio::fs::File) -> Result<u64, ApiError> {
        let (data, fail) = self.with(|s| {
            s.download_calls.push((n, offset));
            if s.offline {
                return (None, true);
            }
            let fail = s.download_failures > 0;
            if fail {
                s.download_failures -= 1;
            }
            (s.asset_data.get(n as usize).cloned(), fail)
        });
        let Some(data) = data else { return Err(unreachable()) };
        let end = if fail { data.len() / 2 } else { data.len() };
        let start = (offset as usize).min(data.len());
        dest.seek(std::io::SeekFrom::Start(start as u64)).await.unwrap();
        if start < end {
            dest.write_all(&data[start..end]).await.unwrap();
        }
        dest.flush().await.unwrap();
        if fail {
            return Err(unreachable());
        }
        dest.set_len(data.len() as u64).await.unwrap();
        Ok(data.len() as u64)
    }
    async fn ack_job(&self, _at: &str, id: &str) -> Result<AckResponse, ApiError> {
        self.with(|s| s.acks.push(id.to_string()));
        Ok(AckResponse { ok: true, acked_at: ts(), purge_after: None })
    }
    async fn usage(&self, _at: &str, _q: &UsageQuery) -> Result<UsageListResponse, ApiError> {
        Err(ApiError::not_implemented("usage"))
    }
}

// ------------------------------------------------------------------ harness

struct H {
    dir: tempfile::TempDir,
    store: Arc<Store>,
    auth: Arc<SessionManager>,
    api: Arc<MockApi>,
    assets: Arc<AssetStore>,
    catalog: Arc<CatalogCache>,
    tx: broadcast::Sender<WsMessage>,
}

fn db_path(dir: &tempfile::TempDir) -> PathBuf {
    dir.path().join("daemon.db")
}

fn fast_options() -> RunnerOptions {
    RunnerOptions {
        machine_id: Some("0123456789abcdef".into()),
        image_poll: Duration::from_millis(20),
        video_poll_min: Duration::from_millis(20),
        video_poll_max: Duration::from_millis(40),
        backoff_base: Duration::from_millis(20),
        backoff_max: Duration::from_millis(100),
        download_attempts: 2,
        scan_interval: Duration::from_millis(50),
        stop_timeout: Duration::from_secs(2),
        ..RunnerOptions::default()
    }
}

impl H {
    async fn new(signed_in: bool) -> H {
        let dir = tempfile::tempdir().unwrap();
        let api = Arc::new(MockApi::default());
        api.with(|s| {
            s.plan = vec![(JobState::Pending, 30, None), (JobState::Succeeded, 100, None)];
            s.asset_data = vec![b"first-asset-bytes-0123456789".to_vec(), b"second-asset-bytes-abcdefghijklmnop".to_vec()];
        });
        let store = Arc::new(Store::open(&db_path(&dir)).unwrap());
        let dyn_api: Arc<dyn ServerApi> = api.clone();
        let auth = Arc::new(SessionManager::load(dir.path(), dyn_api).unwrap());
        let assets = Arc::new(AssetStore::new(dir.path().join("assets")));
        let catalog = Arc::new(CatalogCache::new(dir.path().join("catalog.json")));
        let (tx, _) = broadcast::channel(1024);
        let h = H { dir, store, auth, api, assets, catalog, tx };
        if signed_in {
            h.sign_in().await;
        }
        h
    }

    async fn sign_in(&self) {
        self.auth.hand_over("http://127.0.0.1:9/", "plugin-access-token-0000000000", "0123456789abcdef").await.unwrap();
    }

    fn runner_with(&self, store: Arc<Store>) -> Arc<Runner> {
        let api: Arc<dyn ServerApi> = self.api.clone();
        Arc::new(Runner::with_options(
            store,
            self.auth.clone(),
            api,
            self.assets.clone(),
            self.catalog.clone(),
            self.tx.clone(),
            fast_options(),
        ))
    }

    fn runner(&self) -> Arc<Runner> {
        self.runner_with(self.store.clone())
    }

    /// Runner whose transient-error backoff is long (the job stays between retries during the test).
    fn slow_retry_runner(&self) -> Arc<Runner> {
        let api: Arc<dyn ServerApi> = self.api.clone();
        let opts = RunnerOptions {
            backoff_base: Duration::from_secs(30),
            backoff_max: Duration::from_secs(60),
            ..fast_options()
        };
        Arc::new(Runner::with_options(
            self.store.clone(),
            self.auth.clone(),
            api,
            self.assets.clone(),
            self.catalog.clone(),
            self.tx.clone(),
            opts,
        ))
    }

    fn session(&self) -> String {
        self.store.create_session(&SessionCreateRequest::default()).unwrap().id
    }

    fn send(&self, model: &str, kind: JobKind) -> (String, String) {
        let sid = self.session();
        let req = SendRequest { prompt: "кот в шляпе".into(), model: model.into(), ..Default::default() };
        let resp = self.store.create_send_kind(&sid, &req, vec![], kind).unwrap();
        (sid, resp.local_job_id)
    }

    fn job(&self, id: &str) -> LocalJob {
        self.store.get_job(id).unwrap().expect("job")
    }

    fn entry(&self, job: &LocalJob) -> Entry {
        self.store.get_entry(&job.session_id, &job.entry_id).unwrap().expect("entry")
    }

    async fn wait_for(&self, id: &str, what: &str, pred: impl Fn(&LocalJob) -> bool) -> LocalJob {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let job = self.job(id);
            if pred(&job) {
                return job;
            }
            if Instant::now() > deadline {
                panic!("timeout waiting for {what}: {job:#?}");
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

fn finished(j: &LocalJob) -> bool {
    j.phase == LocalPhase::Finished && !j.active
}

// ------------------------------------------------------------------ tests

#[tokio::test]
async fn image_job_runs_to_completion_and_acks() {
    let h = H::new(true).await;
    let (sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    runner.enqueue(&id); // before start: must not be lost
    let task = runner.clone().start();

    let job = h.wait_for(&id, "finished", finished).await;
    assert_eq!(job.server_state, Some(JobState::Succeeded));
    assert_eq!(job.download.state, DownloadState::Done);
    assert_eq!(job.cost.as_deref(), Some("0.040000"));
    let server_id = job.server_job_id.clone().unwrap();

    h.api.with(|s| {
        assert_eq!(s.submit_keys, vec![id.clone()], "Idempotency-Key = local job id");
        let body = &s.submit_bodies[0];
        assert_eq!(body.params["prompt"], "кот в шляпе");
        let client = body.client.as_ref().unwrap();
        assert_eq!(client.local_job_id.as_deref(), Some(id.as_str()));
        assert_eq!(client.chat_session_id.as_deref(), Some(sid.as_str()));
        assert_eq!(client.machine_id.as_deref(), Some("0123456789abcdef"));
        assert_eq!(s.acks, vec![server_id.clone()]);
    });

    let entry = h.entry(&job);
    assert_eq!(entry.status, Some(EntryStatus::Done));
    let results = entry.results.clone().unwrap();
    assert_eq!(results.len(), 2);
    for (n, r) in results.iter().enumerate() {
        assert_eq!(r.r#ref, format!("{server_id}-{n}"));
        let (path, _) = h.assets.resolve_ref(&sid, &r.r#ref).expect("stored result");
        let data = std::fs::read(path).unwrap();
        assert_eq!(sha_hex(&data), r.sha256);
    }

    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn restart_mid_job_resumes_without_a_new_submit() {
    let h = H::new(true).await;
    h.api.with(|s| s.plan = vec![(JobState::Pending, 40, None)]); // stays pending
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);

    let r1 = h.runner();
    let t1 = r1.clone().start();
    r1.enqueue(&id);
    h.wait_for(&id, "tracking pending", |j| j.phase == LocalPhase::Tracking && j.server_state == Some(JobState::Pending))
        .await;
    r1.stop().await;
    t1.await.unwrap();
    assert_eq!(h.api.submit_count(), 1);

    // "Restart": a fresh store connection (recover) and a fresh runner.
    h.api.finish_all();
    let store2 = Arc::new(Store::open(&db_path(&h.dir)).unwrap());
    let r2 = h.runner_with(store2);
    let t2 = r2.clone().start();
    h.wait_for(&id, "finished after restart", finished).await;
    h.api.with(|s| {
        assert_eq!(s.submit_keys, vec![id.clone()], "no second submit after restart");
        assert_eq!(s.jobs.len(), 1);
    });
    r2.stop().await;
    t2.await.unwrap();
}

#[tokio::test]
async fn lost_submit_response_is_replayed_with_the_same_key() {
    let h = H::new(true).await;
    h.api.with(|s| s.lose_next_submit_response = true);
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();

    h.wait_for(&id, "finished", finished).await;
    h.api.with(|s| {
        assert_eq!(s.submit_keys, vec![id.clone(), id.clone()]);
        assert_eq!(s.jobs.len(), 1, "the retry must not create a second server job");
    });
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn offline_then_reconnect_completes_the_job() {
    let h = H::new(true).await;
    h.api.set_offline(true);
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();

    let deadline = Instant::now() + Duration::from_secs(10);
    while h.api.submit_count() < 3 {
        assert!(Instant::now() < deadline, "submit is not retried while offline");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let job = h.job(&id);
    assert_eq!(job.phase, LocalPhase::Submitting);
    assert!(job.active);
    assert_eq!(h.entry(&job).status, Some(EntryStatus::Queued));

    h.api.set_offline(false);
    let job = h.wait_for(&id, "finished after reconnect", finished).await;
    assert_eq!(job.download.state, DownloadState::Done);
    h.api.with(|s| {
        assert!(s.submit_keys.iter().all(|k| k == &id));
        assert_eq!(s.jobs.len(), 1);
    });
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn rate_limited_submit_honours_retry_after() {
    let h = H::new(true).await;
    let mut e = ApiError::new(ErrorCode::RateLimited, "slow down");
    e.retry_after = Some(1);
    h.api.with(|s| s.submit_errors.push_back(e));
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();

    h.wait_for(&id, "finished", finished).await;
    h.api.with(|s| {
        assert_eq!(s.submit_times.len(), 2);
        let gap = s.submit_times[1] - s.submit_times[0];
        assert!(gap >= Duration::from_millis(950), "retried after {gap:?}, Retry-After was 1 s");
    });
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn failed_download_is_retried_without_a_new_generation() {
    let h = H::new(true).await;
    h.api.with(|s| s.download_failures = 1000);
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();

    let job = h.wait_for(&id, "download failed", |j| j.download.state == DownloadState::Failed).await;
    assert!(!job.active);
    assert_eq!(job.cost.as_deref(), Some("0.040000"), "a download problem never changes the cost");
    let entry = h.entry(&job);
    assert_eq!(entry.status, Some(EntryStatus::Done));
    assert_eq!(entry.error_code, Some(ErrorCode::DownloadFailed));
    assert!(h.api.with(|s| s.acks.is_empty()));

    h.api.with(|s| s.download_failures = 0);
    let retried = runner.retry_download(&id).await.unwrap();
    assert_eq!(retried.download.state, DownloadState::Downloading);
    let job = h.wait_for(&id, "finished after retry", finished).await;
    assert_eq!(job.download.state, DownloadState::Done);
    h.api.with(|s| {
        assert_eq!(s.submit_keys.iter().filter(|k| *k == &id).count(), 1, "no new generation");
        assert!(s.download_calls.iter().any(|(_, off)| *off > 0), "partial files are resumed with Range");
        assert_eq!(s.acks, vec![job.server_job_id.clone().unwrap()], "ACK only after all assets are stored");
    });
    assert_eq!(h.entry(&job).error_code, None);

    let err = runner.retry_download(&id).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::JobStateConflict);
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn unknown_outcome_rechecks_existing_server_job_without_new_generation() {
    let h = H::new(true).await;
    h.api.with(|s| s.plan = vec![(JobState::OutcomeUnknown, 99, None)]);
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();

    let unknown = h.wait_for(&id, "unknown outcome", |j| {
        !j.active && j.server_state == Some(JobState::OutcomeUnknown)
    }).await;
    let server_id = unknown.server_job_id.clone().unwrap();
    // A repeated check with an unchanged server outcome is harmless.
    let retry = runner.retry_download(&id).await.unwrap();
    assert_eq!(retry.phase, LocalPhase::Tracking);
    assert!(retry.active);
    h.wait_for(&id, "still unknown", |j| {
        !j.active && j.server_state == Some(JobState::OutcomeUnknown)
    }).await;
    assert_eq!(h.api.submit_count(), 1);

    // Recovery at the gateway subsequently proves the existing job succeeded.
    h.api.finish_all();
    runner.retry_download(&id).await.unwrap();
    let done = h.wait_for(&id, "download recovered result", finished).await;
    assert_eq!(done.server_job_id.as_deref(), Some(server_id.as_str()));
    assert_eq!(done.download.state, DownloadState::Done);
    assert_eq!(h.api.submit_count(), 1);
    assert_eq!(h.api.with(|s| s.acks.clone()), vec![server_id]);
    assert!(done.error.is_none());
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn budget_error_is_terminal_without_retry() {
    let h = H::new(true).await;
    h.api.with(|s| s.submit_errors.push_back(ApiError::new(ErrorCode::InsufficientBalance, "Недостаточно средств")));
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();

    let job = h.wait_for(&id, "rejected", |j| j.phase == LocalPhase::Rejected).await;
    assert!(!job.active);
    assert_eq!(job.error.as_ref().map(|e| e.code), Some(ErrorCode::InsufficientBalance));
    assert_eq!(job.server_job_id, None);
    let entry = h.entry(&job);
    assert_eq!(entry.status, Some(EntryStatus::Failed));
    assert_eq!(entry.error_code, Some(ErrorCode::InsufficientBalance));

    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(h.api.submit_count(), 1, "budget errors are not retried");
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn not_signed_in_pauses_then_resumes() {
    let h = H::new(false).await;
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();
    runner.enqueue(&id);

    tokio::time::sleep(Duration::from_millis(300)).await;
    let job = h.job(&id);
    assert!(job.active, "the job stays queued while signed out");
    assert!(matches!(job.phase, LocalPhase::Preparing | LocalPhase::Submitting));
    assert_eq!(h.api.submit_count(), 0);
    assert_eq!(h.entry(&job).status, Some(EntryStatus::Queued));

    h.sign_in().await;
    h.wait_for(&id, "finished after sign-in", finished).await;
    assert_eq!(h.api.submit_count(), 1);
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn video_progress_and_eta_are_published() {
    let h = H::new(true).await;
    h.api.with(|s| {
        s.plan = vec![
            (JobState::Pending, 10, Some(30)),
            (JobState::Pending, 50, Some(12)),
            (JobState::Succeeded, 100, None),
        ];
        s.asset_data = vec![b"fake-mp4-bytes".to_vec()];
    });
    let mut rx = h.tx.subscribe();
    let (_sid, id) = h.send("seedance-2.5", JobKind::Video);
    let runner = h.runner();
    let task = runner.clone().start();

    let job = h.wait_for(&id, "finished", finished).await;
    assert_eq!(job.kind, JobKind::Video);
    assert_eq!(job.eta_seconds, None);

    let mut seen: Vec<(u32, Option<u64>)> = Vec::new();
    let mut session_changes = 0;
    while let Ok(msg) = rx.try_recv() {
        match msg {
            WsMessage::JobChanged { job } if job.id == id => seen.push((job.progress, job.eta_seconds)),
            WsMessage::SessionChanged { .. } => session_changes += 1,
            _ => {}
        }
    }
    assert!(seen.contains(&(10, Some(30))), "progress updates: {seen:?}");
    assert!(seen.contains(&(50, Some(12))), "progress updates: {seen:?}");
    assert!(session_changes > 0);
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn cancel_before_submit_and_conflict_after_finish() {
    let h = H::new(false).await; // signed out: the job cannot leave `preparing`
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();

    let job = runner.cancel(&id).await.unwrap();
    assert_eq!(job.phase, LocalPhase::Canceled);
    assert!(!job.active);
    assert_eq!(h.entry(&job).status, Some(EntryStatus::Canceled));
    // Canceling a canceled job is idempotent: the current job comes back (daemon.schema.json).
    let again = runner.cancel(&id).await.unwrap();
    assert_eq!(again.phase, LocalPhase::Canceled);
    assert_eq!(again.updated_at, job.updated_at, "nothing is rewritten");
    let err = runner.cancel("lj_01JNOTEXISTINGNOTEXISTING0").await.unwrap_err();
    assert_eq!(err.code, ErrorCode::JobNotFound);

    h.sign_in().await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(h.api.submit_count(), 0, "a canceled job is never submitted");
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn references_are_uploaded_into_the_catalog_field() {
    let h = H::new(true).await;
    let sid = h.session();
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&[0u8; 64]);
    let data = base64::engine::general_purpose::STANDARD.encode(&png);
    let send_ref = SendReference { data: Some(data), mime: Some("image/png".into()), ..Default::default() };
    let (entry_ref, _) = h.assets.import_reference(&sid, &send_ref).await.unwrap();
    // The daemon strips `data` before storing the request; the runner reads the stored copy.
    let req = SendRequest {
        prompt: "перекрась".into(),
        model: "gpt-image-2".into(),
        references: Some(vec![SendReference { mime: Some("image/png".into()), ..Default::default() }]),
        ..Default::default()
    };
    let id = h.store.create_send_kind(&sid, &req, vec![entry_ref], JobKind::Image).unwrap().local_job_id;
    let runner = h.runner();
    let task = runner.clone().start();

    h.wait_for(&id, "finished", finished).await;
    h.api.with(|s| {
        assert_eq!(s.uploads, vec![(png.len(), "image/png".to_string())]);
        assert_eq!(s.submit_bodies[0].params["images"], json!(["upload:upl_1"]));
    });
    runner.stop().await;
    task.await.unwrap();
}

// ------------------------------------------------------------------ review fixes

const ME: &str = "usr_01JTESTTESTTESTTESTTESTTE1";
const MY_SERVER: &str = "http://127.0.0.1:9";

fn owner(user: &str, server: &str) -> argolink::store::JobOwner {
    argolink::store::JobOwner { user_id: user.into(), server_url: server.into() }
}

#[tokio::test]
async fn finished_job_cannot_be_canceled_and_owner_is_bound() {
    let h = H::new(true).await;
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();
    h.wait_for(&id, "finished", finished).await;
    let err = runner.cancel(&id).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::JobStateConflict);
    // A job stored without an owner is bound to the account it first ran under.
    let rt = h.store.get_job_runtime(&id).unwrap().unwrap();
    assert_eq!(rt.owner_user_id.as_deref(), Some(ME));
    assert_eq!(rt.owner_server_url.as_deref(), Some(MY_SERVER));
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn jobs_of_another_account_or_server_are_never_submitted() {
    let h = H::new(true).await;
    let sid = h.session();
    let req = SendRequest { prompt: "кот".into(), model: "gpt-image-2".into(), ..Default::default() };
    let other_user = h
        .store
        .create_send_owned(&sid, &req, vec![], JobKind::Image, Some(&owner("usr_01JOTHEROTHEROTHEROTHEROT", MY_SERVER)))
        .unwrap()
        .local_job_id;
    let other_server = h
        .store
        .create_send_owned(&sid, &req, vec![], JobKind::Image, Some(&owner(ME, "https://other.example.com")))
        .unwrap()
        .local_job_id;
    let mine = h
        .store
        .create_send_owned(&sid, &req, vec![], JobKind::Image, Some(&owner(ME, "http://127.0.0.1:9/")))
        .unwrap()
        .local_job_id;
    let runner = h.runner();
    let task = runner.clone().start();

    for id in [&other_user, &other_server] {
        let job = h.wait_for(id, "rejected", |j| j.phase == LocalPhase::Rejected).await;
        assert!(!job.active);
        let err = job.error.clone().unwrap();
        assert_eq!(err.code, ErrorCode::Forbidden);
        assert!(err.message.contains("учётная запись"), "{}", err.message);
        assert_eq!(h.entry(&job).status, Some(EntryStatus::Failed));
    }
    h.wait_for(&mine, "finished", finished).await;
    h.api.with(|s| assert_eq!(s.submit_keys, vec![mine.clone()], "only the job of the signed-in account is submitted"));
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn submitted_job_stops_being_followed_under_another_account() {
    let h = H::new(true).await;
    h.api.with(|s| s.plan = vec![(JobState::Pending, 40, None)]); // stays pending
    let sid = h.session();
    let req = SendRequest { prompt: "кот".into(), model: "gpt-image-2".into(), ..Default::default() };
    let id = h.store.create_send_owned(&sid, &req, vec![], JobKind::Image, Some(&owner(ME, MY_SERVER))).unwrap().local_job_id;
    let r1 = h.runner();
    let t1 = r1.clone().start();
    h.wait_for(&id, "tracking", |j| j.phase == LocalPhase::Tracking && j.server_state == Some(JobState::Pending)).await;
    r1.stop().await;
    t1.await.unwrap();

    // Another server is signed in now (same user id): the job is not polled there.
    h.auth.hand_over("https://other.example.com", "plugin-access-token-0000000000", "0123456789abcdef").await.unwrap();
    let r2 = h.runner();
    let t2 = r2.clone().start();
    let job = h.wait_for(&id, "given up", |j| !j.active).await;
    assert_eq!(job.phase, LocalPhase::Finished);
    assert_eq!(job.error.as_ref().map(|e| e.code), Some(ErrorCode::Forbidden));
    assert_eq!(h.entry(&job).status, Some(EntryStatus::Failed));
    assert_eq!(h.api.submit_count(), 1);
    r2.stop().await;
    t2.await.unwrap();
}

#[tokio::test]
async fn cancel_between_submit_retries_resolves_and_cancels_the_server_job() {
    let h = H::new(true).await;
    h.api.with(|s| s.lose_next_submit_response = true); // the server creates the job, the answer is lost
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.slow_retry_runner();
    let task = runner.clone().start();
    let deadline = Instant::now() + Duration::from_secs(10);
    while h.store.get_job_runtime(&id).unwrap().unwrap().retries == 0 {
        assert!(Instant::now() < deadline, "no retry backoff");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(h.job(&id).phase, LocalPhase::Submitting);

    let job = runner.cancel(&id).await.unwrap();
    assert_eq!(job.phase, LocalPhase::Canceled);
    assert_eq!(job.server_state, Some(JobState::Canceled));
    let server_id = job.server_job_id.clone().expect("the server job was resolved");
    h.api.with(|s| {
        assert_eq!(s.submit_keys, vec![id.clone()], "the submit is never replayed by a cancel");
        assert_eq!(s.cancel_keys, vec![id.clone()], "canceled by the Idempotency-Key");
        assert_eq!(s.jobs.len(), 1, "no second server job");
        assert_eq!(s.jobs[&server_id].job.state, JobState::Canceled);
    });
    assert_eq!(h.entry(&job).status, Some(EntryStatus::Canceled));
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn cancel_after_a_submit_that_never_arrived_leaves_a_tombstone() {
    let h = H::new(true).await;
    // The submit fails before the server creates anything; its outcome is unknown to the runner.
    h.api.with(|s| s.submit_errors.push_back(unreachable()));
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.slow_retry_runner();
    let task = runner.clone().start();
    let deadline = Instant::now() + Duration::from_secs(10);
    while h.store.get_job_runtime(&id).unwrap().unwrap().retries == 0 {
        assert!(Instant::now() < deadline, "no retry backoff");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(h.api.with(|s| s.jobs.is_empty()));

    let job = runner.cancel(&id).await.unwrap();
    assert_eq!(job.phase, LocalPhase::Canceled);
    assert!(!job.active);
    assert_eq!(job.server_state, Some(JobState::Canceled));
    assert_eq!(h.entry(&job).status, Some(EntryStatus::Canceled));
    runner.stop().await;
    task.await.unwrap();
    h.api.with(|s| {
        assert_eq!(s.submit_keys, vec![id.clone()], "no submit after the cancel");
        assert_eq!(s.cancel_keys, vec![id.clone()]);
        assert_eq!(s.jobs.len(), 1, "only the tombstone");
    });
    // The original submit arriving late replays the canceled tombstone: nothing runs or is charged.
    let body = h.api.with(|s| s.submit_bodies[0].clone());
    let (late, replayed) = h.api.submit_job("at", &body, &id).await.unwrap();
    assert!(replayed);
    assert_eq!(late.state, JobState::Canceled);
    assert_eq!(late.hold, None);
    assert_eq!(Some(late.id), job.server_job_id);
}

#[tokio::test]
async fn cancel_by_key_refused_keeps_the_job() {
    let h = H::new(true).await;
    h.api.with(|s| {
        s.lose_next_submit_response = true;
        s.cancel_by_key_errors.push_back(ApiError::new(ErrorCode::NotFound, "no such endpoint"));
    });
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.slow_retry_runner();
    let task = runner.clone().start();
    let deadline = Instant::now() + Duration::from_secs(10);
    while h.store.get_job_runtime(&id).unwrap().unwrap().retries == 0 {
        assert!(Instant::now() < deadline, "no retry backoff");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let err = runner.cancel(&id).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::NotFound);
    let job = h.job(&id);
    assert_eq!(job.phase, LocalPhase::Submitting, "unknown outcome: never declared canceled");
    assert!(job.active);
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn cancel_between_retries_of_a_started_job_keeps_tracking_it() {
    let h = H::new(true).await;
    h.api.with(|s| {
        s.lose_next_submit_response = true;
        s.plan = vec![(JobState::Pending, 50, None), (JobState::Succeeded, 100, None)];
    });
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.slow_retry_runner();
    let task = runner.clone().start();
    let deadline = Instant::now() + Duration::from_secs(10);
    while h.store.get_job_runtime(&id).unwrap().unwrap().retries == 0 {
        assert!(Instant::now() < deadline, "no retry backoff");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // The provider already started it.
    h.api.with(|s| s.jobs.values_mut().for_each(|j| j.job.state = JobState::Pending));

    let err = runner.cancel(&id).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::JobStateConflict);
    let job = h.job(&id);
    assert_eq!(job.phase, LocalPhase::Tracking, "the paid job is followed, not dropped");
    assert!(job.active);
    assert!(job.server_job_id.is_some());
    runner.stop().await;
    task.await.unwrap();

    // A restarted runner follows it to the end without a new submit.
    let r2 = h.runner();
    let t2 = r2.clone().start();
    let job = h.wait_for(&id, "finished", finished).await;
    assert_eq!(job.download.state, DownloadState::Done);
    h.api.with(|s| assert_eq!(s.jobs.len(), 1));
    r2.stop().await;
    t2.await.unwrap();
}

#[tokio::test]
async fn cancel_between_retries_while_offline_keeps_the_job() {
    let h = H::new(true).await;
    h.api.with(|s| s.lose_next_submit_response = true);
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.slow_retry_runner();
    let task = runner.clone().start();
    let deadline = Instant::now() + Duration::from_secs(10);
    while h.store.get_job_runtime(&id).unwrap().unwrap().retries == 0 {
        assert!(Instant::now() < deadline, "no retry backoff");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    h.api.set_offline(true);
    let err = runner.cancel(&id).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::ServiceUnavailable);
    let job = h.job(&id);
    assert_eq!(job.phase, LocalPhase::Submitting, "unknown outcome: never declared canceled");
    assert!(job.active);
    h.api.with(|s| {
        assert_eq!(s.cancel_keys, vec![id.clone()]);
        assert_eq!(s.jobs.values().filter(|j| j.job.state == JobState::Canceled).count(), 0);
    });
    runner.stop().await;
    task.await.unwrap();
}

#[tokio::test]
async fn results_missing_from_a_later_server_listing_are_expired() {
    let h = H::new(true).await;
    // The terminal poll lists two assets; the download's re-read lists one (spool cleaned up).
    h.api.with(|s| s.listed_assets_later = Some(1));
    let (_sid, id) = h.send("gpt-image-2", JobKind::Image);
    let runner = h.runner();
    let task = runner.clone().start();

    let job = h.wait_for(&id, "download ended", |j| !j.active && j.download.state != DownloadState::Downloading).await;
    assert_eq!(job.download.state, DownloadState::Expired, "not done: a paid result is missing");
    assert_eq!(job.download.error.as_ref().map(|e| e.code), Some(ErrorCode::AssetExpired));
    let entry = h.entry(&job);
    assert_eq!(entry.results.as_ref().map(Vec::len), Some(1), "the available result is stored");
    assert_eq!(entry.error_code, Some(ErrorCode::AssetExpired));
    assert!(h.api.with(|s| s.acks.is_empty()));
    let rt = h.store.get_job_runtime(&id).unwrap().unwrap();
    assert_eq!(rt.assets.len(), 2);
    assert!(rt.assets.iter().all(|a| a.asset.is_some()), "descriptors recorded at success");
    runner.stop().await;
    task.await.unwrap();
}

fn png_of(len: usize) -> Vec<u8> {
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend(std::iter::repeat_n(7u8, len));
    png
}

#[tokio::test]
async fn references_come_from_the_job_own_user_entry_even_with_equal_timestamps() {
    let h = H::new(true).await;
    let sid = h.session();
    let mut sent = Vec::new();
    for len in [16usize, 48] {
        let data = base64::engine::general_purpose::STANDARD.encode(png_of(len));
        let send_ref = SendReference { data: Some(data), mime: Some("image/png".into()), ..Default::default() };
        let (entry_ref, _) = h.assets.import_reference(&sid, &send_ref).await.unwrap();
        let req = SendRequest {
            prompt: format!("запрос {len}"),
            model: "gpt-image-2".into(),
            references: Some(vec![SendReference { mime: Some("image/png".into()), ..Default::default() }]),
            ..Default::default()
        };
        let resp = h.store.create_send_kind(&sid, &req, vec![entry_ref], JobKind::Image).unwrap();
        let assistant = h.store.get_entry(&sid, &resp.assistant_entry_id).unwrap().unwrap();
        assert_eq!(assistant.user_entry_id.as_deref(), Some(resp.user_entry_id.as_str()));
        sent.push((resp, len + 8));
    }
    // Both sends within the same millisecond: identical timestamps on both pairs of entries.
    {
        let conn = rusqlite::Connection::open(db_path(&h.dir)).unwrap();
        for (resp, _) in &sent {
            conn.execute("UPDATE entries SET body_json = json_set(body_json, '$.ts', 1000) WHERE id = ?1", [&resp.user_entry_id])
                .unwrap();
            conn.execute(
                "UPDATE entries SET body_json = json_set(body_json, '$.ts', 1001) WHERE id = ?1",
                [&resp.assistant_entry_id],
            )
            .unwrap();
        }
    }
    let runner = h.runner();
    let task = runner.clone().start();
    for (resp, _) in &sent {
        h.wait_for(&resp.local_job_id, "finished", finished).await;
    }
    h.api.with(|s| {
        for (resp, len) in &sent {
            let body = s
                .submit_bodies
                .iter()
                .find(|b| b.client.as_ref().and_then(|c| c.local_job_id.as_deref()) == Some(resp.local_job_id.as_str()))
                .expect("submitted");
            let upload = body.params["images"][0].as_str().unwrap();
            let n: usize = upload.trim_start_matches("upload:upl_").parse().unwrap();
            assert_eq!(s.uploads[n - 1].0, *len, "job {} got another request's reference", resp.local_job_id);
        }
    });
    runner.stop().await;
    task.await.unwrap();
}
