// LocalJob driver: upload -> submit -> track -> download -> ack (daemon-modules.md "runner.rs").
//
// Design:
// - every step persists the job (`Store::save_job_with_runtime`, which also re-derives the assistant
//   entry) before the next one starts, so a crash or `stop()` at any point resumes from the store;
// - a scheduler task scans `Store::due_jobs` (on `enqueue`, auth changes and every `scan_interval`)
//   and starts one worker task per active job; workers drive a job until it is no longer active,
//   pauses (not signed in) or the runner stops;
// - concurrency: uploads+submits and downloads take permits of two semaphores; polling is cheap
//   and not limited;
// - submit uses Idempotency-Key = local job id, so a resubmit after a crash or a lost response never
//   creates a second (paid) server job;
// - read-modify-write of a job happens under one async lock (`writes`), which makes `cancel` and
//   `retry_download` safe against a concurrently running worker.
use std::collections::HashSet;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{Notify, Semaphore, broadcast};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::assets::AssetStore;
use crate::auth::SessionManager;
use crate::catalog::CatalogCache;
use crate::client::ServerApi;
use crate::error::{ApiError, ErrorCode};
use crate::client::same_server_url;
use crate::store::{AssetState, EntryPatch, JobOwner, JobRuntime, Store, is_active};
use crate::wire::{AuthStatus, DownloadState, JobError, JobState, LocalJob, LocalPhase, WsMessage};

mod drive;
mod refs;
mod retry;

pub use refs::place_references;

/// Tunables of the runner. `Default` = production values.
#[derive(Debug, Clone)]
pub struct RunnerOptions {
    /// Sent to the server as `client.machineId` of submitted jobs.
    pub machine_id: Option<String>,
    /// Parallel uploads + submits.
    pub submit_concurrency: usize,
    /// Parallel asset downloads.
    pub download_concurrency: usize,
    /// Poll interval of image jobs.
    pub image_poll: Duration,
    /// Video jobs are polled after the server's `etaSeconds`, clamped to [min, max].
    pub video_poll_min: Duration,
    pub video_poll_max: Duration,
    /// Exponential backoff of transient errors (with jitter; `Retry-After` wins when longer).
    pub backoff_base: Duration,
    pub backoff_max: Duration,
    /// Attempts per asset before the download is marked failed (`retry_download` starts over).
    pub download_attempts: u32,
    /// Attempts of the final ACK (a failed ACK only delays server-side cleanup).
    pub ack_attempts: u32,
    /// Rescan of due jobs (backoff deadlines, missed wakeups).
    pub scan_interval: Duration,
    /// How long `stop()` waits for workers to wind down.
    pub stop_timeout: Duration,
}

impl Default for RunnerOptions {
    fn default() -> Self {
        RunnerOptions {
            machine_id: None,
            submit_concurrency: 4,
            download_concurrency: 3,
            image_poll: Duration::from_secs(2),
            video_poll_min: Duration::from_secs(5),
            video_poll_max: Duration::from_secs(15),
            backoff_base: Duration::from_secs(2),
            backoff_max: Duration::from_secs(60),
            download_attempts: 5,
            ack_attempts: 3,
            scan_interval: Duration::from_secs(1),
            stop_timeout: Duration::from_secs(10),
        }
    }
}

pub struct Runner {
    inner: Arc<Inner>,
}

/// Shared state of the runner, its scheduler and workers.
pub(crate) struct Inner {
    pub(crate) store: Arc<Store>,
    pub(crate) auth: Arc<SessionManager>,
    pub(crate) api: Arc<dyn ServerApi>,
    pub(crate) assets: Arc<AssetStore>,
    pub(crate) catalog: Arc<CatalogCache>,
    pub(crate) notify: broadcast::Sender<WsMessage>,
    pub(crate) opts: RunnerOptions,
    pub(crate) submit_sem: Semaphore,
    pub(crate) download_sem: Semaphore,
    /// Serializes read-modify-write of jobs (worker saves vs cancel / retry_download).
    pub(crate) writes: tokio::sync::Mutex<()>,
    /// Jobs with a running worker.
    running: Mutex<HashSet<String>>,
    /// Jobs whose submit request is on the wire right now (cancel must not race it).
    pub(crate) submitting: Mutex<HashSet<String>>,
    /// Jobs a `cancel` is resolving with the server right now: workers keep their hands off.
    pub(crate) canceling: Mutex<HashSet<String>>,
    wake: Notify,
    pub(crate) shutdown: CancellationToken,
    tasks: TaskTracker,
}

