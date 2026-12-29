//! A published app owns its transcript. Only the local viewer chooses a scope or
//! consumes a review. A provider never sees a review ID or a previous session.
use crate::{
    mcp::apps::{self, ChatTurn, Outcome, Review, Role},
    runtime::{Arc, Hub, LabFeature, Result, agent_tools, json, now, uuid},
    storage::{Operation, RecordOperation},
};
use std::collections::{BTreeMap, HashSet};
use tokio::sync::oneshot;
use tuki_protocol::{
    AppChat, AppChatAction, AppChatResult, AppExchange, AppPending, AppScope, AppTarget,
};

pub(in crate::runtime) struct Turn {
    id: String,
    published: i64,
    question: String,
    state: State,
}

enum State {
    Working(oneshot::Sender<()>),
    Review(Box<Review>, AppExchange, i64),
    Saving,
    Failed(&'static str),
}

impl Turn {
    fn pending(&self) -> Result<Option<AppPending>> {
        let id = self.id.clone();
        Ok(match &self.state {
            State::Working(_) => Some(AppPending::Working {
                id,
                question: self.question.clone(),
            }),
            State::Review(ticket, exchange, expires) => Some(AppPending::Review {
                id,
                exchange: exchange.clone(),
                expires: *expires,
                changes: serde_json::from_value(ticket.preview()["changes"].clone())?,
            }),
            State::Saving => Some(AppPending::Saving {}),
            State::Failed(_) => None,
        })
    }
}

// Release builds advertise no accounts until native tool isolation has been
// verified. Debug tests supply a separate scripted peer, never a profile command.
fn scripted() -> Option<Vec<String>> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let cmd: Vec<String> =
        serde_json::from_str(&std::env::var("TUKI_TEST_APP_COMMAND").ok()?).ok()?;
    (!cmd.is_empty()).then_some(cmd)
}

