//! WebSockets for browser viewers and for the desktop app's tab relay.

use axum::extract::ws::{Message, WebSocket};
use tokio::sync::{broadcast, mpsc};
use tuki_protocol::{BrowserCommand, BrowserEvent, BrowserRequest};

use super::Browser;

#[derive(Default)]
struct ViewerWatch {
    tab: Option<String>,
    snapshot: tokio::task::JoinSet<()>,
}

/// Serves one viewer: shared tab state, commands, and frames of the tab it watches.
pub async fn serve_viewer(mut socket: WebSocket, browser: Browser) {
    let mut changes = browser.changes();
    let mut frames = browser.frames();
    let viewer_id = browser.tabs().allocate_viewer();
    let (replies, mut finished) = mpsc::channel::<BrowserEvent>(32);
    let mut watching = ViewerWatch::default();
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
                Ok(frame) if watching.tab.as_deref() == Some(&*frame.id) => {
                    Some(frame.message)
                }
                Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => None,
                Err(broadcast::error::RecvError::Closed) => break,
            },
            Some(reply) = finished.recv() => Some(Message::Text(event_text(&reply).into())),
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    match serde_json::from_str::<BrowserRequest>(&text) {
                        Ok(request) => {
                            // Reserve before starting work. A stalled viewer cannot accumulate
                            // tasks or replies. Disconnect on overload so no reply is lost silently.
                            let Ok(slot) = replies.clone().try_reserve_owned() else { break };
                            handle(&browser, request, &mut watching, &replies, viewer_id, slot).await;
                        }
                        Err(_) => tracing::debug!("invalid browser request"),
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
    finished.close();
    browser.disconnect_viewer(&replies);
    if let Some(id) = watching.tab {
        browser.watch(&id, -1);
    }
}

async fn handle(
    browser: &Browser,
    BrowserRequest { id, command }: BrowserRequest,
    watching: &mut ViewerWatch,
    replies: &super::documents::Viewer,
    viewer_id: u64,
    slot: mpsc::OwnedPermit<BrowserEvent>,
) {
    use BrowserCommand::*;
    // Input and streaming changes run in order on this task. Anything that waits
    // for the page runs on its own task so frames keep flowing.
    let done = move |slot: mpsc::OwnedPermit<BrowserEvent>,
                     result: Result<Option<String>, String>| {
        let (value, error) = match result {
            Ok(value) => (value, None),
            Err(error) => (None, Some(error)),
        };
        slot.send(BrowserEvent::Reply { id, value, error });
    };
    match command {
        AnswerChallenge {
            id: tab,
            challenge,
            accept,
            username,
            password,
        } => done(
            slot,
            browser
                .answer_challenge(&tab, &challenge, replies, accept, username, password)
                .map(|_| None),
        ),
        // A following Watch must take its first frame at the requested size.
        Viewport {
            id: tab,
            width,
            height,
            scale,
            mobile,
        } => {
            // Chromium can hold a resize until a prompt is answered or a
            // popup or desktop navigation commits. Keep this socket free for
            // Stop, answers and tab switches. The stream measures again after loading.
            let mut changes = browser.changes();
            let interrupted = async {
                loop {
                    if browser.tabs().tabs.get(&tab).is_none_or(|item| {
                        item.pending_dialog.is_some()
                            || item.challenge.is_some()
                            || item.popup_loading
                            || (browser.kind() == super::BrowserHost::Desktop
                                && item.requested.is_some())
                    }) {
                        break;
                    }
                    if changes.changed().await.is_err() {
                        break;
                    }
                }
            };
            tokio::select! {
                biased;
                _ = interrupted => done(slot, Ok(None)),
                result = browser.viewport(&tab, width, height, scale, mobile) => done(slot, result.map(|()| None)),
            }
        }
        Watch { id: tab } => {
            // A watch acknowledges the subscription, not the first paint. Keep just
            // one capture per viewer, including when a still page needs a refresh.
            watching.snapshot.shutdown().await;
            if watching.tab != tab {
                if let Some(old) = watching.tab.take() {
                    browser.watch(&old, -1);
                }
                if let Some(tab) = &tab {
                    browser.watch(tab, 1);
                }
                watching.tab = tab;
            }
            if let Some(tab) = &watching.tab {
                watching
                    .snapshot
                    .spawn(browser.clone().first_frame(tab.clone()));
            }
            done(slot, Ok(None));
        }
        Mouse { id: ref tab, .. }
        | Key { id: ref tab, .. }
        | InsertText { id: ref tab, .. }
        | Selection { id: ref tab }
        | LinkAt { id: ref tab, .. }
        | Choose { id: ref tab, .. }
            if watching.tab.as_ref() != Some(tab) =>
        {
            done(slot, Err("The page is no longer visible.".into()))
        }
        Mouse { .. } | Key { .. } | InsertText { .. } => {
            if let Some(event) = browser.viewer_input(command, replies).await {
                slot.send(event);
            }
        }
        Source { id: tab } => done(slot, browser.source(&tab).map(Some)),
        LinkAt { id: tab, x, y } => {
            if !(0.0..3840.0).contains(&x)
                || !(0.0..2160.0).contains(&y)
                || !browser.tabs().tabs.get(&tab).is_some_and(|page| {
                    page.kind == super::TabKind::Web
                        && page.owner.is_none()
                        && !page.loading
                        && page.challenge.is_none()
                })
            {
                return done(slot, Err("Choose a point on a visible web page.".into()));
            }
            let browser = browser.clone();
            tokio::spawn(async move {
                let query = serde_json::json!({"type":"linkAt","x":x,"y":y});
                let target = browser.run_current(&tab, &query).await.unwrap_or_default();
                let address = |field: &str| target[field].as_str().and_then(super::web_url);
                slot.send(BrowserEvent::LinkTarget {
                    id,
                    link: address("link"),
                    image: address("image"),
                });
            });
        }
        InspectElement {
            id: tab,
            x,
            y,
            prepare,
            detail,
        } => {
            if !(0.0..1.0).contains(&x) || !(0.0..1.0).contains(&y) {
                return done(slot, Err("Choose a point inside the page.".into()));
            }
            let browser = browser.clone();
            tokio::spawn(async move {
                let query = serde_json::json!({"type":"inspect","prepare":prepare,"detail":detail,"x":x,"y":y,"key":uuid::Uuid::new_v4().to_string()});
                let result = tokio::time::timeout(
                    std::time::Duration::from_secs(3),
                    browser.run_current(&tab, &query),
                )
                .await;
                let event = match result
                    .ok()
                    .and_then(Result::ok)
                    .and_then(|value| serde_json::from_value(value).ok())
                {
                    Some(inspection) => BrowserEvent::Element { id, inspection },
                    None => BrowserEvent::Reply {
                        id,
                        value: None,
                        error: Some("Could not inspect this page.".into()),
                    },
                };
                slot.send(event);
            });
        }
        CaptureComparison { id: tab } => {
            let browser = browser.clone();
            tokio::spawn(async move {
                let event = match browser.comparison(&tab).await {
                    Ok(shot) => BrowserEvent::Comparison { id, shot },
                    Err(error) => BrowserEvent::Reply {
                        id,
                        value: None,
                        error: Some(error),
                    },
                };
                slot.send(event);
            });
        }
        command => {
            let browser = browser.clone();
            let replies = replies.clone();
            tokio::spawn(async move {
                done(slot, run(&browser, command, &replies, viewer_id).await);
            });
        }
    }
}

