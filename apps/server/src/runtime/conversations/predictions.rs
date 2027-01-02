//! Suggest the next message with a model the user picked in Settings. The agent
//! can also send its own suggestions. Only one source runs, so a turn never
//! pays for both. Generated text goes through the same offer as an agent's own.
use super::{Arc, Data, Hub, Result, Thread, Value, json, uuid};
use crate::agent::predict::{Gate, Outcome, Question, predict};
use crate::runtime::{agent_tools, projects};
use agent_client_protocol::v1::schema::{ContentBlock, TextContent};
use std::collections::BTreeSet;
use std::collections::HashMap;
use std::sync::Weak;
use tokio::sync::watch;
use tuki_protocol::{Prompt, PromptImage, PromptSuggestions, ThreadStatus};

const MESSAGES: usize = 3;
const MESSAGE_LIMIT: usize = 800;
const REPLY_LIMIT: usize = 4_000;
const ANSWER_LIMIT: usize = 300;

/// What the thread owes the viewer after the current turn.
#[derive(Default)]
pub(in crate::runtime) enum Prediction {
    #[default]
    Idle,
    /// The user's turn is running.
    Pending,
    /// The turn finished. Ask once somebody looks at the thread.
    Wanted,
    /// Dropping the sender cancels the request and discards its result.
    Running {
        _ticket: watch::Sender<()>,
    },
    Offered,
}

impl Prediction {
    pub(in crate::runtime) fn finish_turn(&mut self, normal: bool) {
        *self = match self {
            Self::Pending if normal => Self::Wanted,
            _ => Self::Idle,
        };
    }

    pub(in crate::runtime) fn offered(&self) -> bool {
        matches!(self, Self::Offered)
    }
}

/// Ask less often while suggestions go unused. Any use restores the full rate.
#[derive(Default)]
pub(in crate::runtime) struct Pace {
    ignored: u32,
    skipped: u32,
    /// Servers to turn off in each provider's hidden session. Refreshed by its check.
    servers: HashMap<String, BTreeSet<String>>,
    /// The threads each connected viewer has open.
    screens: Vec<(Weak<()>, Vec<String>)>,
}

impl Pace {
    pub(in crate::runtime) fn discovered_servers(&self) -> impl Iterator<Item = &String> {
        self.servers.values().flatten()
    }

    pub(in crate::runtime) fn unused(&mut self) {
        self.ignored = self.ignored.saturating_add(1);
    }

    /// Nothing was sent, so the next request is still due.
    fn unsent(&mut self) {
        self.skipped = u32::MAX - 1;
    }

    pub(in crate::runtime) fn viewing(&mut self, viewer: &Arc<()>, threads: Vec<String>) {
        let viewer = Arc::downgrade(viewer);
        self.screens
            .retain(|(other, _)| other.strong_count() > 0 && !other.ptr_eq(&viewer));
        self.screens.push((viewer, threads));
    }

    pub(in crate::runtime) fn viewed(&self, id: &str) -> bool {
        self.screens
            .iter()
            .any(|(viewer, threads)| viewer.strong_count() > 0 && threads.iter().any(|t| t == id))
    }

    fn restore(&mut self) {
        self.ignored = 0;
        self.skipped = 0;
    }

    fn due(&mut self) -> bool {
        self.skipped += 1;
        let due = self.skipped >= 1 << (self.ignored / 3).min(3);
        if due {
            self.skipped = 0;
        }
        due
    }
}

/// A saved value from a newer or damaged profile falls back to the default.
pub(in crate::runtime) fn choice(preferences: &Value) -> PromptSuggestions {
    serde_json::from_value(preferences["promptSuggestions"].clone())
        .ok()
        .filter(|choice| check_shape(choice).is_ok())
        .unwrap_or_default()
}

pub(in crate::runtime) fn check_choice(data: &Data, choice: &PromptSuggestions) -> Result<()> {
    check_shape(choice)?;
    if let PromptSuggestions::Model { provider, .. } = choice {
        agent_tools::validate_provider(data, provider)?;
    }
    Ok(())
}

