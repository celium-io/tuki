//! Convert ACP's incremental notifications to complete, displayable updates.

use std::collections::{HashMap, HashSet, hash_map::Entry};

use agent_client_protocol::v1::{Responder, schema as acp};
use tuki_protocol::{
    ConfigChoice, ConfigOption, PermissionOption, PlanEntry, ServerMessage, SlashCommand,
};

use agent_client_protocol::v2;
mod activity;
pub(super) fn unique_option_ids<'a>(mut ids: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = HashSet::new();
    ids.all(|id| seen.insert(id))
}

pub(super) enum PermissionReply {
    Stable(Responder<acp::RequestPermissionResponse>),
    Preview(
        v2::Responder<v2::schema::RequestPermissionResponse>,
        Option<(tuki_protocol::PermissionPresentation, String)>,
    ),
}
impl PermissionReply {
    fn cancelled(&self) -> bool {
        match self {
            Self::Stable(r) => r.cancellation().is_cancelled(),
            Self::Preview(r, _) => r.cancellation().is_cancelled(),
        }
    }
    pub fn respond(
        self,
        value: acp::RequestPermissionResponse,
    ) -> Result<(), agent_client_protocol::Error> {
        use v2::schema as v;
        match self {
            Self::Stable(r) => r.respond(value),
            Self::Preview(r, _) => {
                let outcome = match value.outcome {
                    acp::RequestPermissionOutcome::Selected(s) => {
                        v::RequestPermissionOutcome::Selected(v::SelectedPermissionOutcome::new(
                            s.option_id.to_string(),
                        ))
                    }
                    _ => v::CancelledPermissionOutcome::new().into(),
                };
                r.respond(v::RequestPermissionResponse::new(outcome))
            }
        }
    }
}

pub(super) enum QuestionReply {
    Stable(Responder<acp::CreateElicitationResponse>),
    Preview(v2::Responder<v2::schema::CreateElicitationResponse>),
}
impl QuestionReply {
    fn respond_with_error(
        self,
        error: agent_client_protocol::Error,
    ) -> Result<(), agent_client_protocol::Error> {
        match self {
            Self::Stable(r) => r.respond_with_error(error),
            Self::Preview(r) => r.respond_with_error(error),
        }
    }
    fn cancelled(&self) -> bool {
        match self {
            Self::Stable(r) => r.cancellation().is_cancelled(),
            Self::Preview(r) => r.cancellation().is_cancelled(),
        }
    }
    pub fn respond(
        self,
        value: acp::CreateElicitationResponse,
    ) -> Result<(), agent_client_protocol::Error> {
        match self {
            Self::Stable(r) => r.respond(value),
            Self::Preview(r) => r.respond(
                serde_json::from_value(serde_json::json!(value))
                    .map_err(agent_client_protocol::Error::into_internal_error)?,
            ),
        }
    }
}

struct PendingPlan {
    owner: String,
    id: String,
    text: String,
}

struct Pending {
    plan: Option<PendingPlan>,
    choices: Vec<acp::PermissionOption>,
    reply: PermissionReply,
}

#[derive(Default)]
pub(super) struct Updates {
    tools: HashMap<acp::ToolCallId, acp::ToolCall>,
    pending: HashMap<String, Pending>,
    pub owner: Option<String>,
    pub terminals: HashMap<String, String>,
    pub linked: HashMap<String, acp::ToolCall>,
    pub urls: HashMap<String, String>,
    forms: HashMap<String, (Option<String>, Option<String>, String)>,
    participants: HashMap<String, activity::Participants>,
    compactions: HashMap<String, activity::Compaction>,
    questions: HashMap<String, QuestionReply>,
    cursors: HashMap<String, (String, bool, Option<v2::schema::CursorCapabilities>)>,
}

