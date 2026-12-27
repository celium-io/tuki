//! Say what a failure means for this conversation and what to do next.
use super::{Data, Result, Store, Thread, ThreadStatus, Value, json};
use serde::Serialize;
use tuki_protocol::FailureKind;

const CHECK_CHANGES: &str = "It may have changed some files. Check Changes before you continue.";
const CHECK_AGENT: &str =
    "Check that it is installed and up to date in Settings > Agent Providers, then try again.";

pub(super) struct Failure {
    pub kind: FailureKind,
    pub code: Option<i32>,
    pub message: String,
}

/// How far the current message got when the agent failed.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Stage {
    Starting,
    // Nothing came back for the message.
    Unanswered,
    Partial,
    Idle,
}

impl Failure {
    pub(super) fn explain(&self, stage: Stage) -> String {
        use FailureKind::{Incompatible, Other, Rejected, Setup, SignIn, Stopped, Unresponsive};
        let code = self
            .code
            .map_or_else(String::new, |code| format!(" (error {code})"));
        let text = match (self.kind, stage) {
            (SignIn, Stage::Unanswered | Stage::Partial) => {
                "This agent needs you to sign in before it can continue. Sign in, then send your message again.".into()
            }
            (Rejected, Stage::Starting) => format!("The agent could not start{code}. {CHECK_AGENT}"),
            (Rejected, Stage::Unanswered) => {
                format!("The agent could not answer this message{code}. Send it again or start a new thread.")
            }
            (Rejected, Stage::Partial) => {
                format!("The agent ran into a problem and stopped{code}.")
            }
            (Rejected, Stage::Idle) => {
                format!("The agent ran into a problem and stopped{code}. Send a message to start it again.")
            }
            (Stopped, Stage::Starting) => {
                format!("The agent closed before it was ready. {CHECK_AGENT}")
            }
            (Stopped, Stage::Unanswered) => {
                "The agent stopped unexpectedly before it answered. Check Changes, then send a message to continue.".into()
            }
            (Stopped, Stage::Partial) => {
                "The agent stopped unexpectedly before it finished.".into()
            }
            (Stopped, Stage::Idle) => {
                "The agent stopped unexpectedly. Send a message to start it again.".into()
            }
            (SignIn | Setup | Incompatible | Unresponsive | Other, _) => {
                self.message.clone()
            }
        };
        let changed = stage == Stage::Partial || self.kind == Unresponsive;
        if changed && self.kind != Other {
            format!("{text} {CHECK_CHANGES}")
        } else {
            text
        }
    }
}

pub(super) fn ended(outcome: &str, partial: bool) -> String {
    match outcome {
        "max_tokens" => "The agent reached its output limit. Send a message to continue.".into(),
        "max_turn_requests" => {
            "The agent reached its step limit for one turn. Send a message to continue.".into()
        }
        "refusal" => {
            "The agent declined to continue. Rephrase your message or start a new thread.".into()
        }
        "error" if partial => {
            format!("The agent ran into a problem and stopped. {CHECK_CHANGES}")
        }
        "error" => {
            "The agent could not answer this message. Send it again or start a new thread.".into()
        }
        other => format!("Turn ended · {}", other.replace('_', " ")),
    }
}

/// The agent confirmed that it can answer without another sign-in.
fn signed_in(state: &str) -> bool {
    matches!(
        state.split(" / ").next(),
        Some("authenticated" | "not_required")
    )
}

impl Thread {
    /// Whether the agent sent anything after the latest message.
    pub(super) fn partial_turn(&self) -> bool {
        self.entries
            .iter()
            .rev()
            .find(|e| !matches!(e.fields["type"].as_str(), Some("notice")))
            .is_some_and(|e| e.fields["type"] != "user")
    }

    pub(super) fn failure_stage(&self) -> Stage {
        match self.chat.status {
            ThreadStatus::Starting => Stage::Starting,
            ThreadStatus::Working | ThreadStatus::Stopping if self.partial_turn() => Stage::Partial,
            ThreadStatus::Working | ThreadStatus::Stopping => Stage::Unanswered,
            _ => Stage::Idle,
        }
    }

