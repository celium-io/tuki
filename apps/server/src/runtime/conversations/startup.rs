use super::{Arc, Duration, Hub, Result, ServerMessage, Thread, ThreadStatus, Value, json};
use tokio::time::{Instant, sleep_until};

const KEEP_WARM: Duration = Duration::from_secs(180);

pub(super) fn reply_text(event: &ServerMessage) -> bool {
    match event {
        ServerMessage::AgentText { text }
        | ServerMessage::Chunk {
            role: tuki_protocol::MessageRole::Agent,
            text,
            ..
        } => !text.is_empty(),
        ServerMessage::Snapshot { role, text, .. } => role == "agent_message" && !text.is_empty(),
        _ => false,
    }
}

impl Thread {
    // A warning does not commit a draft to its provider. Task receipts and
    // interruption markers also render as notices, but belong to existing work.
    pub(in crate::runtime) fn unsent_draft(&self) -> bool {
        self.meta.fields["scheduleStatus"].is_null()
            && self.meta.fields["workflowRunId"].is_null()
            && self.entries.iter().all(|entry| {
                entry.fields["type"] == "notice"
                    && entry.task.is_none()
                    && entry.fields["resumeId"].is_null()
            })
    }

    pub(super) fn is_codex(&self) -> bool {
        matches!(
            tuki_protocol::agent_of(&self.meta.provider),
            "codex" | "registry-codex-acp"
        )
    }

    pub(super) fn fresh_agent(&self) -> bool {
        self.unstarted_agent() && self.outbox.queue.is_empty()
    }

    pub(super) fn unstarted_agent(&self) -> bool {
        self.meta.fields["worktreeProposal"].is_null()
            && self.meta.fields["sessionId"].is_null()
            && self.meta.fields["pendingSession"].is_null()
            && self.unsent_draft()
            && !self.chat.paused
    }

    pub(super) fn initial_model(&self) -> Option<String> {
        if self.live.is_some() || !self.fresh_agent() || !self.meta.fields["setup"].is_null() {
            return None;
        }
        self.meta.fields["initialModel"].as_str().map(str::to_owned)
    }

    pub(in crate::runtime) fn can_prepare_at_launch(&self) -> bool {
        let fields = &self.meta.fields;
        self.live.is_none()
            && self.chat.status == ThreadStatus::Idle
            && self.composer.is_none()
            && fields["archived"] != true
            && fields["running"] != true
            && fields["agentFailure"].is_null()
            && fields["newWorktree"] != true
            && fields["worktreeProposal"].is_null()
            && fields["parentId"].is_null()
            && fields["pendingSession"].is_null()
            && fields["setup"].is_null()
            && fields["scheduleId"].is_null()
            && fields["workflowRunId"].is_null()
            && fields["resumeId"].is_null()
            && self.outbox.queue.is_empty()
            && self.outbox.pending.is_none()
            && !self.chat.paused
            && !self.recovering_prompt()
            && (self.fresh_agent() || fields["sessionId"].is_string())
    }

    pub(in crate::runtime) fn prepare_new(&mut self, hub: &Arc<Hub>) -> Result<()> {
        if self.meta.fields["newWorktree"] == true {
            return Ok(());
        }
        if (matches!(
            tuki_protocol::agent_of(&self.meta.provider),
            "claude" | "codex" | "registry-claude-acp" | "registry-codex-acp"
        ) || self.has_initial_options()
            || self.initial_model().is_some())
            && self.fresh_agent()
            && self.meta.fields["setup"].is_null()
        {
            self.connect(hub)?;
        }
        Ok(())
    }

    pub(in crate::runtime) fn can_abandon(&self) -> bool {
        self.preparing()
            && self.unsent_draft()
            && matches!(
                self.chat.status,
                ThreadStatus::Starting | ThreadStatus::Ready
            )
            && self.outbox.queue.is_empty()
            && self.chat.permissions.is_empty()
            && self.chat.pending_session_changes.is_empty()
    }

    pub(super) fn preparing(&self) -> bool {
        self.chat.fields["preparing"] == true
    }

