// Reference images of a local job: where their bytes come from and which catalog field gets the
// `upload:<id>` refs after uploading.
use std::path::PathBuf;

use base64::Engine as _;
use serde_json::Value;

use crate::assets::sniff_image_mime;
use crate::catalog::Model;
use crate::error::{ApiError, ErrorCode};
use crate::store::Store;
use crate::wire::{Entry, EntryRole, JsonObject, LocalJob, SendReference};

/// Puts uploaded references (`upload:upl_…`) into the reference-image fields of `model`.
///
/// `refs` are `(field, upload ref)` pairs in send order (`field` = `SendReference.field`).
/// Placement (orchestrator decision; the daemon must validate sends with the same rule):
/// - an explicit `field` must be an `image`/`image[]` parameter of the model: `image[]` fields collect
///   their references in order, an `image` field takes exactly one;
/// - references without `field`: the first one goes to the model's first single-image field
///   (first frame: `start_image` / `image`) when params lack it, the rest to the model's `image[]`
///   field; a model without an `image[]` field fills its remaining single-image fields in order.
///
/// Errors: `invalid_params` (unknown/non-image field, field used twice, too many references),
/// `reference_invalid` when the model takes no images at all.
pub fn place_references(
    model: &Model,
    params: &mut JsonObject,
    refs: &[(Option<String>, String)],
) -> Result<(), ApiError> {
    if refs.is_empty() {
        return Ok(());
    }
    let singles: Vec<&str> = model.params.iter().filter(|p| p.kind == "image").map(|p| p.name.as_str()).collect();
    let array = model.params.iter().find(|p| p.kind == "image[]");
    if singles.is_empty() && array.is_none() {
        return Err(ApiError::new(ErrorCode::ReferenceInvalid, "Эта модель не принимает изображения-референсы"));
    }
    let invalid = |m: String| ApiError::new(ErrorCode::InvalidParams, m);
    let put_array = |params: &mut JsonObject, name: &str, r: &str| {
        let slot = params.entry(name.to_string()).or_insert_with(|| Value::Array(Vec::new()));
        if !slot.is_array() {
            *slot = Value::Array(Vec::new());
        }
        if let Value::Array(a) = slot {
            a.push(Value::String(r.to_string()));
        }
    };

    // Explicit fields first, so the defaults below see which single fields are taken.
    let mut implicit: Vec<&str> = Vec::new();
    for (field, r) in refs {
        let Some(field) = field.as_deref().filter(|f| !f.is_empty()) else {
            implicit.push(r.as_str());
            continue;
        };
        match model.params.iter().find(|p| p.name == field).map(|p| p.kind.as_str()) {
            Some("image[]") => put_array(params, field, r),
            Some("image") => {
                if params.contains_key(field) {
                    return Err(invalid(format!("Поле «{field}» принимает только одно изображение")));
                }
                params.insert(field.to_string(), Value::String(r.clone()));
            }
            _ => return Err(invalid(format!("Модель не принимает изображение в поле «{field}»"))),
        }
    }

    let mut rest = implicit.into_iter();
    if let Some(first) = singles.first() {
        if !params.contains_key(*first) {
            if let Some(r) = rest.next() {
                params.insert((*first).to_string(), Value::String(r.to_string()));
            }
        }
    }
    match array {
        Some(spec) => {
            for r in rest {
                put_array(params, &spec.name, r);
            }
        }
        None => {
            for r in rest {
                let Some(free) = singles.iter().find(|s| !params.contains_key(**s)) else {
                    return Err(too_many(singles.len()));
                };
                params.insert((*free).to_string(), Value::String(r.to_string()));
            }
        }
    }
    if let Some(spec) = array {
        let n = params.get(&spec.name).and_then(Value::as_array).map(Vec::len).unwrap_or(0);
        if let Some(max) = spec.max_items {
            if n > max as usize {
                return Err(too_many(max as usize));
            }
        }
    }
    Ok(())
}

fn too_many(max: usize) -> ApiError {
    ApiError::new(ErrorCode::InvalidParams, format!("Слишком много изображений-референсов: модель принимает не больше {max}"))
}

/// One reference of a job: the stored copy (preferred) and/or the original `SendReference`.
#[derive(Debug, Clone, Default)]
pub(crate) struct RefSource {
    pub name: Option<String>,
    pub stored: Option<(PathBuf, String)>,
    pub request: Option<SendReference>,
}

