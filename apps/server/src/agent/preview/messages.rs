//! Convert ACP replacement messages while preserving absent and cleared fields.
use super::{Error, Event, Msg, convert, stable, v};
use agent_client_protocol::schema::MaybeUndefined;
use tuki_protocol::MessageRole;

// V1 has neither skills nor custom blocks. Never render an opaque payload as
// though it were a known block, even when it happens to contain a text field.
fn normalize(block: &mut v::ContentBlock) {
    let text = match block {
        v::ContentBlock::Skill(skill) => format!("/{} ", skill.name),
        v::ContentBlock::Other(_) => "[Unsupported content]".into(),
        _ => return,
    };
    *block = v::ContentBlock::Text(v::TextContent::new(text));
}

pub(in crate::agent) fn display_block(
    mut block: v::ContentBlock,
) -> Result<stable::ContentBlock, Error> {
    normalize(&mut block);
    convert(block)
}

pub(super) fn normalize_content(update: &mut v::SessionUpdate) {
    use v::SessionUpdate as U;
    match update {
        U::PlanUpdate(update) => {
            // V1 silently drops checklist entries with future priorities or
            // statuses. Render them before conversion, keeping the plan ID.
            let (id, content) = match &mut update.plan {
                v::PlanUpdateContent::Items(p) => (
                    p.plan_id.clone(),
                    crate::updates::checklist(
                        p.entries
                            .drain(..)
                            .map(|e| (e.priority, e.status, e.content)),
                    ),
                ),
                v::PlanUpdateContent::Other(p) => (p.plan_id.clone(), "[Unsupported plan]".into()),
                _ => return,
            };
            update.plan = v::PlanUpdateContent::Markdown(v::PlanMarkdown::new(id, content));
        }
        U::UserMessageChunk(chunk) | U::AgentMessageChunk(chunk) | U::AgentThoughtChunk(chunk) => {
            normalize(&mut chunk.content)
        }
        U::SessionMessageChunk(chunk) => normalize(&mut chunk.content),
        U::CompactionSummaryChunk(chunk) => normalize(&mut chunk.content),
        U::CompactionUpdate(summary) => {
            if let MaybeUndefined::Value(blocks) = &mut summary.summary {
                blocks.iter_mut().for_each(normalize);
            }
        }
        U::SessionMessage(msg) => {
            if let MaybeUndefined::Value(blocks) = &mut msg.content {
                blocks.iter_mut().for_each(normalize);
            }
        }
        U::PromptSuggestionsUpdate(suggestions) => {
            for suggestion in &mut suggestions.suggestions {
                // A display placeholder must never become a user prompt.
                suggestion.prompt.retain(|block| {
                    !matches!(block, v::ContentBlock::Other(_) | v::ContentBlock::Skill(_))
                });
            }
        }
        _ => {}
    }
}

pub(super) fn snapshot(
    child: Option<String>,
    role: MessageRole,
    id: v::MessageId,
    content: MaybeUndefined<Vec<v::ContentBlock>>,
    meta: MaybeUndefined<v::Meta>,
) -> Result<Event, Error> {
    let message_id = id.to_string();
    let metadata = crate::updates::metadata(meta);
    let content_changed = !content.is_undefined();
    let mut text = String::new();
    let mut images = vec![];
    let mut after_skill = false;
    for part in content.take().into_iter().flatten() {
        if let v::ContentBlock::Skill(skill) = part {
            if !text.is_empty() && !text.ends_with(char::is_whitespace) {
                text.push(' ');
            }
            text.push('/');
            text.push_str(&skill.name);
            after_skill = true;
            continue;
        }
        let block = display_block(part)?;
        if let Some(file) = crate::updates::media(&block) {
            images.push(file);
        } else {
            let part = crate::updates::plain(block);
            if after_skill && !part.is_empty() && !part.starts_with(char::is_whitespace) {
                text.push(' ');
            }
            text.push_str(&part);
            after_skill = false;
        }
    }
    Ok(Event::Message(match child {
        Some(session_id) => Msg::ChildMessage {
            session_id,
            message_id,
            role,
            append: false,
            text,
            attachments: images,
            content_changed,
            metadata,
        },
        None => Msg::Snapshot {
            message_id,
            role: match role {
                MessageRole::Agent => "agent_message",
                MessageRole::Thought => "agent_thought",
                MessageRole::User => "user_message",
            }
            .into(),
            text,
            images,
            content_changed,
            metadata,
        },
    }))
}
