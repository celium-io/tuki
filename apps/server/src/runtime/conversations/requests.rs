use super::{Arc, ClientMessage, Hub, Input, Prompt, QueuedPrompt, Result, Thread, now, uuid};
use crate::agent::steering::{Confirmation, Input as Direction};
use tokio::sync::oneshot;

pub(in crate::runtime) struct RowQuestion {
    pub field: String,
    pub hint: String,
    pub request_id: String,
}

impl Thread {
    // A displayed question cannot turn into a new prompt, even after withdrawal
    // or a reconnect that reuses the provider's request ID.
    pub(in crate::runtime) fn row_target(&self) -> Option<(String, Option<RowQuestion>)> {
        if self.meta.fields["archived"] == true || self.composer.is_some() {
            return None;
        }
        if !self.needs_attention(false) {
            if self.meta.fields["turnFailed"] == true
                || self.meta.fields["agentFailure"].is_object()
                || self.meta.fields["quotaPause"].is_object()
                || self.meta.fields["resumeId"].is_string()
                || self.chat.paused
                || self.entries.is_empty()
                || self.meta.fields["organization"].is_object()
            {
                return None;
            }
            return Some((
                format!(
                    "{}-{}-{}-{}",
                    self.archive_revision, self.generation, self.turn, self.outbox_revision
                ),
                None,
            ));
        }
        let [p] = self.chat.permissions.as_slice() else {
            return None;
        };
        if p.fields["type"] != "question"
            || !p.fields["url"].is_null()
            || p.owner.is_some()
            || p.fields["message"].as_str()?.chars().take(101).count() > 100
            || p.fields["message"].as_str()?.trim().is_empty()
        {
            return None;
        }
        let raw = p.fields["schema"].as_str()?;
        if raw.len() > 2048 {
            return None;
        }
        let schema: serde_json::Value = serde_json::from_str(raw).ok()?;
        let fields = schema["properties"].as_object()?;
        let (key, field) = fields.iter().next()?;
        if fields.len() != 1
            || field["type"] != "string"
            || field.as_object()?.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "type" | "title" | "description" | "minLength" | "maxLength"
                )
            })
        {
            return None;
        }
        let hint = [
            field["title"].as_str().unwrap_or(key),
            field["description"].as_str().unwrap_or_default(),
        ]
        .join(" ");
        Some((
            p.alert_id.clone(),
            Some(RowQuestion {
                field: key.clone(),
                hint: hint.trim().into(),
                request_id: p.request_id.clone(),
            }),
        ))
    }

    fn request_index(&self, id: &str, kind: &str) -> Result<usize> {
        self.chat
            .permissions
            .iter()
            .position(|p| p.request_id == id && p.fields["type"] == kind)
            .ok_or_else(|| "This request was already resolved.".into())
    }

    pub(super) fn can_deny_with_note(&self, id: &str, child: bool) -> bool {
        !child && !id.starts_with("host-") && !self.chat.automated_turn && !self.has_active_task()
    }

    pub(in crate::runtime) fn deny_with_note(
        &mut self,
        id: String,
        note: String,
    ) -> Result<Confirmation> {
        let index = self.request_index(&id, "permission")?;
        let request = &self.chat.permissions[index];
        if note.trim().is_empty() || note.encode_utf16().count() > 32000 {
            return Err("Enter a note of up to 32,000 characters.".into());
        }
        if !self.can_deny_with_note(&id, request.owner.is_some()) {
            return Err("This request cannot receive a follow-up note.".into());
        }
        // Never silently select a persistent rejection. Cancellation also denies
        // the operation when the adapter did not offer a one-time rejection.
        let option_id = request.fields["options"]
            .as_array()
            .and_then(|choices| choices.iter().find(|c| c["kind"] == "reject_once"))
            .and_then(|c| c["id"].as_str())
            .map(str::to_owned);
        let (reply, confirmation) = oneshot::channel();
        self.enqueue(Input::Deny {
            turn: self.turn,
            note,
            reply,
            message: ClientMessage::PermissionResponse {
                request_id: id.clone(),
                option_id,
            },
        })?;
        self.chat.permissions.remove(index);
        self.profile.answer(&id);
        Ok(confirmation)
    }

    pub(in crate::runtime) fn respond_permission(
        &mut self,
        request_id: String,
        option_id: Option<String>,
    ) -> Result<()> {
        let index = self.request_index(&request_id, "permission")?;
        let remembered = if let Some(option) = &option_id {
            let choice = self.chat.permissions[index].fields["options"]
                .as_array()
                .and_then(|choices| choices.iter().find(|choice| choice["id"] == *option))
                .ok_or("Invalid permission option.")?;
            matches!(
                choice["kind"].as_str(),
                Some("allow_always" | "reject_always")
            )
        } else {
            false
        };
        self.resolve_request(
            index,
            ClientMessage::PermissionResponse {
                request_id,
                option_id,
            },
        )?;
        self.chat.remembered_choice |= remembered;
        Ok(())
    }

    pub(in crate::runtime) fn check_question(&self, id: &str) -> Result<()> {
        let index = self.request_index(id, "question")?;
        if !self.chat.permissions[index].fields["schema"].is_string() {
            return Err("Only form answers accept files.".into());
        }
        Ok(())
    }

    pub(in crate::runtime) fn answer_files(
        &mut self,
        id: String,
        content: String,
        files: Vec<tuki_protocol::AnswerFile>,
    ) -> Result<()> {
        if !(1..=8).contains(&files.len()) {
            return Err("Attach one to eight files.".into());
        }
        let index = self.request_index(&id, "question")?;
        let schema: serde_json::Value = serde_json::from_str(
            self.chat.permissions[index].fields["schema"]
                .as_str()
                .ok_or("Missing form.")?,
        )?;
        let mut answers: std::collections::BTreeMap<String, serde_json::Value> =
            serde_json::from_str(&content)?;
        for file in files {
            let field = &schema["properties"][&file.field];
            if field["type"] != "string"
                || ["format", "enum", "oneOf", "anyOf"]
                    .iter()
                    .any(|key| !field[*key].is_null())
            {
                return Err("Only free-text answers accept files.".into());
            }
            let path = crate::runtime::attachments::file_path(&self.meta.id, &file.image)?;
            let value = answers
                .entry(file.field)
                .or_insert_with(|| serde_json::Value::String(String::new()));
            let serde_json::Value::String(text) = value else {
                return Err("Invalid text answer.".into());
            };
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(&path.to_string_lossy());
        }
        self.answer_question(id, "accept".into(), Some(serde_json::to_string(&answers)?))
    }

    pub(in crate::runtime) fn answer_question(
        &mut self,
        request_id: String,
        action: String,
        content: Option<String>,
    ) -> Result<()> {
        let index = self.request_index(&request_id, "question")?;
        if action == "accept"
            && let Some(schema) = self.chat.permissions[index].fields["schema"].as_str()
            && !crate::updates::valid_form(Some(schema), content.as_deref())
        {
            return Err("The answer does not match the question schema.".into());
        }
        self.resolve_request(
            index,
            ClientMessage::Answer {
                request_id,
                action,
                content,
            },
        )
    }

    fn resolve_request(&mut self, index: usize, message: ClientMessage) -> Result<()> {
        self.send(message)?;
        let resolved = self.chat.permissions.remove(index);
        self.profile.answer(&resolved.request_id);
        Ok(())
    }
}

