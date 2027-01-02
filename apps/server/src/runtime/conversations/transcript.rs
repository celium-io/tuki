use super::{
    Entry, Thread, ThreadStatus, Value, agent_tools, apply_metadata, array, child_messages, json,
    merge, metadata,
};
use agent_tools::secrets::redact_text;

pub(super) fn redact_replacement(m: &mut Value) -> usize {
    let mut remaining = 0;
    if let Some(Value::String(text)) = m.get_mut("text") {
        redact_text(text, 0, &mut remaining);
    }
    remaining
}

pub(super) fn append_text(target: &mut Value, delta: &Value, remaining: &mut usize) {
    let text = delta.as_str().unwrap_or_default();
    if !target.is_string() {
        *target = Value::String(String::new());
    }
    if let Value::String(current) = target {
        let previous = current.len();
        current.push_str(text);
        redact_text(current, previous, remaining);
    }
}

/// Text an agent sent again for an earlier message while it compacts.
#[derive(Default)]
pub(super) struct Repeat {
    seen: String,
    done: bool,
}

fn cancel_unfinished(row: &mut Value, session_ended: bool) -> bool {
    if (row["type"] == "tool" || (session_ended && row["type"] == "work"))
        && matches!(
            row["status"].as_str(),
            Some("in_progress" | "running" | "pending")
        )
    {
        row["status"] = json!("cancelled");
        if row["type"] == "work" {
            row["cancellable"] = json!(false);
        }
        return true;
    }
    false
}

impl Thread {
    // A missing final update must not leave a spinner in saved history.
    // ACP work and terminals can outlive a turn, but not their session.
    pub(super) fn cancel_open_tools(&mut self, session_ended: bool) {
        for (index, entry) in self.entries.iter_mut().enumerate().rev() {
            if !session_ended && entry.fields["type"] == "user" {
                break;
            }
            if cancel_unfinished(&mut entry.fields, session_ended) {
                self.dirty.push(index);
            }
        }
    }

    // Providers may re-use every remote ID after a handoff.
    fn last_in_session(&self, matches: impl Fn(&Value) -> bool) -> Option<usize> {
        let start = self.session_start();
        self.entries[start..]
            .iter()
            .rposition(|e| matches(&e.fields))
            .map(|i| start + i)
    }

    fn message_index(&self, message_id: &Value, role: &str) -> Option<usize> {
        // A fresh turn may reuse a provider's message ID. Never splice new
        // text into a completed task, or a task into an older conversation.
        self.last_in_session(|e| e["messageId"] == *message_id && e["type"] == role)
            .filter(|&i| {
                self.entries[i].task.is_none() && self.active_marker().is_none_or(|start| i > start)
            })
    }

    // Compacting can stream earlier messages again under their original IDs.
    // Hold text back only while it repeats what that message already says.
    fn repeats(&mut self, i: usize, m: &mut Value) -> bool {
        let compacting = self.chat.status == ThreadStatus::Working
            && !m["messageId"].is_null()
            && self
                .last_in_session(|e| e["type"] == "user")
                .filter(|&turn| i < turn)
                .is_some_and(|turn| {
                    self.entries[turn].fields["text"]
                        .as_str()
                        .is_some_and(|text| text.split_whitespace().next() == Some("/compact"))
                        || self.entries[turn..].iter().any(|e| {
                            e.fields["id"]
                                .as_str()
                                .is_some_and(|id| id.starts_with("compact:"))
                        })
                });
        if !compacting {
            return false;
        }
        let entry = &self.entries[i];
        let repeat = self.repeats.entry(entry.position).or_default();
        if repeat.done {
            return false;
        }
        repeat.seen.push_str(m["text"].as_str().unwrap_or_default());
        let text = entry.fields["text"].as_str().unwrap_or_default();
        let files = m["images"]
            .as_array()
            .is_some_and(|files| !files.is_empty());
        if !files && text.starts_with(&repeat.seen) {
            repeat.done = text.len() == repeat.seen.len();
            return true;
        }
        // The agent is adding to this message. Return what was held back.
        repeat.done = true;
        m["text"] = json!(std::mem::take(&mut repeat.seen));
        false
    }

