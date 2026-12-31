//! Only a connected local viewer can choose an app scope or resolve a review.
use crate::runtime::{Arc, Hub, LabFeature, Result, apps::Message, uuid};
use crate::storage::{AppOperation, AppResult};
use tuki_protocol::{AppChat, AppChatAction, AppTarget, ChatReply};

impl Hub {
    pub(super) async fn app_chat(
        self: &Arc<Self>,
        target: AppTarget,
        action: AppChatAction,
    ) -> Result<ChatReply> {
        let app = target.app.clone();
        let published = target.published;
        match action {
            AppChatAction::Read { before } => {
                let AppResult::Chat {
                    settings,
                    mut history,
                } = self
                    .store
                    .app(AppOperation::Chat {
                        target,
                        before,
                        selection: Vec::new(),
                        revision: None,
                    })
                    .await?
                else {
                    return Err("Missing app chat".into());
                };
                let older = history.len() > 10;
                history.truncate(10);
                history.reverse();
                let mut data = self.data.lock().await;
                data.require_lab(LabFeature::Apps)?;
                let agents = crate::mcp::apps::agents(&self.app, &data.agents);
                let turn = data
                    .app_chats
                    .get_mut(&app)
                    .filter(|t| t.published == published);
                let mut page = AppChat {
                    settings,
                    history,
                    older,
                    agents,
                    pending: None,
                    error: None,
                    failed_question: None,
                };
                if let Some(turn) = turn
                    && turn.project(&mut page)?
                {
                    data.apps_revision = uuid();
                    self.notify();
                }
                drop(data);
                return Ok(ChatReply::Read(Box::new(page)));
            }
            AppChatAction::Configure { revision, policy } => {
                self.configure_app(target, revision, policy).await?
            }
            AppChatAction::Send {
                agent,
                model,
                text,
                revision,
                selection,
                scope,
            } => {
                self.start_app_turn(
                    target,
                    Message {
                        agent,
                        model,
                        text,
                        revision,
                        selection,
                        scope,
                    },
                )
                .await?;
            }
            // Stop cannot queue behind the transaction it is trying to cancel.
            AppChatAction::Stop { id } => self.stop_app_turn(&target, &id).await?,
            AppChatAction::Resolve { id, approve } => {
                self.resolve_app_review(target, id, approve).await?
            }
        }
        self.data.lock().await.apps_revision = uuid();
        self.notify();
        Ok(ChatReply::Changed)
    }
}
