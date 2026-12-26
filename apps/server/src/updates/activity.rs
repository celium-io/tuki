//! Each session maintains its own routed messages and compaction summaries.
use super::{ServerMessage, Updates, acp, media, metadata, plain, v2, wire_name};
use tuki_protocol::{MetadataPatch, PromptImage};

#[derive(Default)]
pub(super) struct Participants {
    sender: Option<acp::SessionId>,
    recipient: Option<acp::SessionId>,
    source: Option<acp::MessageId>,
    target: Option<acp::MessageId>,
}

impl Participants {
    fn label(&self) -> String {
        fn endpoint(session: &Option<acp::SessionId>, message: &Option<acp::MessageId>) -> String {
            let name = session.as_ref().map_or("Agent", |s| &s.0);
            match message {
                Some(id) => format!("{name} / {id}"),
                None => name.to_owned(),
            }
        }
        format!(
            "{} \u{2192} {}",
            endpoint(&self.sender, &self.source),
            endpoint(&self.recipient, &self.target)
        )
    }
}

#[derive(Default)]
struct Body {
    text: String,
    files: Vec<PromptImage>,
}

impl Body {
    fn push(&mut self, block: acp::ContentBlock) {
        if let Some(file) = media(&block) {
            self.files.push(file);
        } else {
            self.text.push_str(&plain(block));
        }
    }
}

#[derive(Default)]
pub(super) struct Compaction {
    status: Option<String>,
    summary: Body,
    error: Option<String>,
}

impl Compaction {
    fn snapshot(
        &self,
        owner: Option<String>,
        id: String,
        metadata: Option<MetadataPatch>,
    ) -> ServerMessage {
        ServerMessage::Activity {
            plan_entries: None,
            compaction_status: self.status.clone(),
            owner,
            id: format!("compact:{id}"),
            title: self.status.as_ref().map_or_else(
                || "Context compaction".into(),
                |status| format!("Context compaction - {status}"),
            ),
            text: self.error.as_ref().unwrap_or(&self.summary.text).clone(),
            attachments: Some(if self.error.is_some() {
                vec![]
            } else {
                self.summary.files.clone()
            }),
            append: false,
            metadata,
        }
    }
}

impl Updates {
    pub(crate) fn compaction(&mut self, update: v2::schema::CompactionUpdate) -> ServerMessage {
        let id = update.compaction_id.to_string();
        let state = self.compactions.entry(id.clone()).or_default();
        if !update.status.is_undefined() {
            state.status = update.status.take().map(wire_name);
        }
        update.error.update_to(&mut state.error);
        if !update.summary.is_undefined() {
            state.summary = Body::default();
            for part in update.summary.take().into_iter().flatten() {
                if let v2::schema::ContentBlock::Skill(skill) = part {
                    state.summary.text.push_str(&format!("/{}", skill.name));
                } else if let Ok(block) = serde_json::from_value(serde_json::json!(part)) {
                    state.summary.push(block);
                }
            }
        }
        state.snapshot(self.owner.clone(), id, metadata(update.meta))
    }

    pub(super) fn compaction_chunk(&mut self, chunk: acp::CompactionSummaryChunk) -> ServerMessage {
        let id = chunk.compaction_id.to_string();
        let state = self.compactions.entry(id.clone()).or_default();
        state.summary.push(chunk.content);
        state.snapshot(self.owner.clone(), id, None)
    }

    pub(super) fn directed(&mut self, msg: acp::SessionMessage) -> ServerMessage {
        let participants = self
            .participants
            .entry(msg.message_id.to_string())
            .or_default();
        msg.sender_session_id.update_to(&mut participants.sender);
        msg.recipient_session_id
            .update_to(&mut participants.recipient);
        msg.sender_message_id.update_to(&mut participants.source);
        msg.recipient_message_id.update_to(&mut participants.target);
        let append = msg.content.is_undefined();
        let mut body = Body::default();
        for block in msg.content.take().into_iter().flatten() {
            body.push(block);
        }
        ServerMessage::Activity {
            plan_entries: None,
            compaction_status: None,
            id: format!("message:{}", msg.message_id),
            owner: self.owner.clone(),
            title: participants.label(),
            metadata: metadata(msg.meta),
            attachments: (!append).then_some(body.files),
            text: body.text,
            append,
        }
    }

    pub(super) fn directed_chunk(&self, chunk: acp::SessionMessageChunk) -> ServerMessage {
        let mut body = Body::default();
        body.push(chunk.content);
        ServerMessage::Activity {
            plan_entries: None,
            compaction_status: None,
            id: format!("message:{}", chunk.message_id),
            owner: self.owner.clone(),
            title: self
                .participants
                .get(&chunk.message_id.to_string())
                .map_or_else(|| "Agent message".into(), Participants::label),
            metadata: None,
            attachments: (!body.files.is_empty()).then_some(body.files),
            text: body.text,
            append: true,
        }
    }
}
