use super::{
    Arc, ClientMessage, Hub, Prompt, Result, Thread, ThreadStatus, Value, agent_tools, json,
    predictions,
};
use crate::agent::steering::{Confirmation, Input as Direction};
use crate::agent::submission::{Pending, Receipt};
use tokio::sync::oneshot;

pub(super) enum DirectionOutcome {
    Delivered,
    KeepPaused,
    Discard,
}

pub(in crate::runtime) enum Input {
    Control(ClientMessage),
    StopWork(String),
    Deny {
        message: ClientMessage,
        turn: u64,
        note: String,
        reply: oneshot::Sender<std::result::Result<(), &'static str>>,
    },
    Prompt {
        prompt: Prompt,
        history: Option<String>,
        position: i64,
        retry: Option<Pending>,
    },
}

impl Thread {
    pub(in crate::runtime) fn steering_turn(&self) -> Option<&str> {
        let offer = self.steering.as_ref()?;
        (self.live.is_some()
            && self.outbox.steering_id.is_none()
            && self.chat.status == ThreadStatus::Working
            && self.chat.permissions.is_empty()
            && self.github_approval.is_none()
            && self.message_approval.is_none()
            && self.site_request.is_none()
            && self.secret.is_none()
            && !self.chat.automated_turn
            && !self.has_active_task()
            && !offer.send.is_closed())
        .then_some(offer.turn.as_str())
    }

    pub(in crate::runtime) fn steer(&mut self, turn: &str, text: String) -> Result<Confirmation> {
        if self.steering_turn() != Some(turn) {
            return Err("This turn is no longer available to steer.".into());
        }
        if text.trim().is_empty() || text.encode_utf16().count() > 32000 {
            return Err("Enter a direction of up to 32,000 characters.".into());
        }
        self.send_direction(text, None)
    }

    pub(super) fn send_direction(
        &mut self,
        text: String,
        ticket: Option<String>,
    ) -> Result<Confirmation> {
        let (reply, response) = oneshot::channel();
        self.steering
            .take()
            .expect("checked steering offer")
            .send
            .send(Direction {
                denial: false,
                ticket,
                turn: self.turn,
                text,
                reply,
            })
            .map_err(|_| "This turn has ended.")?;
        Ok(response)
    }

    // A normal in-flight prompt also has a saved key. Only recovery requires
    // the user to decide separately when to resume queued work.
    pub(in crate::runtime) fn recovering_prompt(&self) -> bool {
        self.retrying || self.chat.fields["uncertainPrompt"].is_string()
    }

    pub(in crate::runtime) fn resolve_prompt(
        &mut self,
        hub: &Arc<Hub>,
        ticket: &str,
        retry: bool,
    ) -> Result<()> {
        if self.busy() || self.chat.fields["uncertainPrompt"] != ticket {
            return Err("This prompt is no longer awaiting a decision.".into());
        }
        if retry && self.direct_model_pending() {
            return Err(tuki_protocol::WorkspaceErrorCode::ModelPending.into());
        }
        self.chat.paused = !self.outbox.queue.is_empty();
        if !retry {
            self.retain_unanswered_handoff();
            self.outbox.pending = None;
            self.saved_outbox = None;
            self.chat.fields["uncertainPrompt"] = Value::Null;
            return Ok(());
        }
        let pending = self.outbox.pending.as_ref().ok_or("Unknown prompt")?;
        if self.meta.fields["sessionId"] != pending.session
            || self.meta.fields["pendingSession"].is_object()
        {
            return Err("Cannot retry this prompt in a different session.".into());
        }
        self.retrying = true;
        let result = self.connect(hub);
        if result.is_err() || self.live.is_none() {
            self.retrying = false;
        }
        result
    }

    pub(super) fn retry(&mut self) -> Result<()> {
        let pending = self.outbox.pending.as_ref().ok_or("Unknown prompt")?;
        let entry = self
            .pending_user()
            .ok_or("The original prompt is unavailable.")?;
        let automated = !predictions::typed(&entry.fields);
        let prompt = serde_json::from_value(entry.fields.clone())?;
        self.enqueue(Input::Prompt {
            history: self.handoff_history(&prompt, pending.position),
            prompt: self.outgoing_prompt(prompt, pending.position),
            position: pending.position,
            retry: Some(pending.clone()),
        })?;
        self.profile.start(pending.position, None);
        self.meta.fields["running"] = json!(true);
        self.meta
            .fields
            .as_object_mut()
            .unwrap()
            .remove("turnFailed");
        self.begin_work();
        self.chat.start_turn(automated);
        self.chat.fields["uncertainPrompt"] = Value::Null;
        Ok(())
    }
}

