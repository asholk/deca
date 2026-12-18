// AssetStore: reference import (sniffing, size, dedupe), atomic finalize with checksum, ref resolution
// without path traversal, session deletion.
use argolink::assets::{AssetStore, MAX_REFERENCE_BYTES, ext_for_mime};
use argolink::error::ErrorCode;
use argolink::wire::SendReference;
use base64::Engine;
use sha2::{Digest, Sha256};

const SID: &str = "chs_01J00000000000000000000000";

fn png_bytes(extra: usize) -> Vec<u8> {
    let mut v = b"\x89PNG\r\n\x1a\n".to_vec();
    v.extend((0..extra).map(|i| (i % 251) as u8));
    v
}

fn sha(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn store(dir: &tempfile::TempDir) -> AssetStore {
    AssetStore::new(dir.path().join("assets"))
}

fn data_ref(bytes: &[u8]) -> SendReference {
    SendReference {
        data: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
        mime: Some("image/png".into()),
        ..Default::default()
    }
}

#[tokio::test]
async fn imports_base64_reference_and_stores_a_copy() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let bytes = png_bytes(100);
    let mut r = data_ref(&bytes);
    r.vault_path = Some("Chats/img.png".into());
    r.name = Some("cat.png".into());

    let (er, back) = assets.import_reference(SID, &r).await.unwrap();
    assert_eq!(back, bytes);
    assert_eq!(er.mime, "image/png");
    assert_eq!(er.name, "cat.png");
    assert_eq!(er.vault_path.as_deref(), Some("Chats/img.png"));
    let digest = sha(&bytes);
    assert_eq!(er.r#ref, format!("ref-{}", &digest[..16]));

    let stored = assets.reference_path(SID, &digest, "image/png");
    assert_eq!(std::fs::read(&stored).unwrap(), bytes);
    assert!(stored.starts_with(dir.path().join("assets").join(SID)));
    // No temp files left behind.
    let leftovers: Vec<_> = std::fs::read_dir(stored.parent().unwrap())
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty());

    let (path, mime) = assets.resolve_ref(SID, &er.r#ref).unwrap();
    assert_eq!((path, mime.as_str()), (stored, "image/png"));
}

#[tokio::test]
async fn imports_local_file_and_defaults_name_from_the_path() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let src = dir.path().join("photo.jpg");
    let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xE0];
    jpeg.extend_from_slice(&[7u8; 64]);
    std::fs::write(&src, &jpeg).unwrap();
    let r = SendReference { path: Some(src.to_string_lossy().into_owned()), ..Default::default() };
    let (er, bytes) = assets.import_reference(SID, &r).await.unwrap();
    assert_eq!(bytes, jpeg);
    assert_eq!(er.mime, "image/jpeg");
    assert_eq!(er.name, "photo.jpg");
    assert_eq!(er.vault_path, None);
    assert!(assets.resolve_ref(SID, &er.r#ref).unwrap().0.to_string_lossy().ends_with(".jpg"));
}

#[tokio::test]
async fn sniffed_type_wins_over_the_declared_one() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let mut webp = b"RIFF\x10\x00\x00\x00WEBPVP8 ".to_vec();
    webp.extend_from_slice(&[1u8; 16]);
    let mut r = data_ref(&webp); // declared as png
    r.name = Some("../../evil/name.png".into());
    let (er, _) = assets.import_reference(SID, &r).await.unwrap();
    assert_eq!(er.mime, "image/webp");
    assert_eq!(er.name, "name.png", "directories are stripped from the display name");
    assert!(er.r#ref.starts_with("ref-"));
}

#[tokio::test]
async fn identical_references_are_deduplicated() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let bytes = png_bytes(500);
    let (a, _) = assets.import_reference(SID, &data_ref(&bytes)).await.unwrap();
    let (b, _) = assets.import_reference(SID, &data_ref(&bytes)).await.unwrap();
    assert_eq!(a.r#ref, b.r#ref);
    let files: Vec<_> = std::fs::read_dir(dir.path().join("assets").join(SID)).unwrap().collect();
    assert_eq!(files.len(), 1);

    // Different content -> another file; same content in another session -> its own copy.
    let (c, _) = assets.import_reference(SID, &data_ref(&png_bytes(501))).await.unwrap();
    assert_ne!(a.r#ref, c.r#ref);
    let other = "chs_01J11111111111111111111111";
    let (d, _) = assets.import_reference(other, &data_ref(&bytes)).await.unwrap();
    assert_eq!(a.r#ref, d.r#ref);
    assert!(assets.resolve_ref(other, &d.r#ref).is_some());
    assert_eq!(std::fs::read_dir(dir.path().join("assets").join(SID)).unwrap().count(), 2);
}

#[tokio::test]
async fn rejects_invalid_references() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let code = |r: Result<_, argolink::error::ApiError>| match r {
        Ok(_) => panic!("expected an error"),
        Err(e) => e.code,
    };

    // Not an image.
    let r = data_ref(b"GIF89a........");
    assert_eq!(code(assets.import_reference(SID, &r).await), ErrorCode::UnsupportedMediaType);
    // Broken base64.
    let r = SendReference { data: Some("@@@@".into()), mime: Some("image/png".into()), ..Default::default() };
    assert_eq!(code(assets.import_reference(SID, &r).await), ErrorCode::ReferenceInvalid);
    // Neither path nor data.
    assert_eq!(code(assets.import_reference(SID, &SendReference::default()).await), ErrorCode::ReferenceInvalid);
    // Missing file and directory.
    let r = SendReference { path: Some(dir.path().join("nope.png").to_string_lossy().into_owned()), ..Default::default() };
    assert_eq!(code(assets.import_reference(SID, &r).await), ErrorCode::ReferenceInvalid);
    let r = SendReference { path: Some(dir.path().to_string_lossy().into_owned()), ..Default::default() };
    assert_eq!(code(assets.import_reference(SID, &r).await), ErrorCode::ReferenceInvalid);
    // Too large (file, checked from metadata and from the decoded base64).
    let big = dir.path().join("big.png");
    let mut v = png_bytes(0);
    v.resize(MAX_REFERENCE_BYTES + 1, 0);
    std::fs::write(&big, &v).unwrap();
    let r = SendReference { path: Some(big.to_string_lossy().into_owned()), ..Default::default() };
    assert_eq!(code(assets.import_reference(SID, &r).await), ErrorCode::PayloadTooLarge);
    assert_eq!(code(assets.import_reference(SID, &data_ref(&v)).await), ErrorCode::PayloadTooLarge);
    // A bad session id never touches the disk.
    assert_eq!(code(assets.import_reference("../escape", &data_ref(&png_bytes(8))).await), ErrorCode::BadRequest);
    assert!(!dir.path().join("escape").exists());
    // Exactly at the limit is fine.
    v.truncate(MAX_REFERENCE_BYTES);
    assets.import_reference(SID, &data_ref(&v)).await.unwrap();
}

#[tokio::test]
async fn finalize_download_moves_verified_file_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let body = png_bytes(2048);
    let dest = assets.result_path(SID, "job_01J", 0, "image/png");
    assert!(dest.to_string_lossy().ends_with("job_01J-0.png"));
    std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
    let part = AssetStore::part_path(&dest);
    assert!(part.to_string_lossy().ends_with("job_01J-0.png.part"));
    std::fs::write(&part, &body).unwrap();

    // Uppercase hex is accepted.
    assets.finalize_download(&part, &dest, &sha(&body).to_uppercase()).await.unwrap();
    assert!(!part.exists(), "the .part file is consumed");
    assert_eq!(std::fs::read(&dest).unwrap(), body);
    assert_eq!(assets.resolve_ref(SID, "job_01J-0").unwrap().1, "image/png");
}

#[tokio::test]
async fn finalize_download_rejects_a_checksum_mismatch_and_keeps_the_old_file() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let dest = assets.result_path(SID, "job_X", 1, "video/mp4");
    std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
    std::fs::write(&dest, b"previous good content").unwrap();
    let part = AssetStore::part_path(&dest);
    std::fs::write(&part, b"corrupted in transit").unwrap();

    let err = assets.finalize_download(&part, &dest, &sha(b"what the server promised")).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::DownloadFailed);
    assert_eq!(std::fs::read(&dest).unwrap(), b"previous good content", "dest is never touched on failure");
    assert!(!part.exists(), "a corrupt part is removed so the next attempt starts clean");

    // A fresh good download replaces the old file atomically.
    std::fs::write(&part, b"new content").unwrap();
    assets.finalize_download(&part, &dest, &sha(b"new content")).await.unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), b"new content");
    assert!(assets.resolve_ref(SID, "job_X-1").unwrap().1 == "video/mp4");
}

