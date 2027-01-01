//! Only a connected local viewer can choose an app scope or resolve a review.
use crate::runtime::{Arc, Hub, LabFeature, Result, apps::Message, uuid};
use crate::storage::{AppOperation, AppResult};
use tuki_protocol::{AppChat, AppChatAction, AppTarget, ChatReply};

impl Hub {
    pub(super) async fn app_chat(
        self: &Arc<Self>,
        target: AppTarget,
        conversation: Option<String>,
        action: AppChatAction,
    ) -> Result<ChatReply> {
        if conversation
            .as_ref()
            .is_some_and(|s| !uuid::Uuid::parse_str(s).is_ok_and(|id| id.to_string() == *s))
        {
            return Err("Invalid app conversation.".into());
        }
        let key = (target.app.clone(), conversation);
        let published = target.published;
        match action {
            AppChatAction::Read { before } => {
                let AppResult::Chat {
                    settings,
                    mut history,
                    mut conversations,
                } = self
                    .store
                    .app(AppOperation::Chat {
                        target,
                        conversation: key.1.clone(),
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
                let agents = crate::mcp::apps::agents(
                    crate::mcp::apps::AgentUse::Apps,
                    &self.app,
                    &data.agents,
                );
                data.app_conversations(&key.0, published, &mut conversations);
                let turn = data
                    .app_chats
                    .get_mut(&key)
                    .filter(|t| t.published == published);
                let mut page = AppChat {
                    conversations,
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
                    key,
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
            AppChatAction::Stop { id } => self.stop_app_turn(&key, published, &id).await?,
            AppChatAction::Resolve { id, approve } => {
                self.resolve_app_review(target, key, id, approve).await?
            }
        }
        self.data.lock().await.apps_revision = uuid();
        self.notify();
        Ok(ChatReply::Changed)
    }
}