/// Why a worker stopped driving a job (the job stays as persisted).
#[derive(Debug)]
pub(crate) enum Stop {
    /// Not signed in: resumed by the scheduler after an auth change.
    Paused,
    /// `stop()` was called.
    Shutdown,
    /// The job was canceled locally meanwhile.
    Canceled,
    /// The job (or its session) no longer exists.
    Gone,
    /// Another account (user or server) is signed in than the one the job belongs to.
    OwnerChanged,
    Store(anyhow::Error),
}

impl Runner {
    pub fn new(
        store: Arc<Store>,
        auth: Arc<SessionManager>,
        api: Arc<dyn ServerApi>,
        assets: Arc<AssetStore>,
        catalog: Arc<CatalogCache>,
        notify: broadcast::Sender<WsMessage>,
    ) -> Self {
        Self::with_options(store, auth, api, assets, catalog, notify, RunnerOptions::default())
    }

    /// `new` with explicit tunables (machine id, concurrency, intervals).
    pub fn with_options(
        store: Arc<Store>,
        auth: Arc<SessionManager>,
        api: Arc<dyn ServerApi>,
        assets: Arc<AssetStore>,
        catalog: Arc<CatalogCache>,
        notify: broadcast::Sender<WsMessage>,
        opts: RunnerOptions,
    ) -> Self {
        let inner = Inner {
            submit_sem: Semaphore::new(opts.submit_concurrency.max(1)),
            download_sem: Semaphore::new(opts.download_concurrency.max(1)),
            store,
            auth,
            api,
            assets,
            catalog,
            notify,
            opts,
            writes: tokio::sync::Mutex::new(()),
            running: Mutex::new(HashSet::new()),
            submitting: Mutex::new(HashSet::new()),
            canceling: Mutex::new(HashSet::new()),
            wake: Notify::new(),
            shutdown: CancellationToken::new(),
            tasks: TaskTracker::new(),
        };
        Runner { inner: Arc::new(inner) }
    }

    /// Resumes every active job after start (`Store::recover`) and keeps processing the queue until
    /// `stop()`. The returned handle finishes when the scheduler exits.
    pub fn start(self: Arc<Self>) -> tokio::task::JoinHandle<()> {
        let inner = self.inner.clone();
        tokio::spawn(async move { inner.schedule().await })
    }

    /// Wakes the scheduler: the job (already stored by `create_send`) is picked up at once.
    pub fn enqueue(&self, local_job_id: &str) {
        tracing::debug!(job = local_job_id, "runner: enqueue");
        self.inner.wake.notify_one();
    }

