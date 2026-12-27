//! Release only completed, resumable sessions. A closed viewer says nothing
//! about the agent's work. Check its own idle report and Tuki's work together.
use super::{
    Arc, Data, Duration, Hub, Result, Thread, ThreadStatus, predictions::Prediction, uuid,
};
use tokio::time::Instant;
use tuki_protocol::{ConfigOption, IdleAgent, IdleAgentReview};

const LIMIT: Duration = Duration::from_secs(15 * 60);

pub(super) struct Resume {
    provider: String,
    session: String,
    pub(super) options: Vec<ConfigOption>,
}

#[derive(PartialEq, Eq)]
struct Candidate {
    thread: IdleAgent,
    since: Instant,
    generation: u64,
    turn: u64,
    tools: Option<String>,
}

pub(in crate::runtime) struct Review {
    revision: String,
    candidates: Vec<Candidate>,
}

impl Thread {
    pub(in crate::runtime) fn reset_idle_timer(&mut self) {
        self.idle_since = None;
    }

    fn idle(&self) -> bool {
        let c = &self.chat;
        self.live.is_some()
            && self.prompt_receipts
            && c.status == ThreadStatus::Ready
            // v2 emits TurnEnded on idle, but omits a redundant WorkState
            // when neither background nor attention has ever been reported.
            && (c.fields["workState"].is_null() || c.fields["workState"]["state"] == "idle")
            && self.meta.fields["hasLocalTurn"] == true
            && self.meta.fields["sessionId"].is_string()
            && self.meta.fields["pendingSession"].is_null()
            && self.meta.fields["quotaPause"].is_null()
            && !self.release_after_run
            && self.warm_until.is_none()
            && !self.schedule_active()
            && !self.needs_attention(false)
            && self.secret.is_none()
            && !self.has_active_task()
            && !self.retrying
            && !self.resuming
            && !self.recovering_prompt()
            && self.outbox.pending.is_none()
            && self.outbox.queue.is_empty()
            && !self.direct_model_pending()
            && c.configured
            && c.pending_settings == 0
            && c.pending_mode.is_none()
            && c.next_model.is_none()
            && c.pending_providers.is_none()
            && c.pending_listing.is_none()
            && !matches!(
                c.prediction,
                Prediction::Running { .. } | Prediction::Pending
            )
            && c.options
                .iter()
                .filter(|o| o.id == "mode")
                .all(|o| crate::agent::is_review_mode(&o.value))
            && !crate::agent::duplicate_modes(&c.options)
            && self.uploads.is_empty()
            && self.board_binding.strong_count() == 0
    }

    fn granted(&self) -> bool {
        self.chat.remembered_choice
            || self.chat.fields["browserAccess"] == true
            || self
                .chat
                .workspace_tools
                .iter()
                .chain(&self.chat.pending_workspace_tools)
                .any(|access| access.enabled)
    }

    fn release_agent(&mut self) {
        let resume = Resume {
            provider: self.meta.provider.clone(),
            session: self.meta.fields["sessionId"].as_str().unwrap().to_owned(),
            options: self.chat.options.clone(),
        };
        self.disconnect();
        self.idle_resume = Some(resume);
    }

    // Keep these only in memory and only for the exact session we released.
    pub(super) fn resume_settings(&self) -> Option<Vec<ConfigOption>> {
        self.idle_resume
            .as_ref()
            .filter(|r| {
                self.meta.provider == r.provider
                    && self.meta.fields["sessionId"] == r.session
                    && self.meta.fields["pendingSession"].is_null()
            })
            .map(|r| r.options.clone())
    }
}

