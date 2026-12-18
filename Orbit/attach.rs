use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn key(value: &str) -> String {
    let mut name = value.replace('\\', "/");
    if name.as_bytes().get(1) == Some(&b':') {
        name.make_ascii_lowercase()
    }
    hex::encode(Sha256::digest(name.as_bytes()))
}

pub fn publish(root: &Path, file: &Path) -> Result<PathBuf> {
    let source = if file.is_absolute() {
        file.to_owned()
    } else {
        root.join(file)
    };
    let name = source
        .file_name()
        .and_then(|v| v.to_str())
        .context("Missing filename")?;
    let ext = source
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    ensure!(
        !name.starts_with('.')
            && matches!(
                ext.as_str(),
                "png"
                    | "jpg"
                    | "jpeg"
                    | "gif"
                    | "webp"
                    | "avif"
                    | "bmp"
                    | "ico"
                    | "mp4"
                    | "mov"
                    | "m4v"
                    | "webm"
            ),
        "Choose an image or video"
    );
    let text = source.to_str().context("Expected Unicode path")?;
    ensure!(
        !text.starts_with(r"\\")
            && !text.starts_with("//")
            && !text.split(['/', '\\']).any(|s| s == ".."),
        "Use a local path without traversal"
    );
    let input = fs::File::open(&source)?;
    ensure!(input.metadata()?.is_file(), "Not a regular file");
    let base = root.canonicalize()?;
    let mut dir = base.clone();
    for component in ["DECA-previews", &key(text)] {
        dir.push(component);
        if !dir.exists() {
            fs::create_dir(&dir)?;
        }
        ensure!(
            dir.canonicalize()? == dir && !dir.symlink_metadata()?.is_symlink(),
            "Unsafe preview folder"
        );
    }
    let out = dir.join(name);
    let temp = dir.join(format!("{}.tmp", rand::random::<u128>()));
    let mut target = fs::File::create_new(&temp)?;
    let result = (|| -> Result<()> {
        std::io::copy(&mut std::io::BufReader::new(input), &mut target)?;
        target.sync_all()?;
        drop(target);
        fs::rename(&temp, &out)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result?;
    Ok(out.strip_prefix(base)?.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn captures_only_selected_media() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let path = other.path().join("example.png");
        fs::write(&path, "a").unwrap();
        let out = publish(dir.path(), &path).unwrap();
        assert_eq!(fs::read(dir.path().join(&out)).unwrap(), b"a");
        fs::write(&path, "b").unwrap();
        assert_eq!(publish(dir.path(), &path).unwrap(), out);
        assert_eq!(fs::read(dir.path().join(out)).unwrap(), b"b");
        assert!(publish(dir.path(), Path::new("secret.txt")).is_err());
        assert_eq!(key("C:/A/TEST.png"), key(r"c:\a\test.png"));
        assert_ne!(key("C:/A/test.png"), key("C:/B/test.png"));
    }
}
