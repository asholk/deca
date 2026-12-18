use anyhow::{Context, Result, bail, ensure};
use clap::{Parser, Subcommand};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    process::{ExitCode, Stdio},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStdin, ChildStdout, Command},
};

const SERVER: &str = "tripo-studio";
#[derive(Parser)]
#[command(
    name = "orbit tripo studio",
    about = "Personal Tripo Studio via Codex OAuth. Never uses fal.ai."
)]
struct Args {
    #[command(subcommand)]
    action: Action,
}
#[derive(Subcommand)]
enum Action {
    /// Verify OAuth and discovery without creating a task.
    Status,
    /// List tools or print the live schema of one tool.
    Tools { name: Option<String> },
    /// List active model tasks.
    Active,
    /// Read a Studio model task by UUID.
    Task { id: String },
    /// Read a tool's JSON arguments from stdin. Preview unless --submit is supplied.
    Call {
        name: String,
        #[arg(long)]
        submit: bool,
        #[arg(long, conflicts_with = "submit")]
        dry_run: bool,
    },
}
struct Client {
    out: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
}
impl Client {
    async fn send(&mut self, data: Value) -> Result<()> {
        self.out.write_all(format!("{data}\n").as_bytes()).await?;
        self.out.flush().await?;
        Ok(())
    }
    async fn request(&mut self, id: u64, method: &str, params: Value) -> Result<Value> {
        self.send(json!({"method":method,"id":id,"params":params}))
            .await?;
        while let Some(line) = self.lines.next_line().await? {
            let msg: Value = serde_json::from_str(&line)?;
            if msg["id"] == id && msg.get("method").is_none() {
                ensure!(msg.get("error").is_none(), "Codex request failed: {method}");
                return msg.get("result").cloned().context("Missing response");
            }
            if msg.get("id").is_some() && msg.get("method").is_some() {
                bail!("Interactive approval needed in Codex")
            }
        }
        bail!("Codex disconnected")
    }
}
fn validate(tools: &Value, name: &str, args: &Value) -> Result<()> {
    ensure!(
        name.starts_with("tripo_") && tools.get(name).is_some(),
        "Unknown Studio tool"
    );
    ensure!(args.is_object(), "Provide a JSON object");
    let schema = &tools[name]["inputSchema"];
    if let Some(keys) = schema["required"].as_array() {
        for key in keys.iter().filter_map(Value::as_str) {
            ensure!(
                !args[key].is_null() && args[key].as_str().is_none_or(|s| !s.trim().is_empty()),
                "Missing field: {key}"
            );
        }
    }
    Ok(())
}
async fn run(action: Action, input: Value) -> Result<Value> {
    let home = dirs::home_dir().context("No home directory")?;
    let mut cmd = Command::new("codex");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .arg("app-server")
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .context("Cannot start Codex")?;
    let mut client = Client {
        out: child.stdin.take().unwrap(),
        lines: BufReader::new(child.stdout.take().unwrap()).lines(),
    };
    client.request(1,"initialize",json!({"clientInfo":{"name":"orbit","title":"Orbit","version":"1.0"},"capabilities":{"experimentalApi":true}})).await?;
    client
        .send(json!({"method":"initialized","params":{}}))
        .await?;
    let thread = client
        .request(2, "thread/start", json!({"ephemeral":true}))
        .await?;
    let tid = thread["thread"]["id"].as_str().context("No Codex thread")?;
    let servers = client
        .request(3, "mcpServerStatus/list", json!({"limit":100}))
        .await?;
    let server = servers["data"]
        .as_array()
        .and_then(|list| list.iter().find(|s| s["name"] == SERVER))
        .context("Tripo Studio MCP not configured in Codex")?;
    let tools = &server["tools"];
    let count = tools.as_object().map_or(0, |t| t.len());
    let ready = server["authStatus"] == "oAuth" && tools.get("tripo_text_to_model").is_some();
    if matches!(action, Action::Status) {
        return Ok(
            json!({"provider":SERVER,"connected":ready,"auth":server["authStatus"],"tools":count}),
        );
    }
    ensure!(
        ready,
        "Studio unavailable. Check codex mcp login tripo-studio"
    );
    let (name, args, submit) = match action {
        Action::Tools { name: Some(name) } => {
            return tools.get(&name).cloned().context("Unknown Studio tool");
        }
        Action::Tools { name: None } => {
            return Ok(json!(tools.as_object().unwrap().keys().collect::<Vec<_>>()));
        }
        Action::Active => ("tripo_list_active_model_tasks".to_string(), json!({}), true),
        Action::Task { id } => (
            "tripo_get_model_task".to_string(),
            json!({"task_id":id}),
            true,
        ),
        Action::Call { name, submit, .. } => (name, input, submit),
        Action::Status => unreachable!(),
    };
    validate(tools, &name, &args)?;
    if !submit {
        return Ok(
            json!({"provider":SERVER,"dry_run":true,"tool":name,"fields":args.as_object().unwrap().keys().collect::<Vec<_>>()}),
        );
    }
    let res = client
        .request(
            4,
            "mcpServer/tool/call",
            json!({"threadId":tid,"server":SERVER,"tool":name,"arguments":args}),
        )
        .await?;
    ensure!(
        res["isError"] != true,
        "Studio rejected the request. Check the task before retrying."
    );
    Ok(if res["structuredContent"].is_null() {
        res["content"].clone()
    } else {
        res["structuredContent"].clone()
    })
}
fn execute(action: Action) -> Result<Value> {
    let input = if matches!(action, Action::Call { .. }) {
        serde_json::from_reader(std::io::stdin().lock()).context("Expected JSON on stdin")?
    } else {
        Value::Null
    };
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            tokio::time::timeout(Duration::from_secs(55), run(action, input))
                .await
                .context("Timed out. Check task status before retrying.")?
        })
}
pub fn main(args: Vec<OsString>) -> ExitCode {
    match execute(Args::parse_from(args).action) {
        Ok(v) => {
            println!("{v}");
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("Orbit Studio: {err:#}");
            ExitCode::FAILURE
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_preview() {
        assert!(matches!(
            Args::try_parse_from(["studio", "call", "tripo_text_to_model"])
                .unwrap()
                .action,
            Action::Call { submit: false, .. }
        ));
        assert!(Args::try_parse_from(["studio", "call", "x", "--submit", "--dry-run"]).is_err());
        let tools = json!({"tripo_test":{"inputSchema":{"required":["idempotency_key"]}}});
        assert!(validate(&tools, "tripo_test", &json!({})).is_err());
        assert!(validate(&tools, "tripo_test", &json!({"idempotency_key":"abc"})).is_ok());
        assert!(validate(&tools, "other", &json!({})).is_err());
    }
}