    /// Cancels a job that the server has not started yet.
    ///
    /// - already canceled: returns the job as it is (idempotent);
    /// - no submit attempted yet (preparing/uploading/submitting): canceled locally;
    /// - a submit was attempted but its outcome is unknown (lost response, retry backoff): resolved with
    ///   `POST /api/jobs/cancel-by-key` (never replays the submit, so nothing is created that could start
    ///   a paid generation): canceled on the server (or a tombstone that a late submit replays) -> canceled
    ///   locally; the server job already left `queued` -> tracked, `job_state_conflict`; server not
    ///   reachable -> `service_unavailable`, the job is kept;
    /// - submitted: server `POST /api/jobs/:id/cancel` (the server allows it only while queued);
    /// - otherwise, or while the submit request is in flight: `job_state_conflict`.
    pub async fn cancel(&self, local_job_id: &str) -> Result<LocalJob, ApiError> {
        let inner = &self.inner;
        let guard = inner.writes.lock().await;
        let (mut job, rt) = inner.load_api(local_job_id).await?;
        if job.phase == LocalPhase::Canceled || (!job.active && job.server_state == Some(JobState::Canceled)) {
            return Ok(job);
        }
        let not_submitted = job.server_job_id.is_none()
            && matches!(job.phase, LocalPhase::Preparing | LocalPhase::Uploading | LocalPhase::Submitting);
        if not_submitted {
            if inner.submitting.lock().unwrap().contains(local_job_id) {
                return Err(conflict("Задание сейчас отправляется на сервер; повторите отмену через несколько секунд"));
            }
            if drive::submit_attempted(&rt) {
                let Some(marker) = Marker::new(&inner.canceling, local_job_id) else {
                    return Err(conflict("Задание уже отменяется"));
                };
                drop(guard);
                let r = inner.cancel_after_attempt(local_job_id, rt).await;
                drop(marker);
                inner.wake.notify_one();
                return r;
            }
            job.phase = LocalPhase::Canceled;
            job.error = Some(job_error_of(ErrorCode::Canceled, "Задание отменено"));
            inner.write(&mut job, None, EntryPatch::default()).await.map_err(stop_to_api)?;
            return Ok(job);
        }
        let in_flight_server = job.phase == LocalPhase::Tracking
            && !job.server_state.map(JobState::is_terminal).unwrap_or(false);
        let Some(server_id) = job.server_job_id.clone().filter(|_| in_flight_server) else {
            return Err(conflict("Задание уже запущено или завершено; отменить его нельзя"));
        };
        drop(guard);
        inner.ensure_owner(&rt).await.map_err(stop_to_api)?;

        let api = inner.api.clone();
        let sj = inner
            .auth
            .with_token(|at| {
                let api = api.clone();
                let id = server_id.clone();
                async move { api.cancel_job(&at, &id).await }
            })
            .await?;

        let _guard = inner.writes.lock().await;
        let (mut job, _) = inner.load_api(local_job_id).await?;
        drive::apply_server(&mut job, &sj);
        if sj.state == JobState::Canceled {
            job.phase = LocalPhase::Canceled;
            job.error = Some(sj.error.clone().unwrap_or_else(|| job_error_of(ErrorCode::Canceled, "Задание отменено")));
        }
        inner.write(&mut job, None, EntryPatch::default()).await.map_err(stop_to_api)?;
        Ok(job)
    }

    /// Starts the downloads of a job whose download failed again (no new generation, cost unchanged).
    /// A failed download may be resumed. For an unknown outcome with an existing
    /// server ID, re-check the server job (including recovered paid videos).
    /// Neither path ever creates a new generation.
    pub async fn retry_download(&self, local_job_id: &str) -> Result<LocalJob, ApiError> {
        let inner = &self.inner;
        let guard = inner.writes.lock().await;
        let (mut job, mut rt) = inner.load_api(local_job_id).await?;
        if !job.active && job.server_state == Some(JobState::OutcomeUnknown)
            && job.server_job_id.is_some()
        {
            job.server_state = None; // server status is being refreshed, not a new submit
            job.phase = LocalPhase::Tracking;
            job.error = None;
            job.download.error = None;
            rt.retries = 0;
            rt.next_attempt_at = None;
            inner.write(&mut job, Some(&rt), EntryPatch::default()).await.map_err(stop_to_api)?;
            drop(guard);
            inner.wake.notify_one();
            return Ok(job);
        }
        let retryable = job.server_state == Some(JobState::Succeeded)
            && job.server_job_id.is_some()
            && job.download.state == DownloadState::Failed;
        if !retryable {
            return Err(conflict("Повторить скачивание можно только для готового задания с ошибкой скачивания"));
        }
        for a in rt.assets.iter_mut().filter(|a| a.state != AssetState::Done) {
            a.state = AssetState::Pending;
            a.attempts = 0;
            a.error = None;
        }
        rt.retries = 0;
        rt.next_attempt_at = None;
        job.phase = LocalPhase::Downloading;
        job.download.state = DownloadState::Downloading;
        job.download.attempts = 0;
        job.download.error = None;
        inner.write(&mut job, Some(&rt), EntryPatch::default()).await.map_err(stop_to_api)?;
        drop(guard);
        inner.wake.notify_one();
        Ok(job)
    }

