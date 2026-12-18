// Worker: drives one local job through its phases (see mod.rs for the overall design).
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::refs::{RefSource, find_user_entry, load_source, place_references};
use super::retry::{Class, backoff, classify};
use super::{InFlight, Inner, Stop, job_error_of, now_ms};
use crate::assets::AssetStore;
use crate::error::{ApiError, ErrorCode};
use crate::store::{AssetProgress, AssetState, EntryPatch, JobRuntime, is_active};
use crate::wire::{
    Asset, DownloadState, EntryResult, Job, JobClientRef, JobError, JobKind, JobState, JobSubmitRequest, LocalJob,
    LocalPhase, SendRequest,
};

/// Keys the runner adds to `JobRuntime.request` (next to the stored `SendRequest` fields, which
/// serde ignores when reading the request back).
const UPLOADS_KEY: &str = "_uploads";
const SUBMIT_KEY: &str = "_submit";
const SUBMIT_ATTEMPTED_KEY: &str = "_submitAttempted";

/// Result of one step.
enum Next {
    /// Phase changed: run the next step.
    Continue,
    /// The job is no longer active (finished, rejected, download failed/expired).
    Idle,
}

type StepResult = Result<Next, Stop>;

/// Whether a submit request may have reached the server (then a local cancel looks for an orphan).
pub(crate) fn submit_attempted(rt: &JobRuntime) -> bool {
    rt.request.as_ref().and_then(|r| r.get(SUBMIT_ATTEMPTED_KEY)).and_then(Value::as_bool).unwrap_or(false)
}

fn rt_set(rt: &mut JobRuntime, key: &str, value: Value) {
    if !matches!(rt.request, Some(Value::Object(_))) {
        rt.request = Some(Value::Object(Default::default()));
    }
    if let Some(Value::Object(m)) = rt.request.as_mut() {
        m.insert(key.to_string(), value);
    }
}