    /// Keep text that only looked like the start of a repeated message.
    pub(super) fn settle_repeats(&mut self) {
        for (position, repeat) in std::mem::take(&mut self.repeats) {
            if repeat.done || repeat.seen.is_empty() {
                continue;
            }
            if let Ok(i) = self.entries.binary_search_by_key(&position, |e| e.position) {
                let entry = &mut self.entries[i];
                append_text(
                    &mut entry.fields["text"],
                    &json!(repeat.seen),
                    &mut entry.masked_remaining,
                );
                self.dirty.push(i);
            }
        }
    }

    pub(super) fn content(&mut self, m: Value, importing: bool) {
        self.record_content(m, importing, None);
    }

    pub(super) fn record_content(
        &mut self,
        mut m: Value,
        importing: bool,
        event: Option<&tuki_protocol::ServerMessage>,
    ) {
        if importing {
            cancel_unfinished(&mut m, true);
        }
        let Some(kind) = m["type"].as_str().map(str::to_owned) else {
            return;
        };
        if !importing && self.chat.status == ThreadStatus::Working && m["owner"].is_null() {
            let entries = if kind == "plan" {
                m["entries"].as_array()
            } else {
                m["planEntries"].as_array()
            };
            if let Some(entries) = entries {
                let key = format!(
                    "{}:{}:{}",
                    self.meta.fields["sessionId"],
                    self.active_task.as_deref().unwrap_or(""),
                    m["id"]
                );
                self.sync_plan(key, entries);
            }
        }
        if kind == "subagent" {
            let children = array(&mut self.chat.fields["liveChildren"]);
            children.retain(|key| *key != m["sessionId"]);
            if !importing
                && (m["cancellable"] == true
                    || matches!(
                        m["state"].as_str(),
                        Some("Running" | "Needs attention" | "Cancelling")
                    )
                    || m["background"]
                        .as_array()
                        .is_some_and(|items| !items.is_empty()))
            {
                children.push(m["sessionId"].clone());
            }
        }
        if kind == "media" && m["role"] == "user" && !importing {
            return;
        }
        let mut index = None;
        match kind.as_str() {
            // A full v2 replay announces current checkpoints. The import
            // buffer only reaches here after the agent completes the replay.
            "cursor" => {
                let cursors = array(&mut self.chat.fields["cursors"]);
                if let Some(cursor) = cursors.iter_mut().find(|c| c["cursorId"] == m["cursorId"]) {
                    metadata::merge_patch(cursor, &mut m);
                    merge(cursor, &m);
                } else {
                    metadata::resolve_new(&mut m);
                    cursors.push(m)
                }
                return;
            }
            "sessionTitle" | "sessionInfo" => {
                apply_metadata(&mut self.meta.fields, &m);
                if self.meta.fields["customTitle"] != true
                    && (kind == "sessionTitle" || m["titleChanged"] == true)
                {
                    let title = m["title"].as_str().map(|s| s.replace('`', ""));
                    self.update_title(
                        title
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or("New thread"),
                    );
                }
                if m["timeChanged"] == true {
                    self.meta.fields["agentUpdatedAt"] = m["updatedAt"].clone();
                }
                return;
            }
            "snapshot" => {
                let role = match m["role"].as_str() {
                    Some("agent_message") => "agent",
                    Some("user_message") => "user",
                    _ => "thought",
                };
                m["type"] = json!(role);
                let matched = self.message_index(&m["messageId"], role).or_else(|| {
                    if role == "user"
                        && !self.prompt_receipts
                        && self.chat.status == ThreadStatus::Working
                        && !importing
                    {
                        self.message_index(&Value::Null, role)
                    } else {
                        None
                    }
                });
                if let Some(i) = matched {
                    if !importing && m["contentChanged"] != false {
                        if role == "agent" && self.chat.status == ThreadStatus::Working {
                            self.last_action_denied = false;
                        }
                        self.profile.observe(&m, self.entries[i].position);
                    }
                    let side_prompt =
                        role == "user" && self.side_context(self.entries[i].position).is_some();
                    // The agent can normalize the active prompt and omit its files.
                    // Keep the exact local blocks for editing, while accepting metadata.
                    let echo = role == "user"
                        && !importing
                        && self.chat.status == ThreadStatus::Working
                        && self.last_in_session(|e| e["type"] == "user") == Some(i);
                    let entry = &mut self.entries[i];
                    entry.fields["messageId"] = m["messageId"].take();
                    apply_metadata(&mut entry.fields, &m);
                    // A provider echo includes the historical block. Keep the local prompt intact.
                    if m["contentChanged"] != false
                        && !echo
                        && !side_prompt
                        // The adapter may echo absolute paths in place of uploaded or unsupported media.
                        && !(role == "user" && entry.fields["images"].as_array().is_some_and(|images| !images.is_empty()))
                        && entry.fields["withHistory"] != true
                        && entry.fields["taskId"].is_null()
                    {
                        entry.masked_remaining = redact_replacement(&mut m);
                        if role == "user"
                            && (entry.fields["text"] != m["text"]
                                || entry.fields["images"]
                                    .as_array()
                                    .into_iter()
                                    .flatten()
                                    .ne(m["images"].as_array().into_iter().flatten()))
                        {
                            entry.fields["promptChanged"] = json!(true);
                        }
                        if entry.fields["startedSuggestions"].is_array()
                            && entry.fields["text"] != m["text"]
                        {
                            entry.fields["suggestionsChanged"] = json!(true);
                        }
                        entry.fields["text"] = m["text"].take();
                        entry.fields["images"] = m["images"].take();
                    }
                    self.dirty.push(i);
                    return;
                }
            }
            "agentText" | "thought" | "chunk" | "userText" => {
                let role = match kind.as_str() {
                    "agentText" => "agent",
                    "userText" => "user",
                    "chunk" => m["role"].as_str().unwrap_or("thought"),
                    _ => "thought",
                }
                .to_owned();
                if role == "user" && !importing {
                    if !self.prompt_receipts
                        && self.chat.status == ThreadStatus::Working
                        && let Some(i) = self.last_in_session(|e| e["type"] == "user")
                        && self.entries[i].fields["messageId"].is_null()
                    {
                        self.entries[i].fields["messageId"] = m["messageId"].clone();
                        self.dirty.push(i)
                    }
                    return;
                }
                m["type"] = json!(role);
                if kind == "chunk" {
                    index = self.message_index(&m["messageId"], &role)
                } else if self.entries[self.session_start()..]
                    .last()
                    .is_some_and(|e| e.task.is_none() && e.fields["type"] == role)
                {
                    index = Some(self.entries.len() - 1)
                }
            }
            "childText" | "childMessage" | "subagent" => {
                index = self.last_in_session(|e| {
                    e["type"] == "subagent" && e["sessionId"] == m["sessionId"]
                });
                if kind != "subagent" && index.is_none() {
                    return;
                }
            }
            "planDeclined" => {
                if let Some(i) = self.last_in_session(|e| {
                    e["type"] == "work"
                        && e["kind"] == "tool"
                        && e["owner"] == m["owner"]
                        && e["id"] == m["id"]
                }) {
                    self.entries[i].fields["declinedPlan"] = m["text"].take();
                    self.entries[i].fields["childPlan"] = json!(m["child"] == true);
                    self.dirty.push(i);
                } else {
                    // Some adapters send only the permission, without an initial tool update.
                    self.add(
                        json!({"type":"work","kind":"tool","owner":m["owner"],"id":m["id"],
                        "title":"Plan","status":"declined","declinedPlan":m["text"],"childPlan":m["child"] == true,
                        "text":"","attachments":[],"cancellable":false}),
                    );
                }
                return;
            }
            "work" => {
                let key = json!([m["owner"], m["kind"], m["id"]]);
                let live = array(&mut self.chat.fields["liveWork"]);
                live.retain(|k| k != &key);
                // Tools and terminals can outlast the turn without a cancel grant.
                if !importing && (m["cancellable"] == true || m["status"] == "in_progress") {
                    live.push(key);
                }
                index = self.last_in_session(|e| {
                    e["type"] == "work"
                        && e["owner"] == m["owner"]
                        && e["kind"] == m["kind"]
                        && e["id"] == m["id"]
                });
            }
            "activity" => {
                index = self.last_in_session(|e| {
                    e["type"] == "activity" && e["id"] == m["id"] && e["owner"] == m["owner"]
                })
            }
            "tool" | "plan" => {
                index = self
                    .last_in_session(|e| {
                        e["type"] == "user"
                            || (e["type"] == kind && (kind == "plan" || e["id"] == m["id"]))
                    })
                    .filter(|i| self.entries[*i].fields["type"] != "user")
            }
            "media" | "visual" | "extension" => (),
            _ => return,
        }
        if kind == "chunk"
            && !importing
            && let Some(i) = index
            && self.repeats(i, &mut m)
        {
            return;
        }
        if !importing && (kind != "snapshot" || m["contentChanged"] != false) {
            // A status update replaces a row in place, possibly before newer
            // progress text. The final action follows event order.
            if self.chat.status == ThreadStatus::Working
                && (m["owner"].is_null() || m["owner"] == self.meta.fields["sessionId"])
            {
                match m["type"].as_str() {
                    Some("tool" | "work") => {
                        self.last_action_denied =
                            m["status"] == "failed" && m["reviewDenial"].is_string()
                    }
                    Some("agent" | "plan" | "visual") => self.last_action_denied = false,
                    _ => {}
                }
            }
            let position = index.map_or_else(|| self.next_position(), |i| self.entries[i].position);
            if let Some(event) = event {
                self.profile
                    .observe_edits(position, event, &self.meta.workspace);
            }
            // Root approvals have no owner. Normalize the v2 root tool for the
            // recorder only, preserving the original session on its work card.
            if kind == "work" && m["owner"] == self.meta.fields["sessionId"] {
                let owner = m["owner"].take();
                self.profile.observe(&m, position);
                m["owner"] = owner;
            } else {
                self.profile.observe(&m, position);
            }
        }
        // Compaction timing is transient. Both tool kinds also drive edit summaries.
        if kind == "activity"
            && let Some(fields) = m.as_object_mut()
        {
            fields.remove("compactionStatus");
        }
        if let Some(i) = index {
            let Entry {
                fields: e,
                masked_remaining,
                child_masks,
                ..
            } = &mut self.entries[i];
            if e["startedSuggestions"].is_array()
                && m["text"].as_str().is_some_and(|s| !s.is_empty())
            {
                e["suggestionsChanged"] = json!(true);
            }
            if matches!(kind.as_str(), "work" | "activity" | "subagent") {
                metadata::merge_patch(e, &mut m);
            }
            match kind.as_str() {
                "childMessage" | "childText" => child_messages::apply(e, &mut m, child_masks),
                "activity" if m["append"] != true => {
                    *masked_remaining = redact_replacement(&mut m);
                    merge(e, &m)
                }
                "chunk" | "activity" => {
                    let files_key = if kind == "activity" {
                        e["title"] = m["title"].take();
                        "attachments"
                    } else {
                        "images"
                    };
                    append_text(&mut e["text"], &m["text"], masked_remaining);
                    if let Some(files) = m[files_key].as_array_mut() {
                        array(&mut e[files_key]).append(files);
                    }
                }
                "work" => {
                    for field in ["terminalId", "toolKind", "reviewDenial"] {
                        if m.get(field).is_none() {
                            e.as_object_mut().unwrap().remove(field);
                        }
                    }
                    merge(e, &m)
                }
                "tool" | "plan" | "subagent" => {
                    if kind == "tool" && m.get("reviewDenial").is_none() {
                        e.as_object_mut().unwrap().remove("reviewDenial");
                    }
                    merge(e, &m)
                }
                _ => append_text(&mut e["text"], &m["text"], masked_remaining),
            }
            self.dirty.push(i)
        } else {
            let remaining = redact_replacement(&mut m);
            metadata::resolve_new(&mut m);
            // ACP replay gives us the session's last activity, not a send time.
            // Keep the receipt time for stale checks on suggestions and comments.
            if importing && matches!(m["type"].as_str(), Some("user" | "agent")) {
                m["timeUnknown"] = json!(true);
            }
            self.add(m);
            self.entries
                .last_mut()
                .expect("entry was added")
                .masked_remaining = remaining;
        }
        if !importing
            && matches!(
                kind.as_str(),
                "work" | "subagent" | "childMessage" | "childText"
            )
        {
            self.chat.activity.observe(
                &self.entries[index.unwrap_or(self.entries.len() - 1)],
                matches!(kind.as_str(), "childText" | "childMessage"),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn organization_review_expires_only_when_the_displayed_title_changes() {
        let mut thread = Thread::new(
            json!({"id":"chat","workspace":"project","provider":"agent","title":"Orchid"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let original = thread.organization_revision.clone();
        thread.content(json!({"type":"sessionTitle","title":" `Orchid` "}), false);
        assert_eq!(thread.organization_revision, original);
        thread.content(
            json!({"type":"sessionInfo","titleChanged":true,"title":"Plum"}),
            false,
        );
        let renamed = thread.organization_revision.clone();
        assert_ne!(renamed, original);
        thread.rename("Orchid".into()).unwrap();
        assert_ne!(thread.organization_revision, renamed);
        assert_ne!(thread.organization_revision, original);
        let custom = thread.organization_revision.clone();
        thread.content(json!({"type":"sessionTitle","title":"Gold"}), false);
        assert_eq!(thread.organization_revision, custom);
    }

    #[test]
    fn changed_replies_cannot_reassign_launch_receipts() {
        for update in [
            json!({"type":"snapshot","role":"agent_message","messageId":"reply","text":"1. Parks\n2. Routes"}),
            json!({"type":"agentText","text":" and rivers"}),
        ] {
            let mut thread = Thread::new(
                json!({"id":"chat","workspace":"project","provider":"codex"}),
                vec![],
                Value::Null,
            )
            .unwrap();
            let original = "1. Routes\n2. Parks";
            thread.add(json!({"type":"agent","messageId":"reply","text":original,"startedSuggestions":[{"line":1,"threadId":"created"}]}));
            thread.content(json!({"type":"snapshot","role":"agent_message","messageId":"reply","text":original}),false);
            assert!(thread.entries[0].fields["suggestionsChanged"].is_null());
            thread.content(update, false);
            assert_eq!(thread.entries[0].fields["suggestionsChanged"], true);
        }
    }

    #[test]
    fn replayed_work_does_not_keep_a_thread_active() {
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"codex"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let work = json!({"type":"work","owner":"root","kind":"terminal","id":"build",
            "status":"in_progress","cancellable":false,"text":"","attachments":[]});
        t.content(work.clone(), true);
        assert!(!t.background_work());
        assert_eq!(t.entries[0].fields["status"], "cancelled");
        t.content(work, false);
        assert!(t.background_work());
        t.cancel_open_tools(false);
        assert_eq!(t.entries[0].fields["status"], "in_progress");
        t.disconnect();
        assert!(!t.background_work());
        assert_eq!(t.entries[0].fields["status"], "cancelled");
    }

    fn compacting(prompt: &str) -> Thread {
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"codex"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        t.add(json!({"type":"user","text":"Review"}));
        t.add(json!({"type":"agent","messageId":"old","text":"prior result"}));
        t.add(json!({"type":"user","text":prompt}));
        t.chat.status = ThreadStatus::Working;
        t
    }
    fn chunk(id: &str, text: &str) -> Value {
        json!({"type":"chunk","role":"agent","messageId":id,"text":text})
    }

    #[test]
    fn compaction_keeps_one_copy_of_a_repeated_message() {
        for (prompt, compacts) in [
            ("/compact", false),
            ("/compact the plan", false),
            ("Go on", true),
        ] {
            let mut t = compacting(prompt);
            if compacts {
                t.content(
                    json!({"type":"activity","id":"compact:run","title":"Compacting","text":""}),
                    false,
                );
            }
            t.content(chunk("old", "prior "), false);
            t.content(chunk("old", "result"), false);
            t.content(chunk("new", "Summary"), false);
            t.settle_repeats();
            assert_eq!(t.entries[1].fields["text"], "prior result", "{prompt}");
            assert_eq!(t.entries.last().unwrap().fields["text"], "Summary");
        }
    }

    #[test]
    fn text_that_is_not_a_repeat_always_survives_compaction() {
        // A different ending returns the text that was held back.
        let mut t = compacting("/compact");
        t.content(chunk("old", "prior "), false);
        t.content(chunk("old", "findings"), false);
        assert_eq!(t.entries[1].fields["text"], "prior resultprior findings");
        // So does a repeat that never finishes.
        let mut t = compacting("/compact");
        t.content(chunk("old", "prior"), false);
        assert_eq!(t.entries[1].fields["text"], "prior result");
        t.settle_repeats();
        assert_eq!(t.entries[1].fields["text"], "prior resultprior");
        // More text after a full repeat continues the message.
        let mut t = compacting("/compact");
        t.content(chunk("old", "prior result"), false);
        t.content(chunk("old", ", continued"), false);
        t.settle_repeats();
        assert_eq!(t.entries[1].fields["text"], "prior result, continued");
        // Without compaction there is nothing to tell a repeat from new text.
        let mut t = compacting("Go on");
        t.content(chunk("old", "prior result"), false);
        assert_eq!(t.entries[1].fields["text"], "prior resultprior result");
    }

    #[test]
    fn only_the_matching_tool_keeps_the_declined_plan_across_updates() {
        let mut thread = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"claude"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let failure = |owner: &str| {
            json!({"type":"work","owner":owner,"kind":"tool","id":"plan",
            "title":"Approve Plan","status":"failed","text":"Details","attachments":[],"cancellable":false})
        };
        thread.content(failure("child"), false);
        thread.content(
            json!({"type":"planDeclined","owner":"main","child":false,"id":"plan","text":"# Review"}),
            false,
        );
        thread.content(failure("main"), false);
        assert_eq!(thread.entries.len(), 2);
        assert!(thread.entries[0].fields.get("declinedPlan").is_none());
        assert_eq!(thread.entries[0].fields["status"], "failed");
        assert_eq!(thread.entries[1].fields["declinedPlan"], "# Review");
        assert_eq!(thread.entries[1].fields["text"], "Details");
        thread.content(json!({"type":"planDeclined","owner":"child","id":"plan","child":true,"text":"# Child plan"}),false);
        assert_eq!(thread.entries[0].fields["childPlan"], true);
        assert!(thread.entries[0].plan_version().is_none());
        assert!(thread.entries[1].plan_version().is_some());
    }

    #[test]
    fn checklist_replacement_keeps_only_current_steps_for_review() {
        let mut thread = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"claude"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let plan = |items: Value| {
            json!({"type":"activity","id":"plan:a","title":"Plan",
            "text":"Plan text","planEntries":items,"append":false})
        };
        let steps = json!([{"content":"Inspect","status":"pending","priority":"high"}]);
        thread.content(plan(steps.clone()), true);
        assert_eq!(
            thread.entries[0].fields["planEntries"], steps,
            "retain structured steps"
        );
        thread.content(plan(json!([])), false);
        assert_eq!(thread.entries.len(), 1);
        assert_eq!(thread.entries[0].fields["planEntries"], json!([]));
    }

    #[test]
    fn a_fresh_session_cannot_overwrite_restored_history_or_share_it_as_a_handoff() {
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"claude","restoredThrough":3}),
            vec![
                json!({"position":0,"type":"tool","id":"same","detail":"old"}),
                json!({"position":3,"type":"agent","text":"saved"}),
            ],
            Value::Null,
        )
        .unwrap();
        t.content(json!({"type":"agentText","text":"new"}), false);
        t.content(json!({"type":"tool","id":"same","detail":"current"}), false);
        assert_eq!(t.entries.len(), 4);
        assert_eq!(t.entries[0].fields["detail"], "old");
        assert_eq!(t.entries[1].fields["text"], "saved");
        assert_eq!(t.entries[2].fields["text"], "new");
        assert_eq!(t.entries[3].fields["detail"], "current");
        assert!(!t.pending_handoff());
    }

    #[test]
    fn attachment_echo_keeps_local_files_and_receives_metadata() {
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"codex"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let file = json!({"name":"rain.csv","mimeType":"text/csv","data":"","stored":{"id":"file","size":2}});
        t.add(json!({"type":"user","text":"Inspect","images":[file]}));
        t.chat.status = ThreadStatus::Working;
        t.content(
            json!({"type":"snapshot","role":"user_message","messageId":"prompt",
            "text":"Inspect /host/private/rain.csv","images":[],"metadata":{"set":{"revision":1}}}),
            false,
        );
        let local = &t.entries[0].fields;
        assert_eq!(local["messageId"], "prompt");
        assert_eq!(local["metadata"]["revision"], 1);
        assert_eq!(local["text"], "Inspect");
        assert_eq!(local["images"][0], file);
    }

    #[test]
    fn handoff_keeps_echo_metadata_and_scopes_children_and_activities_to_the_new_session() {
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"codex"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let activity = |owner: &str, text: &str| {
            json!({
                "type":"activity","owner":owner,"id":"shared","text":text,"append":true
            })
        };
        let child = |background: Vec<&str>| {
            json!({
                "type":"subagent","sessionId":"same","state":"Idle","background":background,"cancellable":false
            })
        };
        t.add(json!({"type":"user","messageId":"prompt","text":"old"}));
        t.content(child(vec![]), false);
        t.content(activity("root", "original"), false);
        t.add(json!({"type":"handoff"}));
        t.meta.fields["handoffPosition"] = json!(3);
        let image = json!({"mimeType":"image/png","data":"AQ=="});
        t.add(json!({"type":"user","text":"continue","images":[image],"withHistory":true}));
        t.chat.status = ThreadStatus::Working;
        t.content(
            json!({"type":"snapshot","role":"user_message","messageId":"prompt",
            "text":"history + continue","images":[],"metadata":{"set":{"revision":1}}}),
            false,
        );
        assert_eq!(t.entries[0].fields["text"], "old");
        let local = &t.entries[4].fields;
        assert_eq!(local["messageId"], "prompt");
        assert_eq!(local["metadata"]["revision"], 1);
        assert_eq!(local["text"], "continue");
        assert_eq!(local["images"][0], image);
        let output = json!({"type":"childMessage","sessionId":"same","messageId":"m",
            "role":"agent","text":"reply","append":true});
        t.content(output.clone(), false);
        assert!(t.entries[1].fields["messages"].is_null());
        t.content(child(vec!["in progress"]), false);
        t.content(output, false);
        assert_eq!(t.entries[5].fields["messages"][0]["text"], "reply");
        assert_eq!(t.chat.fields["liveChildren"], json!(["same"]));
        t.content(child(vec![]), false);
        assert_eq!(t.chat.fields["liveChildren"], json!([]));
        t.content(activity("root", "new"), false);
        t.content(activity("same", "worker"), false);
        t.content(activity("root", "!"), false);
        assert_eq!(t.entries[2].fields["text"], "original");
        assert_eq!(t.entries[6].fields["text"], "new!");
        assert_eq!(t.entries[7].fields["text"], "worker");
    }
}
