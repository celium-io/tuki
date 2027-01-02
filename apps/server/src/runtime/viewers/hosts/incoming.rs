//! List streams never accept commands. Control uses a separate authenticated viewer.
use super::list::List;
use crate::runtime::viewers::connection::{close, send};
use crate::runtime::{
    Arc, Duration, HeaderMap, Hub, IntoResponse, Message, Response, State, StatusCode, WebSocket,
    WebSocketUpgrade, watch,
};
use axum::http::header;
use tokio::time::{Instant, sleep_until, timeout};
use tuki_protocol::{HOST_PROTOCOL_VERSION, HostHello, HostListPatch, HostReply, HostRequest};

/// Streaming output changes the hub many times a second. The list does not need that.
const PACE: Duration = Duration::from_millis(250);
/// The other host checks an idle connection every 15 seconds.
const SILENCE: Duration = Duration::from_secs(60);

pub(in crate::runtime) async fn upgrade(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    // Browsers always send an origin. No web page may use this address.
    if headers.contains_key(header::ORIGIN) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(super::VIEWER_LIMIT)
        .max_frame_size(super::VIEWER_LIMIT)
        .on_upgrade(move |socket| serve(socket, hub))
}

async fn login(
    ws: &mut WebSocket,
    registry: &super::Registry,
    secret: String,
) -> Option<super::registry::Grant> {
    match registry.login(secret).await {
        Ok(Some(grant)) => return Some(grant),
        Ok(None) => close(ws, 4401, "Unauthorized").await,
        Err(_) => close(ws, 1011, "Registry unavailable").await,
    }
    None
}

async fn serve(mut ws: WebSocket, hub: Arc<Hub>) {
    let Some(hosts) = &hub.hosts else { return };
    let hello = HostHello {
        version: HOST_PROTOCOL_VERSION,
        id: hosts.id.clone(),
    };
    if !send(&mut ws, hello).await {
        return;
    }
    let Ok(Some(Ok(Message::Text(text)))) = timeout(Duration::from_secs(10), ws.recv()).await
    else {
        return;
    };
    if text.len() > 256 * 1024 {
        return;
    }
    let reply = match serde_json::from_str(&text) {
        Ok(HostRequest::Execution {
            id,
            secret,
            operation,
        }) => {
            if id != hosts.id || !super::enabled() {
                return close(&mut ws, 4401, "Unavailable").await;
            }
            let Some(grant) = login(&mut ws, &hosts.registry, secret).await else {
                return;
            };
            let reply = if grant.control {
                hub.handle_execution(&grant, *operation)
                    .await
                    .unwrap_or(tuki_protocol::ExecutionReply::Unavailable)
            } else {
                tuki_protocol::ExecutionReply::Unavailable
            };
            let _ = hosts.registry.leave(grant).await;
            HostReply::Execution { reply }
        }
        _ if text.len() > 8192 => return close(&mut ws, 4400, "Request too large").await,
        Ok(HostRequest::Clients {
            id,
            secret,
            operation,
        }) => {
            if id != hosts.id {
                return close(&mut ws, 4401, "Invalid host").await;
            }
            let Some(grant) = login(&mut ws, &hosts.registry, secret).await else {
                return;
            };
            let result = if grant.manage_clients
                && let Some(registry) = &hub.phones
            {
                registry
                    .delegated(operation, grant.issuer.clone())
                    .await
                    .ok()
            } else {
                None
            };
            let reply = match result {
                Some(settings) if !*grant.revoked.borrow() => HostReply::Clients { settings },
                _ => HostReply::ClientsDenied,
            };
            let _ = hosts.registry.leave(grant).await;
            reply
        }
        Ok(HostRequest::Board { id, secret }) => {
            if id != hosts.id {
                return close(&mut ws, 4401, "Invalid host").await;
            }
            // Failing to check access says nothing about it.
            let Ok(grant) = hosts.registry.login(secret).await else {
                return;
            };
            // The guest sends both messages at once. Closing with one of them unread
            // resets the connection, and the guest would take ended access for an outage.
            let Ok(Some(Ok(Message::Text(body)))) =
                timeout(Duration::from_secs(10), ws.recv()).await
            else {
                return;
            };
            let Some(grant) = grant else {
                return close(&mut ws, 4401, "Unauthorized").await;
            };
            const DENIED_BOARD: HostReply = HostReply::BoardDenied { missing: None };
            let result = async {
                if !grant.control || *grant.revoked.borrow() || body.len() > 3 << 20 {
                    return Some(DENIED_BOARD);
                }
                let Ok(peer) = serde_json::from_str(&body) else {
                    return Some(DENIED_BOARD);
                };
                let grants = hosts.registry.grants().await.ok()?;
                let Some(host) = grants.into_iter().find(|g| g.id == grant.id) else {
                    return Some(DENIED_BOARD);
                };
                let response = hub
                    .peer_board(&grant.id, host.name, peer, &grant.revoked)
                    .await;
                Some(match response {
                    _ if *grant.revoked.borrow() => DENIED_BOARD,
                    Ok(view) => HostReply::Board { view },
                    Err(e) if e.is::<crate::runtime::boards::MissingBoard>() => {
                        HostReply::BoardDenied {
                            missing: Some(true),
                        }
                    }
                    Err(e) if e.is::<crate::runtime::boards::Lost>() => return None,
                    Err(e)
                        if e.downcast_ref::<tuki_protocol::WorkspaceErrorCode>()
                            == Some(&crate::runtime::boards::STALE) =>
                    {
                        HostReply::BoardStale
                    }
                    Err(_) => DENIED_BOARD,
                })
            }
            .await;
            let _ = hosts.registry.leave(grant).await;
            // Without an answer the guest keeps its drawing and tries again.
            let Some(reply) = result else { return };
            reply
        }
        Ok(HostRequest::Control {
            id,
            secret,
            workspace,
            selection,
        }) => {
            if id != hosts.id || selection.target.is_some() {
                return close(&mut ws, 4401, "Invalid host").await;
            }
            let Some(grant) = login(&mut ws, &hosts.registry, secret).await else {
                return;
            };
            if !grant.control {
                return close(&mut ws, 4401, "View only").await;
            }
            let viewer = super::phones::Grant::linked(
                id,
                grant.id.clone(),
                workspace,
                grant.revoked.clone(),
            );
            super::super::connection::session(
                ws,
                hub.clone(),
                crate::runtime::ViewerRole::Phone(viewer),
                selection,
            )
            .await;
            let _ = hosts.registry.leave(grant).await;
            return;
        }
        Ok(HostRequest::Link { code, name }) => {
            let Some(own) = hub.host_name() else { return };
            match hosts.registry.redeem(code, name).await {
                Ok(Some((secret, control, manage_clients))) => HostReply::Linked {
                    manage_clients: manage_clients.then_some(true),
                    secret,
                    name: own,
                    control,
                },
                Ok(None) => return close(&mut ws, 4401, "Unauthorized").await,
                Err(_) => return close(&mut ws, 1011, "Registry unavailable").await,
            }
        }
        Ok(HostRequest::Unlink { secret }) => match hosts.registry.forget(secret).await {
            Ok(ended) => {
                if ended.is_some() {
                    hub.end_board_links(ended.as_deref()).await;
                }
                HostReply::Unlinked
            }
            Err(_) => return,
        },
        Ok(HostRequest::List { secret }) => {
            let Some(mut grant) = login(&mut ws, &hosts.registry, secret).await else {
                return;
            };
            list(&mut ws, &hub, &mut grant.revoked).await;
            if hosts.registry.leave(grant).await.is_err() {
                tracing::warn!("could not record when a linked host was last connected");
            }
            return;
        }
        Err(_) => return close(&mut ws, 4400, "Unknown request").await,
    };
    send(&mut ws, reply).await;
    close(&mut ws, 1000, "Done").await;
}