/// A backup can name an agent that this computer doesn't have yet.
pub(in crate::runtime) fn check_shape(choice: &PromptSuggestions) -> Result<()> {
    let PromptSuggestions::Model { provider, model } = choice else {
        return Ok(());
    };
    if !matches!(
        tuki_protocol::agent_of(provider),
        "claude" | "codex" | "registry-claude-acp" | "registry-codex-acp"
    ) {
        return Err("Choose a Claude or Codex model for suggestions.".into());
    }
    if !(1..=200).contains(&model.trim().len()) || model.chars().any(char::is_control) {
        return Err("Choose a model for suggestions.".into());
    }
    Ok(())
}

pub(in crate::runtime) fn git_choice(preferences: &Value) -> PromptSuggestions {
    serde_json::from_value(preferences["gitSuggestions"].clone())
        .ok()
        .filter(|choice| check_shape(choice).is_ok())
        .unwrap_or(PromptSuggestions::Off)
}

/// Whether a person wrote this message, rather than a schedule, a workflow,
/// another agent or Tuki.
pub(in crate::runtime) fn typed(entry: &Value) -> bool {
    entry["automated"] != true
        && entry["continuation"] != true
        && entry["taskId"].is_null()
        && entry["wakeId"].is_null()
        && entry["delegationNotice"].is_null()
}

fn first(text: &str, limit: usize) -> &str {
    text.char_indices()
        .nth(limit)
        .map_or(text, |(end, _)| &text[..end])
}

fn last(text: &str, limit: usize) -> &str {
    text.char_indices()
        .rev()
        .nth(limit - 1)
        .map_or(text, |(start, _)| &text[start..])
}

fn clean(answer: &str) -> Option<String> {
    let text = answer.split_whitespace().collect::<Vec<_>>().join(" ");
    let text = text
        .trim_matches(|c| matches!(c, '"' | '“' | '”' | '`'))
        .trim();
    let done = text
        .trim_end_matches(['.', '!'])
        .eq_ignore_ascii_case("none");
    (!done && text.chars().any(char::is_alphanumeric) && text.chars().count() <= ANSWER_LIMIT)
        .then(|| text.to_owned())
}

impl super::ConversationState {
    pub(in crate::runtime) fn start_turn(&mut self, automated: bool) {
        self.automated_turn = automated;
        self.prediction = if automated {
            Prediction::Idle
        } else {
            Prediction::Pending
        };
        self.fields["suggestionFailed"] = Value::Null;
    }
}

impl Thread {
    pub(in crate::runtime) fn clear_suggestions(&mut self) {
        self.chat.fields["suggestions"] = Value::Null;
        self.chat.suggestions.clear();
        self.chat.prediction = Prediction::Idle;
    }

    /// The agent resumed on its own, so generated text describes an older state.
    pub(in crate::runtime) fn withdraw_prediction(&mut self) {
        if self.chat.prediction.offered() {
            self.clear_suggestions();
        }
        self.chat.prediction = Prediction::Idle;
    }

    pub(in crate::runtime) fn offer_suggestions(
        &mut self,
        suggestions: impl Iterator<Item = (String, Vec<PromptImage>, Vec<Value>)>,
    ) {
        self.chat.suggestions.clear();
        let mut choices = Vec::new();
        for (text, images, layout) in suggestions {
            let id = uuid();
            choices.push(json!({"id":id, "text":text, "attachments":images.len()}));
            self.chat.suggestions.insert(
                id,
                Prompt {
                    text,
                    images,
                    layout: Some(layout),
                    ..Default::default()
                },
            );
        }
        self.chat.fields["suggestions"] = json!(choices);
    }

    /// The turn is over and nobody has started the next message.
    fn awaits_message(&self) -> bool {
        self.chat.status == ThreadStatus::Ready
            && !self.busy()
            && !self.needs_attention(false)
            && !self.chat.paused
            && self.meta.draft.is_empty()
            && self.outbox.images.is_empty()
            && self.outbox.queue.is_empty()
            && self.outbox.pending.is_none()
            && self.meta.fields["archived"] != true
    }