/// The user entry the job was created with: by the id recorded in `JobRuntime.user_entry_id` (or the
/// assistant entry's `userEntryId`). Jobs stored before those ids existed fall back to the
/// timestamp rule of `create_send` (`ts = assistant.ts - 1`).
pub(crate) fn find_user_entry(store: &Store, job: &LocalJob, user_entry_id: Option<&str>) -> anyhow::Result<Option<Entry>> {
    let by_id = |id: &str| -> anyhow::Result<Option<Entry>> {
        Ok(store.get_entry(&job.session_id, id)?.filter(|e| e.role == EntryRole::User))
    };
    if let Some(id) = user_entry_id {
        return by_id(id);
    }
    let Some(assistant) = store.get_entry(&job.session_id, &job.entry_id)? else { return Ok(None) };
    if let Some(id) = assistant.user_entry_id.as_deref() {
        return by_id(id);
    }
    let mut after: Option<String> = None;
    let mut found = None;
    loop {
        let Some(page) = store.events(&job.session_id, after.as_deref(), 1000)? else { break };
        for e in page.entries {
            if e.role == EntryRole::User && e.ts == assistant.ts - 1 && e.model.as_deref() == Some(job.model.as_str()) {
                found = Some(e);
            }
        }
        if !page.has_more || after.as_deref() == Some(page.cursor.as_str()) {
            break;
        }
        after = Some(page.cursor);
    }
    Ok(found)
}

/// Bytes + mime of a reference: the copy stored by the daemon at send time, else the original
/// path / base64 data of the request.
pub(crate) async fn load_source(src: &RefSource) -> Result<(Vec<u8>, String), ApiError> {
    let invalid = |m: String| ApiError::new(ErrorCode::ReferenceInvalid, m);
    if let Some((path, mime)) = &src.stored {
        if let Ok(bytes) = tokio::fs::read(path).await {
            return Ok((bytes, mime.clone()));
        }
    }
    if let Some(r) = &src.request {
        let bytes = if let Some(path) = r.path.as_deref().filter(|p| !p.is_empty()) {
            tokio::fs::read(path).await.map_err(|e| invalid(format!("Не удалось прочитать файл «{path}»: {e}")))?
        } else if let Some(data) = r.data.as_deref() {
            base64::engine::general_purpose::STANDARD
                .decode(data.trim())
                .map_err(|_| invalid("Изображение-референс повреждено (base64)".into()))?
        } else {
            return Err(invalid("Изображение-референс не найдено".into()));
        };
        let mime = sniff_image_mime(&bytes)
            .map(str::to_string)
            .or_else(|| r.mime.clone())
            .unwrap_or_else(|| "application/octet-stream".into());
        return Ok((bytes, mime));
    }
    Err(invalid("Изображение-референс не найдено".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::embedded;

    fn refs(n: usize) -> Vec<(Option<String>, String)> {
        (0..n).map(|i| (None, format!("upload:upl_{i}"))).collect()
    }

    #[test]
    fn image_models_use_the_array_field() {
        let cat = embedded().unwrap();
        let m = cat.model("gpt-image-2").unwrap();
        let mut p = JsonObject::new();
        place_references(m, &mut p, &refs(2)).unwrap();
        assert_eq!(p["images"], serde_json::json!(["upload:upl_0", "upload:upl_1"]));
    }

    #[test]
    fn video_default_is_first_frame_then_reference_images() {
        let cat = embedded().unwrap();
        let m = cat.model("seedance-2.5").unwrap();
        let mut p = JsonObject::new();
        place_references(m, &mut p, &refs(1)).unwrap();
        assert_eq!(p["start_image"], "upload:upl_0");
        let mut p = JsonObject::new();
        place_references(m, &mut p, &refs(3)).unwrap();
        assert_eq!(p["start_image"], "upload:upl_0");
        assert_eq!(p["reference_images"], serde_json::json!(["upload:upl_1", "upload:upl_2"]));
    }

    #[test]
    fn explicit_fields_win() {
        let cat = embedded().unwrap();
        let m = cat.model("seedance-2.5").unwrap();
        let mut p = JsonObject::new();
        let r = vec![
            (Some("end_image".to_string()), "upload:a".to_string()),
            (None, "upload:b".to_string()),
            (Some("reference_images".to_string()), "upload:c".to_string()),
        ];
        place_references(m, &mut p, &r).unwrap();
        assert_eq!(p["end_image"], "upload:a");
        assert_eq!(p["start_image"], "upload:b");
        assert_eq!(p["reference_images"], serde_json::json!(["upload:c"]));

        let mut p = JsonObject::new();
        let bad = vec![(Some("prompt".to_string()), "upload:a".to_string())];
        assert_eq!(place_references(m, &mut p, &bad).unwrap_err().code, ErrorCode::InvalidParams);
        let mut p = JsonObject::new();
        let twice = vec![(Some("end_image".to_string()), "upload:a".to_string()), (Some("end_image".to_string()), "upload:b".to_string())];
        assert_eq!(place_references(m, &mut p, &twice).unwrap_err().code, ErrorCode::InvalidParams);
    }

    #[test]
    fn too_many_references_is_invalid_params() {
        let cat = embedded().unwrap();
        let m = cat.model("grok-imagine-image-2.0").unwrap();
        let mut p = JsonObject::new();
        let e = place_references(m, &mut p, &refs(4)).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidParams);
    }
}
