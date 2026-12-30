//! Validate one message and capture its scope before starting an isolated session.
use super::{Arc, Hub, LabFeature, Result, State, Turn, apps, uuid};
use crate::{
    mcp::apps::{ChatTurn, Outcome, Role},
    runtime::{agent_tools, json},
    storage::{AppOperation, AppResult},
};
use std::{collections::BTreeMap, time::Instant};
use tokio::sync::oneshot;
use tuki_protocol::{AppChatResult, AppExchange, AppRowKey, AppScope, AppTarget};

pub(in crate::runtime) struct Message {
    pub agent: String,
    pub model: String,
    pub text: String,
    pub revision: i64,
    pub selection: Vec<AppRowKey>,
    pub scope: AppScope,
}

// Release builds advertise no accounts until native tool isolation has been
// verified. Debug tests supply a separate scripted peer, never a profile command.
pub(in crate::runtime) fn scripted() -> Option<Vec<String>> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let cmd: Vec<String> =
        serde_json::from_str(&std::env::var("TUKI_TEST_APP_COMMAND").ok()?).ok()?;
    (!cmd.is_empty()).then_some(cmd)
}

pub(in crate::runtime) fn agents() -> BTreeMap<String, Vec<String>> {
    if scripted().is_none() {
        return BTreeMap::new();
    }
    BTreeMap::from([
        (
            "Test assistant".into(),
            vec!["Standard".into(), "Detailed".into()],
        ),
        ("Test reviewer".into(), vec!["Standard".into()]),
    ])
}

impl Hub {
    pub(in crate::runtime) async fn start_app_turn(
        self: &Arc<Self>,
        target: AppTarget,
        message: Message,
    ) -> Result<()> {
        let Message {
            agent,
            model,
            text,
            revision,
            selection,
            scope,
        } = message;
        let app = target.app.clone();
        let published = target.published;
        if !agents()
            .get(&agent)
            .is_some_and(|models| models.contains(&model))
        {
            return Err("No verified app agent is available.".into());
        }
        let mut command = scripted().ok_or("Agent unavailable.")?;
        command.extend([agent.clone(), model.clone()]);
        if text.trim().is_empty()
            || text.len() > 12000
            || selection.len() > 50
            || (selection.is_empty() && scope == AppScope::Selected)
        {
            return Err("Check the message and selection.".into());
        }
        let mut safe = json!(text);
        agent_tools::secrets::redact(&mut safe);
        if safe != text {
            return Err("Remove the credential from your message.".into());
        }

        let AppResult::Chat { mut history, .. } = self
            .store
            .app(AppOperation::Chat {
                target: target.clone(),
                before: None,
                selection: selection.clone(),
                revision: Some(revision),
            })
            .await?
        else {
            return Err("Missing app chat".into());
        };
        history.reverse();
        let prompt = json!({
            "history": history,
            "view": target.view,
            "selected": selection,
            "writeScope": scope,
            "message": text,
        })
        .to_string();
        if prompt.len() > 32000 {
            return Err("Shorten your message.".into());
        }
        let id = uuid();
        let exchange = AppExchange {
            id: id.clone(),
            question: text.clone(),
            answer: String::new(),
            agent,
            model,
            scope,
            selected: selection.len() as u32,
            result: AppChatResult::Answer {},
        };
        let turn = ChatTurn {
            exchange: exchange.clone(),
            revision,
            view: target.view.clone(),
            selection,
            command,
        };
        let (stop, stopped) = oneshot::channel();
        let mut data = self.data.lock().await;
        data.require_lab(LabFeature::Apps)?;
        if let Some(t) = data.app_chats.get_mut(&app)
            && t.published == published
            && !t.expire(Instant::now())
            && !matches!(t.state, State::Failed(_))
        {
            return Err("Finish the current app request first.".into());
        }
        data.app_chats.insert(
            app.clone(),
            Turn {
                id: id.clone(),
                published,
                question: text,
                state: State::Working(stop),
            },
        );
        let hub = self.clone();
        tokio::spawn(async move {
            let role = Role::Assistant {
                id: app.clone(),
                published,
            };
            let answer = tokio::select! {
                biased;
                _=stopped=>return,
                result=apps::chat(&hub.app,role,prompt,turn)=>result,
            };
            let answer = match answer {
                Ok(prepared) => {
                    {
                        let mut data = hub.data.lock().await;
                        let Some(current) = data.app_chats.get_mut(&app).filter(|t| t.id == id)
                        else {
                            return;
                        };
                        current.state = State::Saving;
                        data.apps_revision = uuid();
                        hub.notify();
                    }
                    prepared.finish().await
                }
                Err(error) => Err(error),
            };
            let next = match answer {
                Ok(answer) => {
                    let mut exchange = exchange;
                    exchange.answer = answer.text;
                    match answer.changes {
                        Outcome::Applied(_) => None,
                        Outcome::Unchanged => hub
                            .save_exchange(&target, exchange)
                            .await
                            .err()
                            .map(|_| State::Failed("Could not save the reply.")),
                        Outcome::Review(ticket) => {
                            exchange.result = AppChatResult::Pending {};
                            Some(State::Review(ticket, exchange))
                        }
                    }
                }
                Err(_) => Some(State::Failed(
                    "Request failed. Check your selection and permissions before trying again.",
                )),
            };
            hub.finish_app_turn(&app, &id, next).await;
        });

        Ok(())
    }
}