impl Updates {
    pub fn child(id: String) -> Self {
        Self {
            owner: Some(id),
            ..Self::default()
        }
    }
    pub fn can_rewind(&self, id: &str) -> bool {
        self.cursors
            .get(id)
            .is_some_and(|(_, _, c)| c.as_ref().is_some_and(|caps| caps.rewind.is_some()))
    }
    pub fn rewound(&mut self, cursor_id: String) -> ServerMessage {
        self.cursors.remove(&cursor_id);
        ServerMessage::Rewound { cursor_id }
    }
    pub fn cursor(&mut self, c: v2::schema::CursorUpdate) -> Option<ServerMessage> {
        use v2::schema::{CursorAnchor as A, CursorAnchorPosition as Position};
        let key = c.cursor_id.to_string();
        let item = match self.cursors.entry(key.clone()) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => {
                let (anchor, position) = match c.anchor? {
                    A::AgentMessage(m) => (format!("agent:{}", m.message_id), m.position),
                    A::UserMessage(m) => (format!("user:{}", m.message_id), m.position),
                    A::AgentThought(m) => (format!("thought:{}", m.message_id), m.position),
                    A::SessionMessage(m) => (format!("message:{}", m.message_id), m.position),
                    A::ToolCall(t) => (format!("tool:{}", t.tool_call_id), t.position),
                    A::Compaction(t) => (format!("compact:{}", t.compaction_id), t.position),
                    _ => return None,
                };
                let before = match position {
                    Position::Before => true,
                    Position::After => false,
                    _ => return None,
                };
                entry.insert((anchor, before, None))
            }
        };
        c.capabilities.update_to(&mut item.2);
        Some(ServerMessage::Cursor {
            metadata: metadata(c.meta),
            cursor_id: key,
            anchor: item.0.clone(),
            before: item.1,
            fork: item.2.as_ref().is_some_and(|caps| caps.fork.is_some()),
            rewind: item.2.as_ref().is_some_and(|caps| caps.rewind.is_some()),
        })
    }
    pub fn message(&mut self, update: acp::SessionUpdate) -> Option<ServerMessage> {
        use acp::SessionUpdate;
        Some(match update {
            SessionUpdate::AgentMessageChunk(chunk) => {
                chunk_message(chunk, tuki_protocol::MessageRole::Agent)?
            }
            SessionUpdate::UserMessageChunk(chunk) => {
                chunk_message(chunk, tuki_protocol::MessageRole::User)?
            }
            SessionUpdate::AgentThoughtChunk(chunk) => {
                chunk_message(chunk, tuki_protocol::MessageRole::Thought)?
            }
            SessionUpdate::PromptSuggestionsUpdate(s) => {
                let mut prompts = Vec::new();
                let mut attachments = Vec::new();
                let mut layouts = Vec::new();
                for suggestion in s.suggestions {
                    if let Some((text, files, layout)) =
                        crate::suggestions::split(suggestion.prompt)
                    {
                        prompts.push(text);
                        attachments.push(files);
                        layouts.push(layout);
                    }
                }
                ServerMessage::Suggestions {
                    prompts,
                    attachments,
                    layouts,
                }
            }
            SessionUpdate::Notice(n) => ServerMessage::Notice {
                failed_session_change: None,
                message: format!(
                    "[{}] {}{}",
                    wire_name(n.severity),
                    n.title,
                    n.description.map(|d| format!(" - {d}")).unwrap_or_default()
                ),
            },
            SessionUpdate::SessionInfoUpdate(info) => {
                let (mut title, mut updated_at) = (None, None);
                let title_changed = !info.title.is_undefined();
                let time_changed = !info.updated_at.is_undefined();
                info.title.update_to(&mut title);
                info.updated_at.update_to(&mut updated_at);
                ServerMessage::SessionInfo {
                    metadata: info.meta.map(tuki_protocol::MetadataPatch::Set),
                    title,
                    updated_at,
                    title_changed,
                    time_changed,
                }
            }
            SessionUpdate::SessionMessage(s) => self.directed(s),
            SessionUpdate::SessionMessageChunk(s) => self.directed_chunk(s),
            SessionUpdate::CompactionUpdate(s) => {
                // V1 always includes a status. V2 permits partial changes.
                self.compaction(serde_json::from_value(serde_json::json!(s)).ok()?)
            }
            SessionUpdate::CompactionSummaryChunk(s) => self.compaction_chunk(s),
            SessionUpdate::PlanUpdate(update) => {
                let entries = match &update.plan {
                    acp::PlanUpdateContent::Items(p) => p
                        .entries
                        .iter()
                        .map(|e| PlanEntry {
                            content: e.content.clone(),
                            priority: wire_name(&e.priority),
                            status: wire_name(&e.status),
                        })
                        .collect(),
                    _ => Vec::new(),
                };
                let (id, title, text) = match update.plan {
                    acp::PlanUpdateContent::Items(p) => (
                        p.plan_id,
                        "Plan".into(),
                        checklist(
                            p.entries
                                .into_iter()
                                .map(|e| (e.priority, e.status, e.content)),
                        ),
                    ),
                    acp::PlanUpdateContent::Markdown(p) => (
                        p.plan_id,
                        p.path
                            .map(|path| format!("Plan - {}", path.display()))
                            .unwrap_or_else(|| "Plan".into()),
                        p.content,
                    ),
                    _ => return None,
                };
                plan(self.owner.clone(), id, title, text, update.meta, entries)
            }
            SessionUpdate::PlanRemoved(p) => plan(
                self.owner.clone(),
                p.plan_id,
                "Plan removed".into(),
                String::new(),
                p.meta,
                Vec::new(),
            ),
            SessionUpdate::ToolCall(call) => self.tool(call.into()),
            SessionUpdate::ToolCallUpdate(update) => self.tool(update),
            SessionUpdate::Plan(plan) => ServerMessage::Plan {
                entries: plan
                    .entries
                    .into_iter()
                    .map(|entry| PlanEntry {
                        content: entry.content,
                        priority: wire_name(entry.priority),
                        status: wire_name(entry.status),
                    })
                    .collect(),
            },
            SessionUpdate::ConfigOptionUpdate(update) => ServerMessage::Config {
                options: config_options(update.config_options),
                confirmed_config: None,
                confirmed_mode: None,
            },
            SessionUpdate::AvailableCommandsUpdate(update) => commands(update),
            _ => return None,
        })
    }

    fn merge(&mut self, update: acp::ToolCallUpdate) -> &acp::ToolCall {
        let id = update.tool_call_id;
        let call = self
            .tools
            .entry(id.clone())
            .or_insert_with(|| acp::ToolCall::new(id, "Tool"));
        call.update(update.fields);
        call
    }

    fn tool(&mut self, update: acp::ToolCallUpdate) -> ServerMessage {
        let call = self.merge(update).clone();
        let id = call.tool_call_id.clone();
        for item in &call.content {
            if let acp::ToolCallContent::Terminal(t) = item {
                self.linked.insert(t.terminal_id.to_string(), call.clone());
            }
        }
        if matches!(
            call.status,
            acp::ToolCallStatus::Completed | acp::ToolCallStatus::Failed
        ) {
            self.tools.remove(&id);
        }
        self.card(&call)
    }
    fn card(&self, call: &acp::ToolCall) -> ServerMessage {
        let files: Vec<_> = call
            .content
            .iter()
            .filter_map(|b| {
                if let acp::ToolCallContent::Content(c) = b {
                    media(&c.content)
                } else {
                    None
                }
            })
            .collect();
        let review_denial = (call.status == acp::ToolCallStatus::Failed)
            .then(|| call.raw_output.as_ref().and_then(review_reason))
            .flatten();
        let mut detail = if review_denial.is_some() {
            String::new()
        } else {
            bounded_detail(tool_detail(call, true)).0
        };
        for item in &call.content {
            if let acp::ToolCallContent::Terminal(t) = item
                && let Some(text) = self.terminals.get(&t.terminal_id.to_string())
            {
                detail.push('\n');
                detail.push_str(text);
            }
        }
        ServerMessage::Tool {
            review_denial,
            changed_paths: call
                .content
                .iter()
                .filter_map(|item| match item {
                    acp::ToolCallContent::Diff(d) if d.old_text.as_ref() != Some(&d.new_text) => {
                        Some(d.path.clone())
                    }
                    _ => None,
                })
                .take(257)
                .collect(),
            kind: (call.kind != acp::ToolKind::Other).then(|| wire_name(call.kind)),
            id: call.tool_call_id.to_string(),
            title: call.title.clone(),
            status: wire_name(call.status),
            detail,
            attachments: (!files.is_empty()).then_some(files),
        }
    }
    pub fn terminal(&mut self, id: String, output: String) -> Option<ServerMessage> {
        let call = self.linked.remove(&id)?;
        if self.terminals.len() >= 16 {
            self.terminals.clear();
        }
        self.terminals.insert(id, output);
        Some(self.card(&call))
    }

    pub fn request(
        &mut self,
        mut request: acp::RequestPermissionRequest,
        mut reply: PermissionReply,
    ) -> ServerMessage {
        // Claude also offers unrestricted mode when leaving a plan. Reject it
        // both in the UI and when validating the reply from the client.
        request
            .options
            .retain(|option| option.option_id.0.as_ref() != "exit-plan-bypass");
        let request_id = uuid::Uuid::new_v4().to_string();
        let owner = self.owner.clone();
        let call = self.merge(request.tool_call);
        let (presentation, detail, has_input) = match &mut reply {
            PermissionReply::Preview(_, display) => match display.take() {
                Some((format, text)) => {
                    let command = format == tuki_protocol::PermissionPresentation::Command;
                    (Some(format), text, command)
                }
                _ => (None, detail(call), false),
            },
            PermissionReply::Stable(_) => (None, detail(call), call.raw_input.is_some()),
        };
        let (detail, truncated) = bounded_detail(detail);
        if truncated {
            request.options.retain(|o| {
                !matches!(
                    o.kind,
                    acp::PermissionOptionKind::AllowOnce | acp::PermissionOptionKind::AllowAlways
                )
            });
        }
        if request.options.is_empty()
            || !unique_option_ids(request.options.iter().map(|o| o.option_id.0.as_ref()))
        {
            let _ = reply.respond(acp::RequestPermissionResponse::new(
                acp::RequestPermissionOutcome::Cancelled,
            ));
            return crate::session::notice(
                "No safe permission choice was available. Request declined.",
            );
        }
        let plan = (!truncated
            && presentation == Some(tuki_protocol::PermissionPresentation::Markdown))
        .then(|| PendingPlan {
            owner: request.session_id.to_string(),
            id: call.tool_call_id.to_string(),
            text: detail.clone(),
        });
        let message = ServerMessage::Permission {
            can_deny_with_note: None,
            presentation: presentation.filter(|_| !truncated),
            tool_id: Some(call.tool_call_id.to_string()),
            owner,
            request_id: request_id.clone(),
            title: call.title.clone(),
            detail,
            has_input: Some(has_input && !truncated),
            options: request
                .options
                .iter()
                .map(|option| PermissionOption {
                    id: option.option_id.to_string(),
                    name: option.name.clone(),
                    kind: wire_name(option.kind),
                })
                .collect(),
        };
        self.pending.insert(
            request_id,
            Pending {
                plan,
                choices: request.options,
                reply,
            },
        );
        message
    }

    pub fn respond(&mut self, id: String, choice: Option<String>) -> Option<ServerMessage> {
        let Entry::Occupied(pending) = self.pending.entry(id) else {
            return Some(crate::session::notice("This request has already ended."));
        };
        if pending.get().reply.cancelled() {
            pending.remove();
            return Some(crate::session::notice("The agent closed this request."));
        }
        let mut rejected = false;
        let outcome = match choice {
            Some(value) => {
                let Some(option) = pending
                    .get()
                    .choices
                    .iter()
                    .find(|option| *option.option_id.0 == value)
                else {
                    return Some(crate::session::notice("Invalid permission option."));
                };
                rejected = matches!(
                    option.kind,
                    acp::PermissionOptionKind::RejectOnce | acp::PermissionOptionKind::RejectAlways
                );
                acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(value))
            }
            None => acp::RequestPermissionOutcome::Cancelled,
        };
        let pending = pending.remove();
        if pending
            .reply
            .respond(acp::RequestPermissionResponse::new(outcome))
            .is_err()
        {
            return Some(crate::session::notice("The agent closed this request."));
        }
        // Only an explicit, delivered decision distinguishes a declined plan
        // from an ordinary failed tool with the same name.
        pending
            .plan
            .filter(|_| rejected)
            .map(
                |PendingPlan { owner, id, text }| ServerMessage::PlanDeclined {
                    owner,
                    child: self.owner.is_some(),
                    id,
                    text,
                },
            )
    }

    pub fn question(
        &mut self,
        request: acp::CreateElicitationRequest,
        reply: QuestionReply,
    ) -> Option<ServerMessage> {
        let session_scope = matches!(request.scope(), acp::ElicitationScope::Session(_));
        let mut completion = None;
        let (schema, url) = match request.mode {
            acp::ElicitationMode::Form(f) => {
                (Some(serde_json::to_string(&f.requested_schema).ok()?), None)
            }
            acp::ElicitationMode::Url(u) => {
                completion = Some(u.elicitation_id.to_string());
                (None, Some(u.url))
            }
            _ => {
                let _ = reply.respond(acp::CreateElicitationResponse::new(
                    acp::ElicitationAction::Decline,
                ));
                return None;
            }
        };
        let request_id = uuid::Uuid::new_v4().to_string();
        self.forms.insert(
            request_id.clone(),
            (schema.clone(), completion, request.message.clone()),
        );
        self.questions.insert(request_id.clone(), reply);
        Some(ServerMessage::Question {
            session_form: (session_scope && schema.is_some() && self.owner.is_none())
                .then_some(true),
            owner: self.owner.clone(),
            request_id,
            message: request.message,
            schema,
            url,
        })
    }

    pub fn answer(&mut self, id: &str, action: &str, content: Option<String>) {
        let Some(reply) = self.questions.remove(id) else {
            return;
        };
        let Some((schema, completion, message)) = self.forms.remove(id) else {
            return;
        };
        if reply.cancelled() {
            return;
        }
        if action == "accept" {
            if let Some(key) = completion {
                if content.is_some() || self.urls.contains_key(&key) {
                    let _ =
                        reply.respond_with_error(agent_client_protocol::Error::invalid_params());
                    return;
                }
                self.urls.insert(key, message);
            } else if !valid_form(schema.as_deref(), content.as_deref()) {
                let _ = reply.respond_with_error(agent_client_protocol::Error::invalid_params());
                return;
            }
        }
        let result = match action {
            "accept" => {
                let mut answer = acp::ElicitationAcceptAction::new();
                if let Some(text) = content {
                    let Ok(values) = serde_json::from_str::<
                        std::collections::BTreeMap<String, acp::ElicitationContentValue>,
                    >(&text) else {
                        let _ = reply
                            .respond_with_error(agent_client_protocol::Error::invalid_params());
                        return;
                    };
                    answer = answer.content(values);
                }
                acp::ElicitationAction::Accept(answer)
            }
            "decline" => acp::ElicitationAction::Decline,
            _ => acp::ElicitationAction::Cancel,
        };
        let _ = reply.respond(acp::CreateElicitationResponse::new(result));
    }

    pub fn has(&self, id: &str) -> bool {
        self.pending.contains_key(id) || self.questions.contains_key(id)
    }
    pub fn outstanding(&self) -> impl Iterator<Item = &String> {
        self.pending.keys().chain(self.questions.keys())
    }
    pub fn withdrawn(&mut self) -> Option<String> {
        if let Some(id) = self
            .questions
            .iter()
            .find(|(_, r)| r.cancelled())
            .map(|(k, _)| k.clone())
        {
            self.questions.remove(&id);
            self.forms.remove(&id);
            return Some(id);
        }
        let id = self
            .pending
            .iter()
            .find(|(_, p)| p.reply.cancelled())
            .map(|(k, _)| k.clone())?;
        self.respond(id.clone(), None);
        Some(id)
    }
    pub fn finish_turn(&mut self, host: &crate::host::Host) {
        let mut linked = std::mem::take(&mut self.linked);
        linked.retain(|id, _| host.owns_terminal(id));
        self.clear();
        self.linked = linked;
    }

    pub fn clear(&mut self) {
        self.forms.clear();
        self.linked.clear();
        self.terminals.clear();
        for (_, reply) in self.questions.drain() {
            let _ = reply.respond(acp::CreateElicitationResponse::new(
                acp::ElicitationAction::Cancel,
            ));
        }
        for (_, pending) in self.pending.drain() {
            let _ = pending.reply.respond(acp::RequestPermissionResponse::new(
                acp::RequestPermissionOutcome::Cancelled,
            ));
        }
        self.tools.clear();
    }
}

