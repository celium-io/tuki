//! A single app prompt over ACP v1. No host file or terminal handlers, history,
//! additional directories, project instructions or user-configured MCP servers.
use super::*;
use agent_client_protocol::JsonRpcMessage;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

pub(crate) const CLAUDE_VERSION: &str = "0.120.1";

#[derive(Default)]
struct Reply {
    session: Option<String>,
    text: String,
    refused: Arc<AtomicBool>,
}

impl Reply {
    fn update(&mut self, params: &serde_json::Value) {
        // Only the direct response to our model request can confirm a change.
        // Unsolicited settings changes invalidate this disposable session.
        if matches!(
            params["update"]["sessionUpdate"].as_str(),
            Some("current_mode_update" | "config_option_update")
        ) {
            self.refused.store(true, Ordering::Release);
            return;
        }
        let Some(id) = self.session.as_deref() else {
            return;
        };
        if params["sessionId"] != id {
            return;
        }
        let update = &params["update"];
        if update["sessionUpdate"] == "agent_message_chunk"
            && update["content"]["type"] == "text"
            && let Some(text) = update["content"]["text"].as_str()
        {
            if self.text.len() + text.len() > 256 * 1024 {
                self.refused.store(true, Ordering::Release);
            } else {
                self.text.push_str(text);
            }
        }
    }
}

async fn send(
    cx: &Connection,
    reply: &Mutex<Reply>,
    id: &acp::SessionId,
    text: String,
) -> Result<String, Error> {
    {
        let mut r = reply.lock().expect("reply");
        if r.refused.load(Ordering::Acquire) {
            return Err(Error::invalid_params());
        }
        r.session = Some(id.to_string());
    }
    let block = acp::ContentBlock::Text(acp::TextContent::new(text));
    let response = cx
        .request(acp::PromptRequest::new(id.clone(), vec![block]))
        .await?;
    let mut r = reply.lock().expect("reply");
    r.session = None;
    if r.refused.load(Ordering::Acquire)
        || response.stop_reason != acp::StopReason::EndTurn
        || r.text.trim().is_empty()
    {
        return Err(Error::invalid_params());
    }
    Ok(std::mem::take(&mut r.text))
}

// A configured server can share a fixed name. Require the exact, single server
// created for this request, and refuse partial, failed and unknown reports.
fn confirmed(report: &str, name: &str, tools: usize) -> bool {
    let mut lines = report.lines().filter(|line| !line.trim().is_empty());
    lines.next() == Some("**MCP servers:** 1 (1 connected)")
        && lines.next() == Some("**Connected**")
        && lines.next().is_some_and(|line| {
            (tools == 1 && line == format!("- `{name}`: 1 tool"))
                || line == format!("- `{name}`: {tools} tools")
        })
        && lines.next().is_none()
}

// Check the raw reply before the SDK drops malformed or unsupported rows.
async fn switch_model(
    cx: &Connection,
    id: &acp::SessionId,
    model: &str,
    options: &[ConfigOption],
) -> Result<(), Error> {
    let request = acp::SetSessionConfigOptionRequest::new(
        id.clone(),
        "model",
        acp::SessionConfigOptionValue::value_id(model.to_owned()),
    );
    let response = setup::confirmed_settings(None, true, async {
        let raw: serde_json::Value = cx.request(request.to_untyped_message()?).await?;
        let rows = raw["configOptions"]
            .as_array()
            .ok_or_else(Error::invalid_params)?;
        let count = |key: &str| rows.iter().filter(|row| row["id"] == key).count();
        if count("model") != 1 || count("mode") != options.iter().filter(|o| o.id == "mode").count()
        {
            return Err(Error::invalid_params());
        }
        let reply: acp::SetSessionConfigOptionResponse =
            serde_json::from_value(raw).map_err(|_| Error::invalid_params())?;
        Ok(Some(config_options(reply.config_options)))
    })
    .await?
    .ok_or_else(Error::invalid_params)?;
    if !response.iter().any(|o| o.id == "model" && o.value == model)
        || response.iter().find(|o| o.id == "mode").map(|o| &o.value)
            != options.iter().find(|o| o.id == "mode").map(|o| &o.value)
    {
        return Err(Error::invalid_params());
    }
    Ok(())
}

