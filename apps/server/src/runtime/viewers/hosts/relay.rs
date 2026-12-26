//! Bind a second authenticated viewer socket to a single link for its lifetime.
//! The relay never rewrites commands or passes the viewer's credentials along.
use super::{outgoing::dial, phones, registry::Saved};
use crate::runtime::viewers::connection::close;
use crate::runtime::{Arc, Duration, Hub, Message, ViewerRole, WebSocket};
use futures_util::StreamExt;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message as Peer;
use tuki_protocol::{HostRequest, HostStatus, HostTarget, ViewerSelection};

pub(in crate::runtime::viewers) async fn relay(
    mut ws: WebSocket,
    hub: Arc<Hub>,
    role: ViewerRole,
    target: HostTarget,
    selection: ViewerSelection,
) {
    // A different browser tab can replace the cookie before this relay reconnects.
    if role.phone().map(|grant| grant.access().id) != target.pairing {
        return close(&mut ws, 4401, "Host access ended").await;
    }
    let link = hub.hosts.as_ref().and_then(|hosts| {
        let live = hosts.live();
        let link = live.links.get(&target.id)?;
        (link.saved.control && link.revision == target.revision)
            .then(|| (link.saved.clone(), link.lifetime.subscribe()))
    });
    let Some((saved, mut lifetime)) = link else {
        return close(&mut ws, 4401, "Host access ended").await;
    };
    let mut device = role.phone().cloned();
    let workspace = device.as_ref().is_none_or(phones::Grant::workspace);
    let mut shutdown = hub.app.shutdown.clone();
    let status = tokio::select! {
        biased;
        _ = shutdown.changed() => return,
        _ = lifetime.changed() => Err(HostStatus::Ended),
        _ = phones::revoked(&mut device) => Err(HostStatus::Ended),
        result = forward(&mut ws, saved, workspace, selection) => result,
    };
    match status {
        Err(HostStatus::Ended | HostStatus::Replaced) => {
            close(&mut ws, 4401, "Host access ended").await
        }
        Err(HostStatus::Update) => close(&mut ws, 4406, "Incompatible host").await,
        Err(_) => close(&mut ws, 1011, "Host offline").await,
        Ok(()) => (),
    }
}

async fn forward(
    ws: &mut WebSocket,
    link: Saved,
    workspace: bool,
    selection: ViewerSelection,
) -> Result<(), HostStatus> {
    // A viewer snapshot can carry several queued images in a single frame.
    let (mut peer, hello) = dial(&link.origin, super::VIEWER_LIMIT).await?;
    if hello.id != link.id {
        return Err(HostStatus::Replaced);
    }
    let request = HostRequest::Control {
        id: link.id,
        secret: link.secret,
        workspace,
        selection,
    };
    let auth = serde_json::to_string(&request).map_err(|_| HostStatus::Update)?;
    super::outgoing::send(&mut peer, Peer::text(auth)).await?;
    let mut silent = false;
    let mut ping = tokio::time::interval(Duration::from_secs(15));
    ping.tick().await;
    loop {
        tokio::select! {
            frame = peer.next() => {
                silent = false;
                match frame {
                    Some(Ok(Peer::Text(text))) => {
                        if !matches!(timeout(Duration::from_secs(10), ws.send(Message::Text(text.as_str().into()))).await, Ok(Ok(()))) {
                            return Ok(());
                        }
                    }
                    Some(Ok(Peer::Close(Some(frame)))) if u16::from(frame.code) == 4401 => return Err(HostStatus::Ended),
                    Some(Ok(Peer::Ping(_) | Peer::Pong(_))) => (),
                    _ => return Err(HostStatus::Offline),
                }
            }
            frame = ws.recv() => match frame {
                Some(Ok(Message::Text(text))) => super::outgoing::send(&mut peer, Peer::text(text.as_str())).await?,
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => (),
                _ => return Ok(()),
            },
            _ = ping.tick() => {
                if silent { return Err(HostStatus::Offline); }
                super::outgoing::send(&mut peer, Peer::Ping(Default::default())).await?;
                silent = true;
            }
        }
    }
}