    // One current problem per conversation. A retry replaces it, so repeated
    // attempts cannot fill the transcript.
    pub(super) fn set_failure(&mut self, kind: impl Serialize, text: &str) {
        self.meta.fields["agentFailure"] = json!({"kind":kind,"text":text});
    }

    /// Whether the latest message asked the agent to forget the conversation.
    pub(super) fn clearing(&self) -> bool {
        self.entries
            .iter()
            .rev()
            .find(|e| e.fields["type"] == "user")
            .and_then(|e| e.fields["text"].as_str())
            .is_some_and(|text| text.trim() == "/clear")
    }

    pub(super) fn offer_new_thread(&mut self) {
        self.add(json!({
            "type":"notice",
            "newThread":true,
            "text":"This agent cannot clear a conversation in Tuki. Start a new thread to begin with an empty history.",
        }));
    }

    /// Agents can return to a safer approval mode after a reconnect. Say so,
    /// because nobody chose the change. Never restore the earlier mode.
    pub(super) fn note_mode(&mut self, options: &[tuki_protocol::ConfigOption]) {
        let mode = options.iter().find(|o| o.id == "mode").map(|mode| {
            let name = mode
                .choices
                .iter()
                .find(|c| c.id == mode.value)
                .map(|c| c.name.as_str())
                .filter(|name| !name.is_empty())
                .unwrap_or(&mode.value);
            json!({
                "id": &mode.value[..mode.value.floor_char_boundary(256)],
                "name": &name[..name.floor_char_boundary(256)],
            })
        });
        let last = self.meta.fields["lastMode"].take();
        if !self.chat.configured
            && let Some(mode) = &mode
            && last.is_object()
            && last["id"] != mode["id"]
        {
            self.notice(&format!(
                "Approvals changed from {} to {} when the agent reconnected. Choose the mode again if you still want it.",
                last["name"].as_str().unwrap_or("another mode"),
                mode["name"].as_str().unwrap_or("another mode"),
            ));
        }
        self.meta.fields["lastMode"] = json!(mode);
    }

    pub(super) fn clear_failure(&mut self) {
        if !self.meta.fields["agentFailure"].is_null() {
            self.meta.fields["agentFailure"] = Value::Null;
        }
    }
}

impl Data {
    /// Drop the sign-in warning once the agent confirms the account. Queued
    /// messages stay paused until someone resumes them.
    pub(in crate::runtime) async fn clear_sign_in(
        &mut self,
        store: &Store,
        provider: &str,
        state: &str,
    ) -> Result<()> {
        if !signed_in(state) {
            return Ok(());
        }
        for thread in self.threads.values_mut() {
            if thread.meta.provider == provider
                && thread.meta.fields["agentFailure"]["kind"] == json!(FailureKind::SignIn)
            {
                thread.clear_failure();
                thread.save(store).await?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn failure(kind: FailureKind, code: Option<i32>) -> Failure {
        Failure {
            kind,
            code,
            message: "Fallback.".into(),
        }
    }

    #[test]
    fn partial_work_always_carries_a_warning() {
        for kind in [
            FailureKind::SignIn,
            FailureKind::Rejected,
            FailureKind::Stopped,
            FailureKind::Unresponsive,
        ] {
            let text = failure(kind, Some(-32603)).explain(Stage::Partial);
            assert!(text.ends_with(CHECK_CHANGES), "{text}");
        }
        assert!(
            !failure(FailureKind::Rejected, None)
                .explain(Stage::Unanswered)
                .contains("changed some files")
        );
    }

    #[test]
    fn an_unconfirmed_account_never_counts_as_signed_in() {
        assert!(signed_in("authenticated / Example (active)"));
        assert!(signed_in("not_required"));
        for state in ["unauthenticated", "unknown", "status_unavailable", ""] {
            assert!(!signed_in(state), "{state}");
        }
    }
}