fn rt_uploads(rt: &JobRuntime) -> Vec<String> {
    rt.request
        .as_ref()
        .and_then(|r| r.get(UPLOADS_KEY))
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

/// The final submit request stored before the first submit attempt (resubmits send it unchanged).
pub(crate) fn stored_submit(rt: &JobRuntime) -> Option<JobSubmitRequest> {
    rt_submit(rt)
}

fn rt_submit(rt: &JobRuntime) -> Option<JobSubmitRequest> {
    rt.request.as_ref().and_then(|r| r.get(SUBMIT_KEY)).and_then(|v| serde_json::from_value(v.clone()).ok())
}

fn request_of(rt: &JobRuntime) -> Option<SendRequest> {
    rt.request.as_ref().and_then(|r| serde_json::from_value(r.clone()).ok())
}

fn job_error(e: &ApiError) -> JobError {
    JobError {
        code: e.code,
        message: e.message.clone(),
        retryable: Some(false),
        details: e.details.as_ref().and_then(|d| d.as_object().cloned()),
    }
}

/// Copies the server view of the job; true when something visible changed.
pub(crate) fn apply_server(job: &mut LocalJob, sj: &Job) -> bool {
    let before = (
        job.server_job_id.clone(),
        job.server_state,
        job.progress,
        job.eta_seconds,
        job.estimate.clone(),
        job.cost.clone(),
    );
    job.server_job_id = Some(sj.id.clone());
    job.server_state = Some(sj.state);
    job.progress = sj.progress.min(100);
    job.eta_seconds = sj.eta_seconds;
    job.estimate = Some(sj.estimate.clone());
    if sj.cost.is_some() {
        job.cost = sj.cost.clone();
    }
    before
        != (
            job.server_job_id.clone(),
            job.server_state,
            job.progress,
            job.eta_seconds,
            job.estimate.clone(),
            job.cost.clone(),
        )
}

fn terminal_error(sj: &Job) -> JobError {
    if let Some(e) = &sj.error {
        return e.clone();
    }
    match sj.state {
        JobState::Expired => job_error_of(ErrorCode::Expired, "Задание не было запущено вовремя и истекло"),
        JobState::Canceled => job_error_of(ErrorCode::Canceled, "Задание отменено"),
        JobState::OutcomeUnknown => job_error_of(
            ErrorCode::OutcomeUnknown,
            "Результат генерации неизвестен; администратор проверит списание",
        ),
        _ => job_error_of(ErrorCode::UpstreamError, "Генерация не удалась"),
    }
}

/// `results` of the assistant entry: every asset stored and verified so far.
fn results_patch(server_job_id: &str, assets: &[Asset], rt: &JobRuntime) -> EntryPatch {
    let results: Vec<EntryResult> = assets
        .iter()
        .filter(|a| rt.assets.iter().any(|p| p.n == a.n && p.state == AssetState::Done))
        .map(|a| EntryResult {
            r#ref: format!("{server_job_id}-{}", a.n),
            n: a.n,
            kind: a.kind,
            mime: a.mime.clone(),
            width: a.width,
            height: a.height,
            duration_sec: a.duration_sec,
            bytes: a.bytes,
            sha256: a.sha256.clone(),
        })
        .collect();
    if results.is_empty() {
        EntryPatch::default()
    } else {
        EntryPatch::with("results", serde_json::to_value(results).unwrap_or(Value::Null))
    }
}

impl Inner {
    /// Drives `id` until it is inactive, paused, canceled or the runner stops.
    pub(crate) async fn drive(self: &Arc<Self>, id: &str) {
        loop {
            if self.shutdown.is_cancelled() {
                return;
            }
            let (job, mut rt) = match self.load(id).await {
                Ok(x) => x,
                Err(s) => return self.finish_stop(id, s).await,
            };
            if !is_active(&job) {
                return;
            }
            // Every step talks to the server: only under the account the job belongs to.
            let owner = match self.bind_owner(id, &mut rt).await {
                Ok(()) => self.ensure_owner(&rt).await,
                Err(s) => Err(s),
            };
            if let Err(s) = owner {
                return self.finish_stop(id, s).await;
            }
            let step = match job.phase {
                LocalPhase::Preparing => self.prepare(job, rt).await,
                LocalPhase::Uploading => self.upload(job, rt).await,
                LocalPhase::Submitting => self.submit(job, rt).await,
                LocalPhase::Tracking => self.track(job, rt).await,
                LocalPhase::Downloading => self.download(job, rt).await,
                LocalPhase::Finished | LocalPhase::Rejected | LocalPhase::Canceled => return,
            };
            match step {
                Ok(Next::Continue) => continue,
                Ok(Next::Idle) => return,
                Err(s) => return self.finish_stop(id, s).await,
            }
        }
    }

    /// Ends a worker run; an account change also finalizes the job (`Inner::owner_changed`).
    async fn finish_stop(&self, id: &str, s: Stop) {
        if matches!(s, Stop::OwnerChanged) {
            self.owner_changed(id).await;
        }
        self.log_stop(id, s);
    }

    fn log_stop(&self, id: &str, s: Stop) {
        match s {
            Stop::Paused => tracing::info!(job = id, "runner: paused (not signed in)"),
            Stop::Store(e) => tracing::warn!(job = id, "runner: store error: {e:#}"),
            Stop::OwnerChanged => tracing::info!(job = id, "runner: stopped (another account is signed in)"),
            Stop::Shutdown | Stop::Canceled | Stop::Gone => {}
        }
    }

    /// Calls the server until success, a definite error (returned as `Ok(Err(_))`) or a pause.
    /// Transient errors are retried forever with backoff (the deadline is persisted for restarts).
    /// With `submit` the attempt is registered in `Inner::submitting` (cancel must not race it).
    async fn with_retries<T, F, Fut>(
        &self,
        job: &LocalJob,
        rt: &mut JobRuntime,
        submit: bool,
        f: F,
    ) -> Result<Result<T, ApiError>, Stop>
    where
        F: Fn(String) -> Fut,
        Fut: Future<Output = Result<T, ApiError>>,
    {
        loop {
            let flight = submit.then(|| InFlight::new(&self.submitting, &job.id));
            self.ensure_live(&job.id, job.phase).await?;
            self.ensure_owner(rt).await?;
            let r = self.call(&f).await?;
            drop(flight);
            match r {
                Ok(v) => {
                    if rt.retries != 0 || rt.next_attempt_at.is_some() {
                        rt.retries = 0;
                        rt.next_attempt_at = None;
                        self.save_runtime(&job.id, rt).await?;
                    }
                    return Ok(Ok(v));
                }
                Err(e) => match classify(&e) {
                    Class::Pause => return Err(Stop::Paused),
                    Class::Fatal => return Ok(Err(e)),
                    Class::Retry => {
                        rt.retries = rt.retries.saturating_add(1);
                        let d = backoff(rt.retries, self.opts.backoff_base, self.opts.backoff_max, e.retry_after);
                        rt.next_attempt_at = Some(now_ms() + d.as_millis() as i64);
                        tracing::debug!(job = %job.id, "runner: {e}; retry #{} in {d:?}", rt.retries);
                        self.save_runtime(&job.id, rt).await?;
                        self.sleep(d).await?;
                    }
                },
            }
        }
    }

    /// The server answered with an error before accepting the job: nothing was charged.
    async fn reject(&self, mut job: LocalJob, rt: JobRuntime, e: ApiError) -> StepResult {
        tracing::info!(job = %job.id, "runner: rejected: {e}");
        job.phase = LocalPhase::Rejected;
        job.error = Some(job_error(&e));
        job.progress = 0;
        job.eta_seconds = None;
        self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
        Ok(Next::Idle)
    }

    async fn reference_sources(&self, job: &LocalJob, rt: &JobRuntime, req: &SendRequest) -> Result<Vec<RefSource>, Stop> {
        let j = job.clone();
        let user_entry_id = rt.user_entry_id.clone();
        let entry = self.db(move |s| find_user_entry(s, &j, user_entry_id.as_deref())).await.map_err(Stop::Store)?;
        let entry_refs = entry.and_then(|e| e.references).unwrap_or_default();
        let req_refs = req.references.clone().unwrap_or_default();
        let n = entry_refs.len().max(req_refs.len());
        Ok((0..n)
            .map(|i| {
                let er = entry_refs.get(i);
                let rr = req_refs.get(i);
                RefSource {
                    name: er.map(|r| r.name.clone()).or_else(|| rr.and_then(|r| r.name.clone())),
                    stored: er.and_then(|r| self.assets.resolve_ref(&job.session_id, &r.r#ref)),
                    request: rr.cloned(),
                }
            })
            .collect())
    }

    /// Final server request: request params + prompt + uploaded references in their catalog fields.
    fn build_submit(&self, job: &LocalJob, req: &SendRequest, uploads: &[String]) -> Result<JobSubmitRequest, ApiError> {
        let mut params = req.params.clone().unwrap_or_default();
        params.insert("prompt".into(), Value::String(req.prompt.clone()));
        if !uploads.is_empty() {
            let catalog = self
                .catalog
                .typed()
                .map_err(|e| ApiError::new(ErrorCode::InternalError, format!("Каталог моделей недоступен: {e}")))?;
            let model = catalog
                .model(&req.model)
                .ok_or_else(|| ApiError::new(ErrorCode::ModelUnknown, format!("Модель «{}» не найдена", req.model)))?;
            let refs = req.references.clone().unwrap_or_default();
            let placed: Vec<(Option<String>, String)> = uploads
                .iter()
                .enumerate()
                .map(|(i, u)| (refs.get(i).and_then(|r| r.field.clone()), u.clone()))
                .collect();
            place_references(model, &mut params, &placed)?;
        }
        Ok(JobSubmitRequest {
            model: req.model.clone(),
            params,
            catalog_version: req.catalog_version.clone(),
            client: Some(JobClientRef {
                machine_id: self.opts.machine_id.clone(),
                local_job_id: Some(job.id.clone()),
                chat_session_id: Some(job.session_id.clone()),
            }),
        })
    }

    /// Stores the final submit request (so a resubmit sends the identical body) and moves on.
    async fn to_submitting(&self, mut job: LocalJob, mut rt: JobRuntime, req: &SendRequest, uploads: &[String]) -> StepResult {
        let submit = match self.build_submit(&job, req, uploads) {
            Ok(s) => s,
            Err(e) => return self.reject(job, rt, e).await,
        };
        rt_set(&mut rt, SUBMIT_KEY, serde_json::to_value(&submit).unwrap_or(Value::Null));
        job.phase = LocalPhase::Submitting;
        self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
        Ok(Next::Continue)
    }

    async fn prepare(&self, mut job: LocalJob, rt: JobRuntime) -> StepResult {
        let Some(req) = request_of(&rt) else {
            let e = ApiError::new(ErrorCode::InternalError, "Исходный запрос задания не сохранён");
            return self.reject(job, rt, e).await;
        };
        let sources = self.reference_sources(&job, &rt, &req).await?;
        if sources.is_empty() {
            return self.to_submitting(job, rt, &req, &[]).await;
        }
        job.phase = LocalPhase::Uploading;
        self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
        Ok(Next::Continue)
    }

    async fn upload(&self, job: LocalJob, mut rt: JobRuntime) -> StepResult {
        let Some(req) = request_of(&rt) else {
            let e = ApiError::new(ErrorCode::InternalError, "Исходный запрос задания не сохранён");
            return self.reject(job, rt, e).await;
        };
        let sources = self.reference_sources(&job, &rt, &req).await?;
        let mut uploads = rt_uploads(&rt);
        uploads.truncate(sources.len());
        for src in sources.iter().skip(uploads.len()) {
            let (bytes, mime) = match load_source(src).await {
                Ok(x) => x,
                Err(e) => return self.reject(job, rt, e).await,
            };
            let _permit = self.submit_sem.acquire().await.map_err(|_| Stop::Shutdown)?;
            let api = self.api.clone();
            let name = src.name.clone();
            let r = self
                .with_retries(&job, &mut rt, false, |at| {
                    let api = api.clone();
                    let bytes = bytes.clone();
                    let mime = mime.clone();
                    let name = name.clone();
                    async move { api.upload(&at, bytes, &mime, name.as_deref()).await }
                })
                .await?;
            match r {
                Ok(u) => {
                    uploads.push(u.r#ref);
                    rt_set(&mut rt, UPLOADS_KEY, serde_json::to_value(&uploads).unwrap_or(Value::Null));
                    self.save_runtime(&job.id, &rt).await?;
                }
                Err(e) => return self.reject(job, rt, e).await,
            }
        }
        self.to_submitting(job, rt, &req, &uploads).await
    }

    async fn submit(&self, mut job: LocalJob, mut rt: JobRuntime) -> StepResult {
        let submit = match rt_submit(&rt) {
            Some(s) => s,
            None => {
                // Written together with the phase change; rebuild defensively.
                let Some(req) = request_of(&rt) else {
                    let e = ApiError::new(ErrorCode::InternalError, "Исходный запрос задания не сохранён");
                    return self.reject(job, rt, e).await;
                };
                match self.build_submit(&job, &req, &rt_uploads(&rt)) {
                    Ok(s) => s,
                    Err(e) => return self.reject(job, rt, e).await,
                }
            }
        };
        if !submit_attempted(&rt) {
            rt_set(&mut rt, SUBMIT_ATTEMPTED_KEY, Value::Bool(true));
            self.save_runtime(&job.id, &rt).await?;
        }
        let permit = self.submit_sem.acquire().await.map_err(|_| Stop::Shutdown)?;
        let api = self.api.clone();
        let key = job.id.clone();
        let r = self
            .with_retries(&job, &mut rt, true, |at| {
                let api = api.clone();
                let submit = submit.clone();
                let key = key.clone();
                async move { api.submit_job(&at, &submit, &key).await }
            })
            .await?;
        drop(permit);
        match r {
            Ok((sj, replayed)) => {
                if replayed {
                    tracing::info!(job = %job.id, "runner: submit replayed -> {}", sj.id);
                }
                apply_server(&mut job, &sj);
                job.phase = LocalPhase::Tracking;
                if sj.state.is_terminal() {
                    return self.on_terminal(job, rt, sj).await;
                }
                self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
                Ok(Next::Continue)
            }
            Err(e) => self.reject(job, rt, e).await,
        }
    }

    fn poll_interval(&self, kind: JobKind, eta: Option<u64>) -> Duration {
        match kind {
            JobKind::Image => self.opts.image_poll,
            JobKind::Video => {
                let (min, max) = (self.opts.video_poll_min, self.opts.video_poll_max.max(self.opts.video_poll_min));
                eta.map(Duration::from_secs).unwrap_or(max).clamp(min, max)
            }
        }
    }

    async fn get_server_job(&self, job: &LocalJob, rt: &mut JobRuntime, server_id: &str) -> Result<Result<Job, ApiError>, Stop> {
        let api = self.api.clone();
        let sid = server_id.to_string();
        self.with_retries(job, rt, false, |at| {
            let api = api.clone();
            let sid = sid.clone();
            async move { api.get_job(&at, &sid).await }
        })
        .await
    }

    async fn track(&self, mut job: LocalJob, mut rt: JobRuntime) -> StepResult {
        let Some(server_id) = job.server_job_id.clone() else {
            // Tracking without a server id cannot happen through the runner; submit again (idempotent).
            job.phase = LocalPhase::Submitting;
            self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
            return Ok(Next::Continue);
        };
        loop {
            match self.get_server_job(&job, &mut rt, &server_id).await? {
                Ok(sj) => {
                    let changed = apply_server(&mut job, &sj);
                    if sj.state.is_terminal() {
                        return self.on_terminal(job, rt, sj).await;
                    }
                    if changed {
                        self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
                    }
                    self.sleep(self.poll_interval(job.kind, sj.eta_seconds)).await?;
                }
                Err(e) => {
                    // A definite error (job gone, access lost): the outcome cannot be followed any more.
                    tracing::warn!(job = %job.id, "runner: cannot track {server_id}: {e}");
                    job.phase = LocalPhase::Finished;
                    job.error = Some(job_error(&e));
                    self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
                    return Ok(Next::Idle);
                }
            }
        }
    }

    async fn on_terminal(&self, mut job: LocalJob, mut rt: JobRuntime, sj: Job) -> StepResult {
        apply_server(&mut job, &sj);
        job.eta_seconds = None;
        if sj.state == JobState::Succeeded {
            job.progress = 100;
            job.phase = LocalPhase::Downloading;
            job.download.state = DownloadState::Downloading;
            job.download.total = sj.assets.iter().map(|a| a.bytes).sum();
            job.download.done = 0;
            job.download.attempts = 0;
            job.download.error = None;
            rt.assets =
                sj.assets.iter().map(|a| AssetProgress { n: a.n, asset: Some(a.clone()), ..Default::default() }).collect();
            rt.retries = 0;
            rt.next_attempt_at = None;
            self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
            return Ok(Next::Continue);
        }
        job.phase = LocalPhase::Finished;
        job.error = Some(terminal_error(&sj));
        self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
        Ok(Next::Idle)
    }

    async fn download(&self, mut job: LocalJob, mut rt: JobRuntime) -> StepResult {
        let Some(server_id) = job.server_job_id.clone() else {
            job.phase = LocalPhase::Finished;
            job.download.state = DownloadState::Failed;
            job.download.error = Some(job_error_of(ErrorCode::DownloadFailed, "Нет идентификатора задания на сервере"));
            self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
            return Ok(Next::Idle);
        };
        // Asset metadata (sha256, mime) comes from the server job.
        let sj = match self.get_server_job(&job, &mut rt, &server_id).await? {
            Ok(sj) => sj,
            Err(e) => return self.download_failed(job, rt, e).await,
        };
        // The descriptors recorded when the job succeeded are the full result set; the current server
        // list may be shorter after spool cleanup. Older runtimes without descriptors take the
        // server's metadata.
        let listed = sj.assets.clone();
        for a in &listed {
            match rt.assets.iter_mut().find(|p| p.n == a.n) {
                Some(p) if p.asset.is_none() => p.asset = Some(a.clone()),
                Some(_) => {}
                None => rt.assets.push(AssetProgress { n: a.n, asset: Some(a.clone()), ..Default::default() }),
            }
        }
        let mut assets: Vec<Asset> = rt.assets.iter().filter_map(|p| p.asset.clone()).collect();
        assets.sort_by_key(|a| a.n);
        let missing: Vec<u32> = rt
            .assets
            .iter()
            .filter(|p| p.state != AssetState::Done && !listed.iter().any(|a| a.n == p.n))
            .map(|p| p.n)
            .collect();
        job.download.total = assets.iter().map(|a| a.bytes).sum();

        for a in assets.iter().filter(|a| !missing.contains(&a.n)) {
            loop {
                let idx = rt.assets.iter().position(|p| p.n == a.n).unwrap_or(0);
                match rt.assets[idx].state {
                    AssetState::Done => break,
                    AssetState::Failed => {
                        let e = ApiError::new(ErrorCode::DownloadFailed, "Не удалось скачать результат");
                        return self.download_failed(job, rt, e).await;
                    }
                    AssetState::Pending | AssetState::InProgress => {}
                }
                self.ensure_live(&job.id, job.phase).await?;
                self.ensure_owner(&rt).await?;
                let permit = self.download_sem.acquire().await.map_err(|_| Stop::Shutdown)?;
                rt.assets[idx].state = AssetState::InProgress;
                self.save_runtime(&job.id, &rt).await?;
                let res = self.fetch_asset(&job, &server_id, a).await;
                drop(permit);
                let res = match res {
                    Ok(r) => r,
                    Err(s) => {
                        rt.assets[idx].state = AssetState::Pending;
                        let _ = self.save_runtime(&job.id, &rt).await;
                        return Err(s);
                    }
                };
                match res {
                    Ok(bytes) => {
                        let p = &mut rt.assets[idx];
                        p.state = AssetState::Done;
                        p.bytes_done = bytes;
                        p.error = None;
                        job.download.done = assets
                            .iter()
                            .filter(|x| rt.assets.iter().any(|p| p.n == x.n && p.state == AssetState::Done))
                            .map(|x| x.bytes)
                            .sum();
                        let patch = results_patch(&server_id, &assets, &rt);
                        self.save(&mut job, Some(&rt), patch).await?;
                        break;
                    }
                    Err(e) if classify(&e) == Class::Pause => {
                        rt.assets[idx].state = AssetState::Pending;
                        self.save_runtime(&job.id, &rt).await?;
                        return Err(Stop::Paused);
                    }
                    Err(e) if e.code == ErrorCode::AssetExpired || e.status == 410 => {
                        rt.assets[idx].state = AssetState::Failed;
                        rt.assets[idx].error = Some(e.message.clone());
                        job.download.state = DownloadState::Expired;
                        job.download.error = Some(job_error(&e));
                        let patch = results_patch(&server_id, &assets, &rt);
                        self.save(&mut job, Some(&rt), patch).await?;
                        return Ok(Next::Idle);
                    }
                    Err(e) => {
                        let p = &mut rt.assets[idx];
                        p.attempts += 1;
                        p.error = Some(e.message.clone());
                        job.download.attempts = job.download.attempts.saturating_add(1);
                        tracing::info!(job = %job.id, "runner: download of asset {} failed (attempt {}): {e}", a.n, p.attempts);
                        if p.attempts >= self.opts.download_attempts.max(1) {
                            p.state = AssetState::Failed;
                            return self.download_failed(job, rt, e).await;
                        }
                        p.state = AssetState::Pending;
                        let d = backoff(p.attempts, self.opts.backoff_base, self.opts.backoff_max, e.retry_after);
                        self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
                        self.sleep(d).await?;
                    }
                }
            }
        }

        if !missing.is_empty() {
            // Paid results the server no longer has: never report the job as fully downloaded.
            for p in rt.assets.iter_mut().filter(|p| missing.contains(&p.n)) {
                p.state = AssetState::Failed;
                p.error = Some("Срок хранения результата на сервере истёк".into());
            }
            let total = rt.assets.len();
            let got = rt.assets.iter().filter(|p| p.state == AssetState::Done).count();
            tracing::warn!(job = %job.id, "runner: {} of {total} result(s) are gone from the server", missing.len());
            job.download.state = DownloadState::Expired;
            job.download.error = Some(JobError {
                code: ErrorCode::AssetExpired,
                message: format!("Срок хранения результатов на сервере истёк: скачано {got} из {total}"),
                retryable: Some(false),
                details: None,
            });
            let patch = results_patch(&server_id, &assets, &rt);
            self.save(&mut job, Some(&rt), patch).await?;
            return Ok(Next::Idle);
        }

        self.ensure_owner(&rt).await?;
        self.ack(&job, &server_id).await?;
        job.phase = LocalPhase::Finished;
        job.download.state = DownloadState::Done;
        job.download.error = None;
        job.download.done = job.download.total;
        let patch = results_patch(&server_id, &assets, &rt);
        self.save(&mut job, Some(&rt), patch).await?;
        Ok(Next::Idle)
    }

    /// Download gave up: the job stays paid (`cost` untouched); `retry_download` starts over.
    async fn download_failed(&self, mut job: LocalJob, rt: JobRuntime, e: ApiError) -> StepResult {
        job.download.state =
            if e.code == ErrorCode::AssetExpired { DownloadState::Expired } else { DownloadState::Failed };
        let code = if e.code == ErrorCode::AssetExpired { ErrorCode::AssetExpired } else { ErrorCode::DownloadFailed };
        job.download.error = Some(JobError {
            code,
            message: format!("Не удалось скачать результат: {}", e.message),
            retryable: Some(code == ErrorCode::DownloadFailed),
            details: None,
        });
        // An empty patch keeps the results stored so far on the entry.
        self.save(&mut job, Some(&rt), EntryPatch::default()).await?;
        Ok(Next::Idle)
    }

    /// One transfer attempt of an asset into its `.part` file (Range resume), then sha256 verify +
    /// rename. Returns the stored size.
    async fn fetch_asset(&self, job: &LocalJob, server_id: &str, a: &Asset) -> Result<Result<u64, ApiError>, Stop> {
        let dest = self.assets.result_path(&job.session_id, server_id, a.n, &a.mime);
        let part = AssetStore::part_path(&dest);
        if let Some(dir) = dest.parent() {
            if let Err(e) = tokio::fs::create_dir_all(dir).await {
                return Ok(Err(io_error(e)));
            }
        }
        let api = self.api.clone();
        let expected = a.bytes;
        let r = self
            .call(|at| {
                let api = api.clone();
                let part = part.clone();
                let sid = server_id.to_string();
                let n = a.n;
                async move {
                    let mut f = tokio::fs::OpenOptions::new()
                        .create(true)
                        .read(true)
                        .write(true)
                        .truncate(false)
                        .open(&part)
                        .await
                        .map_err(io_error)?;
                    let mut offset = f.metadata().await.map_err(io_error)?.len();
                    if expected > 0 && offset > expected {
                        // Longer than the asset: corrupt leftover, start over.
                        f.set_len(0).await.map_err(io_error)?;
                        offset = 0;
                    }
                    api.download_asset(&at, &sid, n, offset, &mut f).await
                }
            })
            .await?;
        let size = match r {
            Ok(s) => s,
            Err(e) => return Ok(Err(e)),
        };
        if let Err(e) = self.assets.finalize_download(&part, &dest, &a.sha256).await {
            return Ok(Err(e));
        }
        Ok(Ok(size))
    }

    /// ACK of the whole job (lets the server purge its spool early). A failure is logged only.
    async fn ack(&self, job: &LocalJob, server_id: &str) -> Result<(), Stop> {
        let api = self.api.clone();
        for attempt in 1..=self.opts.ack_attempts.max(1) {
            let r = self
                .call(|at| {
                    let api = api.clone();
                    let sid = server_id.to_string();
                    async move { api.ack_job(&at, &sid).await }
                })
                .await?;
            match r {
                Ok(_) => return Ok(()),
                Err(e) => match classify(&e) {
                    Class::Pause => return Err(Stop::Paused),
                    Class::Fatal => {
                        tracing::warn!(job = %job.id, "runner: ack of {server_id} refused: {e}");
                        return Ok(());
                    }
                    Class::Retry if attempt < self.opts.ack_attempts => {
                        self.sleep(backoff(attempt, self.opts.backoff_base, self.opts.backoff_max, e.retry_after)).await?;
                    }
                    Class::Retry => tracing::warn!(job = %job.id, "runner: ack of {server_id} failed: {e}"),
                },
            }
        }
        Ok(())
    }
}

fn io_error(e: std::io::Error) -> ApiError {
    ApiError::new(ErrorCode::DownloadFailed, format!("Не удалось записать файл: {e}"))
}