pub(super) fn commands(update: acp::AvailableCommandsUpdate) -> ServerMessage {
    let commands = update
        .available_commands
        .into_iter()
        .map(|command| SlashCommand {
            name: command.name,
            description: command.description,
            hint: match command.input {
                Some(acp::AvailableCommandInput::Unstructured(input)) => Some(input.hint),
                _ => None,
            },
        })
        .collect();
    ServerMessage::Commands {
        commands,
        skills: None,
    }
}

pub(crate) fn valid_form(schema: Option<&str>, answer: Option<&str>) -> bool {
    let Some(mut schema) = schema.and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
    else {
        return false;
    };
    let Some(answer) = answer.and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
    else {
        return false;
    };
    let Some(fields) = answer.as_object() else {
        return false;
    };
    // JSON Schema accepts integers outside the ACP i64 range. The SDK would
    // otherwise deserialize them as floating-point answers and lose precision.
    if !schema.is_object()
        || fields
            .iter()
            .any(|(name, value)| schema["properties"][name]["type"] == "integer" && !value.is_i64())
    {
        return false;
    }
    schema["additionalProperties"] = false.into();
    jsonschema::options()
        .should_validate_formats(true)
        .build(&schema)
        .is_ok_and(|v| v.is_valid(&answer))
}
pub(super) fn media(block: &acp::ContentBlock) -> Option<tuki_protocol::PromptImage> {
    let (mime_type, data) = match block {
        acp::ContentBlock::Image(i) => (&i.mime_type, &i.data),
        acp::ContentBlock::Audio(a) => (&a.mime_type, &a.data),
        acp::ContentBlock::Resource(r) => match &r.resource {
            acp::EmbeddedResourceResource::BlobResourceContents(b) => {
                return Some(tuki_protocol::PromptImage {
                    stored: None,
                    name: None,
                    mime_type: b
                        .mime_type
                        .clone()
                        .unwrap_or_else(|| "application/octet-stream".into()),
                    data: b.blob.clone(),
                });
            }
            acp::EmbeddedResourceResource::TextResourceContents(t) => {
                use base64::prelude::{BASE64_STANDARD, Engine as _};
                return Some(tuki_protocol::PromptImage {
                    stored: None,
                    name: None,
                    mime_type: t.mime_type.clone().unwrap_or_else(|| "text/plain".into()),
                    data: BASE64_STANDARD.encode(&t.text),
                });
            }
            _ => return None,
        },
        _ => return None,
    };
    Some(tuki_protocol::PromptImage {
        stored: None,
        name: None,
        mime_type: mime_type.clone(),
        data: data.clone(),
    })
}
pub(crate) fn metadata(
    meta: agent_client_protocol::schema::MaybeUndefined<acp::Meta>,
) -> Option<tuki_protocol::MetadataPatch> {
    use agent_client_protocol::schema::MaybeUndefined;
    use tuki_protocol::MetadataPatch;
    match meta {
        MaybeUndefined::Undefined => None,
        MaybeUndefined::Null => Some(MetadataPatch::Clear),
        MaybeUndefined::Value(fields) => Some(MetadataPatch::Set(fields)),
    }
}

