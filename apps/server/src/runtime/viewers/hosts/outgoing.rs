//! Keep a list of each linked host. The saved secret is only sent to the host
//! ID it belongs to, over a verified certificate or this computer's loopback.
use super::list::{LIST_LIMIT, ListBudget};
use super::phones::{valid_name, valid_origin};
use super::registry::Saved;
use super::{Hosts, LinkedHost, List};
use crate::runtime::{Duration, Hub, Result, now, watch};
use futures_util::{SinkExt, StreamExt};
use reqwest::{StatusCode, Url, header};
use std::sync::Weak;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::time::timeout;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::{
    Message,
    handshake::{client::generate_key, derive_accept_key},
    protocol::{Role, WebSocketConfig},
};
use tuki_protocol::{HOST_PROTOCOL_VERSION, HostHello, HostReply, HostRequest, HostStatus};

#[cfg(test)]
mod tests;

const PATIENCE: Duration = Duration::from_secs(10);
// Allow the CLI to receive the result within its 35-second administration deadline.
const CLEANUP: Duration = Duration::from_secs(5);
const UNCERTAIN: &str = "Could not confirm the link. Check the other host and revoke any new grant before trying again.";
/// A computer that goes to sleep never closes its connection.
const CHECK: Duration = Duration::from_secs(15);
const RETRY: Duration = Duration::from_secs(1);
const LONGEST: Duration = Duration::from_secs(60);

type Outcome<T> = std::result::Result<T, HostStatus>;

/// Plain HTTP is allowed only where it cannot leave this computer.
fn loopback(url: &Url) -> bool {
    url.scheme() == "http"
        && url.host_str().is_some_and(|host| {
            host.trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
        })
}

fn parse(invitation: &str) -> Option<(String, String, String)> {
    let url = Url::parse(invitation.trim()).ok()?;
    // A distinct fragment keeps older clients from forwarding a bound invitation as a raw code.
    let (id, code) = url
        .fragment()?
        .strip_prefix("host-link=")?
        .split_once('.')?;
    let origin = url.origin().ascii_serialization();
    let exact = url.path() == "/"
        && url.query().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && [id, code].iter().all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        });
    (exact && (valid_origin(&origin) || loopback(&url)))
        .then(|| (origin, id.to_owned(), code.to_owned()))
}

pub(super) async fn dial(
    origin: &str,
    limit: usize,
) -> Outcome<(WebSocketStream<reqwest::Upgraded>, HostHello)> {
    let url = Url::parse(origin)
        .and_then(|url| url.join("/host"))
        .map_err(|_| HostStatus::Offline)?;
    let mut client = reqwest::Client::builder()
        .http1_only()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never());
    if loopback(&url) {
        client = client.no_proxy();
    }
    let client = client.build().map_err(|_| HostStatus::Offline)?;
    let key = generate_key();
    let connect = async {
        let response = client
            .get(url)
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(header::SEC_WEBSOCKET_KEY, &key)
            .send()
            .await
            .map_err(|_| HostStatus::Offline)?;
        let status = response.status();
        if status != StatusCode::SWITCHING_PROTOCOLS {
            // A proxy answers with a server error while the host behind it is off.
            return Err(if status.is_client_error() {
                HostStatus::Update
            } else {
                HostStatus::Offline
            });
        }
        let expected = derive_accept_key(key.as_bytes());
        let accepted = response.headers().get(header::SEC_WEBSOCKET_ACCEPT);
        if accepted.is_none_or(|value| value.as_bytes() != expected.as_bytes()) {
            return Err(HostStatus::Offline);
        }
        let stream = response.upgrade().await.map_err(|_| HostStatus::Offline)?;
        let config = WebSocketConfig::default()
            .max_message_size(Some(limit))
            .max_frame_size(Some(limit));
        let mut ws = WebSocketStream::from_raw_socket(stream, Role::Client, Some(config)).await;
        let hello: HostHello = receive(&mut ws).await?;
        if hello.version != HOST_PROTOCOL_VERSION {
            return Err(HostStatus::Update);
        }
        Ok((ws, hello))
    };
    timeout(PATIENCE, connect)
        .await
        .unwrap_or(Err(HostStatus::Offline))
}

pub(super) async fn send<S>(ws: &mut WebSocketStream<S>, message: Message) -> Outcome<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    match timeout(PATIENCE, ws.send(message)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(HostStatus::Offline),
    }
}

