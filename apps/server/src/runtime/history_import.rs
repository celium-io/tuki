//! A short-lived list belongs to one desktop connection. The committed threads
//! themselves are the durable progress record, including after a lost reply.
use super::{Arc, Data, Hub, Result, Value, agent_tools, json, uuid};
use crate::agent::history_import::{self, Request, Response};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tuki_protocol::{ChatImportChoice, ChatImportList, WorkspaceReply};

#[derive(Default)]
pub(super) struct Listings(Vec<Arc<Source>>);
struct Source {
    id: String,
    root: String,
    provider: String,
    revision: Value,
    sessions: u64,
    issued: Instant,
    list: history_import::List,
}
impl Source {
    fn check(&self, data: &Data) -> Result<()> {
        data.check_project(&self.root)?;
        agent_tools::validate_provider(data, &self.provider)?;
        if self.issued.elapsed() > Duration::from_secs(1800)
            || self.sessions
                != data
                    .session_revisions
                    .get(&self.provider)
                    .copied()
                    .unwrap_or_default()
            || self.revision != data.provider_revision(&self.provider)
        {
            return Err("Refresh the list of chats.".into());
        }
        Ok(())
    }
    fn saved(&self, data: &Data, id: &str) -> Result<bool> {
        self.check(data)?;
        for t in data.threads.values() {
            let origin = &t.meta.fields["chatImport"];
            if t.meta.workspace == self.root
                && origin["provider"] == self.provider
                && origin["sessionId"] == id
            {
                return Ok(true);
            }
            if t.meta.provider != self.provider {
                continue;
            }
            if t.chat.pending_session_changes.contains(id) {
                return Err("A session change is in progress.".into());
            }
            if t.meta.workspace == self.root && t.local_session_id() == Some(id) {
                if t.composer.is_some() || t.meta.fields["pendingSession"]["type"] == "import" {
                    return Err("Open the pending chat before importing it.".into());
                }
                return Ok(true);
            }
        }
        Ok(false)
    }
    async fn request(&self, hub: &Hub, request: Request) -> Result<Response> {
        let _slot = hub
            .imports
            .try_acquire()
            .map_err(|_| "Another chat import is in progress. Try again.")?;
        hub.require_folder(&self.root).await?;
        let launch = crate::adapter_launch(&hub.app, &self.provider, self.root.clone().into())
            .await
            .map_err(crate::unavailable)?
            .ok_or("Agent unavailable.")?;
        self.check(&*hub.data.lock().await)?;
        match tokio::time::timeout(
            Duration::from_secs(60),
            history_import::run(launch, request),
        )
        .await
        {
            Ok(Ok(Response::Unsupported)) => {
                Err("This agent cannot list and replay saved chats.".into())
            }
            Ok(Ok(response)) => Ok(response),
            Ok(Err(_)) => Err("Could not read chats. Check agent sign-in and try again.".into()),
            Err(_) => Err("The agent took too long. Try again.".into()),
        }
    }
}
impl Hub {
    pub(super) async fn list_imports(
        &self,
        listings: Arc<Mutex<Listings>>,
        root: String,
        provider: String,
    ) -> Result<WorkspaceReply> {
        let data = self.data.lock().await;
        let mut source = Source {
            id: uuid(),
            revision: data.provider_revision(&provider),
            sessions: data
                .session_revisions
                .get(&provider)
                .copied()
                .unwrap_or_default(),
            issued: Instant::now(),
            root,
            provider,
            list: Default::default(),
        };
        source.check(&data)?;
        drop(data);
        let Response::Listed(mut list) = source.request(self, Request::List).await? else {
            return Err("Expected a list of chats.".into());
        };
        let mut chats = Vec::new();
        {
            let data = self.data.lock().await;
            source.check(&data)?;
            for (id, title) in &mut list.chats {
                let mut safe = id.clone();
                agent_tools::secrets::redact_text(&mut safe, 0, &mut 0);
                if safe != *id {
                    return Err("This list contains an invalid session ID.".into());
                }
                agent_tools::secrets::redact_text(title, 0, &mut 0);
                chats.push(ChatImportChoice {
                    session_id: id.clone(),
                    title: title.clone(),
                    saved: source.saved(&data, id).unwrap_or(false),
                });
            }
        }
        let reply = ChatImportList {
            listing_id: source.id.clone(),
            read_only: list.read_only,
            truncated: list.truncated,
            chats,
        };
        source.list = list;
        let mut saved = listings.lock().await;
        saved
            .0
            .retain(|s| s.root != source.root || s.provider != source.provider);
        if saved.0.len() >= 16 {
            saved.0.remove(0);
        }
        saved.0.push(Arc::new(source));
        Ok(WorkspaceReply::ListChatImports(reply))
    }

    pub(super) async fn import_chat(
        self: &Arc<Self>,
        listings: Arc<Mutex<Listings>>,
        listing_id: String,
        session_id: String,
    ) -> Result<WorkspaceReply> {
        let saved = listings.lock().await;
        let source = saved
            .0
            .iter()
            .find(|s| s.id == listing_id)
            .cloned()
            .ok_or("Refresh the list of chats.")?;
        drop(saved);
        let (_, title) = source
            .list
            .chats
            .iter()
            .find(|(id, _)| *id == session_id)
            .ok_or("Choose a listed chat.")?;
        if source.saved(&*self.data.lock().await, &session_id)? {
            return Ok(WorkspaceReply::ImportChat(false));
        }
        let Response::History(mut messages) = source
            .request(
                self,
                Request::Replay {
                    id: session_id.clone(),
                    read_only: source.list.read_only,
                },
            )
            .await?
        else {
            return Err("Expected chat history.".into());
        };
        for message in &mut messages {
            agent_tools::secrets::redact_text(&mut message.text, 0, &mut 0);
        }
        self.require_folder(&source.root).await?;
        // A disconnect may drop the request while SQLite is committing. Finish
        // publishing the matching thread independently of the socket.
        let title = title.clone();
        let hub = self.clone();
        tokio::spawn(async move {
            let mut data = hub.data.lock().await;
            if source.saved(&data, &session_id)? {
                return Ok(WorkspaceReply::ImportChat(false));
            }
            // A later handoff replaces the active agent and session ID.
            let origin = json!({"provider": source.provider, "sessionId": session_id});
            let mut thread = data.new_thread(
                source.root.clone(),
                Some(source.provider.clone()),
                json!({"title":title,"sessionId":session_id,"chatImport":origin}),
            )?;
            for message in messages {
                thread.add(json!({"type":message.role,"text":message.text,"timeUnknown":true}));
            }
            data.save_new_thread(&hub.store, thread).await?;
            hub.notify();
            Ok(WorkspaceReply::ImportChat(true))
        })
        .await
        .map_err(|_| "Could not save this chat.")?
    }
}
