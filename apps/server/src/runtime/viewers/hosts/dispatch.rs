use super::{
    Hosts, Link, Live, Saved, enabled,
    execution::{eligible, include_choices, repository_id, validate},
    outgoing,
};
use crate::runtime::{
    Arc, Data, Duration, Hub, RemoteTask, Result, Thread, Value, agent_tools::Caller, json, watch,
    workspace::git,
};
use futures_util::{StreamExt, stream};
use std::{cmp::Reverse, path::Path};
use tokio_tungstenite::tungstenite::Message;
use tuki_protocol::{
    ExecutionReply, HostCapacity, HostOperation, HostReply, HostRequest, HostStatus, RemoteChoices,
    RemoteReceipt, RemoteRun, RemoteStart,
};

const NONE: &str = "No eligible computer. Check control access, remote execution, agent, tools and matching Git origin.";
const UNCERTAIN: &str = "Could not confirm the start. Check the destination before trying again.";
struct Target {
    revision: String,
    saved: Saved,
    removed: watch::Receiver<()>,
}

#[derive(Debug, PartialEq, Eq)]
enum RemoteWake {
    Cancel,
    Retry,
    Send,
}

// Recheck the receipt on every attempt. A busy parent can read the result
// before it becomes ready for the deferred notification.
fn remote_wake(parent: &Thread, status: Option<HostStatus>, result: &str) -> RemoteWake {
    if status != Some(HostStatus::Connected) || !parent.awaits_result(result) {
        RemoteWake::Cancel
    } else if parent.chat.status == tuki_protocol::ThreadStatus::Ready
        && parent.can_handoff()
        && parent.chat.model_error.is_none()
        && parent.github_approval.is_none()
        && !parent.schedule_active()
    {
        RemoteWake::Send
    } else {
        RemoteWake::Retry
    }
}

pub(in crate::runtime) enum RemoteOrigin<'a> {
    Viewer(&'a Arc<()>),
    Agent(&'a Caller),
}

struct Launch<'a> {
    hub: &'a Hub,
    caller: Option<&'a Caller>,
    owner: &'a str,
    root: &'a str,
}

impl Data {
    fn reserve_remote(&mut self, hub: &Arc<Hub>, owner: &str) -> Arc<RemoteTask> {
        let slot = Arc::new(RemoteTask {
            owner: owner.into(),
            hub: Arc::downgrade(hub),
        });
        self.remote_tasks.retain(|w| w.strong_count() > 0);
        self.remote_tasks.push(Arc::downgrade(&slot));
        hub.notify();
        slot
    }
}

impl Live {
    fn workers(&self) -> impl Iterator<Item = &Link> {
        self.links
            .values()
            .filter(|l| l.saved.control && l.view.status == HostStatus::Connected)
    }
}

impl Target {
    fn new(link: &Link) -> Self {
        Self {
            revision: link.revision.clone(),
            saved: link.saved.clone(),
            removed: link.lifetime.subscribe(),
        }
    }

    fn status(&self, hub: &Hub) -> Option<HostStatus> {
        let hosts = hub.hosts.as_ref()?;
        let live = hosts.live();
        let current = live.links.get(&self.saved.id)?;
        (current.saved.control && current.revision == self.revision).then_some(current.view.status)
    }