    /// The last messages the user typed and the end of the reply. Leave out
    /// tool output, files, thoughts and automatic messages.
    fn excerpt(&self) -> Option<String> {
        let mut messages = Vec::new();
        let mut reply = Vec::new();
        for entry in self.entries.iter().rev() {
            let fields = &entry.fields;
            let text = fields["text"].as_str().unwrap_or_default().trim();
            match fields["type"].as_str() {
                Some("agent") if messages.is_empty() && !text.is_empty() => reply.push(text),
                Some("user") if typed(fields) && !text.is_empty() => {
                    messages.push(first(text, MESSAGE_LIMIT));
                    if messages.len() == MESSAGES {
                        break;
                    }
                }
                _ => {}
            }
        }
        if reply.is_empty() || messages.is_empty() {
            return None;
        }
        messages.reverse();
        reply.reverse();
        let reply = reply.join("\n\n");
        let mut text = format!(
            "User messages, oldest first:\n{}\n\nEnd of the agent's latest reply:\n{}",
            messages.join("\n---\n"),
            last(&reply, REPLY_LIMIT)
        );
        agent_tools::secrets::redact_text(&mut text, 0, &mut 0);
        Some(text)
    }
}

impl Data {
    pub(in crate::runtime) fn agent_suggestions(&self) -> bool {
        choice(&self.preferences) == PromptSuggestions::Agent
    }

    pub(in crate::runtime) fn suggestion_used(&mut self, id: &str) {
        if let Some(thread) = self.threads.get_mut(id)
            && thread.chat.prediction.offered()
        {
            thread.chat.prediction = Prediction::Idle;
            self.predictions.restore();
        }
    }

    pub(in crate::runtime) fn reset_suggestions(&mut self) {
        self.predictions.restore();
        for thread in self.threads.values_mut() {
            let wanted = !matches!(
                thread.chat.prediction,
                Prediction::Idle | Prediction::Pending
            );
            let pending = matches!(thread.chat.prediction, Prediction::Pending);
            thread.clear_suggestions();
            thread.chat.fields["suggestionFailed"] = Value::Null;
            // The new choice can answer for a turn that already finished.
            if wanted {
                thread.chat.prediction = Prediction::Wanted;
            } else if pending {
                thread.chat.prediction = Prediction::Pending;
            }
        }
    }
}

/// The thread holds the only sender. It drops it on a new turn, a changed
/// setting or a closed thread.
fn open(ticket: &watch::Receiver<()>) -> bool {
    ticket.has_changed().is_ok()
}

impl Hub {
    /// Called for each thread on a viewer's screen. A finished thread that
    /// nobody opens never costs a request.
    pub(in crate::runtime) fn predict(self: &Arc<Self>, data: &mut Data, id: &str) {
        if !data
            .threads
            .get(id)
            .is_some_and(|t| matches!(t.chat.prediction, Prediction::Wanted) && t.awaits_message())
        {
            return;
        }
        let PromptSuggestions::Model { provider, model } = choice(&data.preferences) else {
            return;
        };
        if !self.available_provider(data, &provider) {
            return;
        }
        let due = data.predictions.due();
        let Some(thread) = data.threads.get_mut(id) else {
            return;
        };
        thread.chat.prediction = Prediction::Idle;
        let Some(conversation) = thread.excerpt().filter(|_| due) else {
            return;
        };
        let (ticket, current) = watch::channel(());
        thread.chat.prediction = Prediction::Running { _ticket: ticket };
        let hub = self.clone();
        let id = id.to_owned();
        tokio::spawn(async move {
            let mut shutdown = hub.app.shutdown.clone();
            let answer = tokio::select! {
                _ = shutdown.wait_for(|stop| *stop) => return,
                answer = hub.generate(&id, &provider, model, conversation, &current) => answer,
            };
            let mut data = hub.data.lock().await;
            let Some(thread) = data.threads.get_mut(&id).filter(|_| open(&current)) else {
                return;
            };
            thread.chat.prediction = Prediction::Idle;
            match answer {
                // Never count a suggestion as ignored if nobody could see it.
                Ok(Some(_)) if !thread.awaits_message() => return,
                Ok(Some(text)) => {
                    let block = ContentBlock::Text(TextContent::new(text));
                    thread.offer_suggestions(crate::suggestions::split(vec![block]).into_iter());
                    thread.chat.prediction = Prediction::Offered;
                }
                Ok(None) => return,
                Err(_) => {
                    thread.chat.fields["suggestionFailed"] = json!(true);
                    data.predictions.unused();
                }
            }
            drop(data);
            hub.notify();
        });
    }

