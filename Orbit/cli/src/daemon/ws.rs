// Optional push channel /ws (WsMessage). Auth (Bearer or ?token=) and the Host/Origin check are done
// by `http::guard`. Messages are hints only: clients still read entries via /events.
use axum::Router;
use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::Response;
use axum::routing::get;
use tokio::sync::broadcast::error::RecvError;

use super::AppState;
use crate::wire::WsMessage;

pub fn routes() -> Router<AppState> {
    Router::new().route("/ws", get(upgrade))
}

async fn upgrade(State(st): State<AppState>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| run(socket, st))
}

fn frame(msg: &WsMessage) -> Option<Message> {
    serde_json::to_string(msg).ok().map(|s| Message::Text(s.into()))
}

/// Sends `hello`, then every broadcast message; client frames are ignored. Ends on close, error or
/// daemon shutdown (so graceful shutdown never waits for an idle socket).
async fn run(mut socket: WebSocket, st: AppState) {
    let mut rx = st.events.subscribe();
    let machine_id = st.cfg.read().await.machine_id.clone();
    let hello = WsMessage::Hello { version: crate::VERSION.to_string(), machine_id };
    if let Some(f) = frame(&hello) {
        if socket.send(f).await.is_err() {
            return;
        }
    }
    loop {
        tokio::select! {
            _ = st.shutdown.cancelled() => {
                let _ = socket.send(Message::Close(None)).await;
                break;
            }
            msg = rx.recv() => match msg {
                Ok(m) => {
                    let Some(f) = frame(&m) else { continue };
                    if socket.send(f).await.is_err() {
                        break;
                    }
                }
                // Missed hints are harmless: clients poll /events anyway.
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => break,
            },
            incoming = socket.recv() => match incoming {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                Some(Ok(_)) => {}
            },
        }
    }
}
