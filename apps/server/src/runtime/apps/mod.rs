//! App turns outlive viewers. Only the working phase can be cancelled.
use super::{Arc, Hub, LabFeature, Result, uuid};
use crate::{
    mcp::apps::{self, Review},
    storage::AppOperation,
};
use std::time::Instant;
use tokio::sync::oneshot;
use tuki_protocol::{AppChat, AppChatResult, AppExchange, AppPending, AppPolicy, AppTarget};

mod request;
pub(super) use request::Message;

pub(super) struct BuilderTurn {
    pub(super) id: String,
    pub(super) agent: String,
    pub(super) stop: oneshot::Sender<()>,
}

impl super::Data {
    pub(super) fn app_agent_in_use(&self, agent: &str) -> bool {
        self.app_builder
            .as_ref()
            .is_some_and(|turn| turn.agent == agent && !turn.stop.is_closed())
            || self
                .app_chats
                .values()
                .any(|turn| turn.agent == agent && matches!(turn.state, State::Working(_)))
    }
}

pub(super) struct Turn {
    agent: String,
    id: String,
    pub(super) published: i64,
    question: String,
    state: State,
}

enum State {
    Working(oneshot::Sender<()>),
    Review(Box<Review>, AppExchange),
    Saving,
    Failed(&'static str),
}

impl Turn {
    fn stop(&mut self) {
        self.id = uuid();
        if let State::Working(stop) =
            std::mem::replace(&mut self.state, State::Failed("Request stopped."))
        {
            let _ = stop.send(());
        }
    }

    fn expire(&mut self, now: Instant) -> bool {
        if matches!(&self.state, State::Review(ticket, _) if now >= ticket.deadline()) {
            self.state = State::Failed("Review expired. No changes saved.");
            return true;
        }
        false
    }

    fn take_review(&mut self, now: Instant) -> Option<(Box<Review>, AppExchange)> {
        if self.expire(now) || !matches!(self.state, State::Review(..)) {
            return None;
        }
        let State::Review(ticket, exchange) = std::mem::replace(&mut self.state, State::Saving)
        else {
            unreachable!()
        };
        Some((ticket, exchange))
    }

    pub(super) fn project(&mut self, page: &mut AppChat) -> Result<bool> {
        let expired = self.expire(Instant::now());
        let id = self.id.clone();
        page.pending = match &self.state {
            State::Working(_) => Some(AppPending::Working {
                id,
                question: self.question.clone(),
            }),
            State::Review(ticket, exchange) => Some(AppPending::Review {
                id,
                exchange: exchange.clone(),
                expires: ticket.expires(),
                changes: ticket.changes()?,
            }),
            State::Saving => Some(AppPending::Saving {}),
            State::Failed(message) => {
                page.error = Some((*message).to_owned());
                page.failed_question = Some(self.question.clone());
                None
            }
        };
        Ok(expired)
    }
}

impl Hub {
    async fn save_exchange(&self, target: &AppTarget, exchange: AppExchange) -> Result<()> {
        self.store
            .app(AppOperation::SaveAppExchange {
                app: target.app.clone(),
                published: target.published,
                exchange,
            })
            .await?;
        Ok(())
    }