    /// Nobody pays for a suggestion they can't see. Ask again once they can.
    async fn still_wanted(&self, id: &str, ticket: &watch::Receiver<()>) -> bool {
        let mut data = self.data.lock().await;
        let viewed = data.predictions.viewed(id);
        let Some(thread) = data.threads.get_mut(id).filter(|_| open(ticket)) else {
            return false;
        };
        let ready = viewed && thread.awaits_message();
        if !ready {
            thread.chat.prediction = Prediction::Wanted;
            data.predictions.unsent();
        }
        ready
    }

    async fn generate(
        self: &Arc<Self>,
        id: &str,
        provider: &str,
        model: String,
        conversation: String,
        ticket: &watch::Receiver<()>,
    ) -> Result<Option<String>> {
        let ready: Gate = {
            let (hub, id, ticket) = (self.clone(), id.to_owned(), ticket.clone());
            Arc::new(move || {
                let (hub, id, ticket) = (hub.clone(), id.clone(), ticket.clone());
                Box::pin(async move { hub.still_wanted(&id, &ticket).await })
            })
        };
        let conversation = format!(
            "<conversation>\n{conversation}\n</conversation>\nPredict the user's next message."
        );
        Ok(self
            .isolated_suggestion(
                provider,
                model,
                conversation,
                ticket,
                ready,
                crate::agent::predict::INSTRUCTIONS,
            )
            .await?
            .and_then(|text| clean(&text)))
    }