impl Hub {
    // The session loop calls this only after the ACP responder accepted the
    // denial. Never block that loop waiting for a steering receipt it must save.
    pub(super) async fn denied(
        self: &Arc<Self>,
        id: &str,
        generation: u64,
        turn: u64,
        note: String,
        reply: oneshot::Sender<std::result::Result<(), &'static str>>,
    ) {
        let mut data = self.data.lock().await;
        let Some(thread) = data
            .threads
            .get_mut(id)
            .filter(|t| t.generation == generation && t.turn == turn)
        else {
            let _ = reply.send(Err("This turn ended before the note could be sent."));
            return;
        };
        let mut direction = Direction {
            turn,
            text: note,
            reply,
            denial: true,
            ticket: None,
        };
        if thread.steering_turn().is_some()
            && let Some(offer) = thread.steering.take()
        {
            match offer.send.send(direction) {
                Ok(()) => {
                    self.notify();
                    return;
                }
                Err(unsent) => direction = unsent,
            }
        }
        let _ = direction
            .reply
            .send(thread.queue_note(self, direction.text).await);
    }
}

impl Thread {
    pub(super) async fn queue_note(
        &mut self,
        hub: &Hub,
        text: String,
    ) -> std::result::Result<(), &'static str> {
        self.outbox_mut().queue.push_front(QueuedPrompt {
            queued_at: Some(now()),
            next_model: None,
            id: uuid(),
            revision: None,
            prompt: Prompt {
                text,
                ..Default::default()
            },
        });
        if self.save(&hub.store).await.is_err() {
            self.outbox_mut().queue.pop_front();
            return Err("The request was denied but the note could not be saved.");
        }
        hub.notify();
        Ok(())
    }
}
