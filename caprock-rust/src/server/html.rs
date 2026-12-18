use std::{
    collections::HashMap,
    io::Read,
    path::{Component, Path as FilePath, Prefix},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

use super::*;

struct Preview {
    expires: Instant,
    body: String,
}

static PENDING: LazyLock<Mutex<HashMap<String, Preview>>> = LazyLock::new(Default::default);
const LIMIT: u64 = 16 * 1024 * 1024;

fn valid_path(path: &FilePath) -> bool {
    path.is_absolute()
        && matches!(path.components().next(), Some(Component::Prefix(p))
            if matches!(p.kind(), Prefix::Disk(_)))
        && path.components().skip(1).all(|c| match c {
            Component::RootDir => true,
            Component::Normal(name) => !name.to_string_lossy().contains(':'),
            _ => false,
        })
        && path.extension().is_some_and(|ext|
            ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"))
}

// Only native clicks and the OS picker can issue a single-use preview.
// The HTTP server never accepts a path or exposes the containing folder.
pub(crate) fn stage(key: String, path: &FilePath) -> Option<()> {
    if !valid_path(path) || !path.is_file() {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    if !matches!(canonical.components().next(), Some(Component::Prefix(p))
        if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        || !canonical.extension()?.eq_ignore_ascii_case(path.extension()?)
    {
        return None;
    }
    let file = std::fs::File::open(canonical).ok()?;
    if file.metadata().ok()?.len() > LIMIT {
        return None;
    }
    let mut body = String::new();
    file.take(LIMIT + 1).read_to_string(&mut body).ok()?;
    if body.len() as u64 > LIMIT {
        return None;
    }
    let mut items = PENDING.lock().ok()?;
    let now = Instant::now();
    items.retain(|_, entry| entry.expires > now);
    if items.len() >= 4 {
        return None;
    }
    items.insert(key, Preview { expires: now + Duration::from_secs(30), body });
    Some(())
}

pub(super) async fn serve(State(app): State<App>, Path(key): Path<String>, headers: HeaderMap) -> Response {
    if app.access.phone || headers.get("sec-fetch-dest").and_then(|v| v.to_str().ok()) != Some("iframe") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let entry = PENDING.lock().ok().and_then(|mut items| items.remove(&key));
    match entry {
        Some(entry) if entry.expires > Instant::now() =>
            ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], entry.body).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}