fn chunk_message(
    chunk: acp::ContentChunk,
    role: tuki_protocol::MessageRole,
) -> Option<ServerMessage> {
    use tuki_protocol::MessageRole;
    let file = media(&chunk.content);
    if let Some(id) = chunk.message_id {
        return Some(ServerMessage::Chunk {
            message_id: id.to_string(),
            role,
            text: if file.is_some() {
                String::new()
            } else {
                plain(chunk.content)
            },
            images: file.map(|f| vec![f]),
        });
    }
    if let Some(file) = file {
        return Some(ServerMessage::Media {
            role: Some(
                match role {
                    MessageRole::Agent => "agent",
                    MessageRole::Thought => "thought",
                    MessageRole::User => "user",
                }
                .into(),
            ),
            mime_type: file.mime_type,
            data: file.data,
        });
    }
    let text = plain(chunk.content);
    Some(match role {
        MessageRole::Agent => ServerMessage::AgentText { text },
        MessageRole::User => ServerMessage::UserText { text },
        MessageRole::Thought => ServerMessage::Thought { text },
    })
}

pub(super) fn checklist(
    entries: impl Iterator<Item = (impl serde::Serialize, impl serde::Serialize, String)>,
) -> String {
    entries
        .map(|(priority, status, content)| {
            format!(
                "{} / {} - {content}",
                wire_name(priority),
                wire_name(status)
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn plan(
    owner: Option<String>,
    id: acp::PlanId,
    title: String,
    text: String,
    meta: Option<acp::Meta>,
    entries: Vec<PlanEntry>,
) -> ServerMessage {
    ServerMessage::Activity {
        plan_entries: Some(entries),
        compaction_status: None,
        metadata: meta.map(tuki_protocol::MetadataPatch::Set),
        attachments: None,
        owner,
        id: format!("plan:{id}"),
        title,
        text,
        append: false,
    }
}

pub(super) fn plain(block: acp::ContentBlock) -> String {
    match block {
        acp::ContentBlock::Text(t) => t.text,
        acp::ContentBlock::ResourceLink(r) => format!("{} ({})", r.name, r.uri),
        acp::ContentBlock::Resource(r) => match r.resource {
            acp::EmbeddedResourceResource::TextResourceContents(t) => {
                format!("{}\n{}", t.uri, t.text)
            }
            acp::EmbeddedResourceResource::BlobResourceContents(b) => b.uri,
            _ => "Attachment".into(),
        },
        acp::ContentBlock::Image(i) => format!("[{}]", i.mime_type),
        acp::ContentBlock::Audio(a) => format!("[{}]", a.mime_type),
        _ => "Attachment".into(),
    }
}

fn detail(call: &acp::ToolCall) -> String {
    // Permission prompts must still gate approval on the complete input.
    tool_detail(call, false)
}

const MAX_DETAIL_BYTES: usize = 32 * 1024;

// ACP does not standardize denials. Only classify explicit adapter evidence,
// never a match in command output, a prompt, a tool title or an exit status.
pub(crate) fn review_reason(output: &serde_json::Value) -> Option<String> {
    let reason = if (output["hook_event_name"] == "PermissionDenied"
        && output["permission_mode"] == "auto")
        || (output["source"] == "guardian" && output["decision"] == "denied")
    {
        &output["reason"]
    } else if output["error"] == "automatic approval review denied the action" {
        &serde_json::Value::Null
    } else {
        return None;
    };
    // Reasons can quote arguments, paths and credentials. Publish only
    // recognized explanations. The adapter's original object stays private.
    let text = match reason
        .as_str()
        .unwrap_or_default()
        .trim()
        .trim_end_matches('.')
    {
        "Outside the project" | "Outside the workspace" => {
            "The action reaches outside the project."
        }
        "Destructive action" | "May delete files" => "The action may delete files.",
        "Network access" | "Network access denied" => "The action requires network access.",
        s if s.starts_with("Auto mode could not evaluate this action") => {
            "Automatic review could not evaluate the action."
        }
        _ => "The agent declined this action during automatic review.",
    };
    Some(text.into())
}

fn tool_detail(call: &acp::ToolCall, display: bool) -> String {
    let mut patches = Vec::new();
    let mut parts = Vec::new();
    for item in &call.content {
        match item {
            acp::ToolCallContent::Content(block) => {
                parts.push(plain(block.content.clone()));
            }
            acp::ToolCallContent::Session(s) => parts.push(format!("Session {}", s.session_id)),
            acp::ToolCallContent::Terminal(t) => parts.push(format!("Terminal {}", t.terminal_id)),
            acp::ToolCallContent::Diff(diff) if display => {
                let path = diff.path.to_string_lossy();
                let before = diff.old_text.as_deref().unwrap_or_default();
                if before.len() + diff.new_text.len() > 2 * 1024 * 1024 {
                    patches.push(format!("{path}\nChange too large to preview."));
                    continue;
                }
                let patch = similar::TextDiff::configure()
                    .timeout(std::time::Duration::from_millis(50))
                    .diff_lines(before, diff.new_text.as_str())
                    .unified_diff()
                    .header(&path, &path)
                    .to_string();
                patches.push(if patch.is_empty() {
                    format!("{path}\nNo changes.")
                } else {
                    patch
                });
            }
            acp::ToolCallContent::Diff(diff) => {
                parts.push(format!(
                    "{}\nBefore\n{}\nAfter\n{}",
                    diff.path.display(),
                    diff.old_text.as_deref().unwrap_or_default(),
                    diff.new_text
                ));
            }
            _ => {}
        }
    }
    // Display the changes before supplementary output. A whole-file input
    // can exhaust the display budget even when only one line changed.
    // Permission requests never populate patches and keep the full input.
    if let Some(input) = &call.raw_input {
        let input = input.to_string();
        if !patches.is_empty() && input.len() > MAX_DETAIL_BYTES {
            patches.push("[Large tool input omitted]".into());
        } else {
            patches.push(input);
        }
    }
    if call.content.is_empty()
        && let Some(output) = &call.raw_output
        && review_reason(output).is_none()
    {
        parts.push(output.to_string());
    }
    {
        parts.extend(call.locations.iter().map(|loc| {
            format!(
                "{}{}",
                loc.path.display(),
                loc.line.map(|l| format!(":{l}")).unwrap_or_default()
            )
        }));
    }
    patches.extend(parts);
    patches.join("\n")
}

fn bounded_detail(mut text: String) -> (String, bool) {
    let truncated = text.len() > MAX_DETAIL_BYTES;
    if truncated {
        text.truncate(text.floor_char_boundary(MAX_DETAIL_BYTES));
        text.push_str("\n[Truncated]");
    }
    (text, truncated)
}

/// Keep ACP's `snake_case` names for statuses and permission kinds.
pub(super) fn wire_name(value: impl serde::Serialize) -> String {
    match serde_json::to_value(value) {
        Ok(serde_json::Value::String(name)) => name,
        _ => "unknown".into(),
    }
}

// These are distinct from Auto and don't-ask modes. They require an explicit
// choice against the current live settings, never a saved startup override.
pub(crate) fn full_access(value: &str) -> bool {
    matches!(
        value,
        "bypassPermissions" | "agent-full-access" | "danger-full-access" | "full-access"
    )
}

pub(super) fn config_options(options: Vec<acp::SessionConfigOption>) -> Vec<ConfigOption> {
    options
        .into_iter()
        .filter_map(|option| {
            if let acp::SessionConfigKind::Boolean(toggle) = &option.kind {
                return Some(ConfigOption {
                    boolean: true,
                    id: option.id.to_string(),
                    name: option.name,
                    value: toggle.current_value.to_string(),
                    choices: vec![
                        ConfigChoice {
                            resolved_model: None,
                            group: None,
                            id: "false".into(),
                            name: "Off".into(),
                        },
                        ConfigChoice {
                            resolved_model: None,
                            group: None,
                            id: "true".into(),
                            name: "On".into(),
                        },
                    ],
                });
            }
            let acp::SessionConfigKind::Select(select) = option.kind else {
                return None;
            };
            let choices = match select.options {
                acp::SessionConfigSelectOptions::Ungrouped(choices) => {
                    choices.into_iter().map(|c| (None, c)).collect::<Vec<_>>()
                }
                acp::SessionConfigSelectOptions::Grouped(groups) => groups
                    .into_iter()
                    .flat_map(|group| {
                        group
                            .options
                            .into_iter()
                            .map(move |choice| (Some(group.name.clone()), choice))
                    })
                    .collect(),
                _ => return None,
            };
            let choices = choices
                .into_iter()
                .filter(|(_, entry)| {
                    option.id.0.as_ref() != "mode"
                        || full_access(entry.value.0.as_ref())
                        || !matches!(
                            entry.value.to_string().to_ascii_lowercase().as_str(),
                            "bypasspermissions"
                                | "agent-full-access"
                                | "danger-full-access"
                                | "unrestricted"
                                | "yolo"
                                | "full-access"
                                | "dontask"
                        )
                })
                .map(|(group, choice)| ConfigChoice {
                    // Some adapters keep a dynamic alias and disclose its target
                    // only in the description. Keep the ID for actual requests.
                    resolved_model: if option.id.0.as_ref() == "model"
                        && choice.value.0.as_ref() == "default"
                    {
                        choice
                            .description
                            .as_deref()
                            .and_then(|text| text.strip_prefix("Use the default model (currently "))
                            .and_then(|rest| rest.split_once(')'))
                            .map(|(name, _)| name.trim())
                            .filter(|name| {
                                !name.is_empty()
                                    && name.len() <= 128
                                    && !name.chars().any(char::is_control)
                            })
                            .map(str::to_owned)
                    } else {
                        None
                    },
                    group,
                    id: choice.value.to_string(),
                    name: choice.name,
                })
                .collect::<Vec<_>>();
            (!choices.is_empty() || option.id.0.as_ref() == "mode").then(|| ConfigOption {
                boolean: false,
                id: option.id.to_string(),
                name: option.name,
                value: select.current_value.to_string(),
                choices,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn review_payload_is_private_even_before_the_final_status() {
        let mut updates = Updates::default();
        let start=serde_json::from_value(json!({"sessionUpdate":"tool_call","toolCallId":"one","title":"Update","kind":"execute","status":"in_progress","rawOutput":{"source":"guardian","decision":"denied","reason":"private"}})).unwrap();
        let Some(ServerMessage::Tool {
            review_denial,
            detail,
            ..
        }) = updates.message(start)
        else {
            panic!()
        };
        assert_eq!(review_denial, None);
        assert!(!detail.contains("private"));
        let end = serde_json::from_value(
            json!({"sessionUpdate":"tool_call_update","toolCallId":"one","status":"failed"}),
        )
        .unwrap();
        let Some(ServerMessage::Tool {
            review_denial: Some(reason),
            detail,
            ..
        }) = updates.message(end)
        else {
            panic!()
        };
        assert!(!reason.contains("private") && detail.is_empty());
    }
    #[test]
    fn a_small_patch_does_not_hide_oversized_permission_input() {
        let call: acp::ToolCall = serde_json::from_value(json!({
            "toolCallId": "survey", "title": "Edit survey", "kind": "edit",
            "rawInput": {"content": "x".repeat(MAX_DETAIL_BYTES)},
            "content": [{"type":"diff", "path":"survey.txt", "oldText":"old\n", "newText":"new\n"}]
        }))
        .unwrap();
        let (preview, truncated) = bounded_detail(tool_detail(&call, true));
        assert!(!truncated && preview.contains("-old\n+new"));
        let approval = detail(&call);
        assert!(approval.starts_with("{\"content\":"));
        assert!(approval.contains("Before\nold\n\nAfter\nnew"));
        assert!(bounded_detail(approval).1);
    }

    #[test]
    fn default_alias_displays_the_reported_model_without_changing_its_id() {
        let raw = serde_json::from_value(json!([{
            "type":"select","name":"Model","id":"model","currentValue":"default",
            "options":[
                {"value":"default","name":"Default (recommended)","description":"Use the default model (currently Meadow 7.2) - rates"},
                {"value":"other","name":"Other","description":"Use the default model (currently Wrong)"}
            ]
        }])).unwrap();
        let options = config_options(raw);
        let choices = &options[0].choices;
        assert_eq!(choices[0].id, "default");
        assert_eq!(choices[0].resolved_model.as_deref(), Some("Meadow 7.2"));
        assert!(choices[1].resolved_model.is_none());
    }
    #[test]
    fn answer_validation_enforces_type_bounds_formats_and_choices() {
        let schema=json!({"type":"object","properties":{"n":{"type":"integer","minimum":1},"color":{"enum":["red","blue"]},"address":{"type":"string","format":"email"},"tags":{"type":"array","items":{"enum":["a","b"]},"minItems":1}},"required":["n"]}).to_string();
        let passes = |v: serde_json::Value| valid_form(Some(&schema), Some(&v.to_string()));
        assert!(passes(
            json!({"n":2,"color":"blue","address":"a@example.org","tags":["a"]})
        ));
        for invalid in [
            json!({}),
            json!({"n":0}),
            json!({"n":1.1}),
            json!({"n":"1"}),
            json!({"n":1,"extra":true}),
            json!({"n":1,"color":"green"}),
            json!({"n":1,"address":"bad"}),
            json!({"n":1,"tags":[]}),
        ] {
            assert!(!passes(invalid));
        }
    }
    #[test]
    fn form_integers_must_fit_the_wire_type_without_rounding() {
        let schema = json!({
            "type": "object",
            "properties": {
                "count": {"type": "integer"},
                "batch": {"type": "integer", "minimum": 9007199254740993_i64, "maximum": 9007199254740995_i64},
                "rate": {"type": "number"}
            }
        })
        .to_string();
        let passes = |answer: &str| valid_form(Some(&schema), Some(answer));
        assert!(passes(r#"{"count":-9223372036854775808,"rate":1.5}"#));
        assert!(passes(
            r#"{"count":9223372036854775807,"batch":9007199254740993}"#
        ));
        for invalid in [
            r#"{"count":-9223372036854775809}"#,
            r#"{"count":9223372036854775808}"#,
            r#"{"count":9007199254740993.0}"#,
            r#"{"batch":9007199254740992}"#,
            r#"{"batch":9007199254740996}"#,
        ] {
            assert!(!passes(invalid), "{invalid}");
        }
    }
    #[test]
    fn terminal_content_is_retained_after_release_and_final_status() {
        let mut updates = Updates::default();
        let call=serde_json::from_value(json!({"sessionUpdate":"tool_call","toolCallId":"cmd","title":"Build","kind":"execute","content":[{"type":"terminal","terminalId":"term"}]})).unwrap();
        updates.message(call);
        assert!(
            matches!(updates.terminal("term".into(),"all passed".into()),Some(ServerMessage::Tool{detail,..}) if detail.contains("all passed"))
        );
        let done = serde_json::from_value(
            json!({"sessionUpdate":"tool_call_update","toolCallId":"cmd","status":"completed"}),
        )
        .unwrap();
        assert!(
            matches!(updates.message(done),Some(ServerMessage::Tool{status,detail,kind,..}) if kind.as_deref()==Some("execute")&&status=="completed"&&detail.contains("all passed"))
        );
    }
    #[test]
    fn media_and_metadata_are_preserved() {
        let mut u = Updates::default();
        let image=serde_json::from_value(json!({"sessionUpdate":"user_message_chunk","messageId":"old","content":{"type":"image","mimeType":"image/png","data":"AQ=="}})).unwrap();
        assert!(
            matches!(u.message(image),Some(ServerMessage::Chunk{role:tuki_protocol::MessageRole::User, message_id, images: Some(files),..}) if message_id=="old" && files[0].data=="AQ==")
        );
        let warn = acp::Notice::new(acp::NoticeSeverity::Warning, "Review this");
        assert!(
            matches!(u.message(acp::SessionUpdate::Notice(warn)),Some(ServerMessage::Notice{message, failed_session_change: None}) if message.contains("warning"))
        );
        let markdown = acp::PlanMarkdown::new("doc", "Inspect changes")
            .path(std::path::PathBuf::from("PLAN.md"));
        let plan = acp::PlanUpdate::new(acp::PlanUpdateContent::Markdown(markdown));
        assert!(
            matches!(u.message(acp::SessionUpdate::PlanUpdate(plan)),Some(ServerMessage::Activity{title,text,..}) if title.contains("PLAN.md")&&text=="Inspect changes")
        );
        let plan = acp::PlanUpdate::new(acp::PlanUpdateContent::items(
            "steps",
            vec![acp::PlanEntry::new(
                "Review",
                acp::PlanEntryPriority::High,
                acp::PlanEntryStatus::Pending,
            )],
        ));
        assert!(
            matches!(u.message(acp::SessionUpdate::PlanUpdate(plan)),Some(ServerMessage::Activity{text,..}) if text.contains("high"))
        );
    }
    #[test]
    fn grouped_configuration_keeps_human_labels_and_unmodified_values() {
        let options=serde_json::from_value(json!([{"type":"select","name":"Model","id":"model","currentValue":"small","options":[{"group":"local","name":"Local","options":[{"name":"Small","value":"small"}]}]}])).unwrap();
        let choices = &config_options(options)[0].choices;
        assert_eq!(choices[0].group.as_deref(), Some("Local"));
        assert_eq!(choices[0].name, "Small");
        assert_eq!(choices[0].id, "small");
    }
}
