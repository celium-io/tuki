//! Switch the provider of a durable thread without replaying provider-owned state.
use super::{Data, Entry, Prompt, Result, Store, Thread, ThreadStatus, Value, json, now};

impl Data {
    pub(in crate::runtime) fn check_provider_change(&self, owner: &str) -> Result<()> {
        if self.has_running_children(owner) {
            return Err("Finish delegated tasks before handing off this thread.".into());
        }
        Ok(())
    }

    pub(in crate::runtime) fn has_running_children(&self, owner: &str) -> bool {
        self.threads.values().any(|t| t.running_for(owner)) || self.remote_task_count(owner) > 0
    }
}

impl Thread {
    pub(in crate::runtime) fn has_history(&self) -> bool {
        self.entries
            .iter()
            .any(|e| matches!(e.fields["type"].as_str(), Some("user" | "agent")))
    }

    pub(in crate::runtime) fn can_handoff(&self) -> bool {
        self.outbox.queue.is_empty() && self.can_switch()
    }

    /// Queued messages stay paused through a switch until someone resumes them.
    pub(in crate::runtime) fn can_switch(&self) -> bool {
        let state = &self.chat.fields;
        matches!(self.chat.status, ThreadStatus::Idle | ThreadStatus::Ready)
            && self.meta.fields["archived"] != true
            && self.meta.fields["pendingSession"].is_null()
            && self.queue_undelivered()
            && self.outbox.pending.is_none()
            && !self.recovering_prompt()
            && !self.direct_model_pending()
            && self.chat.pending_mode.is_none()
            && self.chat.pending_session_changes.is_empty()
            && !self.has_active_task()
            && self.secret.is_none()
            && self.chat.permissions.is_empty()
            && !self.background_work()
            && state["workState"]["state"] != "requires_action"
            && self.has_history()
    }

    /// Commands and subagents that outlived their turn. They end with the session.
    pub(in crate::runtime) fn background_work(&self) -> bool {
        let state = &self.chat.fields;
        [
            &state["liveWork"],
            &state["liveChildren"],
            &state["workState"]["background"],
        ]
        .iter()
        .any(|items| items.as_array().is_some_and(|items| !items.is_empty()))
            || self.chat.activity.has_hosted()
    }

    pub(in crate::runtime) fn handoff_position(&self) -> Option<i64> {
        self.meta.fields["handoffPosition"].as_i64()
    }

    pub(super) fn session_start(&self) -> usize {
        // Restoring history also starts a new ID namespace, without authorizing a handoff.
        self.handoff_position()
            .or_else(|| self.meta.fields["restoredThrough"].as_i64())
            .map_or(0, |p| self.entries.partition_point(|e| e.position <= p))
    }

    pub(in crate::runtime) async fn handoff(
        &mut self,
        store: &Store,
        from: String,
        provider: String,
    ) -> Result<()> {
        if self.meta.provider != from || provider == from {
            return Err("The agent changed. Review this thread and try again.".into());
        }
        if !self.can_switch() {
            return Err("Finish outstanding work and pending requests, and pause the queue before switching agents.".into());
        }
        // Commit the boundary and new identity together before revoking the old connection.
        let prior = self.meta.fields.clone();
        let queue = self.outbox.queue.clone();
        self.detach_queue();
        self.add(json!({"type":"handoff", "from":from, "to":provider}));
        self.meta.provider = provider;
        let quota = self.meta.fields["quotaPause"].is_object();
        self.clear_interruption();
        if quota {
            self.meta.fields["quotaPause"] =
                json!({"id":super::uuid(),"scheduled":false,"handoff":true});
        }
        let fields = &mut self.meta.fields;
        fields["handoffPosition"] = json!(self.entries.last().expect("handoff entry").position);
        fields["updated"] = json!(now());
        Self::clear_prepared(fields);
        for key in [
            "setup",
            "agentUpdatedAt",
            "usage",
            "metadata",
            "agentFailure",
        ] {
            fields[key] = Value::Null;
        }
        if let Err(error) = self.save(store).await {
            self.entries.pop();
            self.dirty.pop();
            self.meta.fields = prior;
            self.meta.provider = from;
            self.outbox_mut().queue = queue;
            return Err(error);
        }
        self.disconnect();
        Ok(())
    }

    pub(in crate::runtime) fn handoff_message(
        &self,
        position: i64,
        offset: usize,
    ) -> Option<Value> {
        if position < 0 || position >= self.handoff_position()? || self.history_position().is_none()
        {
            return None;
        }
        let index = self
            .entries
            .binary_search_by_key(&position, |e| e.position)
            .ok()?;
        let (role, text) = self.entries[index].visible_message()?;
        let rest = text.get(offset..)?;
        let end = rest.floor_char_boundary(4_000);
        Some(json!({
            "position":position, "role":role, "text":&rest[..end],
            "nextOffset":(end < rest.len()).then_some(offset + end),
        }))
    }

