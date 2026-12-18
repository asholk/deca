use super::{Credentials, Daemon, Failure, Method, Request, Value, body, json};
use serde::Deserialize;
use std::{
    io::ErrorKind,
    num::{NonZeroI64, NonZeroU32},
    path::{Component, Path, PathBuf},
};
use tokio::fs;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Destination {
    chat: String,
    thread: NonZeroU32,
}

pub(super) async fn prepare(daemon: &Daemon, request: Request) -> Result<Value, Failure> {
    let dest: Destination = body(request).await?;
    // Both personal chats and groups have stable numeric IDs. Never use titles as paths.
    let chat = dest
        .chat
        .parse::<NonZeroI64>()
        .ok()
        .filter(|id| id.to_string() == dest.chat)
        .ok_or_else(|| Failure::bad("Invalid Telegram chat ID."))?;
    let settings = daemon
        .call(Method::GET, "/v1/settings", &[], None, Credentials::Owner)
        .await?;
    let base = default_folder(
        settings["default_folder"].as_str().unwrap_or_default(),
        std::env::home_dir(),
    )?;
    check_directory(&base).await?;
    let root = base.join("Telegram");
    let group = root.join(chat.to_string());
    let folder = group.join(dest.thread.to_string());
    // Check each parent before descending. create_dir_all would follow a pre-existing link.
    for path in [&root, &group, &folder] {
        if let Err(err) = fs::create_dir(path).await
            && err.kind() != ErrorKind::AlreadyExists
        {
            return Err(Failure::bad(format!(
                "Cannot create the Telegram folder. {err}"
            )));
        }
        check_directory(path).await?;
    }
    Ok(json!({ "root": root, "folder": folder }))
}

fn default_folder(setting: &str, home: Option<PathBuf>) -> Result<PathBuf, Failure> {
    let invalid = || Failure::bad("Choose an existing default working folder in Settings.");
    let path = match setting.trim() {
        "" | "~" => home.ok_or_else(invalid)?,
        s if s.starts_with("~/") || s.starts_with("~\\") => {
            let relative = s[2..].replace('\\', "/");
            if Path::new(&relative)
                .components()
                .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
            {
                return Err(invalid());
            }
            home.ok_or_else(invalid)?.join(relative)
        }
        s => PathBuf::from(s),
    };
    if !path.is_absolute()
        || path.components().any(|c| c == Component::ParentDir)
        || path
            .to_str()
            .is_none_or(|s| s.chars().any(char::is_control))
    {
        return Err(invalid());
    }
    Ok(path)
}

async fn check_directory(path: &Path) -> Result<(), Failure> {
    let invalid = || {
        Failure::bad(format!(
            "An existing directory without links is required at {}.",
            path.display()
        ))
    };
    let meta = fs::symlink_metadata(path).await.map_err(|_| invalid())?;
    if !meta.is_dir() {
        return Err(invalid());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(invalid());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::{Access, App, Body, Json, Router, State, StatusCode, get, local};

    #[test]
    fn resolves_default_like_the_launch_dialog() {
        let home = std::env::temp_dir();
        let resolve = |s| default_folder(s, Some(home.clone()));
        for s in ["", "~"] {
            assert_eq!(resolve(s).unwrap(), home);
        }
        for s in ["~/work", r"~\work"] {
            assert_eq!(resolve(s).unwrap(), home.join("work"));
        }
        for s in ["work", "~other", "~/../outside", "~//outside"] {
            assert!(resolve(s).is_err());
        }
    }

    async fn post(app: &App, payload: Value) -> Result<Value, StatusCode> {
        let request = Request::post("/api/telegram-folder")
            .header("content-type", "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();
        local(
            State(app.clone()),
            crate::server::Path("telegram-folder".into()),
            request,
        )
        .await
        .map(|v| v.0)
        .map_err(|e| e.0)
    }

    #[tokio::test]
    async fn owner_creates_stable_topic_directories_and_rejects_redirects() {
        let base = std::env::temp_dir().join(format!("deca-telegram-test-{}", std::process::id()));
        fs::create_dir(&base).await.unwrap();
        let settings = json!({"default_folder":base});
        let routes = Router::new().route("/v1/settings", get(|| async move { Json(settings) }));
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut app = App {
            daemon: Daemon::fixture(socket.local_addr().unwrap()),
            access: Access::phone("https://phone.example").unwrap(),
            lifecycle: Default::default(),
        };
        tokio::spawn(async move { axum::serve(socket, routes).await.unwrap() });
        let group = json!({"chat":"-100123", "thread":7});
        assert_eq!(post(&app, group.clone()).await, Err(StatusCode::NOT_FOUND));
        app.access = Access::owner(1234);
        for invalid in [
            json!({"chat":"../outside", "thread":1}),
            json!({"chat":"0", "thread":1}),
            json!({"chat":"123", "thread":0}),
            json!({"chat":"123", "thread":1, "root":"elsewhere"}),
        ] {
            assert_eq!(post(&app, invalid).await, Err(StatusCode::BAD_REQUEST));
        }
        let root = base.join("Telegram");
        assert!(!root.exists());
        let folder = root.join("-100123").join("7");
        let result = post(&app, group.clone()).await.unwrap();
        assert_eq!(result, json!({"root":root, "folder":folder}));
        assert!(folder.is_dir());
        assert_eq!(post(&app, group).await.unwrap(), result);
        post(&app, json!({"chat":"123", "thread":1})).await.unwrap();
        assert!(root.join("123").join("1").is_dir());
        fs::write(root.join("456"), "occupied").await.unwrap();
        assert_eq!(
            post(&app, json!({"chat":"456","thread":1})).await,
            Err(StatusCode::BAD_REQUEST)
        );
        let outside = base.join("outside");
        fs::create_dir(&outside).await.unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("789")).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            assert!(
                std::process::Command::new("cmd.exe")
                    .args(["/d", "/c", "mklink", "/J", "789", r"..\outside"])
                    .current_dir(&root)
                    .creation_flags(0x08000000)
                    .output()
                    .unwrap()
                    .status
                    .success()
            );
        }
        assert_eq!(
            post(&app, json!({"chat":"789","thread":1})).await,
            Err(StatusCode::BAD_REQUEST)
        );
        assert!(!outside.join("1").exists());
        fs::remove_dir_all(&base).await.unwrap();
    }
}
