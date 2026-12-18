// Browser sign-in for `argolink login`: PKCE (S256) + state over a temporary loopback listener.
//
//   start()  -> bind 127.0.0.1:0, generate verifier/challenge/state, build {server}/auth/start?...
//   wait()   -> accept `GET /callback?code&state`, verify state, POST /auth/token, answer with a page
//
// The listener speaks just enough HTTP/1.1 for a browser redirect; no router is needed.
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::RngCore;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::Instant;
use url::Url;

use crate::client::ServerApi;
use crate::error::{ApiError, CliError};
use crate::wire::TokenResponse;

/// How long `argolink login` waits for the browser.
pub const LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// A browser that connects but never sends a request must not stall the flow.
const CONNECTION_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REQUEST_BYTES: usize = 16 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum LoginError {
    #[error("Время ожидания входа истекло. Повторите argolink login")]
    Timeout,
    #[error("Вход отменён: {0}")]
    Denied(String),
    #[error("Не удалось принять ответ браузера: {0}")]
    Io(String),
    #[error(transparent)]
    Api(#[from] ApiError),
}

impl From<LoginError> for CliError {
    fn from(e: LoginError) -> CliError {
        match e {
            LoginError::Api(a) => CliError::Api(a),
            other => CliError::Other(anyhow::Error::new(other)),
        }
    }
}

/// One in-flight browser sign-in. Dropping it closes the listener.
pub struct LoginFlow {
    listener: TcpListener,
    port: u16,
    state: String,
    verifier: String,
    auth_url: Url,
}

fn random_b64(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::rng().fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

/// BASE64URL(SHA256(verifier)) without padding (RFC 7636, S256).
pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

impl LoginFlow {
    /// Binds a random loopback port and builds the URL to open in the browser.
    pub async fn start(server_url: &str) -> Result<LoginFlow, LoginError> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| LoginError::Io(e.to_string()))?;
        let port = listener.local_addr().map_err(|e| LoginError::Io(e.to_string()))?.port();
        // 43 chars verifier, 32 chars state: both inside the contract patterns.
        let verifier = random_b64(32);
        let state = random_b64(24);
        let challenge = pkce_challenge(&verifier);

        let base = format!("{}/auth/start", server_url.trim().trim_end_matches('/'));
        let mut auth_url = Url::parse(&base)
            .ok()
            .filter(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
            .ok_or_else(|| LoginError::Io(format!("некорректный адрес сервера: {server_url}")))?;
        auth_url
            .query_pairs_mut()
            .append_pair("state", &state)
            .append_pair("challenge", &challenge)
            .append_pair("client", "cli")
            .append_pair("port", &port.to_string());
        Ok(LoginFlow { listener, port, state, verifier, auth_url })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// `{serverUrl}/auth/start?state&challenge&client=cli&port=N`
    pub fn auth_url(&self) -> &Url {
        &self.auth_url
    }

    /// Opens the system browser. Returns false when it could not be launched (the caller shows
    /// the URL so the user can open it by hand).
    pub async fn open_browser(&self) -> bool {
        let url = self.auth_url.to_string();
        matches!(tokio::task::spawn_blocking(move || open::that(url)).await, Ok(Ok(())))
    }

    /// Waits up to `timeout` for the redirect, verifies `state` and exchanges the code.
    /// A request with a wrong or missing state is answered with 400 and ignored (the flow keeps
    /// waiting for the real callback until the deadline).
    pub async fn wait(self, api: &dyn ServerApi, timeout: Duration) -> Result<TokenResponse, LoginError> {
        let deadline = Instant::now() + timeout;
        loop {
            let (mut sock, _) = match tokio::time::timeout_at(deadline, self.listener.accept()).await {
                Err(_) => return Err(LoginError::Timeout),
                Ok(Err(e)) => return Err(LoginError::Io(e.to_string())),
                Ok(Ok(c)) => c,
            };
            let conn_deadline = (Instant::now() + CONNECTION_TIMEOUT).min(deadline);
            let target = match tokio::time::timeout_at(conn_deadline, read_request_target(&mut sock)).await {
                Ok(Some(t)) => t,
                // Garbage, closed or slow connection: drop it and keep waiting.
                _ => continue,
            };
            match self.handle(&target, api).await {
                Handled::Ignore { status, html } => respond(&mut sock, status, &html).await,
                Handled::Finished(result, status, html) => {
                    respond(&mut sock, status, &html).await;
                    return result;
                }
            }
        }
    }

    async fn handle(&self, target: &RequestTarget, api: &dyn ServerApi) -> Handled {
        if target.method != "GET" || target.path != "/callback" {
            return Handled::Ignore { status: 404, html: page("Не найдено", "Эта страница не существует.") };
        }
        let mut code = None;
        let mut state = None;
        let mut error = None;
        for (k, v) in &target.query {
            match k.as_str() {
                "code" => code = Some(v.as_str()),
                "state" => state = Some(v.as_str()),
                "error" => error = Some(v.as_str()),
                _ => {}
            }
        }
        let state_ok = state.is_some_and(|s| bool::from(s.as_bytes().ct_eq(self.state.as_bytes())));
        if !state_ok {
            return Handled::Ignore {
                status: 400,
                html: page("Вход не выполнен", "Недействительный запрос входа. Начните заново: argolink login."),
            };
        }
        if let Some(err) = error {
            return Handled::Finished(
                Err(LoginError::Denied(err.to_string())),
                400,
                page("Вход отменён", "Вход не был выполнен. Можно закрыть вкладку и повторить argolink login."),
            );
        }
        let Some(code) = code.filter(|c| !c.is_empty()) else {
            return Handled::Ignore { status: 400, html: page("Вход не выполнен", "В ответе нет кода входа.") };
        };
        match api.token_exchange(code, &self.verifier).await {
            Ok(tokens) => Handled::Finished(Ok(tokens), 200, page("ArgoLink", "Вход выполнен, можно закрыть вкладку.")),
            Err(e) => {
                let html = page("Вход не выполнен", &format!("Сервер отклонил вход: {}", e.message));
                Handled::Finished(Err(LoginError::Api(e)), 502, html)
            }
        }
    }
}

// A short-lived per-request value: boxing the token response would only add noise.
#[allow(clippy::large_enum_variant)]
enum Handled {
    /// Answer and keep waiting.
    Ignore { status: u16, html: String },
    /// Answer and end the flow.
    Finished(Result<TokenResponse, LoginError>, u16, String),
}

/// Runs the whole browser flow: start, open the browser (or print the URL to stderr), wait.
pub async fn login_via_browser(api: &dyn ServerApi, server_url: &str, timeout: Duration) -> Result<TokenResponse, LoginError> {
    let flow = LoginFlow::start(server_url).await?;
    eprintln!("Открываю браузер для входа. Если он не открылся, перейдите по адресу:\n{}", flow.auth_url());
    flow.open_browser().await;
    flow.wait(api, timeout).await
}

struct RequestTarget {
    method: String,
    path: String,
    query: Vec<(String, String)>,
}

/// Reads the request head and returns method + path + decoded query of the request line.
async fn read_request_target(sock: &mut TcpStream) -> Option<RequestTarget> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        if buf.len() > MAX_REQUEST_BYTES {
            return None;
        }
        let n = sock.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let head = std::str::from_utf8(&buf).ok()?;
    let line = head.lines().next()?;
    let mut parts = line.split_ascii_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?;
    if !target.starts_with('/') {
        return None;
    }
    let url = Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
    Some(RequestTarget {
        method,
        path: url.path().to_string(),
        query: url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect(),
    })
}

async fn respond(sock: &mut TcpStream, status: u16, html: &str) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "Bad Gateway",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n",
        html.len()
    );
    let _ = sock.write_all(head.as_bytes()).await;
    let _ = sock.write_all(html.as_bytes()).await;
    let _ = sock.shutdown().await;
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn page(title: &str, message: &str) -> String {
    format!(
        "<!doctype html>\n<html lang=\"ru\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{t}</title>\
         <style>body{{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;background:#f6f6f6;color:#222}}\
         main{{text-align:center;padding:2rem}}h1{{font-size:1.4rem}}</style></head>\
         <body><main><h1>{t}</h1><p>{m}</p></main></body></html>",
        t = escape_html(title),
        m = escape_html(message)
    )
}
