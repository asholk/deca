//! Codex reports per-turn permissions in local rollouts. Only the two
//! allowlisted policy fields leave this module, never transcript content.
use serde_json::{Value, json};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

fn day_folders(path: &Path, digits: usize) -> Vec<PathBuf> {
    let mut dirs: Vec<_> = std::fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            let name = entry.file_name();
            let text = name.to_string_lossy();
            text.len() == digits
                && text.bytes().all(|c| c.is_ascii_digit())
                && entry.file_type().is_ok_and(|t| t.is_dir())
        })
        .map(|entry| entry.path())
        .collect();
    dirs.sort_unstable_by(|a, b| b.cmp(a));
    dirs
}

fn find_rollout(root: &Path, id: &str) -> Option<PathBuf> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
    {
        return None;
    }
    let suffix = format!("-{id}.jsonl");
    for day in day_folders(root, 4)
        .into_iter()
        .flat_map(|year| day_folders(&year, 2))
        .flat_map(|month| day_folders(&month, 2))
    {
        for entry in std::fs::read_dir(day).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let text = name.to_string_lossy();
            if text.starts_with("rollout-")
                && text.ends_with(&suffix)
                && entry.file_type().is_ok_and(|t| t.is_file())
            {
                return Some(entry.path());
            }
        }
    }
    None
}

fn policy(bytes: &[u8]) -> Option<Value> {
    for line in bytes.rsplit(|c| *c == b'\n') {
        if !line[..line.len().min(160)]
            .windows(14)
            .any(|s| s == br#""turn_context""#)
        {
            continue;
        }
        let Ok(value) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        if value["type"] != "turn_context" {
            continue;
        }
        let payload = &value["payload"];
        let sandbox = payload["sandbox_policy"]["type"].as_str()?;
        if !matches!(
            sandbox,
            "read-only" | "workspace-write" | "danger-full-access" | "external-sandbox"
        ) {
            return None;
        }
        let approval = payload["approval_policy"]
            .as_str()
            .filter(|v| matches!(*v, "untrusted" | "on-failure" | "on-request" | "never"));
        return Some(json!({"mode": sandbox, "approval": approval, "source":"last-turn"}));
    }
    None
}

pub fn for_session(session: &Value) -> Option<Value> {
    if session["owned"] != true || session["agent"] != "codex" {
        return None;
    }
    let home = std::env::var_os("CODEX_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|dir| dir.join(".codex")))?;
    let path = find_rollout(&home.join("sessions"), session["native_id"].as_str()?)?;
    let mut file = std::fs::File::open(path).ok()?;
    const LIMIT: u64 = 4 * 1024 * 1024;
    let size = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(size.saturating_sub(LIMIT)))
        .ok()?;
    let mut bytes = Vec::new();
    file.take(LIMIT).read_to_end(&mut bytes).ok()?;
    policy(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_last_recorded_policy_is_returned() {
        let input = br#"{"type":"turn_context","payload":{"sandbox_policy":{"type":"read-only"}}}
{"type":"turn_context","payload":{"sandbox_policy":{"type":"workspace-write"},"approval_policy":"on-request","cwd":"private"}}
{"type":"message","payload":{"text":"turn_context"}}"#;
        assert_eq!(
            policy(input),
            Some(json!({"mode":"workspace-write", "approval":"on-request","source":"last-turn"}))
        );
        assert!(
            policy(br#"{"type":"turn_context","payload":{"sandbox_policy":{"type":"unknown"}}}"#)
                .is_none()
        );
        assert!(find_rollout(Path::new("."), "../outside").is_none());
    }
}