#[tokio::test]
async fn finalize_download_errors_on_a_missing_part_and_foreign_destinations() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let dest = assets.result_path(SID, "job_Y", 0, "image/png");
    let missing = AssetStore::part_path(&dest);
    assert!(assets.finalize_download(&missing, &dest, &sha(b"x")).await.is_err());
    assert!(!dest.exists());

    // A destination outside the assets root (or with ..) is refused before anything is moved.
    let outside = dir.path().join("elsewhere.png");
    let part = dir.path().join("x.part");
    std::fs::write(&part, b"x").unwrap();
    let e = assets.finalize_download(&part, &outside, &sha(b"x")).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::BadRequest);
    let sneaky = dir.path().join("assets").join("..").join("elsewhere.png");
    assert_eq!(assets.finalize_download(&part, &sneaky, &sha(b"x")).await.unwrap_err().code, ErrorCode::BadRequest);
    assert!(part.exists() && !outside.exists());
}

#[tokio::test]
async fn resolve_ref_rejects_traversal_and_unknown_refs() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let (er, _) = assets.import_reference(SID, &data_ref(&png_bytes(32))).await.unwrap();
    assert!(assets.resolve_ref(SID, &er.r#ref).is_some());

    // A file outside the session folder that traversal would reach.
    std::fs::write(dir.path().join("assets").join("secret.png"), b"secret").unwrap();
    std::fs::write(dir.path().join("secret.png"), b"secret").unwrap();
    let long = "a".repeat(129);
    for bad in [
        "../secret",
        "..\\secret",
        "../../secret",
        "..",
        ".",
        "",
        "a/b",
        "a\\b",
        "C:\\Windows\\win",
        "/etc/passwd",
        "ref-abc.png", // dots are not part of a ref: the extension is the store's business
        "ref-x\0y",
        long.as_str(),
    ] {
        assert!(assets.resolve_ref(SID, bad).is_none(), "ref {bad:?} must be rejected");
    }
    // Same for the session id.
    for bad in ["..", "../assets", "a/b", "", "."] {
        assert!(assets.resolve_ref(bad, &er.r#ref).is_none(), "session {bad:?} must be rejected");
    }
    // Unknown but well-formed refs and sessions.
    assert!(assets.resolve_ref(SID, "ref-0000000000000000").is_none());
    assert!(assets.resolve_ref("chs_UNKNOWN", &er.r#ref).is_none());
}

#[test]
fn resolve_ref_ignores_part_files_and_directories() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let session_dir = dir.path().join("assets").join(SID);
    std::fs::create_dir_all(&session_dir).unwrap();
    std::fs::write(session_dir.join("job_P-0.png.part"), b"partial").unwrap();
    std::fs::create_dir(session_dir.join("job_D-0.png")).unwrap();
    assert!(assets.resolve_ref(SID, "job_P-0").is_none());
    assert!(assets.resolve_ref(SID, "job_D-0").is_none());
}

#[test]
fn mime_and_extension_mapping() {
    assert_eq!(ext_for_mime("image/jpeg"), "jpg");
    assert_eq!(ext_for_mime("video/webm"), "webm");
    assert_eq!(ext_for_mime("application/zip"), "bin");
}

#[tokio::test]
async fn delete_session_removes_only_that_folder() {
    let dir = tempfile::tempdir().unwrap();
    let assets = store(&dir);
    let other = "chs_01J22222222222222222222222";
    let (a, _) = assets.import_reference(SID, &data_ref(&png_bytes(16))).await.unwrap();
    let (b, _) = assets.import_reference(other, &data_ref(&png_bytes(16))).await.unwrap();
    let nested = dir.path().join("assets").join(SID).join("sub");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::write(nested.join("x.bin"), b"x").unwrap();

    assets.delete_session(SID).unwrap();
    assert!(!dir.path().join("assets").join(SID).exists());
    assert!(assets.resolve_ref(SID, &a.r#ref).is_none());
    assert!(assets.resolve_ref(other, &b.r#ref).is_some());

    // Deleting again, or a session that never had files, is fine; a traversal id is refused.
    assets.delete_session(SID).unwrap();
    assets.delete_session("chs_NEVER").unwrap();
    assert!(assets.delete_session("..").is_err());
    assert!(assets.delete_session("").is_err());
    assert!(dir.path().join("assets").exists());
}
