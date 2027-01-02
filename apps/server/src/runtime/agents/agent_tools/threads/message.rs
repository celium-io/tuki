//! A viewer can release one live MCP call. The call keeps the arguments and
//! rechecks its original grant under the mutation lock before staging anything.
use super::{Arc, Caller, Contract, Data, Hub, Result, Task, Thread, Value, check_target, start};
use crate::runtime::project_grants::Operation;
use crate::runtime::{Duration, delegation, uuid};
use serde::Deserialize;
use tokio::{sync::oneshot, time::Instant};
use tuki_protocol::{AgentMessageRequest, AgentMessages};

const EXPIRED: &str = "This agent message request expired or was already answered.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Send {
    thread_id: String,
    message: String,
    #[serde(default)]
    attachment_ids: Vec<String>,
    output_schema: Option<Contract>,
    target_provider: Option<String>,
    target_handoff_position: Option<i64>,
}

pub(in crate::runtime) struct Approval {
    pub(in crate::runtime) request: AgentMessageRequest,
    deadline: Instant,
    reply: Option<oneshot::Sender<Answer>>,
}

struct Answer {
    approve: bool,
    saved: Option<oneshot::Sender<bool>>,
}

impl Thread {
    pub(in crate::runtime) fn clear_message_request(&mut self) {
        if let Some(pending) = self.message_approval.take() {
            self.profile.answer(&pending.request.request_id);
        }
    }

    pub(in crate::runtime) fn answer_agent_message(
        &mut self,
        id: &str,
        approve: bool,
        remember: bool,
    ) -> Result<Option<oneshot::Receiver<bool>>> {
        let pending = self
            .message_approval
            .as_mut()
            .filter(|a| a.request.request_id == id && a.deadline > Instant::now())
            .ok_or(EXPIRED)?;
        if remember && (!approve || pending.request.remember_for.is_none()) {
            return Err("This action cannot be remembered.".into());
        }
        let (saved, result) = oneshot::channel();
        pending
            .reply
            .take()
            .ok_or(EXPIRED)?
            .send(Answer {
                approve,
                saved: remember.then_some(saved),
            })
            .map_err(|_| EXPIRED)?;
        Ok(remember.then_some(result))
    }
}