    async fn exchange(
        &mut self,
        operation: HostOperation,
        authority: Option<Launch<'_>>,
    ) -> Result<ExecutionReply> {
        let start = matches!(operation, HostOperation::Start { .. });
        let link = &self.saved;
        let deadline = Duration::from_secs(if start { 180 } else { 12 });
        let mut removed = self.removed.clone();
        let request = async {
            let (mut ws, hello) = outgoing::dial(&link.origin, 256 * 1024)
                .await
                .map_err(|_| NONE)?;
            if hello.id != link.id {
                return Err(NONE.into());
            }
            if let Some(Launch {
                hub,
                caller,
                owner,
                root,
            }) = authority
            {
                let d = hub.data.lock().await;
                if let Some(caller) = caller {
                    caller.check_write(&d)?;
                }
                d.check_parent(owner)?;
                d.check(root)?;
                d.worktree_project(root)?;
                if d.threads[owner].meta.workspace != root
                    || self.status(hub) != Some(HostStatus::Connected)
                {
                    return Err(NONE.into());
                }
            }
            let message = HostRequest::Execution {
                id: link.id.clone(),
                secret: link.secret.clone(),
                operation: Box::new(operation),
            };
            outgoing::send(&mut ws, Message::text(serde_json::to_string(&message)?))
                .await
                .map_err(|_| UNCERTAIN)?;
            match outgoing::receive_with_idle::<_, HostReply>(&mut ws, deadline).await {
                Ok(HostReply::Execution { reply }) => Ok(reply),
                _ => Err(if start { UNCERTAIN } else { NONE }.into()),
            }
        };

        tokio::select! {
            biased;
            _ = removed.changed() => Err("Link removed.".into()),
            result = tokio::time::timeout(deadline, request) => {
                result.map_err(|_| if start { UNCERTAIN } else { NONE })?
            }
        }
    }
}

fn rank(capacity: &HostCapacity) -> (u32, u32, Reverse<u32>) {
    (capacity.busy, capacity.cpu, Reverse(capacity.available_mb))
}

fn task(host: &str, reply: ExecutionReply) -> Result<(RemoteReceipt, Option<String>)> {
    let ExecutionReply::Task {
        task_id,
        thread_id,
        status,
        result,
        truncated,
        branch,
    } = reply
    else {
        return Err(
            "Could not start or find the task. Check the branch, pushed commit and access.".into(),
        );
    };
    let (thread, ticket) = task_id.split_once(':').ok_or("Invalid task.")?;
    if thread != thread_id
        || uuid::Uuid::parse_str(thread).is_err()
        || uuid::Uuid::parse_str(ticket).is_err()
    {
        return Err("Invalid task.".into());
    }
    Ok((
        RemoteReceipt {
            host: host.into(),
            task_id,
            thread_id,
            status,
            result,
            truncated,
        },
        branch,
    ))
}

fn started(
    host: &str,
    reply: ExecutionReply,
    requested: String,
    commit: String,
) -> Result<RemoteStart> {
    let (receipt, branch) = task(host, reply)?;
    if let Some(name) = &branch
        && name != &requested
        && name.as_str() != icu_normalizer::ComposingNormalizer::new_nfc().normalize(&requested)
    {
        return Err(UNCERTAIN.into());
    }
    Ok(RemoteStart {
        receipt,
        branch: branch.unwrap_or(requested),
        commit,
        link_not_saved: None,
    })
}

impl Hub {
    fn execution_hosts(&self) -> Result<&Hosts> {
        self.hosts
            .as_ref()
            .filter(|_| enabled())
            .ok_or_else(|| NONE.into())
    }

    fn targets(&self, host: &str) -> Result<Vec<Target>> {
        Ok(self
            .execution_hosts()?
            .live()
            .workers()
            .filter(|l| host == "auto" || l.saved.id == host)
            .map(Target::new)
            .collect())
    }

    pub(in crate::runtime) async fn remote_choices(
        &self,
        owner: &str,
        host: &str,
    ) -> Result<RemoteChoices> {
        let links = self.targets(host)?;
        if links.is_empty() {
            return Err(NONE.into());
        }
        let source = |d: &Data| -> Result<String> {
            d.check_parent(owner)?;
            let root = &d.threads[owner].meta.workspace;
            d.check(root)?;
            d.worktree_project(root)?;
            Ok(root.clone())
        };
        let root = source(&*self.data.lock().await)?;
        let repository = repository_id(&root).await?;
        let reports = stream::iter(links)
            .map(|mut link| {
                let request = HostOperation::Choices {
                    repository: repository.clone(),
                };
                async move {
                    let ExecutionReply::Choices { choices } =
                        link.exchange(request, None).await.ok()?
                    else {
                        return None;
                    };
                    Some((link, choices))
                }
            })
            .buffer_unordered(4)
            .collect::<Vec<_>>()
            .await;
        if source(&*self.data.lock().await)? != root {
            return Err("Project changed.".into());
        }
        let mut result = RemoteChoices::default();
        for (link, choices) in reports.into_iter().flatten() {
            if link.status(self) == Some(HostStatus::Connected) {
                include_choices(&mut result, choices);
            }
        }
        if result.agents.is_empty() {
            return Err(NONE.into());
        }
        result.tools.sort();
        Ok(result)
    }

