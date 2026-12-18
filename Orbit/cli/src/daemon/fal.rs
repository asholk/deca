// /api/fal/* — fal.ai jobs through the daemon (own fal key, see crate::fal).
//
// GET    /api/fal                       key status { configured, source, hint, savedAt } + presets
// PUT    /api/fal/key      (local)      { key } -> saves fal.json
// DELETE /api/fal/key      (local)      removes fal.json
// POST   /api/fal/run                   { model, input } or { preset: tts|tts-turbo|sfx|music, text, params? }
// GET    /api/fal/jobs                  newest first
// GET    /api/fal/jobs/{id}
// GET    /api/fal/jobs/{id}/files/{name}  downloaded result file
//
// All routes sit behind the daemon guard (Host/Origin + bearer token); key changes need a loopback peer.
use std::collections::HashMap;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, header};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use serde::Deserialize;
use serde_json::{Value, json};

use super::AppState;
use super::http::{ApiJson, HttpError, require_loopback};
use crate::error::ErrorCode;
use crate::fal;

pub fn routes() -> Router<AppState> {
    let local = Router::new()
        .route("/api/fal/key", put(key_put).delete(key_delete))
        .route_layer(middleware::from_fn(require_loopback));
    Router::new()
        .route("/api/fal", get(status))
        .route("/api/fal/run", post(run))
        .route("/api/tripo/run", post(tripo))
        .route("/api/fal/jobs", get(jobs))
        .route("/api/fal/jobs/{id}", get(job))
        .route("/api/fal/jobs/{id}/files/{name}", get(file))
        .merge(local)
}

fn presets() -> Value {
    json!({
        "tts": fal::MODEL_TTS,
        "tts-turbo": fal::MODEL_TTS_TURBO,
        "sfx": fal::MODEL_SFX,
        "music": fal::MODEL_MUSIC,
    })
}

async fn status(State(st): State<AppState>) -> Response {
    let mut v = serde_json::to_value(fal::key_status(&st.dir)).unwrap_or_default();
    v["presets"] = presets();
    axum::Json(v).into_response()
}

#[derive(Deserialize)]
struct KeyBody {
    key: String,
}

async fn key_put(State(st): State<AppState>, ApiJson(b): ApiJson<KeyBody>) -> Result<Response, HttpError> {
    let s = fal::save_key(&st.dir, &b.key)?;
    tracing::info!("fal key saved");
    Ok(axum::Json(s).into_response())
}

async fn key_delete(State(st): State<AppState>) -> Result<Response, HttpError> {
    let removed = fal::delete_key(&st.dir)?;
    let mut v = serde_json::to_value(fal::key_status(&st.dir)).unwrap_or_default();
    v["removed"] = removed.into();
    Ok(axum::Json(v).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunBody {
    model: Option<String>,
    input: Option<Value>,
    preset: Option<String>,
    text: Option<String>,
    #[serde(default)]
    params: HashMap<String, Value>,
}

async fn run(State(st): State<AppState>, ApiJson(b): ApiJson<RunBody>) -> Result<Response, HttpError> {
    let (model, input) = match (b.preset, b.model) {
        (Some(p), None) => {
            let text = b.text.filter(|t| !t.trim().is_empty()).ok_or_else(|| HttpError::new(ErrorCode::InvalidParams, "Для пресета нужен text"))?;
            fal::preset_input(&p, &text, &b.params)?
        }
        (None, Some(m)) => (m, b.input.unwrap_or_else(|| json!({}))),
        _ => return Err(HttpError::new(ErrorCode::InvalidParams, "Укажите либо model + input, либо preset + text")),
    };
    let job = st.fal.start(&model, input).await?;
    Ok((axum::http::StatusCode::ACCEPTED, axum::Json(job)).into_response())
}

async fn tripo(State(st): State<AppState>, ApiJson(b): ApiJson<crate::commands::tripo::Request>) -> Result<Response,HttpError> {
    let (model, input) = b.prepare().map_err(|msg| HttpError::new(ErrorCode::InvalidParams, msg))?;
    let job = st.fal.start(model, input).await?;
    Ok((axum::http::StatusCode::ACCEPTED, axum::Json(job)).into_response())
}

async fn jobs(State(st): State<AppState>) -> Response {
    axum::Json(json!({ "jobs": st.fal.list().await })).into_response()
}

async fn job(State(st): State<AppState>, Path(id): Path<String>) -> Result<Response, HttpError> {
    let j = st.fal.get(&id).await.ok_or_else(|| HttpError::new(ErrorCode::JobNotFound, "Задача fal не найдена"))?;
    Ok(axum::Json(j).into_response())
}

async fn file(State(st): State<AppState>, Path((id, name)): Path<(String, String)>) -> Result<Response, HttpError> {
    let j = st.fal.get(&id).await.ok_or_else(|| HttpError::new(ErrorCode::JobNotFound, "Задача fal не найдена"))?;
    // Only files the job itself downloaded are served (no path from the request reaches the disk).
    let f = j.files.iter().find(|f| f.name == name).ok_or_else(|| HttpError::new(ErrorCode::AssetNotFound, "Файл не найден"))?;
    let bytes = tokio::fs::read(&f.path).await.map_err(|_| HttpError::new(ErrorCode::AssetNotFound, "Файл удалён с диска"))?;
    let mime = mime_of(&f.name);
    let mut resp = Response::new(Body::from(bytes));
    resp.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    Ok(resp)
}

fn mime_of(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "mp4" => "video/mp4",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}