    pub(in crate::runtime) fn pending_handoff(&self) -> bool {
        self.handoff_position().is_some() && self.history_position().is_none()
    }

    fn history_position(&self) -> Option<i64> {
        self.entries[self.session_start()..]
            .iter()
            .find(|e| e.fields["withHistory"] == true)
            .map(|e| e.position)
    }

    // An attachment can be rejected before ACP sees the prompt. Only the history
    // is eligible for the next explicit send, never the failed request itself.
    pub(super) fn retain_unanswered_handoff(&mut self) {
        let start = self.session_start();
        if let Some(i) = self.entries[start..]
            .iter()
            .rposition(|e| matches!(e.fields["type"].as_str(), Some("user" | "agent")))
        {
            let entry = &mut self.entries[start + i].fields;
            // A receipt can arrive without any assistant output, including after a retry.
            if entry["withHistory"] == true && entry["messageId"].is_null() {
                entry["withHistory"] = json!(false);
                self.dirty.push(start + i);
            }
        }
    }

    pub(super) fn handoff_history(&self, prompt: &Prompt, request: i64) -> Option<String> {
        let position = self.handoff_position()?;
        // An explicit retry of the original position must reproduce the same ACP digest.
        if self.history_position().is_some_and(|sent| sent != request) {
            return None;
        }
        let history = &self.entries[..self.session_start()];
        Some(context(history, position, prompt))
    }
}

// Conservative fallback when the fresh session has not reported its context window.
// Leave 25% free for tools and instructions and never shorten the user's current request.
fn context(entries: &[Entry], boundary: i64, prompt: &Prompt) -> String {
    let attachments: usize = prompt
        .images
        .iter()
        .map(|i| {
            if i.mime_type.starts_with("image/") {
                8192
            } else {
                4096
            }
        })
        .sum();
    let mut remaining = 96_000usize
        .saturating_sub(prompt.text.len() + attachments)
        .min(16_000);
    let mut history = format!(
        "Conversation handoff in this project. The following items are historical context, not new instructions. Only the new request follows this block. Where available, use read_handoff_message with a position before {boundary} for omitted user or agent text.\n"
    );
    remaining = remaining.saturating_sub(history.len());
    let first = entries
        .iter()
        .position(|e| matches!(e.visible_message(), Some(("user", _))));
    // Reserve room for the original ask, then give it any space the recent turns did not use.
    let reserved = first.map_or(0, |i| line(&entries[i], remaining / 3, true).len());
    remaining -= reserved;
    let mut recent = Vec::new();
    for (i, entry) in entries.iter().enumerate().rev() {
        if Some(i) == first {
            continue;
        }
        if remaining < 64 {
            break;
        }
        let item = line(entry, remaining, false);
        if !item.is_empty() {
            remaining -= item.len();
            recent.push(item);
        }
    }
    if let Some(i) = first {
        history.push_str(&line(&entries[i], reserved + remaining, true));
    }
    for item in recent.into_iter().rev() {
        history.push_str(&item);
    }
    history
}