fn agents() -> BTreeMap<String, Vec<String>> {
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
    async fn history(
        &self,
        target: &AppTarget,
        before: Option<String>,
    ) -> Result<Vec<AppExchange>> {
        Ok(serde_json::from_value(
            self.store
                .run(Operation::AppChatHistory {
                    app: target.app.clone(),
                    published: target.published,
                    before,
                })
                .await?,
        )?)
    }

    async fn save_exchange(&self, target: &AppTarget, exchange: AppExchange) -> Result<()> {
        self.store
            .run(Operation::SaveAppExchange {
                app: target.app.clone(),
                published: target.published,
                exchange,
            })
            .await?;
        Ok(())
    }

    pub(super) async fn app_chat(
        self: &Arc<Self>,
        target: AppTarget,
        action: AppChatAction,
    ) -> Result<tuki_protocol::ChatReply> {
        let app = target.app.clone();
        let published = target.published;
        // Stop targets the live turn, not a record view. Reading the definition
        // here would queue Stop behind the very transaction it cannot cancel.
        if !matches!(action, AppChatAction::Stop { .. }) {
            let descriptor = self
                .store
                .run(Operation::DescribeApp {
                    id: app.clone(),
                    published,
                })
                .await?;
            if !descriptor["views"]
                .as_array()
                .is_some_and(|views| views.iter().any(|view| view["id"] == target.view))
            {
                return Err("Reopen the current app view.".into());
            }
        }
        match action {
            AppChatAction::Read { before } => {
                let mut history = self.history(&target, before).await?;
                let older = history.len() > 10;
                history.truncate(10);
                history.reverse();
                let settings = serde_json::from_value(
                    self.store
                        .run(Operation::AppSettings { app: app.clone() })
                        .await?,
                )?;
                let data = self.data.lock().await;
                data.require_lab(LabFeature::Apps)?;
                let turn = data
                    .app_chats
                    .get(&app)
                    .filter(|t| t.published == published);
                let pending = turn.map(Turn::pending).transpose()?.flatten();
                let error = turn.and_then(|t| match t.state {
                    State::Failed(message) => Some(message.to_owned()),
                    _ => None,
                });
                let failed_question = turn
                    .filter(|t| matches!(t.state, State::Failed(_)))
                    .map(|t| t.question.clone());
                drop(data);
                return Ok(tuki_protocol::ChatReply::Read(Box::new(AppChat {
                    failed_question,
                    agents: agents(),
                    settings,
                    history,
                    older,
                    pending,
                    error,
                })));
            }
            AppChatAction::Configure { revision, policy } => {
                self.data.lock().await.require_lab(LabFeature::Apps)?;
                self.store
                    .run(Operation::SetAppSettings {
                        app: app.clone(),
                        expected: revision,
                        policy,
                    })
                    .await?;
                let mut data = self.data.lock().await;
                if data
                    .app_chats
                    .get(&app)
                    .is_some_and(|turn| matches!(turn.state, State::Review(..)))
                {
                    data.app_chats.remove(&app);
                }
            }
            AppChatAction::Send {
                agent,
                model,
                text,
                revision,
                selection,
                scope,
            } => {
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
                if self
                    .store
                    .run(Operation::AppSettings { app: app.clone() })
                    .await?["revision"]
                    != revision
                {
                    return Err("Agent permissions changed. Check the current settings.".into());
                }
                let mut ids = HashSet::new();
                for row in &selection {
                    if !ids.insert(&row.id) {
                        return Err("Duplicate selection.".into());
                    }
                    let current = self
                        .store
                        .run(Operation::Records {
                            app: app.clone(),
                            published,
                            view: target.view.clone(),
                            operation: RecordOperation::Read { id: row.id.clone() },
                        })
                        .await?;
                    if current["trashed"] != false || current["revision"] != row.revision {
                        return Err("Selection changed. Select the records again.".into());
                    }
                }
                let mut recent = Vec::new();
                let mut remaining = 12000;
                for previous in self.history(&target, None).await? {
                    let size = serde_json::to_vec(&previous)?.len();
                    if size > remaining {
                        break;
                    }
                    remaining -= size;
                    recent.push(previous);
                }
                recent.reverse();
                let prompt = json!({
                    "history": recent,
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
                if data.app_chats.get(&app).is_some_and(|t| {
                    t.published == published && !matches!(t.state, State::Failed(_))
                }) {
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
                                let Some(current) =
                                    data.app_chats.get_mut(&app).filter(|t| t.id == id)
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
                                    Some(State::Review(
                                        Box::new(ticket),
                                        exchange,
                                        now() as i64 + 300_000,
                                    ))
                                }
                            }
                        }
                        Err(_) => Some(State::Failed(
                            "Request failed. Check your selection and permissions before trying again.",
                        )),
                    };
                    hub.finish_app_turn(&app, &id, next).await;
                });
            }
            AppChatAction::Stop { id } => {
                let mut data = self.data.lock().await;
                if !data.app_chats.get(&app).is_some_and(|t| {
                    t.id == id && t.published == published && matches!(t.state, State::Working(..))
                }) {
                    return Err("Request already ended.".into());
                }
                if let Some(Turn {
                    state: State::Working(stop),
                    question,
                    ..
                }) = data.app_chats.remove(&app)
                {
                    let _ = stop.send(());
                    data.app_chats.insert(
                        app,
                        Turn {
                            id: uuid(),
                            published,
                            question,
                            state: State::Failed("Request stopped."),
                        },
                    );
                }
            }
            AppChatAction::Resolve { id, approve } => {
                let mut data = self.data.lock().await;
                data.require_lab(LabFeature::Apps)?;
                let turn = data
                    .app_chats
                    .get_mut(&app)
                    .filter(|t| {
                        t.id == id
                            && t.published == published
                            && matches!(t.state, State::Review(..))
                    })
                    .ok_or("Review no longer available.")?;
                let State::Review(review, mut exchange, _) =
                    std::mem::replace(&mut turn.state, State::Saving)
                else {
                    unreachable!()
                };
                let hub = self.clone();
                tokio::spawn(async move {
                    let failure = if approve {
                        review.approve().await.err().map(|_| {
                            State::Failed("Review expired or records changed. No changes saved.")
                        })
                    } else {
                        exchange.result = AppChatResult::Declined {};
                        hub.save_exchange(&target, exchange)
                            .await
                            .err()
                            .map(|_| State::Failed("Declined. Could not save the reply."))
                    };
                    hub.finish_app_turn(&app, &id, failure).await;
                });
            }
        }
        self.data.lock().await.apps_revision = uuid();
        self.notify();
        Ok(tuki_protocol::ChatReply::Changed)
    }

    async fn finish_app_turn(self: &Arc<Self>, app: &str, id: &str, next: Option<State>) {
        let mut data = self.data.lock().await;
        let Some(turn) = data.app_chats.get_mut(app).filter(|t| t.id == id) else {
            return;
        };
        let review = matches!(next, Some(State::Review(..)));
        if let Some(state) = next {
            turn.state = state;
        } else {
            data.app_chats.remove(app);
        }
        data.apps_revision = uuid();
        self.notify();
        if review {
            let weak = Arc::downgrade(self);
            let (app, id) = (app.to_owned(), id.to_owned());
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(300)).await;
                if let Some(hub) = weak.upgrade() {
                    let mut data = hub.data.lock().await;
                    if let Some(turn) = data
                        .app_chats
                        .get_mut(&app)
                        .filter(|t| t.id == id && matches!(t.state, State::Review(..)))
                    {
                        turn.state = State::Failed("Review expired. No changes saved.");
                        data.apps_revision = uuid();
                        hub.notify();
                    }
                }
            });
        }
    }
}
