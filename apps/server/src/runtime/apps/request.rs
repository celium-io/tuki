//! Validate one message and capture its scope before starting an isolated session.
use super::{Arc, Hub, LabFeature, Result, State, Turn, apps, uuid};
use crate::{
    mcp::apps::{ChatTurn, Outcome, Role, Selection},
    runtime::{agent_tools, json},
    storage::{AppOperation, AppResult},
};
use std::time::Instant;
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

impl Hub {
    pub(in crate::runtime) async fn start_app_turn(
        self: &Arc<Self>,
        target: AppTarget,
        key: super::ChatKey,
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
                conversation: key.1.clone(),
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
            conversation: key.1.clone(),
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
        };
        let (stop, stopped) = oneshot::channel();
        let mut data = self.data.lock().await;
        data.require_lab(LabFeature::Apps)?;
        let selected = Selection::resolve(
            apps::AgentUse::Apps,
            &self.app,
            &data.agents,
            &exchange.agent,
            &exchange.model,
        )?;
        if let Some(t) = data.app_chats.get_mut(&key)
            && t.published == published
            && !t.expire(Instant::now())
            && !matches!(t.state, State::Failed(_))
        {
            return Err("Finish the current app request first.".into());
        }
        // Keep parallel sessions bounded, even when clients supply fresh chat IDs.
        if !data.app_chats.contains_key(&key)
            && data
                .app_chats
                .keys()
                .filter(|(owner, _)| owner == &app)
                .count()
                >= 8
        {
            let failed = data
                .app_chats
                .iter()
                .find(|((owner, _), t)| {
                    owner == &app
                        && (t.published != published || matches!(t.state, State::Failed(_)))
                })
                .map(|(k, _)| k.clone());
            if let Some(old) = failed {
                data.app_chats.remove(&old);
            } else {
                return Err("Finish an active chat in this app first.".into());
            }
        }
        data.app_chats.insert(
            key.clone(),
            Turn {
                agent: exchange.agent.clone(),
                model: exchange.model.clone(),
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
                result=apps::chat(&hub.app,role,prompt,selected,turn)=>result,
            };
            let answer = match answer {
                Ok(prepared) => {
                    {
                        let mut data = hub.data.lock().await;
                        let Some(current) = data.app_chats.get_mut(&key).filter(|t| t.id == id)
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
            hub.finish_app_turn(&key, &id, next).await;
        });

        Ok(())
    }
}