async fn request<S>(ws: &mut WebSocketStream<S>, request: &HostRequest) -> Outcome<HostReply>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let text = serde_json::to_string(request).map_err(|_| HostStatus::Offline)?;
    timeout(PATIENCE, async {
        ws.send(Message::text(text))
            .await
            .map_err(|_| HostStatus::Offline)?;
        receive(ws).await
    })
    .await
    .unwrap_or(Err(HostStatus::Offline))
}

pub(super) async fn receive<S, T>(ws: &mut WebSocketStream<S>) -> Outcome<T>
where
    S: AsyncRead + AsyncWrite + Unpin,
    T: serde::de::DeserializeOwned,
{
    receive_with_idle(ws, CHECK).await
}

pub(super) async fn receive_with_idle<S, T>(
    ws: &mut WebSocketStream<S>,
    idle: Duration,
) -> Outcome<T>
where
    S: AsyncRead + AsyncWrite + Unpin,
    T: serde::de::DeserializeOwned,
{
    let mut unanswered = false;
    loop {
        match timeout(idle, ws.next()).await {
            Ok(Some(Ok(Message::Text(text)))) => {
                return serde_json::from_str(&text).map_err(|_| HostStatus::Update);
            }
            Ok(Some(Ok(Message::Close(Some(frame))))) if u16::from(frame.code) == 4401 => {
                return Err(HostStatus::Ended);
            }
            Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => unanswered = false,
            Err(_) if !unanswered => {
                send(ws, Message::Ping(Default::default())).await?;
                unanswered = true;
            }
            _ => return Err(HostStatus::Offline),
        }
    }
}

impl Hub {
    pub(in crate::runtime) async fn linked_clients(
        &self,
        host: String,
        revision: String,
        operation: tuki_protocol::ClientOperation,
    ) -> Result<tuki_protocol::PhoneSettings> {
        const DENIED: &str = "Client management is unavailable. Refresh the linked hosts.";
        let hosts = self.hosts.as_ref().ok_or(DENIED)?;
        let (saved, mut lifetime) = {
            let live = hosts.live();
            let link = live
                .links
                .get(&host)
                .filter(|l| l.saved.manage_clients && l.revision == revision)
                .ok_or(DENIED)?;
            (link.saved.clone(), link.lifetime.subscribe())
        };
        let call = async {
            let (mut ws, hello) = dial(&saved.origin, 1 << 20).await.map_err(|_| DENIED)?;
            if hello.id != host {
                return Err(DENIED.into());
            }
            let message = HostRequest::Clients {
                id: host,
                secret: saved.secret,
                operation,
            };
            match request(&mut ws, &message).await {
                Ok(HostReply::Clients { settings })
                    if settings.origin.as_deref().is_some_and(|origin| {
                        // A loopback host link may use a local tunnel to its public HTTPS address.
                        valid_origin(origin)
                            && (origin == saved.origin
                                || Url::parse(&saved.origin).is_ok_and(|u| loopback(&u)))
                    }) =>
                {
                    Ok(settings)
                }
                _ => Err(DENIED.into()),
            }
        };
        tokio::select! {
            biased;
            _=lifetime.changed()=>Err(DENIED.into()),
            response=call=>response,
        }
    }