    pub(super) fn clear_prepared(meta: &mut Value) {
        for key in [
            "sessionId",
            "canList",
            "canTitle",
            "canFork",
            "lastModel",
            "lastModelId",
            "lastMode",
        ] {
            meta[key] = Value::Null;
        }
    }

    pub(in crate::runtime) fn touch_draft(&mut self) {
        if let Some(deadline) = &mut self.warm_until {
            *deadline = Instant::now() + KEEP_WARM;
        }
    }

    fn expire_preparation(&mut self, generation: u64) -> Option<Instant> {
        let deadline = self.warm_until?;
        if self.generation != generation {
            return None;
        }
        if deadline > Instant::now() {
            return Some(deadline);
        }
        if !self.can_abandon() {
            // A pending approval or queued Send still belongs to this connection.
            self.touch_draft();
            return self.warm_until;
        }
        self.disconnect();
        None
    }

    // A newer connection on the same thread owns its own deadline.
    pub(super) fn begin_preparing(&mut self, hub: &Arc<Hub>) {
        self.chat.fields["preparing"] = json!(true);
        let mut deadline = Instant::now() + KEEP_WARM;
        self.warm_until = Some(deadline);
        let hub = Arc::downgrade(hub);
        let id = self.id();
        let generation = self.generation;
        tokio::spawn(async move {
            loop {
                sleep_until(deadline).await;
                let Some(hub) = hub.upgrade() else { return };
                let mut data = hub.data.lock().await;
                let Some(thread) = data.threads.get_mut(&id) else {
                    return;
                };
                if let Some(next) = thread.expire_preparation(generation) {
                    deadline = next;
                    continue;
                }
                if thread.live.is_none() {
                    hub.notify();
                }
                return;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{Store, Threads, mpsc};

    #[test]
    fn only_ordinary_notices_allow_draft_preparation() {
        let mut thread = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"codex"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        thread.notice("Startup warning");
        thread.chat.status = ThreadStatus::Ready;
        thread.chat.fields["preparing"] = json!(true);
        assert!(thread.fresh_agent() && thread.can_abandon());
        for field in ["scheduleStatus", "workflowRunId"] {
            thread.meta.fields[field] = json!("interrupted");
            assert!(!thread.fresh_agent() && !thread.can_abandon());
            thread.meta.fields[field] = Value::Null;
        }
        thread.add(json!({"type":"notice","resumeId":"interrupted"}));
        assert!(!thread.fresh_agent() && !thread.can_abandon());
    }

    #[tokio::test]
    async fn unsent_session_is_live_only_and_expires_without_losing_the_draft() {
        let store = Store::in_memory();
        for provider in ["claude", "codex"] {
            let mut thread = Thread::new(
                json!({"id":provider,"workspace":"project","provider":provider,"draft":"unsent"}),
                vec![],
                Value::Null,
            )
            .unwrap();
            assert!(thread.fresh_agent());
            thread.chat.fields["preparing"] = json!(true);
            thread.warm_until = Some(Instant::now());
            thread.generation = 2;
            let (tx, mut rx) = mpsc::channel(1);
            thread.live = Some(tx);
            thread
                .receive_json(
                    &store,
                    json!({"type":"session","sessionId":"volatile","canFork":true,"canList":false,"canTitle":false,"resumed":false}),
                )
                .await
                .unwrap();
            thread.save(&store).await.unwrap();
            let saved = store.run(Threads).await.unwrap();
            let meta = saved
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["id"] == provider)
                .unwrap();
            assert_eq!(meta["draft"], "unsent");
            assert!(meta["sessionId"].is_null() && meta["canFork"].is_null());
            assert!(rx.try_recv().is_err());
            thread.expire_preparation(1);
            assert_eq!(thread.meta.fields["sessionId"], "volatile");
            thread.touch_draft();
            assert!(thread.expire_preparation(2).is_some());
            thread.warm_until = Some(Instant::now());
            thread.expire_preparation(2);
            assert!(rx.is_closed());
            assert_eq!(thread.chat.status, ThreadStatus::Idle);
            assert!(thread.meta.fields["sessionId"].is_null());
            assert_eq!(thread.meta.draft, "unsent");
        }
    }
}