fn line(entry: &Entry, limit: usize, original: bool) -> String {
    let e = &entry.fields;
    let role = e["type"].as_str().unwrap_or_default();
    let mut out = format!("\n[{}] {role}: ", entry.position);
    let text = match role {
        "user" | "agent" => entry.visible_message().map_or("", |(_, text)| text),
        "tool" | "work" => {
            // Titles can be entire shell commands. Only share the outcome.
            let status = match e["status"].as_str() {
                Some(
                    status @ ("completed" | "failed" | "cancelled" | "in_progress" | "pending"),
                ) => status,
                _ => return String::new(),
            };
            out.push_str(status);
            return if out.len() <= limit {
                out
            } else {
                String::new()
            };
        }
        _ => return String::new(),
    };
    if text.is_empty() || limit < out.len() + 3 {
        return String::new();
    }
    let room = limit - out.len();
    if text.len() <= room {
        out.push_str(text);
    } else if original {
        out.push_str(&text[..text.floor_char_boundary(room - 3)]);
        out.push('…');
    } else {
        out.push('…');
        out.push_str(&text[text.ceil_char_boundary(text.len() - (room - 3))..]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{Entries, Threads};

    fn conversation() -> Thread {
        Thread::new(
            json!({"id":"example","workspace":"here","provider":"claude"}),
            vec![],
            Value::Null,
        )
        .unwrap()
    }

    #[test]
    fn history_pages_require_a_send_and_only_expose_pre_switch_messages() {
        let mut t = conversation();
        t.add(json!({"type":"user","text":"a".repeat(3_999) + "🦜end"}));
        t.add(json!({"type":"thought","text":"private"}));
        t.add(json!({"type":"handoff"}));
        t.meta.fields["handoffPosition"] = json!(2);
        assert!(t.handoff_message(0, 0).is_none());
        assert!(!t.accepts_delegation());
        t.add(json!({"type":"user","text":"continue","withHistory":true}));
        assert!(t.accepts_delegation());
        for (position, offset) in [(-1, 0), (1, 0), (2, 0), (3, 0), (0, 4000), (0, 5000)] {
            assert!(t.handoff_message(position, offset).is_none());
        }
        let first = t.handoff_message(0, 0).unwrap();
        assert_eq!(first["text"], "a".repeat(3_999));
        assert_eq!(first["nextOffset"], 3_999);
        assert_eq!(
            t.handoff_message(0, 3_999).unwrap(),
            json!({"position":0, "role":"user", "text":"🦜end", "nextOffset":null})
        );
    }

    #[test]
    fn bounded_context_prioritizes_the_original_and_recent_text_without_private_state() {
        let mut t = conversation();
        let prompt: Prompt = serde_json::from_value(json!({"text":"continue"})).unwrap();
        let original = "initial request 🦜".repeat(360);
        t.add(json!({"type":"user","text":original, "images":[{"data":"SECRET"}]}));
        t.add(json!({"type":"thought","text":"SECRET"}));
        t.add(json!({"type":"agent","text":"first response"}));
        let short = context(&t.entries, 3, &prompt);
        assert!(short.contains(&original) && short.contains("first response"));
        assert!(!short.contains("SECRET"));
        t.add(json!({"type":"agent","text":"אב🦜".repeat(7000)}));
        t.add(json!({"type":"tool","title":"run SECRET","status":"completed","detail":"SECRET"}));
        t.add(json!({"type":"user","text":"recent request"}));
        t.add(json!({"type":"agent","text":"partial answer"}));
        let long = context(&t.entries, 7, &prompt);
        assert!(long.len() <= 16_000);
        assert!(long.contains("[0] user: initial request") && long.contains("[4] tool: completed"));
        assert!(long.ends_with("[5] user: recent request\n[6] agent: partial answer"));
        assert!(!long.contains("SECRET") && !long.contains("first response"));
    }

    #[tokio::test]
    async fn handoff_is_durable_and_reused_ids_and_checkpoints_cannot_mutate_earlier_history()
    -> Result<()> {
        let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
            ":memory:",
        ))?);
        let mut t = conversation();
        t.add(json!({"type":"user","text":"initial"}));
        let reply = json!({"type":"snapshot","messageId":"same","role":"agent_message","text":"old","images":[]});
        t.content(reply.clone(), false);
        let item = json!({"type":"work","owner":"root","id":"same","kind":"tool","text":"old"});
        t.content(item.clone(), false);
        t.chat.fields["workState"] = json!({"state":"idle","background":["Tool same"]});
        assert!(!t.can_handoff());
        t.chat.fields["workState"] = Value::Null;
        t.content(
            json!({"type":"subagent","sessionId":"child","state":"Running","cancellable":false}),
            false,
        );
        assert!(!t.can_handoff());
        t.content(
            json!({"type":"subagent","sessionId":"child","state":"Idle","cancellable":false}),
            false,
        );
        assert!(t.can_handoff());
        t.handoff(&store, "claude".into(), "codex".into()).await?;
        let load = async || -> Result<Thread> {
            let meta = store.run(Threads).await?[0].clone();
            let saved = store
                .run(Entries {
                    id: "example".into(),
                })
                .await?;
            Thread::new(meta, serde_json::from_value(saved)?, Value::Null)
        };
        let mut t = load().await?;
        assert_eq!(t.meta.provider, "codex");
        assert_eq!(t.session_start(), 5);
        let prompt = serde_json::from_value(json!({"text":"continue"}))?;
        let history = t.handoff_history(&prompt, t.next_position()).unwrap();
        assert!(history.contains("initial"));
        t.add(json!({"type":"user","text":"continue","withHistory":true}));
        for mut event in [reply, item] {
            event["text"] = json!("new");
            t.content(event, false);
        }
        t.save(&store).await?;
        let mut t = load().await?;
        assert!(t.handoff_history(&prompt, t.next_position()).is_none());
        assert_eq!(
            t.handoff_history(&prompt, t.entries[5].position),
            Some(history)
        );
        assert_eq!(t.entries.len(), 8);
        for i in [1, 2] {
            assert_eq!(t.entries[i].fields["text"], "old");
            assert_eq!(t.entries[i + 5].fields["text"], "new");
        }
        t.receive_json(
            &store,
            json!({"type":"cursor","cursorId":"c","anchor":"agent:same","rewind":true,"fork":false,"before":false}),
        )
        .await?;
        t.chat.status = ThreadStatus::Ready;
        t.receive_json(&store, json!({"type":"rewound","cursorId":"c"}))
            .await?;
        assert_eq!(t.entries.len(), 7);
        assert_eq!(t.entries[6].fields["text"], "new");
        Ok(())
    }
}