    /// Graceful stop: no new work, in-flight HTTP calls are abandoned (safe: submit is idempotent and
    /// downloads resume from `.part` files), workers are awaited up to `stop_timeout`. State was
    /// persisted after every step.
    pub async fn stop(&self) {
        self.inner.shutdown.cancel();
        self.inner.tasks.close();
        if tokio::time::timeout(self.inner.opts.stop_timeout, self.inner.tasks.wait()).await.is_err() {
            tracing::warn!("runner: workers did not stop in time");
        }
    }
}

/// Membership of a job id in one of the runner's id sets for the lifetime of the value.
pub(crate) struct Marker<'a> {
    set: &'a Mutex<HashSet<String>>,
    id: String,
}

impl<'a> Marker<'a> {
    /// `None` when the id is already in the set.
    pub(crate) fn new(set: &'a Mutex<HashSet<String>>, id: &str) -> Option<Self> {
        set.lock().unwrap().insert(id.to_string()).then(|| Marker { set, id: id.to_string() })
    }
}

impl Drop for Marker<'_> {
    fn drop(&mut self) {
        if let Ok(mut s) = self.set.lock() {
            s.remove(&self.id);
        }
    }
}

fn conflict(msg: &str) -> ApiError {
    ApiError::new(ErrorCode::JobStateConflict, msg)
}

pub(crate) fn job_error_of(code: ErrorCode, message: &str) -> JobError {
    JobError { code, message: message.to_string(), retryable: None, details: None }
}

/// Store/worker failure -> API error for `cancel` / `retry_download` callers.
fn stop_to_api(s: Stop) -> ApiError {
    match s {
        Stop::Gone => ApiError::new(ErrorCode::JobNotFound, "Задание не найдено"),
        Stop::Paused => ApiError::new(ErrorCode::NotSignedIn, "Демон не вошёл в ArgoLink"),
        Stop::OwnerChanged => ApiError::new(
            ErrorCode::Forbidden,
            "Задание создано под другой учётной записью или для другого сервера ArgoLink",
        ),
        Stop::Store(e) => store_err(e),
        other => ApiError::new(ErrorCode::InternalError, format!("runner: {other:?}")),
    }
}

fn store_err(e: anyhow::Error) -> ApiError {
    match e.downcast::<ApiError>() {
        Ok(a) => a,
        Err(e) => ApiError::new(ErrorCode::InternalError, format!("Ошибка хранилища: {e}")),
    }
}

pub(crate) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub(crate) fn now_rfc3339() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Removes the job from `Inner::submitting` when the submit attempt ends (also on cancellation).
pub(crate) struct InFlight<'a> {
    set: &'a Mutex<HashSet<String>>,
    id: String,
}

impl<'a> InFlight<'a> {
    pub(crate) fn new(set: &'a Mutex<HashSet<String>>, id: &str) -> Self {
        set.lock().unwrap().insert(id.to_string());
        InFlight { set, id: id.to_string() }
    }
}

impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        if let Ok(mut s) = self.set.lock() {
            s.remove(&self.id);
        }
    }
}