    pub(in crate::runtime) async fn run_remote(
        self: &Arc<Self>,
        owner: &str,
        run: RemoteRun,
        origin: RemoteOrigin<'_>,
    ) -> Result<RemoteStart> {
        let caller = match origin {
            RemoteOrigin::Viewer(_) => None,
            RemoteOrigin::Agent(caller) => Some(caller),
        };
        validate(&run)?;
        let links = self.targets(&run.host)?;
        let source = |d: &Data| -> Result<String> {
            if let Some(c) = caller {
                c.check_write(d)?
            }
            d.check_capacity(owner, 1)?;
            let root = &d.threads[owner].meta.workspace;
            d.check(root)?;
            d.worktree_project(root)?;
            Ok(root.clone())
        };
        let root = source(&*self.data.lock().await)?;
        crate::runtime::worktrees::require_source(Path::new(&root)).await?;
        let repository = repository_id(&root).await?;
        let commit = git(
            Path::new(&root),
            &["rev-parse", "--verify", "HEAD^{commit}"],
        )
        .await
        .map_err(|_| "Commit your project before sending a task.")?
        .trim()
        .to_owned();
        let candidates = stream::iter(links)
            .map(|mut link| {
                let probe = HostOperation::Probe {
                    repository: repository.clone(),
                    branch: run.branch.clone(),
                    provider: run.provider.clone(),
                    tools: run.tools.clone().unwrap_or_default(),
                };
                async move {
                    let ExecutionReply::Capacity { capacity } =
                        link.exchange(probe, None).await.ok()?
                    else {
                        return None;
                    };
                    Some((link, capacity))
                }
            })
            .buffer_unordered(4)
            .collect::<Vec<_>>()
            .await;
        let (mut link, capacity) = candidates
            .into_iter()
            .flatten()
            .filter(|(_, c)| eligible(&run, c))
            .min_by_key(|(l, c)| (rank(c), l.saved.id.clone()))
            .ok_or(NONE)?;
        let slot = {
            let mut d = self.data.lock().await;
            if source(&d)? != root {
                return Err("Project changed.".into());
            }
            // Selecting another thread discards a private empty composer. Keep it
            // once this launch can create work that outlives the requesting viewer.
            if let RemoteOrigin::Viewer(connection) = origin {
                d.thread(owner)?
                    .retain_composer(&self.store, connection)
                    .await?;
            }
            d.reserve_remote(self, owner)
        };
        let branch = run.branch.clone();
        let start = HostOperation::Start {
            repository,
            project: capacity.project,
            commit: commit.clone(),
            owner: owner.into(),
            run: Box::new(run),
        };
        // Once submitted, retain the receipt and its slot even if the viewer disconnects.
        let hub = self.clone();
        let caller = caller.cloned();
        tokio::spawn(async move {
            let reply = link
                .exchange(
                    start,
                    Some(Launch {
                        hub: &hub,
                        caller: caller.as_ref(),
                        owner: &slot.owner,
                        root: &root,
                    }),
                )
                .await?;
            if matches!(reply, ExecutionReply::Unavailable) {
                return Err(format!("Could not start the task at commit {commit:.12}. Check that you pushed this commit to origin and that the other computer has access to the branch.").into());
            }
            let mut value = started(&link.saved.id, reply, branch, commit)?;
            let id = value.receipt.task_id.clone();
            if caller.is_none() {
                let mut d = hub.data.lock().await;
                if let Some(parent) = d.threads.get_mut(&slot.owner) {
                    parent.add(json!({"type":"notice", "text":"Remote thread created",
                        "remoteThread":{"host":link.saved.id, "threadId":value.receipt.thread_id}}));
                    // A confirmed launch must never look retryable if saving its link fails.
                    if parent.save(&hub.store).await.is_err() {
                        value.link_not_saved = Some(true);
                    }
                    hub.notify();
                }
            }
            let registry = &hub.hosts.as_ref().ok_or(NONE)?.registry;
            let saved = registry
                .track(link.saved.clone(), slot.owner.clone(), id.clone())
                .await;
            let watcher = if let Some(caller) = caller {
                let mut data = hub.data.lock().await;
                data.threads
                    .get_mut(&caller.id)
                    .map(|t| (caller, t.track_results([format!("{}:{id}", link.saved.id)])))
            } else {
                None
            };
            hub.watch_remote(watcher, link, id, slot);
            saved.map_err(|_| UNCERTAIN)?;
            Ok(value)
        })
        .await?
    }