    pub(in crate::runtime) async fn isolated_suggestion(
        self: &Arc<Self>,
        provider: &str,
        model: String,
        conversation: String,
        ticket: &watch::Receiver<()>,
        ready: Gate,
        instructions: &'static str,
    ) -> Result<Option<String>> {
        let _permit = self.predictions.acquire().await?;
        let cwd = projects::suggestions_folder().await?;
        let mut servers = {
            let data = self.data.lock().await;
            let saved = data.predictions.servers.get(provider);
            saved.cloned().unwrap_or_default()
        };
        let started = std::time::Instant::now();
        // A removed server takes one retry to forget and one to list the rest.
        for _ in 0..3 {
            if !ready().await {
                return Ok(None);
            }
            let launch = crate::adapter_launch(&self.app, provider, cwd.clone())
                .await
                .map_err(crate::unavailable)?
                .ok_or("Agent unavailable")?;
            let question = Question {
                instructions,
                model: model.clone(),
                conversation: conversation.clone(),
                servers: servers.iter().cloned().collect(),
                ticket: ticket.clone(),
                ready: ready.clone(),
            };
            match predict(launch, question).await {
                Ok(Outcome::Answer(text)) => {
                    let text = Some(text);
                    tracing::debug!(%provider, offered = text.is_some(), elapsed_ms = started.elapsed().as_millis(), "prompt suggestion answered");
                    return Ok(text);
                }
                Ok(Outcome::Nothing) => {
                    tracing::debug!(%provider, "prompt suggestion discarded");
                    return Ok(None);
                }
                Ok(Outcome::Servers(names)) => servers.extend(names),
                Ok(Outcome::Stale) => servers.clear(),
                Err(error) => {
                    // Agent errors can repeat the conversation or a credential.
                    tracing::warn!(%provider, code = %error.code, "prompt suggestion failed");
                    return Err("Prompt suggestion failed.".into());
                }
            }
            let mut data = self.data.lock().await;
            data.predictions
                .servers
                .insert(provider.to_owned(), servers.clone());
        }
        tracing::warn!(%provider, "prompt suggestion session kept its MCP servers");
        Err("Prompt suggestion failed.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::preferences;

    fn thread(entries: Value) -> Thread {
        let entries = entries.as_array().unwrap().iter().enumerate();
        let entries = entries.map(|(i, entry)| {
            let mut entry = entry.clone();
            entry["position"] = json!(i);
            entry
        });
        let meta = json!({"id":"thread","workspace":"sample","provider":"example"});
        Thread::new(meta, entries.collect(), Value::Null).unwrap()
    }

    #[test]
    fn the_excerpt_holds_only_typed_messages_and_the_latest_reply() {
        let long = "é".repeat(5_000);
        let text = thread(json!([
            {"type":"user","text":"too old"},
            {"type":"agent","text":"old reply"},
            {"type":"user","text":"first"},
            {"type":"user","text":"automatic","taskId":"task"},
            {"type":"user","text":"woken","wakeId":"wake"},
            {"type":"user","text":"restored notice","delegationNotice":"completion"},
            {"type":"user","text":"resumed","continuation":true},
            {"type":"user","text":"scheduled","automated":true},
            {"type":"user","text":"second"},
            {"type":"user","text":long},
            {"type":"thought","text":"private thought"},
            {"type":"tool","text":"tool output"},
            {"type":"agent","text":format!("start {long}")},
            {"type":"agent","text":"done"},
        ]))
        .excerpt()
        .unwrap();
        assert!(text.contains("first\n---\nsecond\n---\né"));
        assert!(text.ends_with("é\n\ndone"));
        for hidden in [
            "too old",
            "old reply",
            "automatic",
            "woken",
            "restored notice",
            "resumed",
            "scheduled",
            "private thought",
            "tool output",
            "start",
        ] {
            assert!(!text.contains(hidden), "{hidden}");
        }
        assert!(text.chars().count() < MESSAGE_LIMIT + REPLY_LIMIT + 120);
        assert!(
            thread(json!([{"type":"user","text":"hi"}]))
                .excerpt()
                .is_none()
        );
    }

    #[test]
    fn answers_become_one_plain_line_or_nothing() {
        assert_eq!(
            clean(" \"Run the\n tests\" ").as_deref(),
            Some("Run the tests")
        );
        assert_eq!(
            clean("None of these, revert").as_deref(),
            Some("None of these, revert")
        );
        for empty in ["", "NONE", "none.", "\"NONE\"", "…", &"a".repeat(301)] {
            assert_eq!(clean(empty), None, "{empty}");
        }
    }

    #[test]
    fn unused_suggestions_slow_down_and_one_use_restores_the_rate() {
        let mut pace = Pace::default();
        let asked = |pace: &mut Pace| (0..8).filter(|_| pace.due()).count();
        assert_eq!(asked(&mut pace), 8);
        for expected in [4, 2, 1, 1] {
            (0..3).for_each(|_| pace.unused());
            assert_eq!(asked(&mut pace), expected);
        }
        while !pace.due() {}
        pace.unsent();
        assert!(pace.due() && !pace.due(), "a held request keeps its turn");
        pace.restore();
        assert_eq!(asked(&mut pace), 8);
    }

    #[test]
    fn a_damaged_setting_falls_back_to_the_agents_own_suggestions() {
        for saved in [
            json!("model"),
            json!({"mode":"model"}),
            json!({"mode":"later"}),
            json!({"mode":"model","provider":"codex","model":""}),
        ] {
            let prefs = preferences::loaded(&json!({"promptSuggestions":saved,"fontSize":18}));
            assert_eq!(prefs["promptSuggestions"], json!({"mode":"agent"}));
            assert_eq!(prefs["fontSize"], 18);
        }
        let model = json!({"mode":"model","provider":"codex","model":"example"});
        let prefs = preferences::loaded(&json!({"promptSuggestions":model}));
        assert_eq!(prefs["promptSuggestions"], model);
    }
}