impl Inner {
    /// Scheduler loop: dispatch due jobs while signed in; wake on enqueue, auth change, interval.
    async fn schedule(self: Arc<Self>) {
        let mut auth_rx = Some(self.auth.subscribe());
        match self.db(|s| s.recover()).await {
            Ok(ids) if !ids.is_empty() => tracing::info!("runner: resuming {} job(s)", ids.len()),
            Ok(_) => {}
            Err(e) => tracing::warn!("runner: recovery failed: {e:#}"),
        }
        loop {
            if self.shutdown.is_cancelled() {
                break;
            }
            // Every step needs the server; without a session jobs stay queued (paused).
            if self.auth.status().await.signed_in {
                match self.db(|s| s.due_jobs(now_ms())).await {
                    Ok(jobs) => {
                        for j in jobs {
                            self.dispatch(j.id);
                        }
                    }
                    Err(e) => tracing::warn!("runner: due_jobs failed: {e:#}"),
                }
            }
            tokio::select! {
                _ = self.shutdown.cancelled() => break,
                _ = self.wake.notified() => {}
                _ = tokio::time::sleep(self.opts.scan_interval) => {}
                _ = recv_auth(&mut auth_rx) => {}
            }
        }
    }

    fn dispatch(self: &Arc<Self>, id: String) {
        if self.shutdown.is_cancelled() {
            return;
        }
        if !self.running.lock().unwrap().insert(id.clone()) {
            return;
        }
        let me = self.clone();
        self.tasks.spawn(async move {
            me.drive(&id).await;
            me.running.lock().unwrap().remove(&id);
        });
    }

    /// Runs a closure against the store on the blocking pool.
    pub(crate) async fn db<T, F>(&self, f: F) -> anyhow::Result<T>
    where
        F: FnOnce(&Store) -> anyhow::Result<T> + Send + 'static,
        T: Send + 'static,
    {
        let store = self.store.clone();
        tokio::task::spawn_blocking(move || f(&store))
            .await
            .map_err(|e| anyhow::anyhow!("store task failed: {e}"))?
    }

    pub(crate) async fn load(&self, id: &str) -> Result<(LocalJob, JobRuntime), Stop> {
        let id = id.to_string();
        let r = self
            .db(move |s| Ok((s.get_job(&id)?, s.get_job_runtime(&id)?)))
            .await
            .map_err(Stop::Store)?;
        match r {
            (Some(job), rt) => Ok((job, rt.unwrap_or_default())),
            (None, _) => Err(Stop::Gone),
        }
    }

    async fn load_api(&self, id: &str) -> Result<(LocalJob, JobRuntime), ApiError> {
        self.load(id).await.map_err(stop_to_api)
    }

    /// Saves without any check (caller holds `writes`), then notifies listeners.
    pub(crate) async fn write(&self, job: &mut LocalJob, rt: Option<&JobRuntime>, patch: EntryPatch) -> Result<(), Stop> {
        job.updated_at = now_rfc3339();
        job.active = is_active(job);
        let j = job.clone();
        let r = rt.cloned();
        self.db(move |s| s.save_job_with_runtime(&j, patch, r.as_ref())).await.map_err(Stop::Store)?;
        self.emit(job);
        Ok(())
    }

    /// Worker save: refuses (`Stop::Canceled`) when the job was canceled locally meanwhile.
    pub(crate) async fn save(&self, job: &mut LocalJob, rt: Option<&JobRuntime>, patch: EntryPatch) -> Result<(), Stop> {
        let _w = self.writes.lock().await;
        self.check_not_canceled(&job.id, job.phase).await?;
        self.write(job, rt, patch).await
    }

    /// Persists only the runner state (retries, backoff deadline, per-asset progress).
    pub(crate) async fn save_runtime(&self, id: &str, rt: &JobRuntime) -> Result<(), Stop> {
        let id = id.to_string();
        let rt = rt.clone();
        self.db(move |s| s.set_job_runtime(&id, &rt)).await.map_err(Stop::Store)?;
        Ok(())
    }

    /// Fails with `Stop::Canceled` if the stored job is canceled (and `own` is not), `Stop::Gone` if
    /// it disappeared. Takes `writes`, so a cancel either happened before or waits for us.
    pub(crate) async fn ensure_live(&self, id: &str, own: LocalPhase) -> Result<(), Stop> {
        let _w = self.writes.lock().await;
        self.check_not_canceled(id, own).await
    }