async fn run(
    browser: &Browser,
    command: BrowserCommand,
    viewer: &super::documents::Viewer,
    viewer_id: u64,
) -> Result<Option<String>, String> {
    use BrowserCommand::*;
    let none = |result: Result<(), String>| result.map(|()| None);
    match command {
        NativeViewer { key } => {
            if browser.kind() != super::BrowserHost::Desktop || key.len() != 36 {
                return Err("Native browser unavailable.".into());
            }
            let cdp = browser.cdp_now().ok_or("Browser disconnected.")?;
            if cdp
                .call(None, "Tuki.verifyNative", serde_json::json!({"key":key}))
                .await?["valid"]
                != true
            {
                return Err("Invalid native viewer.".into());
            }
            let mut tabs = browser.tabs();
            if viewer.is_closed() || viewer_id < tabs.native_viewer {
                return Err("The browser viewer disconnected.".into());
            }
            tabs.native_viewer = viewer_id;
            tabs.native = Some(viewer.clone());
            Ok(None)
        }
        Open { url } => browser
            .open_for(url.as_deref(), None, Some(viewer.clone()))
            .await
            .map(Some),
        ReadPdf { id, document } => browser.read_pdf(&id, &document).map(Some),
        AnswerChallenge { .. } => unreachable!(),
        Render { html, title } => browser.render(html, title.as_deref(), None).await.map(Some),
        Navigate { id, url } => none(browser.navigate_for(&id, &url, Some(viewer.clone())).await),
        Back { id } => none(browser.history_step(&id, -1, Some(viewer.clone())).await),
        Forward { id } => none(browser.history_step(&id, 1, Some(viewer.clone())).await),
        Reload { id } => none(browser.reload_for(&id, Some(viewer.clone())).await),
        Stop { id } => none(browser.stop(&id).await),
        AnswerDialog {
            id,
            dialog_id,
            accept,
            prompt_text,
        } => none(
            browser
                .answer_dialog(&id, &dialog_id, accept, prompt_text)
                .await,
        ),
        Close { id } => none(browser.request_close(&id, viewer).await),
        Find { id, text, forward } => none(browser.find(&id, &text, forward).await),
        PageWidth { id } => browser
            .run(&id, serde_json::json!({"type":"pageWidth"}))
            .await?
            .as_u64()
            .map(|width| Some(width.to_string()))
            .ok_or_else(|| "Could not measure the page.".into()),
        Selection { id } => browser
            .run_current(&id, &serde_json::json!({"type":"selection"}))
            .await
            .map(|v| v.as_str().map(String::from)),
        Choose { id, picker, value } => {
            if picker.len() > 64 || value.len() > 64 {
                return Err("Invalid choice.".into());
            }
            browser
                .run_current(
                    &id,
                    &serde_json::json!({"type":"choose","picker":picker,"value":value}),
                )
                .await?;
            Ok(None)
        }
        Capture { id } => browser.screenshot(&id).await.map(Some),
        Viewport { .. }
        | Watch { .. }
        | InspectElement { .. }
        | LinkAt { .. }
        | CaptureComparison { .. }
        | Mouse { .. }
        | Key { .. }
        | InsertText { .. }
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
                if socket.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => {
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

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::poll;
    use serde_json::{Value, json};
    use std::pin::pin;

    #[tokio::test]
    async fn watch_replies_are_ready_before_capture_and_hold_a_slot_until_delivery() {
        let browser = Browser::new(tuki_protocol::BrowserHost::Desktop);
        let (viewer, mut replies) = mpsc::channel(1);
        let mut watching = ViewerWatch::default();
        for (id, tab) in [
            (1, Some("first")),
            (2, Some("first")),
            (3, Some("next")),
            (4, None),
        ] {
            let request = BrowserRequest {
                id,
                command: BrowserCommand::Watch {
                    id: tab.map(str::to_owned),
                },
            };
            let slot = viewer.clone().try_reserve_owned().unwrap();
            handle(&browser, request, &mut watching, &viewer, 1, slot).await;
            assert!(viewer.try_reserve().is_err());
            assert!(matches!(
                replies.try_recv(),
                Ok(BrowserEvent::Reply { id: reply, error: None, .. }) if reply == id
            ));
            assert_eq!(watching.snapshot.len(), usize::from(tab.is_some()));
        }
        assert!(viewer.try_reserve().is_ok());
        replies.close();
        assert!(viewer.try_reserve().is_err());
    }

    #[tokio::test]
    async fn late_native_verification_cannot_replace_the_connected_viewer() {
        let browser = Browser::new(tuki_protocol::BrowserHost::Desktop);
        let (cdp, _, mut commands) = browser.attach_desktop().await.unwrap();
        let (old, _still_open) = mpsc::channel(32);
        let (current, _connected) = mpsc::channel(32);
        let register = || BrowserCommand::NativeViewer {
            key: uuid::Uuid::new_v4().to_string(),
        };
        let allocate = || browser.tabs().allocate_viewer();
        let mut pending = pin!(run(&browser, register(), &old, allocate()));
        assert!(poll!(&mut pending).is_pending());
        let first: Value = serde_json::from_str(&commands.try_recv().unwrap()).unwrap();

        // The old socket is still open while its replacement is registering.
        let mut next = pin!(run(&browser, register(), &current, allocate()));
        assert!(poll!(&mut next).is_pending());
        let second: Value = serde_json::from_str(&commands.try_recv().unwrap()).unwrap();
        let accept = |request: &Value| {
            assert_eq!(request["method"], "Tuki.verifyNative");
            cdp.receive(&json!({"id": request["id"], "result": {"valid": true}}).to_string());
        };
        accept(&second);
        next.await.unwrap();
        accept(&first);
        let result = pending.await;
        let owner = || {
            let tabs = browser.tabs();
            tabs.native
                .as_ref()
                .filter(|viewer| viewer.same_channel(&current))
                .map(|_| tabs.native_viewer)
        };
        assert_eq!(
            owner(),
            Some(2),
            "late verification replaced the current desktop viewer"
        );
        assert!(result.is_err());

        let (closing, disconnected) = mpsc::channel(32);
        let mut closed = pin!(run(&browser, register(), &closing, allocate()));
        assert!(poll!(&mut closed).is_pending());
        let third: Value = serde_json::from_str(&commands.try_recv().unwrap()).unwrap();
        drop(disconnected);
        accept(&third);
        let result = closed.await;
        assert_eq!(owner(), Some(2), "registered a disconnected desktop viewer");
        assert!(result.is_err());

        // An accepted response can still be waiting for its task when the relay changes.
        let mut retired = pin!(run(&browser, register(), &current, allocate()));
        assert!(poll!(&mut retired).is_pending());
        accept(&serde_json::from_str(&commands.try_recv().unwrap()).unwrap());
        let (_replacement, _, _commands) = browser.attach_desktop().await.unwrap();
        let result = retired.await;
        assert_eq!(owner(), None, "retired relay registered a desktop viewer");
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn a_slow_desktop_popup_does_not_block_another_viewer() {
        let browser = Browser::new(tuki_protocol::BrowserHost::Desktop);
        let (cdp, _, mut commands) = browser.attach_desktop().await.unwrap();
        let tab = {
            let mut open = pin!(browser.open(None, None));
            assert!(poll!(&mut open).is_pending());
            let create: Value = serde_json::from_str(&commands.try_recv().unwrap()).unwrap();
            cdp.receive(&json!({"id": create["id"], "result": {}}).to_string());
            open.await.unwrap()
        };
        let (clicked, mut events) = mpsc::channel(32);
        // A middle click opens the popup for the viewer who actually sent it.
        let mut watching = ViewerWatch {
            tab: Some(tab.clone()),
            ..Default::default()
        };
        let click = json!({"type":"mouse","id":tab,"action":"down","button":"middle",
            "buttons":4,"clickCount":1,"modifiers":2,"x":15,"y":23,"deltaX":0,"deltaY":0});
        handle(
            &browser,
            BrowserRequest {
                id: 6,
                command: serde_json::from_value(click).unwrap(),
            },
            &mut watching,
            &clicked,
            1,
            clicked.clone().try_reserve_owned().unwrap(),
        )
        .await;
        // Tab initialization can still be enabling CDP domains when the click arrives.
        let sent = std::iter::from_fn(|| commands.try_recv().ok())
            .map(|raw| serde_json::from_str::<Value>(&raw).unwrap())
            .find(|frame| frame["method"] == "Input.dispatchMouseEvent")
            .expect("middle click was not dispatched");
        assert_eq!(sent["sessionId"], tab);
        assert_eq!(
            sent["params"],
            json!({"type":"mousePressed","button":"middle",
            "buttons":4,"clickCount":1,"modifiers":2,"x":15.0,"y":23.0,"deltaX":0.0,"deltaY":0.0})
        );
        let child = uuid::Uuid::new_v4().to_string();
        let popup =
            json!({"tabId":tab,"childId":child,"frameId":"main","url":"https://example.org/slow"});
        cdp.receive(&json!({"method":"Tuki.popup","params":popup}).to_string());
        let opened = tokio::time::timeout(std::time::Duration::from_secs(2), events.recv()).await;
        assert!(matches!(opened, Ok(Some(BrowserEvent::Popup { .. }))));
        let loading = || browser.list().tabs[1].loading;
        assert!(loading(), "a pending popup looked finished");

        // Nothing answers the resize until the site does.
        let (other, mut replies) = mpsc::channel(32);
        let mut watching = ViewerWatch::default();
        let resize = || BrowserRequest {
            id: 7,
            command: BrowserCommand::Viewport {
                id: child.clone(),
                width: 390,
                height: 640,
                scale: 1.,
                mobile: false,
            },
        };
        let blocked = poll!(pin!(handle(
            &browser,
            resize(),
            &mut watching,
            &other,
            2,
            other.clone().try_reserve_owned().unwrap()
        )));
        assert_eq!(
            blocked,
            std::task::Poll::Ready(()),
            "a slow popup blocked another viewer"
        );
        assert!(matches!(
            replies.try_recv(),
            Ok(BrowserEvent::Reply {
                id: 7,
                error: None,
                ..
            })
        ));

        // The viewer measures again when loading ends. That resize must reach the page.
        let mut changes = browser.changes();
        cdp.receive(
            &json!({"method":"Page.frameStoppedLoading","sessionId":child,"params":{"frameId":"main"}})
                .to_string(),
        );
        changes.changed().await.unwrap();
        assert!(!loading());
        while commands.try_recv().is_ok() {}
        let mut applied = pin!(handle(
            &browser,
            resize(),
            &mut watching,
            &other,
            2,
            other.clone().try_reserve_owned().unwrap()
        ));
        assert!(poll!(&mut applied).is_pending());
        let mut resized = false;
        while let Ok(raw) = commands.try_recv() {
            resized |= raw.contains("Tuki.streamViewport");
        }
        assert!(resized, "the settled popup kept its old size");
    }
}