    pub(in crate::runtime) async fn remote_board(
        &self,
        host: &str,
        revision: Option<&str>,
        peer: tuki_protocol::BoardPeer,
        caller: Option<&crate::runtime::agent_tools::Caller>,
        binding: Option<&str>,
    ) -> Result<tuki_protocol::BoardView> {
        use crate::runtime::boards::{DENIED, Lost, STALE, validate};
        use tuki_protocol::BoardLoss as Loss;
        const CONTROL: Lost = Lost(Loss::Unlinked, "A current control link is required.");
        let hosts = self.hosts.as_ref().ok_or(CONTROL)?;
        let (saved, mut lifetime) = {
            let live = hosts.live();
            let link = live
                .links
                .get(host)
                .filter(|l| l.saved.control && revision.is_none_or(|r| r == l.revision))
                .ok_or(CONTROL)?;
            (link.saved.clone(), link.lifetime.subscribe())
        };
        let call = async {
            let (mut ws, hello) = dial(&saved.origin, 3 << 20).await.map_err(lost)?;
            if hello.id != host {
                return Err(Lost(Loss::Ended, DENIED).into());
            }
            let login = HostRequest::Board {
                id: hello.id,
                secret: saved.secret,
            };
            send(&mut ws, Message::text(serde_json::to_string(&login)?))
                .await
                .map_err(lost)?;
            if let Some(version) = binding {
                self.check_binding(&peer.thread, version, caller.is_some())
                    .await?;
            }
            if let Some(c) = caller {
                let data = self.data.lock().await;
                if matches!(peer.action, tuki_protocol::BoardPeerAction::Save { .. }) {
                    c.check_write(&data)?
                } else {
                    c.check(&data)?
                }
            }
            // An owner that ended access can close first. Its reason is still readable.
            let _ = send(&mut ws, Message::text(serde_json::to_string(&peer)?)).await;
            match receive::<_, HostReply>(&mut ws).await.map_err(lost)? {
                HostReply::Board { mut view } => {
                    if let Some(elements) = &view.elements
                        && validate(elements).is_err()
                    {
                        return Err(Lost(
                            Loss::Update,
                            "This version of Tuki cannot open the board. Update Tuki on both computers.",
                        )
                        .into());
                    }
                    view.requests.clear();
                    view.agent = tuki_protocol::BoardAccess::Off;
                    Ok(view)
                }
                HostReply::BoardDenied {
                    missing: Some(true),
                } if matches!(peer.action, tuki_protocol::BoardPeerAction::Request { .. }) => {
                    Err(crate::runtime::boards::MissingBoard.into())
                }
                HostReply::BoardStale => Err(STALE.into()),
                _ => Err(Lost(
                    Loss::Ended,
                    "Whiteboard access denied. Check edit permission on the owner.",
                )
                .into()),
            }
        };
        tokio::select! {
            biased;
            _=lifetime.changed()=>Err(Lost(Loss::Unlinked, DENIED).into()),
            result=timeout(PATIENCE,call)=>result.map_err(|_|Lost(Loss::Offline, "The board owner is offline."))?,
        }
    }
}

/// A board outlives a dropped connection, so its reader needs to know what to wait for.
fn lost(status: HostStatus) -> crate::runtime::boards::Lost {
    use tuki_protocol::BoardLoss as Loss;
    let (loss, message) = match status {
        HostStatus::Ended => (Loss::Ended, "The owner ended this computer's access."),
        HostStatus::Update => (Loss::Update, "Update Tuki on both computers."),
        _ => (Loss::Offline, explain(status)),
    };
    crate::runtime::boards::Lost(loss, message)
}

fn explain(status: HostStatus) -> &'static str {
    match status {
        HostStatus::Ended => "This link was used, expired or replaced. Create a new one.",
        HostStatus::Update => "Update Tuki on both hosts, then create a new link.",
        _ => {
            "Could not reach that host. Check that it is on, its certificate is trusted and both hosts share a private network."
        }
    }
}

pub(super) async fn redeem(hosts: &Hosts, invitation: &str, name: String) -> Result<Saved> {
    let (origin, issuer, code) = parse(invitation)
        .ok_or("Paste the complete private link from the other host's Linked hosts settings.")?;
    let (mut ws, hello) = dial(&origin, LIST_LIMIT).await.map_err(explain)?;
    if hello.id != issuer {
        return Err(
            "A different host answered at this address. Check the address and create a new link."
                .into(),
        );
    }
    if hello.id == hosts.id {
        return Err("This link belongs to this host. Open it on the other one.".into());
    }
    let ended = match hosts.live().links.get(&hello.id) {
        None => None,
        Some(link) if link.view.status == HostStatus::Ended => Some(link.saved.secret.clone()),
        Some(_) => {
            return Err("This host is already linked. Unlink it before linking again.".into());
        }
    };
    let reply = request(&mut ws, &HostRequest::Link { code, name })
        .await
        .map_err(|status| match status {
            HostStatus::Ended => explain(status),
            _ => UNCERTAIN,
        })?;
    let link = match reply {
        HostReply::Linked {
            secret,
            name,
            control,
            manage_clients,
        } if valid_name(&name) => Saved {
            id: hello.id,
            manage_clients: manage_clients.unwrap_or_default(),
            control,
            name,
            origin,
            secret,
        },
        _ => return Err(UNCERTAIN.into()),
    };
    if hosts.registry.save_link(link.clone(), ended).await.is_err() {
        return match timeout(CLEANUP, forget(&link)).await {
            Ok(Ok(()) | Err(HostStatus::Ended)) => {
                Err("Could not save this host. Create a new link and try again.".into())
            }
            _ => Err("Could not save this host. Revoke access on the other host.".into()),
        };
    }
    Ok(link)
}