    async fn check_not_canceled(&self, id: &str, own: LocalPhase) -> Result<(), Stop> {
        if own != LocalPhase::Canceled && self.canceling.lock().unwrap().contains(id) {
            return Err(Stop::Canceled);
        }
        let key = id.to_string();
        let stored = self.db(move |s| s.get_job(&key)).await.map_err(Stop::Store)?;
        match stored {
            None => Err(Stop::Gone),
            Some(s) if s.phase == LocalPhase::Canceled && own != LocalPhase::Canceled => Err(Stop::Canceled),
            Some(_) => Ok(()),
        }
    }

    pub(crate) fn emit(&self, job: &LocalJob) {
        let _ = self.notify.send(WsMessage::JobChanged { job: job.clone() });
        let _ = self.notify.send(WsMessage::SessionChanged { session_id: job.session_id.clone(), deleted: None });
    }

    /// `auth.with_token(f)` that gives up when the runner stops (abandoning the request is safe).
    pub(crate) async fn call<T, F, Fut>(&self, f: F) -> Result<Result<T, ApiError>, Stop>
    where
        F: Fn(String) -> Fut,
        Fut: Future<Output = Result<T, ApiError>>,
    {
        tokio::select! {
            r = self.auth.with_token(f) => Ok(r),
            _ = self.shutdown.cancelled() => Err(Stop::Shutdown),
        }
    }

    pub(crate) async fn sleep(&self, d: Duration) -> Result<(), Stop> {
        tokio::select! {
            _ = tokio::time::sleep(d) => Ok(()),
            _ = self.shutdown.cancelled() => Err(Stop::Shutdown),
        }
    }

    /// The account the runner currently works under; `None` when signed out.
    pub(crate) async fn current_owner(&self) -> Option<JobOwner> {
        let st = self.auth.status().await;
        if !st.signed_in {
            return None;
        }
        Some(JobOwner { user_id: st.user?.id, server_url: st.server_url?.trim_end_matches('/').to_string() })
    }

    /// The job may talk to the server only under the account it belongs to: `Stop::Paused` when
    /// signed out, `Stop::OwnerChanged` when another user or server is signed in.
    pub(crate) async fn ensure_owner(&self, rt: &JobRuntime) -> Result<(), Stop> {
        let Some(now) = self.current_owner().await else { return Err(Stop::Paused) };
        let user_ok = rt.owner_user_id.as_deref().is_none_or(|u| u == now.user_id);
        let server_ok = rt.owner_server_url.as_deref().is_none_or(|u| same_server_url(u, &now.server_url));
        if user_ok && server_ok { Ok(()) } else { Err(Stop::OwnerChanged) }
    }

    /// Binds a job stored without an owner (older daemon, direct store use) to the current account.
    pub(crate) async fn bind_owner(&self, id: &str, rt: &mut JobRuntime) -> Result<(), Stop> {
        if rt.owner_user_id.is_some() && rt.owner_server_url.is_some() {
            return Ok(());
        }
        let Some(now) = self.current_owner().await else { return Err(Stop::Paused) };
        rt.owner_user_id.get_or_insert(now.user_id);
        rt.owner_server_url.get_or_insert(now.server_url);
        self.save_runtime(id, rt).await
    }

    /// The account changed under an active job: it is never driven under the other account. A job
    /// that cannot have reached the server is rejected; one that may exist there stops being
    /// followed; a pending download fails (retryable once the owner signs in again).
    pub(crate) async fn owner_changed(&self, id: &str) {
        let _w = self.writes.lock().await;
        let Ok((mut job, rt)) = self.load(id).await else { return };
        if !is_active(&job) {
            return;
        }
        tracing::warn!(job = id, "runner: the job belongs to another account or server; not driving it");
        let unsent = job.server_job_id.is_none()
            && !drive::submit_attempted(&rt)
            && matches!(job.phase, LocalPhase::Preparing | LocalPhase::Uploading | LocalPhase::Submitting);
        if unsent {
            job.phase = LocalPhase::Rejected;
            job.progress = 0;
            job.error = Some(job_error_of(
                ErrorCode::Forbidden,
                "Задание не отправлено: после запроса сменилась учётная запись или сервер ArgoLink. Повторите запрос",
            ));
        } else if job.phase == LocalPhase::Downloading {
            job.download.state = DownloadState::Failed;
            job.download.error = Some(JobError {
                code: ErrorCode::DownloadFailed,
                message: "Результат принадлежит другой учётной записи или другому серверу ArgoLink: войдите в неё и повторите скачивание"
                    .into(),
                retryable: Some(true),
                details: None,
            });
        } else {
            job.phase = LocalPhase::Finished;
            job.error = Some(job_error_of(
                ErrorCode::Forbidden,
                "Задание отправлено от имени другой учётной записи или на другой сервер ArgoLink; демон больше не отслеживает его. Результат и списание видны в той учётной записи",
            ));
        }
        job.eta_seconds = None;
        let _ = self.write(&mut job, Some(&rt), EntryPatch::default()).await;
    }

