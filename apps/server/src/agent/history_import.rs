//! Disposable history reads. Never offer file, terminal, MCP or permission handlers.
use super::{AcpAgentConfig, Agent, Client, Error, Launch, ProtocolVersion, acp, tokens};
use agent_client_protocol::{
    JsonRpcRequest, JsonRpcResponse, v1,
    v2::{self, InitializeOutcome, schema as v},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, Serialize, Deserialize, JsonRpcRequest)]
#[request(method="_session/read",response=ReadReply)]
#[serde(rename_all = "camelCase")]
struct Read {
    session_id: String,
    cwd: PathBuf,
}
#[derive(Clone, Debug, Serialize, Deserialize, JsonRpcResponse)]
struct ReadReply {}

#[derive(Default)]
pub(crate) struct List {
    pub chats: Vec<(String, String)>,
    pub truncated: bool,
    pub read_only: bool,
}
#[derive(Clone)]
pub(crate) enum Request {
    List,
    Replay { id: String, read_only: bool },
}
pub(crate) enum Response {
    Listed(List),
    History(Vec<Message>),
    Unsupported,
}
pub(crate) struct Message {
    pub role: &'static str,
    pub text: String,
}
#[derive(Default)]
struct Transcript {
    target: Option<String>,
    messages: Vec<Message>,
    last: Option<String>,
    positions: std::collections::HashMap<String, usize>,
    size: usize,
    complete: bool,
    failed: bool,
}
impl Transcript {
    fn update(&mut self, params: Value) {
        if self.failed
            || self.complete
            || self.target.is_none()
            || params["sessionId"].as_str() != self.target.as_deref()
        {
            return;
        }
        let u = &params["update"];
        let role = match u["sessionUpdate"].as_str() {
            Some("user_message_chunk" | "user_message") => "user",
            Some("agent_message_chunk" | "agent_message") => "agent",
            Some("user_message_patch" | "agent_message_patch") => {
                self.failed = true;
                return;
            }
            Some("replay_complete") => {
                self.complete = true;
                return;
            }
            _ => return,
        };
        let snapshot = matches!(
            u["sessionUpdate"].as_str(),
            Some("user_message" | "agent_message")
        );
        let blocks = if snapshot {
            match u.get("content") {
                None => return, // Only metadata changed.
                Some(Value::Null) => &[][..],
                Some(Value::Array(blocks)) => blocks.as_slice(),
                _ => {
                    self.failed = true;
                    return;
                }
            }
        } else {
            std::slice::from_ref(&u["content"])
        };
        let mut text = String::new();
        for block in blocks {
            if block["type"] != "text" {
                continue;
            }
            let Some(part) = block["text"].as_str() else {
                self.failed = true;
                return;
            };
            text.push_str(part);
        }
        self.size += text.len();
        if self.size > 16 * 1024 * 1024 || self.messages.len() >= 50_000 {
            self.failed = true;
            return;
        }
        let id = u["messageId"].as_str();
        if let Some(key) = id {
            if key.is_empty() || key.len() > 1024 {
                self.failed = true;
                return;
            }
            if let Some(position) = self.positions.get(key) {
                let previous = &mut self.messages[*position];
                if previous.role != role {
                    self.failed = true;
                    return;
                }
                if snapshot {
                    previous.text = text;
                } else {
                    previous.text.push_str(&text);
                }
                return;
            }
            self.positions.insert(key.to_owned(), self.messages.len());
        } else if !snapshot
            && self.last.is_none()
            && let Some(last) = self.messages.last_mut()
            && last.role == role
        {
            last.text.push_str(&text);
            return;
        }
        self.messages.push(Message { role, text });
        self.last = id.map(str::to_owned);
    }
    fn finish(&mut self, v2: bool) -> Result<Response, Error> {
        self.messages.retain(|m| !m.text.trim().is_empty());
        if self.failed || (v2 && !self.complete) || self.messages.is_empty() {
            return Err(Error::invalid_params());
        }
        Ok(Response::History(std::mem::take(&mut self.messages)))
    }
}

impl List {
    fn push(&mut self, id: String, title: Option<String>) {
        if id.is_empty() || id.len() > 1024 || self.chats.iter().any(|(key, _)| key == &id) {
            return;
        }
        if self.chats.len() >= 250 {
            self.truncated = true;
            return;
        }
        let title = title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Untitled chat".into());
        self.chats.push((id, title.chars().take(256).collect()));
    }
}