    pub(super) async fn configure_app(
        &self,
        target: AppTarget,
        revision: i64,
        policy: AppPolicy,
    ) -> Result<()> {
        let app = target.app.clone();
        self.store.app(AppOperation::CheckView(target)).await?;
        self.data.lock().await.require_lab(LabFeature::Apps)?;
        self.store
            .app(AppOperation::SetAppSettings {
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
        Ok(())
    }

    pub(super) async fn stop_app_turn(&self, target: &AppTarget, id: &str) -> Result<()> {
        let mut data = self.data.lock().await;
        let turn = data
            .app_chats
            .get_mut(&target.app)
            .filter(|t| {
                t.id == id
                    && t.published == target.published
                    && matches!(t.state, State::Working(_))
            })
            .ok_or("Request already ended.")?;
        turn.stop();
        Ok(())
    }

    pub(super) async fn resolve_app_review(
        self: &Arc<Self>,
        target: AppTarget,
        id: String,
        approve: bool,
    ) -> Result<()> {
        let app = target.app.clone();
        let published = target.published;
        self.store
            .app(AppOperation::CheckView(target.clone()))
            .await?;
        let mut data = self.data.lock().await;
        data.require_lab(LabFeature::Apps)?;
        let turn = data
            .app_chats
            .get_mut(&app)
            .filter(|t| {
                t.id == id && t.published == published && matches!(t.state, State::Review(..))
            })
            .ok_or("Review no longer available.")?;
        let Some((review, mut exchange)) = turn.take_review(Instant::now()) else {
            data.apps_revision = uuid();
            self.notify();
            return Err("Review no longer available.".into());
        };
        let hub = self.clone();
        tokio::spawn(async move {
            let failure =
                if approve {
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

        Ok(())
    }

    async fn finish_app_turn(self: &Arc<Self>, app: &str, id: &str, next: Option<State>) {
        let mut data = self.data.lock().await;
        let Some(turn) = data.app_chats.get_mut(app).filter(|t| t.id == id) else {
            return;
        };
        let deadline = match &next {
            Some(State::Review(ticket, _)) => Some(ticket.deadline()),
            _ => None,
        };
        if let Some(state) = next {
            turn.state = state;
        } else {
            data.app_chats.remove(app);
        }
        data.apps_revision = uuid();
        self.notify();
        if let Some(deadline) = deadline {
            let weak = Arc::downgrade(self);
            let (app, id) = (app.to_owned(), id.to_owned());
            tokio::spawn(async move {
                tokio::time::sleep_until(deadline.into()).await;
                if let Some(hub) = weak.upgrade() {
                    let mut data = hub.data.lock().await;
                    if let Some(turn) = data.app_chats.get_mut(&app).filter(|t| t.id == id)
                        && turn.expire(Instant::now())
                    {
                        data.apps_revision = uuid();
                        hub.notify();
                    }
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tuki_protocol::AppScope;

    #[test]
    fn only_working_app_requests_hold_their_own_installations() {
        let mut data = crate::runtime::Data::default();
        let (stop, mut builder) = oneshot::channel();
        data.app_builder = Some(BuilderTurn {
            id: uuid(),
            agent: "designer".into(),
            stop,
        });
        let (stop, mut chat) = oneshot::channel();
        data.app_chats.insert(
            "notes".into(),
            Turn {
                id: uuid(),
                agent: "writer".into(),
                published: 1,
                question: "Add a tree".into(),
                state: State::Working(stop),
            },
        );
        assert!(data.agent_in_use("designer"));
        assert!(data.agent_in_use("writer"));
        assert!(!data.agent_in_use("other"));

        builder.close();
        assert!(!data.agent_in_use("designer"));
        assert!(data.agent_in_use("writer"));
        data.app_chats.get_mut("notes").unwrap().stop();
        assert_eq!(chat.try_recv(), Ok(()));
        assert!(!data.agent_in_use("writer"));
    }

    #[tokio::test]
    async fn approval_and_expiry_have_one_winner_even_if_the_timer_is_late() {
        for before in [true, false] {
            let (ticket, _stop) = apps::pending_review().await;
            let deadline = ticket.deadline();
            let exchange = AppExchange {
                id: uuid(),
                question: "Add a tree".into(),
                answer: "Apple".into(),
                agent: "Example".into(),
                model: "Basic".into(),
                scope: AppScope::WholeApp,
                selected: 0,
                result: AppChatResult::Pending {},
            };
            let mut turn = Turn {
                id: exchange.id.clone(),
                agent: exchange.agent.clone(),
                published: 1,
                question: exchange.question.clone(),
                state: State::Review(ticket, exchange),
            };
            if before {
                let (review, _) = turn
                    .take_review(deadline - Duration::from_nanos(1))
                    .unwrap();
                assert!(!turn.expire(deadline));
                assert!(matches!(turn.state, State::Saving));
                review.approve().await.unwrap();
            } else {
                assert!(turn.take_review(deadline).is_none());
                assert!(matches!(
                    turn.state,
                    State::Failed("Review expired. No changes saved.")
                ));
            }
            assert!(turn.take_review(deadline).is_none());
            assert!(!turn.expire(deadline));
        }
    }
}
