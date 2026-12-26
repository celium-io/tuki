//! WebSockets for browser viewers and for the desktop app's tab relay.

use axum::extract::ws::{Message, WebSocket};
use tokio::sync::{broadcast, mpsc};
use tuki_protocol::{BrowserCommand, BrowserEvent, BrowserRequest};

use super::{Browser, KeyInput, MouseInput};

/// Serves one viewer: shared tab state, commands, and frames of the tab it watches.
pub async fn serve_viewer(mut socket: WebSocket, browser: Browser) {
    let mut changes = browser.changes();
    let mut frames = browser.frames();
    let (replies, mut finished) = mpsc::unbounded_channel::<BrowserEvent>();
    let mut watching: Option<String> = None;
    let state = BrowserEvent::State {
        state: changes.borrow_and_update().clone(),
    };
    if send(&mut socket, &state).await.is_err() {
        return;
    }
    loop {
        let outgoing = tokio::select! {
            changed = changes.changed() => match changed {
                Ok(()) => Some(Message::Text(event_text(&BrowserEvent::State {
                    state: changes.borrow_and_update().clone(),
                }).into())),
                Err(_) => break,
            },
            frame = frames.recv() => match frame {
                Ok(frame) if watching.as_deref() == Some(&*frame.id) => {
                    Some(Message::Binary(frame.message.to_vec().into()))
                }
                Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => None,
                Err(broadcast::error::RecvError::Closed) => break,
            },
            Some(reply) = finished.recv() => Some(Message::Text(event_text(&reply).into())),
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    match serde_json::from_str::<BrowserRequest>(&text) {
                        Ok(request) => {
                            handle(&browser, request, &mut watching, &replies).await;
                        }
                        Err(error) => tracing::debug!(%error, "invalid browser request"),
                    }
                    None
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => None,
            },
        };
        if let Some(message) = outgoing
            && socket.send(message).await.is_err()
        {
            break;
        }
    }
    if let Some(id) = watching {
        browser.watch(&id, -1);
    }
}

async fn handle(
    browser: &Browser,
    BrowserRequest { id, command }: BrowserRequest,
    watching: &mut Option<String>,
    replies: &mpsc::UnboundedSender<BrowserEvent>,
) {
    use BrowserCommand::*;
    // Input and streaming changes run in order on this task. Anything that waits
    // for the page runs on its own task so frames keep flowing.
    let done = |result: Result<Option<String>, String>| {
        let (value, error) = match result {
            Ok(value) => (value, None),
            Err(error) => (None, Some(error)),
        };
        let _ = replies.send(BrowserEvent::Reply { id, value, error });
    };
    match command {
        // A following Watch must take its first frame at the requested size.
        viewport @ Viewport { .. } => done(run(browser, viewport).await),
        Watch { id: tab } => {
            if *watching != tab {
                if let Some(old) = watching.take() {
                    browser.watch(&old, -1);
                }
                if let Some(tab) = &tab {
                    browser.watch(tab, 1);
                }
                *watching = tab;
            }
            done(Ok(None));
        }
        Mouse {
            id: tab,
            action,
            x,
            y,
            button,
            buttons,
            click_count,
            modifiers,
            delta_x,
            delta_y,
        } => browser.mouse(
            &tab,
            MouseInput {
                action,
                x,
                y,
                button,
                buttons,
                click_count,
                modifiers,
                delta_x,
                delta_y,
            },
        ),
        Key {
            id: tab,
            action,
            key,
            code,
            key_code,
            modifiers,
            text,
        } => browser.key(
            &tab,
            KeyInput {
                action,
                key,
                code,
                key_code,
                modifiers,
                text,
            },
        ),
        InsertText { id: tab, text } => browser.insert_text(&tab, &text),
        Activate { id: tab } => done(browser.activate(&tab).map(|()| None)),
        Source { id: tab } => done(browser.source(&tab).map(Some)),
        CaptureComparison { id: tab } => {
            let browser = browser.clone();
            let replies = replies.clone();
            tokio::spawn(async move {
                let event = match browser.comparison(&tab).await {
                    Ok(shot) => BrowserEvent::Comparison { id, shot },
                    Err(error) => BrowserEvent::Reply {
                        id,
                        value: None,
                        error: Some(error),
                    },
                };
                let _ = replies.send(event);
            });
        }
        command => {
            let browser = browser.clone();
            let replies = replies.clone();
            tokio::spawn(async move {
                let result = run(&browser, command).await;
                let (value, error) = match result {
                    Ok(value) => (value, None),
                    Err(error) => (None, Some(error)),
                };
                let _ = replies.send(BrowserEvent::Reply { id, value, error });
            });
        }
    }
}

async fn run(browser: &Browser, command: BrowserCommand) -> Result<Option<String>, String> {
    use BrowserCommand::*;
    let none = |result: Result<(), String>| result.map(|()| None);
    match command {
        Open { url } => browser.open(url.as_deref(), None).await.map(Some),
        Render { html, title } => browser.render(html, title.as_deref(), None).await.map(Some),
        Navigate { id, url } => none(browser.navigate(&id, &url).await),
        Back { id } => none(browser.back(&id).await),
        Forward { id } => none(browser.forward(&id).await),
        Reload { id } => none(browser.reload(&id).await),
        Stop { id } => none(browser.stop(&id).await),
        Close { id } => {
            browser.close(&id).await;
            Ok(None)
        }
        Find { id, text, forward } => none(browser.find(&id, &text, forward).await),
        Capture { id } => browser.screenshot(&id).await.map(Some),
        Viewport {
            id,
            width,
            height,
            scale,
            mobile,
        } => none(browser.viewport(&id, width, height, scale, mobile).await),
        Watch { .. }
        | CaptureComparison { .. }
        | Mouse { .. }
        | Key { .. }
        | InsertText { .. }
        | Activate { .. }
        | Source { .. } => Ok(None),
    }
}

/// Relays CDP between the server and the desktop app that hosts native tabs.
pub async fn serve_host(mut socket: WebSocket, browser: Browser) {
    let Some((cdp, generation, mut outgoing)) = browser.attach_desktop().await else {
        return;
    };
    tracing::info!("desktop browser connected");
    loop {
        tokio::select! {
            Some(text) = outgoing.recv() => {
                tracing::trace!(message = %text.chars().take(300).collect::<String>(), "to desktop");
                if socket.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    tracing::trace!(message = %text.chars().take(300).collect::<String>(), "from desktop");
                    cdp.receive(&text);
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
        }
    }
    cdp.close();
    browser.detach(generation).await;
    tracing::info!("desktop browser disconnected");
}

fn event_text(event: &BrowserEvent) -> String {
    serde_json::to_string(event).expect("browser events always serialize")
}

async fn send(socket: &mut WebSocket, event: &BrowserEvent) -> Result<(), axum::Error> {
    socket.send(Message::Text(event_text(event).into())).await
}