impl Send {
    fn target<'a>(&self, hub: &Hub, d: &'a Data, caller: &Caller) -> Result<&'a Thread> {
        caller.check_launch(d)?;
        let source = &d.threads[&caller.id];
        if !delegation::valid_message(&self.message) {
            return Err(format!(
                "Enter a message of up to {} characters.",
                delegation::MAX_TASK_CHARS
            )
            .into());
        }
        if let Some(contract) = &self.output_schema {
            contract.check()?;
        }
        for id in &self.attachment_ids {
            if !source.uploads.iter().any(|file| file.id == *id) {
                return Err("Unknown or expired upload.".into());
            }
        }
        let t = d.task_target(&caller.id, &self.thread_id)?;
        if !hub.available_provider(d, &t.meta.provider) {
            return Err("Choose an enabled agent.".into());
        }
        if !self.attachment_ids.is_empty() {
            t.check_attachment_target(
                self.target_provider
                    .as_deref()
                    .ok_or("Choose the destination agent.")?,
                self.target_handoff_position,
            )?;
        }
        check_target(t, &caller.id)?;
        t.check_task_idle()?;
        Ok(t)
    }

    pub(super) async fn run(self, hub: &Arc<Hub>, caller: &Caller) -> Result<Value> {
        let mut d = hub.data.lock().await;
        let owner = &caller.id;
        let mut save = None;
        let t = self.target(hub, &d, caller)?;
        let source = &d.threads[owner];
        let scope = if self.attachment_ids.is_empty()
            && self.output_schema.is_none()
            && source.meta.workspace == t.meta.workspace
        {
            d.project_scope(
                source,
                Operation::Message {
                    target: self.thread_id.clone(),
                    recipient: t.meta.provider.clone(),
                    installation: d.account_revision(&t.meta.provider),
                },
            )
        } else {
            None
        };
        match crate::runtime::preferences::agent_messages(&d.preferences) {
            AgentMessages::Off => return Err("Agent messages are off on this host.".into()),
            AgentMessages::Automatic => {}
            AgentMessages::OnRequest if scope.as_ref().is_some_and(|s| d.has_grant(s)) => {}
            AgentMessages::OnRequest => {
                let destination = |t: &Thread| {
                    (
                        t.generation,
                        t.turn,
                        t.handoff_position(),
                        t.meta.provider.clone(),
                        t.meta.workspace.clone(),
                        t.meta.fields["title"].clone(),
                        t.task_revision.clone(),
                    )
                };
                let expected = destination(t);
                let id = uuid();
                let source = &d.threads[owner];
                if source.message_approval.is_some() {
                    return Err("Finish the pending agent message first.".into());
                }
                let request = AgentMessageRequest {
                    remember_for: scope.as_ref().map(|_| source.meta.provider.clone()),
                    request_id: id.clone(),
                    target_id: self.thread_id.clone(),
                    title: t.meta.fields["title"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                    provider: t.meta.provider.clone(),
                    message: self.message.clone(),
                    attachments: self
                        .attachment_ids
                        .iter()
                        .map(|id| {
                            let file = &source
                                .uploads
                                .iter()
                                .find(|f| f.id == *id)
                                .expect("validated upload")
                                .image;
                            format!(
                                "{} ({})",
                                file.name.as_deref().unwrap_or("Attachment"),
                                file.mime_type
                            )
                        })
                        .collect(),
                    output_schema: self
                        .output_schema
                        .as_ref()
                        .map(serde_json::to_string_pretty)
                        .transpose()?,
                };
                let (tx, rx) = oneshot::channel();
                let deadline = Instant::now() + Duration::from_secs(45);
                let source = d.thread(owner)?;
                source
                    .profile
                    .workspace_wait(&id, tuki_protocol::ActivityKind::Approval);
                source.message_approval = Some(Approval {
                    request,
                    deadline,
                    reply: Some(tx),
                });
                drop(d);
                hub.notify();
                // A disconnected MCP request may drop this future at any time.
                let weak = Arc::downgrade(hub);
                let thread = owner.clone();
                let ticket = id.clone();
                tokio::spawn(async move {
                    tokio::time::sleep_until(deadline).await;
                    if let Some(hub) = weak.upgrade()
                        && let Some(t) = hub.data.lock().await.threads.get_mut(&thread)
                        && t.message_approval
                            .as_ref()
                            .is_some_and(|a| a.request.request_id == ticket)
                    {
                        t.clear_message_request();
                        hub.notify();
                    }
                });
                let answer = rx.await;
                d = hub.data.lock().await;
                let source = d.thread(owner)?;
                // A mode change or revocation clears the ticket even if a reply
                // already arrived. Switching back cannot restore it.
                if !source
                    .message_approval
                    .as_ref()
                    .is_some_and(|a| a.request.request_id == id)
                {
                    return Err(EXPIRED.into());
                }
                source.clear_message_request();
                hub.notify();
                if Instant::now() >= deadline {
                    return Err(EXPIRED.into());
                }
                let answer = answer.map_err(|_| EXPIRED)?;
                if !answer.approve {
                    return Err("Agent message declined.".into());
                }
                if destination(self.target(hub, &d, caller)?) != expected {
                    return Err("The destination changed. Review a new request.".into());
                }
                if let Some(saved) = answer.saved {
                    let scope = scope.ok_or(EXPIRED)?;
                    if !scope.matches(&d, &d.threads[owner]) {
                        return Err(EXPIRED.into());
                    }
                    save = Some((scope, saved));
                }
            }
        }
        let images = self
            .attachment_ids
            .iter()
            .map(|id| {
                let mut image = d.threads[owner]
                    .uploads
                    .iter()
                    .find(|f| f.id == *id)
                    .expect("validated upload")
                    .image
                    .clone();
                image.name = None;
                image
            })
            .collect();
        let id = d
            .thread(&self.thread_id)?
            .stage_task(
                &hub.store,
                owner,
                Task {
                    message: self.message,
                    model: None,
                    contract: self.output_schema,
                    group_id: None,
                },
                images,
                None,
            )
            .await?;
        // A failed send must never leave a reusable authorization. Once staged,
        // keep the approved message even if saving future access fails.
        if let Some((scope, saved)) = save {
            let ok = d.remember_grant(&hub.store, scope, true).await.is_ok();
            if !ok {
                d.thread(owner)?.notice(
                    "Message accepted once. Tuki could not save the approval for future messages.",
                );
            }
            let _ = saved.send(ok);
            hub.notify();
        }
        d.thread(owner)?
            .uploads
            .retain(|file| !self.attachment_ids.contains(&file.id));
        let receipt = start(hub, d.thread(&self.thread_id)?, owner, &id).await;
        let watch = d.thread(owner)?.track_results([id.clone()]);
        hub.watch_tasks(caller.clone(), vec![id], watch, None);
        Ok(receipt)
    }
}
