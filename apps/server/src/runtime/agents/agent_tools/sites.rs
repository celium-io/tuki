//! Browser site decisions belong to a live agent turn, independent of its
//! workspace tools mode. Never persist a URL path, query or fragment.
use super::{Data, Session, Thread, uuid};
use crate::runtime::project_grants::{Operation, Scope};
use tokio::{
    sync::oneshot,
    time::{Duration, Instant},
};
use tuki_protocol::{SiteDecision, SiteOperation, SiteRequest, ThreadStatus};

const EXPIRED: &str = "The site request expired or browser access changed.";

pub(in crate::runtime) struct Pending {
    pub(in crate::runtime) request: SiteRequest,
    reply: Option<oneshot::Sender<(SiteDecision, oneshot::Sender<()>)>>,
    deadline: Instant,
}

impl Thread {
    pub(in crate::runtime) fn clear_site_request(&mut self) {
        if let Some(pending) = self.site_request.take() {
            self.profile.answer(&pending.request.request_id);
        }
    }

    pub(in crate::runtime) fn answer_site(
        &mut self,
        id: &str,
        decision: SiteDecision,
    ) -> crate::storage::Result<oneshot::Receiver<()>> {
        let pending = self
            .site_request
            .as_mut()
            .filter(|p| p.request.request_id == id && Instant::now() < p.deadline)
            .ok_or(EXPIRED)?;
        if !pending.request.can_remember
            && matches!(decision, SiteDecision::AlwaysAllow | SiteDecision::Block)
        {
            return Err("A project is required to save a decision.".into());
        }
        let (ack, result) = oneshot::channel();
        pending
            .reply
            .take()
            .ok_or(EXPIRED)?
            .send((decision, ack))
            .map_err(|_| EXPIRED)?;
        Ok(result)
    }
}

#[derive(Clone)]
pub(crate) struct Permit {
    scope: Option<Scope>,
    id: Option<String>,
    turn: u64,
}

impl Session {
    fn browser_thread<'a>(&self, data: &'a Data) -> Result<&'a Thread, String> {
        let thread = data
            .threads
            .get(&self.id)
            .filter(|t| {
                t.generation == self.generation
                    && t.chat.status == ThreadStatus::Working
                    && t.chat.fields["browserAccess"] == true
                    && t.live.as_ref().is_some_and(|s| !s.is_closed())
            })
            .ok_or(EXPIRED)?;
        if thread.previous_account_generation == Some(thread.generation) {
            return Err(
                "The agent account changed. Reconnect before reviewing site access.".into(),
            );
        }
        Ok(thread)
    }

    pub(crate) async fn still_allowed(&self, permit: &Permit) -> bool {
        let Some(hub) = self.hub.upgrade() else {
            return false;
        };
        let d = hub.data.lock().await;
        let Ok(thread) = self.browser_thread(&d) else {
            return false;
        };
        match &permit.scope {
            Some(scope) => {
                if !scope.matches(&d, thread) {
                    return false;
                }
                match d.saved_decision(scope) {
                    Some((id, true)) => permit.id.as_deref() == Some(id),
                    Some((_, false)) => false,
                    None => permit.id.is_none() && permit.turn == thread.turn,
                }
            }
            None => {
                permit.turn == thread.turn && d.worktree_project(&thread.meta.workspace).is_err()
            }
        }
    }

    pub(crate) async fn ask_site(
        &self,
        origin: String,
        action: SiteOperation,
    ) -> Result<Permit, String> {
        let hub = self.hub.upgrade().ok_or(EXPIRED)?;
        let mut d = hub.data.lock().await;
        let thread = self.browser_thread(&d)?;
        let turn = thread.turn;
        let scope = d.project_scope(
            thread,
            Operation::Site {
                origin: origin.clone(),
                action,
            },
        );
        if let Some((id, allowed)) = scope.as_ref().and_then(|s| d.saved_decision(s)) {
            return if allowed {
                Ok(Permit {
                    scope,
                    id: Some(id.into()),
                    turn,
                })
            } else {
                Err("Blocked by a saved site decision.".into())
            };
        }
        let t = d.threads.get_mut(&self.id).ok_or(EXPIRED)?;
        if t.site_request.is_some() {
            return Err("Finish the pending site review first.".into());
        }
        let request_id = uuid();
        let deadline = Instant::now() + Duration::from_secs(45);
        let (tx, rx) = oneshot::channel();
        t.profile
            .workspace_wait(&request_id, tuki_protocol::ActivityKind::Approval);
        t.site_request = Some(Pending {
            request: SiteRequest {
                request_id: request_id.clone(),
                origin,
                operation: action,
                can_remember: scope.is_some(),
            },
            reply: Some(tx),
            deadline,
        });
        drop(d);
        hub.notify();
        // Stop or disconnect can cancel the upload future before it receives a reply.
        let weak = self.hub.clone();
        let thread = self.id.clone();
        let ticket = request_id.clone();
        tokio::spawn(async move {
            tokio::time::sleep_until(deadline).await;
            if let Some(hub) = weak.upgrade()
                && let Some(t) = hub.data.lock().await.threads.get_mut(&thread)
                && t.site_request
                    .as_ref()
                    .is_some_and(|p| p.request.request_id == ticket)
            {
                t.clear_site_request();
                hub.notify();
            }
        });
        let answer = tokio::time::timeout_at(deadline, rx).await;
        let mut d = hub.data.lock().await;
        let t = d.threads.get_mut(&self.id).ok_or(EXPIRED)?;
        if t.site_request
            .as_ref()
            .is_none_or(|p| p.request.request_id != request_id)
        {
            return Err(EXPIRED.into());
        }
        t.clear_site_request();
        hub.notify();
        let t = self.browser_thread(&d)?;
        if t.turn != turn
            || Instant::now() >= deadline
            || scope
                .as_ref()
                .is_some_and(|s| !s.matches(&d, t) || d.saved_decision(s).is_some())
        {
            return Err(EXPIRED.into());
        }
        let (answer, ack) = answer.map_err(|_| EXPIRED)?.map_err(|_| EXPIRED)?;
        let id = if matches!(answer, SiteDecision::AlwaysAllow | SiteDecision::Block) {
            let id = d
                .remember_grant(
                    &hub.store,
                    scope.clone().ok_or(EXPIRED)?,
                    answer == SiteDecision::AlwaysAllow,
                )
                .await
                .map_err(|_| {
                    if let Some(t) = d.threads.get_mut(&self.id) {
                        t.notice("Could not save the site decision. The request was refused.");
                    }
                    "Could not save the site decision."
                })?;
            hub.notify();
            Some(id)
        } else {
            None
        };
        let _ = ack.send(());
        if matches!(answer, SiteDecision::Block | SiteDecision::Decline) {
            return Err("Site access declined.".into());
        }
        Ok(Permit { scope, id, turn })
    }
}