/// Ask the other host to remove its grant. The local link is already gone.
pub(super) async fn forget(link: &Saved) -> Outcome<()> {
    let (mut ws, hello) = dial(&link.origin, LIST_LIMIT).await?;
    if hello.id != link.id {
        return Err(HostStatus::Replaced);
    }
    let secret = link.secret.clone();
    match request(&mut ws, &HostRequest::Unlink { secret }).await? {
        HostReply::Unlinked => Ok(()),
        _ => Err(HostStatus::Update),
    }
}

pub(super) async fn follow(hub: Weak<Hub>, mut shutdown: watch::Receiver<bool>, mut link: Saved) {
    let mut wait = RETRY;
    loop {
        let mut connected = false;
        let status = tokio::select! {
            _ = shutdown.wait_for(|stop| *stop) => return,
            status = listen(&hub, &mut link, &mut connected) => status,
        };
        let Some(live) = hub.upgrade() else { return };
        update(&live, &link.id, |host| {
            host.status = status;
            if matches!(status, HostStatus::Ended | HostStatus::Replaced) {
                host.list = List::named(std::mem::take(&mut host.list.name));
                host.seen = None;
            } else if connected {
                host.seen = Some(now());
            }
        });
        drop(live);
        match status {
            HostStatus::Ended | HostStatus::Replaced => return,
            HostStatus::Update => wait = LONGEST,
            _ if connected => wait = RETRY,
            _ => (),
        }
        tokio::select! {
            _ = shutdown.wait_for(|stop| *stop) => return,
            () = tokio::time::sleep(wait) => (),
        }
        wait = (wait * 2).min(LONGEST);
    }
}

fn update(hub: &Hub, id: &str, change: impl FnOnce(&mut LinkedHost)) {
    if let Some(hosts) = &hub.hosts {
        hosts.update(id, change);
        hub.notify();
    }
}

/// Never offer the secret to a different host at the same address.
async fn open(link: &Saved) -> Outcome<(WebSocketStream<reqwest::Upgraded>, HostReply)> {
    let (mut ws, hello) = dial(&link.origin, LIST_LIMIT).await?;
    if hello.id != link.id {
        return Err(HostStatus::Replaced);
    }
    let secret = link.secret.clone();
    let reply = request(&mut ws, &HostRequest::List { secret }).await?;
    Ok((ws, reply))
}

/// Returns why the connection ended.
async fn listen(hub: &Weak<Hub>, link: &mut Saved, connected: &mut bool) -> HostStatus {
    let (mut ws, mut reply) = match open(link).await {
        Ok(first) => first,
        Err(status) => return status,
    };
    let mut budget = ListBudget::default();
    loop {
        let HostReply::List { mut changes } = reply else {
            return HostStatus::Update;
        };
        changes.name = changes.name.filter(|name| valid_name(name));
        let name = changes.name.clone();
        let Some(live) = hub.upgrade() else {
            return HostStatus::Offline;
        };
        // The first list replaces whatever was known before a lost connection.
        let mut accepted = false;
        update(&live, &link.id, |host| {
            let previous = (*connected).then_some(&host.list);
            if !budget.accepts(previous, &changes) {
                return;
            }
            accepted = true;
            if !*connected {
                host.list = List::named(host.list.name.clone());
                *connected = true;
                host.status = HostStatus::Connected;
                host.seen = None;
            }
            host.list.apply(changes);
        });
        if !accepted {
            return HostStatus::Offline;
        }
        if let (Some(name), Some(hosts)) = (name.filter(|name| *name != link.name), &live.hosts) {
            if hosts
                .registry
                .rename_link(link.id.clone(), name.clone())
                .await
                .is_ok()
            {
                link.name = name;
            } else {
                tracing::warn!("could not save a linked host's new name");
            }
        }
        drop(live);
        reply = match receive(&mut ws).await {
            Ok(reply) => reply,
            Err(status) => return status,
        };
    }
}