impl Hub {
    pub(super) async fn record_prompt(
        &self,
        id: &str,
        generation: u64,
        receipt: Receipt,
    ) -> Result<()> {
        let mut data = self.data.lock().await;
        let t = data.thread(id)?;
        if generation != t.generation {
            return Err("Session disconnected.".into());
        }
        let sending = matches!(receipt, Receipt::Sending(_));
        let rejected = matches!(receipt, Receipt::Rejected);
        let mut binding = None;
        let previous = match receipt {
            Receipt::Steerable(offer) => {
                if t.chat.status == ThreadStatus::Working && !offer.send.is_closed() {
                    t.steering = Some(offer);
                    self.notify();
                }
                return Ok(());
            }
            Receipt::Refused(input) => {
                if let Some(ticket) = input.ticket {
                    t.finish_direction(&self.store, &ticket, DirectionOutcome::KeepPaused)
                        .await?;
                    self.notify();
                }
                // A refusal can arrive in the same read as the turn ending.
                // Save the follow-up before releasing that ordered callback.
                let result = if input.denial
                    && t.turn == input.turn
                    && t.chat.status == ThreadStatus::Working
                {
                    t.queue_note(self, input.text).await
                } else {
                    Err("The agent did not accept this direction.")
                };
                let _ = input.reply.send(result);
                return Ok(());
            }
            Receipt::Steered(input) => {
                if t.turn != input.turn || t.chat.status != ThreadStatus::Working {
                    return Ok(());
                }
                let mut text = input.text;
                agent_tools::secrets::redact_text(&mut text, 0, &mut 0);
                // A direction is part of the original turn. A second user
                // prompt here would split tool updates and alter resume targets.
                t.add(json!({"type":"notice","steered":true,"text":text}));
                let saved = if let Some(ticket) = input.ticket {
                    t.finish_direction(&self.store, &ticket, DirectionOutcome::Delivered)
                        .await
                } else {
                    t.save(&self.store).await
                };
                saved.map_err(|_| {
                    "Tuki could not save this direction. Check what ran before sending it again."
                })?;
                self.notify();
                let _ = input.reply.send(Ok(()));
                return Ok(());
            }
            Receipt::ChangedSettings(position) | Receipt::UnavailableFolder(position) => {
                t.profile.reject();
                let reason = if matches!(receipt, Receipt::UnavailableFolder(_)) {
                    "Your message was not sent. Check the queue before resuming."
                } else {
                    "The agent changed settings on reconnect. Check the model and approval mode before resuming the queue."
                };
                return t.hold_unsent(&self.store, position, reason).await.map_err(|_| {
                    "Tuki could not save the paused message. Keep this window open and check the queue.".into()
                });
            }
            Receipt::NotSent => {
                // Preserve any earlier delivery ticket. The following terminal
                // event saves the retraction with the existing error handling.
                t.profile.reject();
                return Ok(());
            }
            Receipt::Sending(pending) => {
                if t.meta.fields["sessionId"] != pending.session
                    || t.outbox.pending.as_ref().is_some_and(|old| old != &pending)
                {
                    t.profile.reject();
                    return Err("Prompt no longer belongs to this session.".into());
                }
                // A resume reply can be followed by a changed configuration
                // before dispatch. Keep the original settings for a paused retry.
                t.idle_resume = None;
                t.prompt_receipts = true;
                t.outbox.pending.replace(pending)
            }
            Receipt::Accepted(mut message_id) => {
                agent_tools::secrets::redact_text(&mut message_id, 0, &mut 0);
                let pending = t.outbox.pending.as_ref().ok_or("Unknown prompt")?;
                let i = t
                    .entries
                    .iter()
                    .rposition(|e| e.fields["type"] == "user" && e.position == pending.position)
                    .ok_or("Missing user message")?;
                if t.entries[t.session_start()..].iter().any(|e| {
                    e.fields["type"] == "user"
                        && e.fields["messageId"] == message_id
                        && e.position != pending.position
                }) {
                    return Err("Agent reused a message ID for a different prompt.".into());
                }
                let fields = t.entries[i]
                    .fields
                    .as_object_mut()
                    .ok_or("Invalid user message")?;
                binding = Some((i, fields.insert("messageId".into(), json!(message_id))));
                t.dirty.push(i);
                t.outbox.pending.take()
            }
            Receipt::Rejected | Receipt::Cancelled => {
                // Neither authorizes retry, even if saving fails. A cancelled
                // request can already have produced output before its receipt.
                if matches!(receipt, Receipt::Rejected) {
                    t.profile.reject();
                }
                t.outbox.pending = None;
                None
            }
        };
        t.saved_outbox = None;
        if t.save(&self.store).await.is_err() {
            // The error handler saves the disconnected thread. Undo the failed
            // transaction first so it cannot publish a phantom key or receipt.
            t.outbox.pending = previous;
            if sending {
                // The adapter waits for this write before transmitting.
                t.profile.reject();
            }
            if let Some((i, old_id)) = binding {
                let fields = t.entries[i].fields.as_object_mut().expect("user message");
                fields.remove("messageId");
                if let Some(old_id) = old_id {
                    fields.insert("messageId".into(), old_id);
                }
            }
            // A database error can include private row data. Report only
            // what is known about delivery at this point in the handshake.
            let message = if sending {
                "Tuki did not send this attempt because it could not save the message details."
            } else if rejected {
                "The agent rejected the message. Tuki could not save that decision."
            } else if t.outbox.pending.is_some() {
                "Tuki could not save the agent’s confirmation. Check what ran before retrying."
            } else {
                "Tuki could not save the cancellation. Check what ran before retrying."
            };
            return Err(message.into());
        }
        self.notify();
        Ok(())
    }
}