    /// Cancel of a job whose submit may have reached the server. The caller holds the `canceling`
    /// marker, so no worker submits meanwhile. Asks the server to cancel by the Idempotency-Key (= the
    /// local job id) with the stored submit body: the server cancels a queued job of that key, or, when
    /// the submit never arrived, stores a canceled tombstone so a late submit cannot create a runnable
    /// job. A job that already left `queued` is tracked from now on; when the server cannot be asked or
    /// refuses, the job is kept as it is and an error returned.
    async fn cancel_after_attempt(&self, id: &str, rt: JobRuntime) -> Result<LocalJob, ApiError> {
        self.ensure_owner(&rt).await.map_err(stop_to_api)?;
        let Some(submit) = drive::stored_submit(&rt) else {
            return Err(conflict("Не удалось восстановить отправленный запрос; отменить задание нельзя"));
        };
        let api = self.api.clone();
        let key = id.to_string();
        let r = self
            .call(|at| {
                let api = api.clone();
                let submit = submit.clone();
                let key = key.clone();
                async move { api.cancel_by_key(&at, &submit, &key).await }
            })
            .await
            .map_err(stop_to_api)?;
        let sj = match r {
            Ok(sj) => sj,
            Err(e) => {
                return Err(match retry::classify(&e) {
                    retry::Class::Pause => ApiError::new(ErrorCode::NotSignedIn, "Демон не вошёл в ArgoLink"),
                    retry::Class::Retry => {
                        let mut out = ApiError::new(
                            ErrorCode::ServiceUnavailable,
                            format!(
                                "Не удалось узнать у сервера, принято ли задание; оно продолжит выполняться. Повторите отмену позже ({})",
                                e.message
                            ),
                        );
                        out.retry_after = e.retry_after;
                        out
                    }
                    // A definite refusal of the cancel itself: the job is kept and resolved by its worker.
                    retry::Class::Fatal => e,
                });
            }
        };

        let _w = self.writes.lock().await;
        let (mut job, mut rt) = self.load_api(id).await?;
        drive::apply_server(&mut job, &sj);
        if sj.state == JobState::Canceled {
            job.phase = LocalPhase::Canceled;
            job.error = Some(sj.error.clone().unwrap_or_else(|| job_error_of(ErrorCode::Canceled, "Задание отменено")));
            self.write(&mut job, None, EntryPatch::default()).await.map_err(stop_to_api)?;
            return Ok(job);
        }
        // The server job exists and was not canceled: follow it from now on (no resubmit).
        job.phase = LocalPhase::Tracking;
        rt.retries = 0;
        rt.next_attempt_at = None;
        self.write(&mut job, Some(&rt), EntryPatch::default()).await.map_err(stop_to_api)?;
        Err(conflict("Задание уже запущено или завершено; отменить его нельзя"))
    }
}

/// Next auth change; never resolves once the channel is closed.
async fn recv_auth(rx: &mut Option<broadcast::Receiver<AuthStatus>>) {
    let Some(r) = rx.as_mut() else { return std::future::pending().await };
    match r.recv().await {
        Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
        Err(broadcast::error::RecvError::Closed) => {
            *rx = None;
        }
    }
}