pub(crate) async fn run(launch: Launch, request: Request) -> Result<Response, Error> {
    let mut args = launch.command.into_iter();
    let config = AcpAgentConfig::new(args.next().ok_or_else(Error::invalid_params)?)
        .args(args)
        .envs(launch.env);
    let transcript = Arc::new(Mutex::new(Transcript::default()));
    let updates = transcript.clone();
    let capture = transcript.clone();
    let complete = Arc::new(tokio::sync::Notify::new());
    let done = complete.clone();
    let root = launch.cwd.clone();
    let action = request.clone();
    let answer = Client
        .v2()
        .on_receive_notification(
            async move |message: tokens::Notification, _cx| {
                let mut state = updates.lock().expect("history");
                state.update(message.0);
                if state.complete || state.failed {
                    done.notify_one();
                }
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .connect_with(
            crate::proxy::endpoint(config.clone(), &launch.proxies),
            async move |cx: v2::ConnectionTo<Agent>| {
                let init = match cx
                    .send_initialize(v::InitializeRequest::new(
                        ProtocolVersion::V2,
                        v::Implementation::new("tuki", env!("CARGO_PKG_VERSION")),
                    ))
                    .block_task()
                    .await?
                {
                    InitializeOutcome::Initialized(init) => init,
                    InitializeOutcome::LowerVersion(lower)
                        if lower.selected() == ProtocolVersion::V1 =>
                    {
                        return Ok(None);
                    }
                    _ => return Err(Error::invalid_params()),
                };
                let read_only = init
                    .meta
                    .as_ref()
                    .is_some_and(|m| m.get("sessionRead").is_some_and(|s| s["supported"] == true));
                if init.capabilities.session.is_none() {
                    return Ok(Some(Response::Unsupported));
                }
                let cwd = v::AbsolutePath::new(root.clone());
                if let Request::Replay {
                    id,
                    read_only: expected,
                } = action
                {
                    if read_only != expected {
                        return Err(Error::invalid_params());
                    }
                    capture.lock().expect("history").target = Some(id.clone());
                    if read_only {
                        cx.prepare_request(Read {
                            session_id: id.clone(),
                            cwd: root,
                        })
                        .block_task()
                        .await?;
                    } else {
                        cx.prepare_request(
                            v::ResumeSessionRequest::new(v::SessionId::new(id.clone()), cwd)
                                .replay_from(v::ReplayFrom::Start(v::ReplayFromStart::new())),
                        )
                        .block_task()
                        .await?;
                    }
                    complete.notified().await;
                    return capture.lock().expect("history").finish(true).map(Some);
                }
                let mut list = List {
                    read_only,
                    ..Default::default()
                };
                let mut cursor = None;
                for _ in 0..32 {
                    let page = cx
                        .prepare_request(
                            v::ListSessionsRequest::new()
                                .cwd(cwd.clone())
                                .cursor(cursor),
                        )
                        .block_task()
                        .await?;
                    for row in page.sessions {
                        if row.cwd == cwd
                            && !row.archived.unwrap_or(false)
                            && row.additional_directories.is_empty()
                        {
                            list.push(row.session_id.to_string(), row.title);
                        }
                    }
                    cursor = page.next_cursor;
                    if cursor.is_none() {
                        break;
                    }
                    if list.chats.len() >= 250 {
                        break;
                    }
                }
                list.truncated |= cursor.is_some();
                Ok(Some(Response::Listed(list)))
            },
        )
        .await?;
    if let Some(answer) = answer {
        return Ok(answer);
    }
    let updates = transcript.clone();
    let cwd = launch.cwd;
    Client
        .v1()
        .on_receive_notification(
            async move |message: tokens::Notification, _cx| {
                updates.lock().expect("history").update(message.0);
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .connect_with(
            crate::proxy::endpoint(config, &launch.proxies),
            async move |cx: v1::ConnectionTo<Agent>| {
                let init = cx
                    .prepare_request(
                        acp::InitializeRequest::new(ProtocolVersion::V1).client_info(
                            acp::Implementation::new("tuki", env!("CARGO_PKG_VERSION")),
                        ),
                    )
                    .block_task()
                    .await?;
                let read_only = init
                    .meta
                    .as_ref()
                    .is_some_and(|m| m.get("sessionRead").is_some_and(|s| s["supported"] == true));
                if init.agent_capabilities.session_capabilities.list.is_none()
                    || !(read_only || init.agent_capabilities.load_session)
                {
                    return Ok(Response::Unsupported);
                }
                if let Request::Replay {
                    id,
                    read_only: expected,
                } = request
                {
                    if read_only != expected {
                        return Err(Error::invalid_params());
                    }
                    transcript.lock().expect("history").target = Some(id.clone());
                    if read_only {
                        cx.prepare_request(Read {
                            session_id: id,
                            cwd,
                        })
                        .block_task()
                        .await?;
                    } else {
                        cx.prepare_request(acp::LoadSessionRequest::new(
                            acp::SessionId::new(id),
                            cwd,
                        ))
                        .block_task()
                        .await?;
                    }
                    return transcript.lock().expect("history").finish(false);
                }
                let mut list = List {
                    read_only,
                    ..Default::default()
                };
                let mut cursor = None;
                for _ in 0..32 {
                    let page = cx
                        .prepare_request(
                            acp::ListSessionsRequest::new()
                                .cwd(cwd.clone())
                                .cursor(cursor),
                        )
                        .block_task()
                        .await?;
                    for row in page.sessions {
                        if row.cwd == cwd
                            && !row.archived.unwrap_or(false)
                            && row.additional_directories.is_empty()
                        {
                            list.push(row.session_id.to_string(), row.title);
                        }
                    }
                    cursor = page.next_cursor;
                    if cursor.is_none() {
                        break;
                    }
                    if list.chats.len() >= 250 {
                        break;
                    }
                }
                list.truncated |= cursor.is_some();
                Ok(Response::Listed(list))
            },
        )
        .await
}