pub(crate) async fn ask<T: Send>(
    mut launch: Launch,
    model: &str,
    prompt: String,
    ready: impl Future<Output = Result<T, &'static str>> + Send,
    refused: Arc<AtomicBool>,
    tools: &[serde_json::Value],
    instructions: &'static str,
) -> Result<String, Error> {
    let config = isolated::config(&mut launch, &[])?;
    let (url, token) = launch.mcp.ok_or_else(Error::invalid_params)?;
    let reply = Arc::new(Mutex::new(Reply {
        refused: refused.clone(),
        ..Default::default()
    }));
    let updates = reply.clone();
    Client
        .v1()
        .on_receive_notification(
            async move |message: tokens::Notification, _cx| {
                updates.lock().expect("reply").update(&message.0);
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |_request: acp::RequestPermissionRequest,
                        responder: Responder<acp::RequestPermissionResponse>,
                        _cx| {
                refused.store(true, Ordering::Release);
                responder.respond(acp::RequestPermissionResponse::new(
                    acp::RequestPermissionOutcome::Cancelled,
                ))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(
            crate::proxy::endpoint(config, &launch.proxies),
            async move |peer: ConnectionTo<Agent>| {
                let cx = Connection {
                    peer,
                    scope: RequestScope::default(),
                    relay: McpRelay::default(),
                };
                let init = cx
                    .request(
                        acp::InitializeRequest::new(ProtocolVersion::V1).client_info(
                            acp::Implementation::new("tuki", env!("CARGO_PKG_VERSION")),
                        ),
                    )
                    .await?;
                if !init.agent_capabilities.mcp_capabilities.http {
                    return Err(Error::invalid_params());
                }
                let name = format!("app_{}", uuid::Uuid::new_v4().simple());
                let server =
                    acp::McpServerHttp::new(name.clone(), url).headers(vec![acp::HttpHeader::new(
                        "Authorization",
                        format!("Bearer {token}"),
                    )]);
                if launch.claude
                    && (init
                        .agent_capabilities
                        .session_capabilities
                        .options
                        .is_none()
                        || !init.agent_info.as_ref().is_some_and(|i| {
                            i.name == "@agentclientprotocol/claude-agent-acp"
                                && i.version == CLAUDE_VERSION
                        }))
                {
                    return Err(Error::invalid_params());
                }
                let mut request = isolated::request(
                    init,
                    launch.claude,
                    launch.cwd,
                    instructions,
                    Some(acp::McpServer::Http(server)),
                )?;
                if launch.claude {
                    // The adapter can inherit Auto. Set both options before any prompt and
                    // confirm the effective values even if an initial choice was ignored.
                    let initial = |key: &'static str, value: &str| {
                        acp::InitialSessionConfigOption::new(
                            key,
                            acp::SessionConfigOptionValue::value_id(value.to_owned()),
                        )
                    };
                    request = request
                        .config_options(vec![initial("model", model), initial("mode", "default")]);
                    let meta = request.meta.as_mut().ok_or_else(Error::invalid_params)?;
                    let opts = &mut meta
                        .get_mut("claudeCode")
                        .ok_or_else(Error::invalid_params)?["options"];
                    opts["allowDangerouslySkipPermissions"] = false.into();
                    opts["allowedTools"] = tools
                        .iter()
                        .map(|tool| {
                            let tool = tool["name"].as_str().ok_or_else(Error::invalid_params)?;
                            Ok(serde_json::Value::String(format!("mcp__{name}__{tool}")))
                        })
                        .collect::<Result<Vec<_>, Error>>()?
                        .into();
                }
                let session = cx.request(request).await?;
                let id = session.session_id;
                let (options, _) =
                    setup::with_modes(session.config_options.unwrap_or_default(), session.modes);
                let modes = options.iter().filter(|o| o.id.0.as_ref() == "mode").count();
                let models = options
                    .iter()
                    .filter(|o| o.id.0.as_ref() == "model")
                    .count();
                let options = config_options(options);
                if review_mode(&options, modes)?.is_some()
                    || (launch.claude
                        && !options
                            .iter()
                            .any(|o| o.id == "mode" && o.value == "default"))
                {
                    return Err(unsafe_mode());
                }
                // A displayed choice is not proof that this session supports it.
                // Confirm any switch before discovery or app data access.
                let current = options
                    .iter()
                    .find(|o| o.id == "model")
                    .filter(|o| {
                        models == 1 && !o.boolean && o.choices.iter().any(|c| c.id == model)
                    })
                    .ok_or_else(Error::invalid_params)?;
                if current.value != model {
                    if launch.claude {
                        return Err(Error::invalid_params());
                    }
                    switch_model(&cx, &id, model, &options).await?;
                }
                if !launch.claude
                    && !confirmed(
                        &send(&cx, &reply, &id, "/mcp".into()).await?,
                        &name,
                        tools.len(),
                    )
                {
                    return Err(Error::invalid_params());
                }
                // Revoke before the adapter starts closing, including on cancellation.
                let access = ready.await.map_err(|_| Error::invalid_params())?;
                let answer = send(&cx, &reply, &id, prompt).await?;
                drop(access);
                if answer.contains(&token) {
                    return Err(Error::invalid_params());
                }
                Ok(answer)
            },
        )
        .await
}
