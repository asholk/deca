use super::*;
use std::path::PathBuf;
use tokio::io::AsyncWriteExt;

const LIMIT: usize = 32_000 * 600;

pub(super) async fn plugin(
    State(app): State<App>,
    Path(name): Path<String>,
) -> Result<Response, Failure> {
    if app.access.phone
        || !matches!(
            name.as_str(),
            "tinyasr.wasm" | "en-ru-uk.tzf.gz" | "silero_vad.onnx.gz"
        )
    {
        return Err(not_found());
    }
    let binary = std::env::current_exe().map_err(|_| not_found())?;
    let file = binary
        .parent()
        .ok_or_else(not_found)?
        .join("plugins/voice")
        .join(&name);
    let bytes = tokio::fs::read(file).await.map_err(|_| not_found())?;
    let mime = if name.ends_with(".wasm") {
        "application/wasm"
    } else {
        "application/octet-stream"
    };
    Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
}

fn note_path(app: &App, note: &str) -> Result<PathBuf, Failure> {
    if app.access.phone || note.len() != 32 || !note.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(not_found());
    }
    let base = app
        .daemon
        .managed_dir()
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("DECA")))
        .ok_or_else(not_found)?;
    Ok(base.join("voice").join(format!("{note}.wav")))
}

pub(super) async fn play(
    State(app): State<App>,
    Path(note): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    if headers.get("sec-fetch-site") != Some(&HeaderValue::from_static("same-origin"))
        || headers.get("sec-fetch-dest") != Some(&HeaderValue::from_static("audio"))
    {
        return Err(not_found());
    }
    let bytes = tokio::fs::read(note_path(&app, &note)?)
        .await
        .map_err(|_| not_found())?;
    Ok(([(header::CONTENT_TYPE, "audio/wav")], bytes).into_response())
}

// A length-prefixed UTF-8 transcript followed by mono 16 kHz signed PCM.
fn unpack(data: &[u8]) -> Result<(&str, Vec<u8>), Failure> {
    let bad = || Failure::bad("Invalid recording.");
    let n = u32::from_le_bytes(data.first_chunk().copied().ok_or_else(bad)?) as usize;
    if n > 48_000 {
        return Err(bad());
    }
    let (text, pcm) = data[4..].split_at_checked(n).ok_or_else(bad)?;
    let text = std::str::from_utf8(text).map_err(|_| bad())?;
    if pcm.is_empty() || pcm.len() > LIMIT || !pcm.len().is_multiple_of(2) {
        return Err(bad());
    }
    let mut wav =
        b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\0\0\0\0"
            .to_vec();
    let len = pcm.len() as u32;
    wav[4..8].copy_from_slice(&(len + 36).to_le_bytes());
    wav[40..44].copy_from_slice(&len.to_le_bytes());
    wav.extend_from_slice(pcm);
    Ok((text, wav))
}

pub(super) async fn send(
    State(app): State<App>,
    Path((session, note)): Path<(String, String)>,
    request: Request,
) -> Reply {
    let path = note_path(&app, &note)?;
    let id = identifier(&session)?;
    let current = app
        .daemon
        .call(
            Method::GET,
            &format!("/v1/sessions/{id}"),
            &[],
            None,
            Credentials::Owner,
        )
        .await?;
    if current["session_id"] != id || current["owned"] != true || current["status"] == "ended" {
        return Err(Failure::bad(
            "A live terminal requires control of an owned session.",
        ));
    }
    let data = to_bytes(request.into_body(), LIMIT + 48_004)
        .await
        .map_err(|_| Failure::bad("Invalid recording."))?;
    let (text, wav) = unpack(&data)?;
    let io = |_| {
        Failure::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save recording.",
        )
    };
    tokio::fs::create_dir_all(path.parent().ok_or_else(not_found)?)
        .await
        .map_err(io)?;
    let mut file = tokio::fs::File::create_new(&path).await.map_err(io)?;
    file.write_all(&wav).await.map_err(io)?;
    file.flush().await.map_err(io)?;
    drop(file);
    let message = format!("[Voice note: {}]\n{}", path.display(), text);
    let result = app
        .daemon
        .call(
            Method::POST,
            &format!("/v1/agents/{id}/queue"),
            &[],
            Some(&json!({"text":message})),
            Credentials::Owner,
        )
        .await?;
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn voice_packet_keeps_pcm_and_validates_lengths() {
        let (text, wav) = unpack(b"\x02\0\0\0hi\x10\x01").unwrap();
        assert_eq!(text, "hi");
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(wav.len(), 46);
        assert_eq!(&wav[40..], b"\x02\0\0\0\x10\x01");
        for bad in [
            &b""[..],
            b"\x09\0\0\0",
            b"\0\0\0\0x",
            b"\0\0\0\0",
            b"\x01\0\0\0\xffxx",
        ] {
            assert!(unpack(bad).is_err());
        }
    }
}