impl Data {
    fn idle_agents(&mut self, now: Instant, automatic: bool) -> Vec<Candidate> {
        let mut agents = Vec::new();
        for (id, thread) in &mut self.threads {
            if automatic && thread.granted() {
                continue;
            }
            if thread.live.is_none() || self.predictions.viewed(id) || !thread.idle() {
                thread.idle_since = None;
                continue;
            }
            let since = *thread.idle_since.get_or_insert(now);
            if automatic && now.duration_since(since) < LIMIT {
                continue;
            }
            if thread.unfinished_entries() {
                thread.idle_since = None;
                continue;
            }
            agents.push(Candidate {
                thread: IdleAgent {
                    id: id.clone(),
                    title: thread.meta.fields["title"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                    granted: thread.granted(),
                },
                since,
                generation: thread.generation,
                turn: thread.turn,
                tools: thread
                    .chat
                    .workspace_tools
                    .as_ref()
                    .or(thread.chat.pending_workspace_tools.as_ref())
                    .map(|a| a.revision.clone()),
            });
        }
        agents.retain(|c| {
            if self.has_running_children(&c.thread.id) {
                if let Some(t) = self.threads.get_mut(&c.thread.id) {
                    t.idle_since = None;
                }
                false
            } else {
                true
            }
        });
        agents.sort_unstable_by(|a, b| a.thread.id.cmp(&b.thread.id));
        agents
    }

    pub(in crate::runtime) fn review_idle_agents(&mut self) -> (Review, IdleAgentReview) {
        let candidates = self.idle_agents(Instant::now(), false);
        let revision = uuid();
        let reply = IdleAgentReview {
            revision: revision.clone(),
            threads: candidates.iter().map(|c| c.thread.clone()).collect(),
        };
        (
            Review {
                revision,
                candidates,
            },
            reply,
        )
    }

    pub(in crate::runtime) fn disconnect_idle_agents(
        &mut self,
        review: Option<Review>,
        revision: &str,
    ) -> Result<()> {
        let Some(review) = review.filter(|r| {
            r.revision == revision && r.candidates == self.idle_agents(Instant::now(), false)
        }) else {
            return Err("The idle agents changed. Review them again.".into());
        };
        self.release_agents(review.candidates);
        Ok(())
    }

    fn release_agents(&mut self, candidates: Vec<Candidate>) {
        for candidate in candidates {
            if let Some(t) = self.threads.get_mut(&candidate.thread.id) {
                t.release_agent();
            }
        }
    }
}

impl Hub {
    pub(in crate::runtime) fn start_idle_checks(self: &Arc<Self>) {
        let hub = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let Some(hub) = hub.upgrade() else { return };
                let mut data = hub.data.lock().await;
                let agents = data.idle_agents(Instant::now(), true);
                if !agents.is_empty() {
                    data.release_agents(agents);
                    drop(data);
                    hub.notify();
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use tuki_protocol::WorkspaceTools;

    fn connected() -> Data {
        let mut data = Data::default();
        let mut t = Thread::new(json!({"id":"example","workspace":"here","provider":"claude","sessionId":"same","hasLocalTurn":true}), vec![], Value::Null).unwrap();
        t.chat.status = ThreadStatus::Ready;
        t.chat.configured = true;
        t.prompt_receipts = true;
        t.live = Some(tokio::sync::mpsc::channel(1).0);
        data.threads.insert(t.id(), t);
        data
    }

    #[test]
    fn automatic_release_requires_fifteen_unviewed_minutes_without_grants() {
        let mut data = connected();
        let start = Instant::now();
        let tick = Duration::from_secs(30);
        assert!(data.idle_agents(start, true).is_empty());
        assert!(data.idle_agents(start + LIMIT - tick, true).is_empty());
        let viewer = Arc::new(());
        data.predictions.viewing(&viewer, vec!["example".into()]);
        assert!(data.idle_agents(start + LIMIT, true).is_empty());
        drop(viewer);
        assert!(data.idle_agents(start + LIMIT + tick, true).is_empty());
        let now = start + LIMIT * 2 + tick;
        assert_eq!(data.idle_agents(now, true).len(), 1);
        data.threads.get_mut("example").unwrap().chat.fields["browserAccess"] = json!(true);
        assert!(data.idle_agents(now, true).is_empty());
        let t = data.threads.get_mut("example").unwrap();
        t.chat.fields["browserAccess"] = json!(false);
        t.chat.pending_workspace_tools = Some(WorkspaceTools {
            revision: "one".into(),
            enabled: true,
        });
        assert!(data.idle_agents(now, true).is_empty());
        data.threads
            .get_mut("example")
            .unwrap()
            .set_workspace_tools("one", false)
            .unwrap();
        assert!(data.idle_agents(now, true).is_empty());
        let agents = data.idle_agents(now + LIMIT, true);
        data.release_agents(agents);
        let t = &data.threads["example"];
        assert!(t.live.is_none());
        assert!(t.resume_settings().is_some());
    }

    #[test]
    fn remembered_choices_keep_a_session_alive() {
        for kind in ["allow_always", "reject_always", "allow_once"] {
            let mut data = connected();
            let t = data.threads.get_mut("example").unwrap();
            let (tx, _rx) = tokio::sync::mpsc::channel(1);
            t.live = Some(tx);
            t.chat.permissions.push(serde_json::from_value(json!({"requestId":"request","type":"permission","options":[{"id":"option","kind":kind}]})).unwrap());
            assert!(!t.idle());
            t.respond_permission("request".into(), Some("option".into()))
                .unwrap();
            assert_eq!(t.granted(), kind != "allow_once");
            t.disconnect();
            assert!(!t.granted());
        }
    }

    #[test]
    fn work_and_pending_changes_block_even_an_explicit_release() {
        let mut data = connected();
        let t = data.threads.get_mut("example").unwrap();
        assert!(t.idle());
        t.prompt_receipts = false;
        assert!(!t.idle());
        t.prompt_receipts = true;
        t.chat.fields["workState"] = json!({"state":"idle","background":["build"]});
        assert!(!t.idle());
        t.chat.fields["workState"] = json!({"state":"requires_action"});
        assert!(!t.idle());
        t.chat.fields["workState"] = Value::Null;
        t.chat.pending_settings = 1;
        assert!(!t.idle());
        t.chat.pending_settings = 0;
        t.outbox
            .queue
            .push_back(serde_json::from_value(json!({"text":"next"})).unwrap());
        assert!(!t.idle());
        t.outbox.queue.clear();
        let (review, reply) = data.review_idle_agents();
        assert_eq!(reply.threads.len(), 1);
        let mut child = Thread::new(
            json!({"id":"child","workspace":"here","provider":"claude"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        child
            .prepare_task("example", "test".into(), vec![])
            .unwrap();
        data.threads.insert(child.id(), child);
        assert!(
            data.disconnect_idle_agents(Some(review), &reply.revision)
                .is_err()
        );
        assert!(data.threads["example"].live.is_some());
        assert!(data.review_idle_agents().1.threads.is_empty());
    }
}