async fn raised(signal: &mut watch::Receiver<bool>) {
    let _ = signal.wait_for(|raised| *raised).await;
}

async fn list(ws: &mut WebSocket, hub: &Hub, revoked: &mut watch::Receiver<bool>) {
    let mut updates = hub.changed.subscribe();
    let mut shutdown = hub.app.shutdown.clone();
    let mut sent: Option<List> = None;
    let mut heard = Instant::now();
    // When to compare the list again. Empty until something changes.
    let mut due = Some(Instant::now());
    let mut earliest = Instant::now();
    loop {
        tokio::select! {
            biased;
            () = raised(&mut shutdown) => return,
            () = raised(revoked) => {
                return close(ws, 4401, "Host access ended").await;
            }
            incoming = ws.recv() => match incoming {
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => heard = Instant::now(),
                Some(Ok(Message::Text(_) | Message::Binary(_))) => {
                    return close(ws, 4400, "This connection only lists threads").await;
                }
                _ => return,
            },
            () = sleep_until(heard + SILENCE) => return,
            changed = updates.changed(), if due.is_none() => {
                if changed.is_err() {
                    return;
                }
                due = Some(earliest);
            }
            () = sleep_until(due.unwrap_or(earliest)), if due.is_some() => {
                updates.borrow_and_update();
                let next = hub.host_list().await;
                due = None;
                // Access can end while waiting for the shared state.
                if *revoked.borrow() {
                    continue;
                }
                let changes = next.changes(sent.as_ref());
                if changes != HostListPatch::default() {
                    if !send(ws, HostReply::List { changes }).await {
                        return;
                    }
                    heard = Instant::now();
                }
                sent = Some(next);
                earliest = Instant::now() + PACE;
            }
        }
    }
}