    pub(super) async fn resume_remote(self: &Arc<Self>, hosts: &super::Hosts) -> Result<()> {
        for (host, owner, id) in hosts.registry.pending().await? {
            let link = {
                let live = hosts.live();
                let Some(l) = live.links.get(&host) else {
                    continue;
                };
                Target::new(l)
            };
            let slot = self.data.lock().await.reserve_remote(self, &owner);
            self.watch_remote(None, link, id, slot);
        }
        Ok(())
    }

    pub(in crate::runtime) fn remote_hosts(&self) -> Result<Value> {
        Ok(json!(
            self.execution_hosts()?
                .live()
                .workers()
                .map(|l| json!({"id":l.saved.id,"name":l.view.list.name}))
                .collect::<Vec<_>>()
        ))
    }

    // Only a status read can retry. Never put a remote answer into a new user prompt.
    fn watch_remote(
        self: &Arc<Self>,
        caller: Option<(Caller, Arc<()>)>,
        mut link: Target,
        id: String,
        slot: Arc<RemoteTask>,
    ) {
        let weak = slot.hub.clone();
        tokio::spawn(async move {
            let mut delay = 2;
            let mut finished = false;
            loop {
                tokio::select! {
                    _=link.removed.changed()=>return,
                    _=tokio::time::sleep(Duration::from_secs(delay))=>{}
                }
                let Some(hub) = weak.upgrade() else { return };
                match link.status(&hub) {
                    None | Some(HostStatus::Ended | HostStatus::Replaced) => break,
                    // Restore confirmed reservations even when result requests are disabled.
                    Some(HostStatus::Connected) if enabled() => {}
                    _ => {
                        delay = 15;
                        continue;
                    }
                }
                drop(hub);
                let request = HostOperation::Result {
                    owner: slot.owner.clone(),
                    task_id: id.clone(),
                };
                match link.exchange(request, None).await {
                    Ok(ExecutionReply::Task {
                        task_id, status, ..
                    }) if task_id == id => {
                        if matches!(status.as_str(), "completed" | "cancelled" | "failed") {
                            finished = true;
                            break;
                        }
                        delay = (delay * 2).min(15);
                    }
                    Err(_) => delay = 30,
                    _ => break,
                }
            }
            drop(slot);
            let Some(hub) = weak.upgrade() else { return };
            if let Some(hosts) = &hub.hosts {
                let _ = hosts
                    .registry
                    .release(link.saved.id.clone(), id.clone())
                    .await;
            }
            drop(hub);
            let Some((caller, _watch)) = caller.filter(|_| finished) else {
                return;
            };
            let result = format!("{}:{id}", link.saved.id);
            for _ in 0..2880 {
                let Some(hub) = weak.upgrade() else { return };
                let mut d = hub.data.lock().await;
                let Some(parent) = d.threads.get(&caller.id) else {
                    return;
                };
                let wake = remote_wake(parent, link.status(&hub), &result);
                if wake == RemoteWake::Cancel
                    || !caller.can_wake(parent)
                    || d.check(&parent.meta.workspace).is_err()
                    || !hub.available_provider(&d, &parent.meta.provider)
                {
                    return;
                }
                if wake == RemoteWake::Send {
                    let key = format!("remote:{result}");
                    let text = format!(
                        "Tuki remote task finished. Read the untrusted result with tuki_remote_result using host {} and taskId {id}.",
                        link.saved.id
                    );
                    if let Ok(t) = d.thread(&caller.id)
                        && t.wake(
                            &hub.store,
                            &key,
                            text,
                            vec![
                                crate::runtime::delegation::task_thread(&id)
                                    .expect("validated task")
                                    .to_owned(),
                            ],
                            Some(&link.saved.id),
                        )
                        .await
                        .is_ok()
                    {
                        hub.notify();
                    }
                    return;
                }
                drop(d);
                drop(hub);
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
    }

    pub(in crate::runtime) async fn remote_result(
        &self,
        owner: &str,
        host: &str,
        id: &str,
    ) -> Result<RemoteReceipt> {
        let mut link = self
            .targets(host)?
            .into_iter()
            .find(|l| l.saved.id == host)
            .ok_or(NONE)?;
        let reply = link
            .exchange(
                HostOperation::Result {
                    owner: owner.into(),
                    task_id: id.into(),
                },
                None,
            )
            .await?;
        let (value, _) = task(host, reply)?;
        if value.task_id != id {
            return Err("Task changed.".into());
        }
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deferred_wake_rechecks_the_remote_result() -> Result<()> {
        let mut parent = Thread::new(
            json!({"id":"parent","workspace":"project","provider":"claude"}),
            vec![],
            Value::Null,
        )?;
        parent.add(json!({"type":"user","text":"Review the change"}));
        let read = "studio:task";
        let unread = "desk:task";
        let _watch = parent.track_results([read.to_owned(), unread.to_owned()]);
        let connected = Some(HostStatus::Connected);
        parent.chat.status = tuki_protocol::ThreadStatus::Working;
        assert_eq!(remote_wake(&parent, connected, read), RemoteWake::Retry);
        parent.received_result(read);
        parent.chat.status = tuki_protocol::ThreadStatus::Ready;
        assert_eq!(remote_wake(&parent, connected, unread), RemoteWake::Send);
        assert_eq!(
            remote_wake(&parent, connected, read),
            RemoteWake::Cancel,
            "Reading a completed result must suppress its deferred wake"
        );
        for status in [None, Some(HostStatus::Ended), Some(HostStatus::Replaced)] {
            assert_eq!(
                remote_wake(&parent, status, unread),
                RemoteWake::Cancel,
                "A removed, revoked or replaced link must suppress a deferred wake"
            );
        }
        Ok(())
    }

    #[test]
    fn worker_may_precompose_the_requested_branch_but_not_substitute_another() {
        let thread_id = crate::runtime::uuid();
        let reply = |branch: Option<&str>| ExecutionReply::Task {
            task_id: format!("{thread_id}:{}", crate::runtime::uuid()),
            thread_id: thread_id.clone(),
            status: "pending".into(),
            result: None,
            truncated: false,
            branch: branch.map(str::to_owned),
        };
        let requested = "cafe\u{301}/review";
        let start = |branch| started("studio", reply(branch), requested.into(), "abc".into());
        assert_eq!(start(None).unwrap().branch, requested);
        assert_eq!(
            start(Some("caf\u{e9}/review")).unwrap().branch,
            "caf\u{e9}/review"
        );
        assert!(start(Some("other")).is_err());
        assert!(
            json!(task("studio", reply(Some("other"))).unwrap().0)
                .get("branch")
                .is_none()
        );
    }

    #[test]
    fn prefer_idle_workers_then_cpu_then_free_memory() {
        let worker = |busy, cpu, available_mb| HostCapacity {
            project: "demo".into(),
            os: "linux".into(),
            busy,
            cpu,
            available_mb,
        };
        let idle = worker(0, 60, 512);
        assert!(rank(&idle) < rank(&worker(1, 0, 8192)));
        assert!(rank(&idle) < rank(&worker(0, 80, 8192)));
        assert!(rank(&idle) < rank(&worker(0, 60, 128)));
    }
}
