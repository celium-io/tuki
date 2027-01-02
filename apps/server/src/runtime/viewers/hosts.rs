//! Links between hosts. Each direction is a separate grant, so linking to a
//! host never lets it read this one. A list connection cannot send commands.
mod dispatch;
pub(in crate::runtime) use dispatch::RemoteOrigin;
mod execution;
mod incoming;
pub(in crate::runtime) use execution::enabled;
mod list;
mod outgoing;
mod registry;
mod relay;

const VIEWER_LIMIT: usize = 64 << 20;
pub(super) use relay::relay;
#[cfg(test)]
mod tests;

use super::phones;
use crate::runtime::{Arc, Hub, Result};
use list::List;
use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};
use tuki_protocol::{HostAction, HostLink, HostSettings, HostStatus, HostsPatch, LinkedHostPatch};

pub(in crate::runtime) use incoming::upgrade;
use registry::{Registry, Saved};

pub(in crate::runtime) struct Hosts {
    id: String,
    registry: Registry,
    live: Mutex<Live>,
    // Never queue a second network operation behind a slow host.
    changes: tokio::sync::Mutex<()>,
}

struct Live {
    name: Option<String>,
    links: BTreeMap<String, Link>,
}

struct Link {
    saved: Saved,
    // Dropping the sender on unlink cancels every relayed viewer.
    lifetime: tokio::sync::watch::Sender<()>,
    revision: String,
    view: Arc<LinkedHost>,
    task: tokio::task::JoinHandle<()>,
}

#[derive(Clone)]
struct LinkedHost {
    control: Option<String>,
    origin: String,
    status: HostStatus,
    seen: Option<u64>,
    list: List,
}

/// What one viewer already received.
pub(in crate::runtime) struct Sent {
    name: Option<String>,
    links: BTreeMap<String, Arc<LinkedHost>>,
}

impl Hosts {
    pub(in crate::runtime) fn configured() -> Result<Option<Self>> {
        if std::env::var_os("TUKI_LINKED_HOSTS").is_none_or(|value| value != "1") {
            return Ok(None);
        }
        let Some(dir) = &crate::paths::get().data else {
            return Ok(None);
        };
        Ok(Some(Self::open(&dir.join("phones.sqlite3"))?))
    }

    fn open(path: &std::path::Path) -> Result<Self> {
        let (registry, id, name) = Registry::open(path)?;
        Ok(Self {
            id,
            registry,
            live: Mutex::new(Live {
                name,
                links: BTreeMap::new(),
            }),
            changes: tokio::sync::Mutex::new(()),
        })
    }

    /// The incoming links that still exist. Board access names one of these.
    pub(in crate::runtime) async fn granted(&self) -> Result<std::collections::HashSet<String>> {
        let grants = self.registry.grants().await?;
        Ok(grants.into_iter().map(|grant| grant.id).collect())
    }

    fn live(&self) -> MutexGuard<'_, Live> {
        self.live
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn begin_change(&self) -> Result<tokio::sync::MutexGuard<'_, ()>> {
        self.changes
            .try_lock()
            .map_err(|_| "Another link change is in progress. Try again when it finishes.".into())
    }

    /// Only the task that owns a link calls this. It is stopped before removal.
    fn update(&self, id: &str, change: impl FnOnce(&mut LinkedHost)) {
        if let Some(link) = self.live().links.get_mut(id) {
            change(Arc::make_mut(&mut link.view));
        }
    }

    fn view(&self, name: Option<String>, sent: &mut Option<Sent>) -> Option<HostsPatch> {
        let links: BTreeMap<_, _> = self
            .live()
            .links
            .iter()
            .map(|(id, link)| (id.clone(), link.view.clone()))
            .collect();
        let patch = changes(&name, &links, sent.as_ref());
        *sent = Some(Sent { name, links });
        patch
    }
}

fn changes(
    name: &Option<String>,
    links: &BTreeMap<String, Arc<LinkedHost>>,
    sent: Option<&Sent>,
) -> Option<HostsPatch> {
    let mut linked = BTreeMap::new();
    for (id, host) in links {
        let before = sent.and_then(|sent| sent.links.get(id));
        if before.is_some_and(|before| Arc::ptr_eq(before, host)) {
            continue;
        }
        let patch = LinkedHostPatch {
            control: host.control.clone(),
            origin: host.origin.clone(),
            status: host.status,
            seen: host.seen,
            list: host.list.changes(before.map(|before| &before.list)),
        };
        linked.insert(id.clone(), Some(patch));
    }
    for id in sent.into_iter().flat_map(|sent| sent.links.keys()) {
        if !links.contains_key(id) {
            linked.insert(id.clone(), None);
        }
    }
    let changed = sent.is_none_or(|sent| &sent.name != name) || !linked.is_empty();
    changed.then(|| HostsPatch {
        execution: enabled().then_some(true),
        name: name.clone(),
        linked,
    })
}

/// The first part of a private address, such as `studio`.
fn default_name(origin: &str) -> Option<String> {
    let url = reqwest::Url::parse(origin).ok()?;
    let host = url.host_str()?;
    let numeric = host.parse::<std::net::Ipv4Addr>().is_ok() || host.starts_with('[');
    let label = if numeric {
        host
    } else {
        host.split('.').next()?
    };
    Some(label.to_owned())
}

impl Hub {
    fn host_name(&self) -> Option<String> {
        let chosen = self.hosts.as_ref()?.live().name.clone();
        chosen.or_else(|| default_name(self.phones.as_ref()?.origin()))
    }

    pub(in crate::runtime) async fn manage_hosts(
        self: &Arc<Self>,
        action: HostAction,
    ) -> Result<HostSettings> {
        const NAME: &str = "Name this host first, so the other host can show it.";
        let hosts = self
            .hosts
            .as_ref()
            .ok_or(tuki_protocol::WorkspaceErrorCode::LinkedHostsDisabled)?;
        let origin = self.phones.as_ref().map(|p| p.origin().to_owned());
        let mut invitation = None;
        let mut unreachable = None;
        let mut revoked = None;
        match action {
            HostAction::List => (),
            HostAction::Invite | HostAction::InviteControl | HostAction::InviteManager { .. } => {
                let origin = origin.as_ref().ok_or(
                    "Set up a private HTTPS address on this host first. Other hosts link through it.",
                )?;
                self.host_name().ok_or(NAME)?;
                let code = hosts
                    .registry
                    .invite(
                        matches!(
                            action,
                            HostAction::InviteControl | HostAction::InviteManager { control: true }
                        ),
                        matches!(action, HostAction::InviteManager { .. }),
                    )
                    .await?;
                invitation = Some(format!("{origin}/#host-link={}.{code}", hosts.id));
            }
            HostAction::Link { invitation } => {
                let name = self.host_name().ok_or(NAME)?;
                let _changing = hosts.begin_change()?;
                let link = outgoing::redeem(hosts, &invitation, name).await?;
                self.follow(link);
                self.notify();
            }
            HostAction::Unlink { id, revision } => {
                let _changing = hosts.begin_change()?;
                if hosts
                    .live()
                    .links
                    .get(&id)
                    .is_none_or(|link| link.revision != revision)
                {
                    return Err("This link changed. Refresh the list and try again.".into());
                }
                let saved = hosts.registry.unlink(id.clone()).await?;
                let link = hosts.live().links.remove(&id);
                self.notify();
                let mut ended = false;
                if let Some(link) = link {
                    ended = link.view.status == HostStatus::Ended;
                    drop(link.lifetime);
                    link.task.abort();
                    let _ = link.task.await;
                }
                if let Some(saved) = saved
                    && !ended
                    && outgoing::forget(&saved).await.is_err()
                {
                    unreachable = Some(true);
                }
            }
            HostAction::Revoke { id } => {
                revoked = Some(hosts.registry.revoke(id.clone()).await?);
                self.end_board_links(Some(&id)).await;
            }
            HostAction::Rename { name } => {
                if !phones::valid_name(&name) {
                    return Err("Choose a short host name.".into());
                }
                let name = name.trim().to_owned();
                hosts.registry.rename(name.clone()).await?;
                hosts.live().name = Some(name);
                self.notify();
            }
        }
        let grants = hosts.registry.grants().await?;
        let links = hosts
            .live()
            .links
            .iter()
            .map(|(id, link)| HostLink {
                control: link.saved.control,
                manage_clients: link.saved.manage_clients.then_some(true),
                id: id.clone(),
                revision: link.revision.clone(),
                name: link.view.list.name.clone(),
                origin: link.view.origin.clone(),
                status: link.view.status,
            })
            .collect();
        Ok(HostSettings {
            name: self.host_name(),
            origin,
            links,
            grants,
            invitation,
            unreachable,
            revoked,
        })
    }

    pub(in crate::runtime) async fn start_links(self: &Arc<Self>) -> Result<()> {
        if let Some(hosts) = &self.hosts {
            for link in hosts.registry.saved()? {
                self.follow(link);
            }
            self.resume_remote(hosts).await?;
        }
        Ok(())
    }

    fn follow(self: &Arc<Self>, saved: Saved) {
        let Some(hosts) = &self.hosts else { return };
        let revision = crate::runtime::uuid();
        let view = Arc::new(LinkedHost {
            control: saved.control.then(|| revision.clone()),
            origin: saved.origin.clone(),
            status: HostStatus::Connecting,
            seen: None,
            list: List::named(saved.name.clone()),
        });
        let id = saved.id.clone();
        // The task's first update waits for this lock and then finds its link.
        let mut live = hosts.live();
        let task = tokio::spawn(outgoing::follow(
            Arc::downgrade(self),
            self.app.shutdown.clone(),
            saved.clone(),
        ));
        live.links.insert(
            id,
            Link {
                revision,
                saved,
                lifetime: tokio::sync::watch::channel(()).0,
                view,
                task,
            },
        );
    }

    pub(in crate::runtime) fn hosts_view(&self, sent: &mut Option<Sent>) -> Option<HostsPatch> {
        self.hosts.as_ref()?.view(self.host_name(), sent)
    }
}
