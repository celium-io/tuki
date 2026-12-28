use super::*;
use agent_client_protocol::JsonRpcMessage;

pub(super) async fn open(
    cx: &Connection,
    capabilities: &acp::AgentCapabilities,
    launch: Launch,
    events: &mpsc::Sender<Event>,
) -> Result<OpenSession, Error> {
    let Launch {
        cwd,
        resume,
        fork,
        cursor,
        import,
        mcp,
        setup,
        ..
    } = launch;
    super::require_workspace(&cwd).await?;
    let session_caps = &capabilities.session_capabilities;
    let setup = setup
        .unwrap_or_default()
        .with_library(launch.context_guide, session_caps.system_prompt.is_some());
    if !setup.directories.is_empty()
        && (session_caps.additional_directories.is_none()
            || setup.directories.iter().any(|p| !p.is_absolute()))
    {
        return Err(Error::new(
            ErrorCode::INVALID_PARAMS,
            "Additional folders are unavailable. Review Session setup.",
        ));
    }
    let system = if setup.instructions.trim().is_empty() {
        None
    } else {
        let caps = session_caps
            .system_prompt
            .as_ref()
            .ok_or_else(|| Error::new(ErrorCode::INVALID_PARAMS, NO_INSTRUCTIONS))?;
        let mut prompt = acp::SystemPrompt::new(vec![acp::ContentBlock::Text(
            acp::TextContent::new(setup.instructions),
        )]);
        if setup.replace {
            if caps.mode.as_ref().is_none_or(|m| m.override_.is_none()) {
                return Err(Error::new(
                    ErrorCode::INVALID_PARAMS,
                    "This agent cannot replace its system prompt. Review Session setup.",
                ));
            }
            prompt = prompt.mode(acp::SystemPromptMode::Override);
        }
        Some(prompt)
    };
    let (mut servers, initial) = session_settings(
        setup.servers.as_deref(),
        setup.initial.as_deref(),
        capabilities,
    )?;
    if let Some((url, token)) = mcp {
        if capabilities.mcp_capabilities.acp {
            let _ = cx.relay.set((url, token));
            servers.insert(
                0,
                acp::McpServer::Acp(acp::McpServerAcp::new("tuki", "tuki")),
            );
        } else if capabilities.mcp_capabilities.http {
            let header = acp::HttpHeader::new("Authorization", format!("Bearer {token}"));
            servers.insert(
                0,
                acp::McpServer::Http(acp::McpServerHttp::new("tuki", url).headers(vec![header])),
            );
        }
    }

    let resumed = resume.is_some();
    let (id, options, modes) = if let Some(parent) = fork {
        if capabilities.session_capabilities.fork.is_none() {
            return Err(Error::new(
                ErrorCode::METHOD_NOT_FOUND,
                "Agent cannot fork. Create a subthread or use Continue in new thread.",
            ));
        }
        let result = cx
            .request(
                acp::ForkSessionRequest::new(parent.clone(), cwd)
                    .cursor_id(cursor.map(acp::CursorId::new))
                    .mcp_servers(servers)
                    .config_options(initial)
                    .additional_directories(setup.directories)
                    .system_prompt(system),
            )
            .await?;
        if result.session_id.to_string() == parent {
            return Err(Error::new(
                ErrorCode::INTERNAL_ERROR,
                "Agent returned the parent session.",
            ));
        }
        (result.session_id, result.config_options, result.modes)
    } else if let Some(id) = resume {
        let id = acp::SessionId::new(id);
        // The desktop already has the transcript. Only fall back to load and
        // suppress its replay for adapters that don't support session/resume.
        let (options, modes) = if !import && capabilities.session_capabilities.resume.is_some() {
            let request = acp::ResumeSessionRequest::new(id.clone(), cwd)
                .mcp_servers(servers)
                .config_options(initial)
                .additional_directories(setup.directories)
                .system_prompt(system);
            cx.request(request)
                .await
                .map(|r| (r.config_options, r.modes))
        } else if capabilities.load_session {
            let request = acp::LoadSessionRequest::new(id.clone(), cwd)
                .mcp_servers(servers)
                .config_options(initial)
                .additional_directories(setup.directories)
                .system_prompt(system);
            cx.request(request)
                .await
                .map(|r| (r.config_options, r.modes))
        } else {
            return Err(Error::new(
                ErrorCode::METHOD_NOT_FOUND,
                "This agent cannot resume previous sessions. Start a new thread.",
            ));
        }
        .map_err(resume_failed)?;
        (id, options, modes)
    } else {
        let request = acp::NewSessionRequest::new(cwd)
            .mcp_servers(servers)
            .config_options(initial)
            .additional_directories(setup.directories)
            .system_prompt(system);
        let result = cx.request(request).await?;
        (result.session_id, result.config_options, result.modes)
    };
    let (raw, legacy_mode) = with_modes(options.unwrap_or_default(), modes);
    let mode_count = raw.iter().filter(|o| o.id.0.as_ref() == "mode").count();
    let mut options = config_options(raw);
    if let Some(review) = review_mode(&options, mode_count)? {
        if legacy_mode {
            let value = review.to_owned();
            set_mode(cx, &id, &value).await?;
            options
                .iter_mut()
                .find(|o| o.id == "mode")
                .ok_or_else(unsafe_mode)?
                .value = value;
        } else {
            options = set_config(cx, &id, "mode".into(), review.to_owned(), false)
                .await?
                .ok_or_else(unsafe_mode)?;
        }
    }
    let can_list = capabilities.session_capabilities.list.is_some();
    let can_title = capabilities.session_capabilities.title.is_some();
    for event in [
        Event::Message(ServerMessage::Session {
            session_id: id.to_string(),
            resumed,
            can_list,
            can_title,
            can_fork: capabilities.session_capabilities.fork.is_some(),
        }),
        if legacy_mode {
            Event::LegacyConfig(options)
        } else {
            Event::Message(ServerMessage::Config {
                options,
                confirmed_config: None,
                confirmed_mode: None,
            })
        },
    ] {
        let _ = events.send(event).await;
    }
    Ok(OpenSession {
        id,
        images: capabilities.prompt_capabilities.image,
        audio: capabilities.prompt_capabilities.audio,
        resources: capabilities.prompt_capabilities.embedded_context,
        legacy_mode,
        can_list,
        can_title,
        can_close: capabilities.session_capabilities.close.is_some(),
    })
}

pub(super) fn check_preview(
    options: bool,
    additional: bool,
    directories: &[PathBuf],
) -> Result<(), &'static str> {
    if !options {
        return Err("This agent does not offer a settings preview.");
    }
    if !directories.is_empty() && !additional {
        return Err("This agent does not support additional folders.");
    }
    Ok(())
}

pub(super) fn preview(
    mut options: Vec<ConfigOption>,
    commands: Vec<tuki_protocol::SlashCommand>,
    legacy_mode: Option<String>,
) -> tuki_protocol::SessionPreview {
    // A preview is advisory. Never offer an initial setting that bypasses review.
    for option in options.iter_mut().filter(|o| o.id == "mode") {
        option.choices.retain(|c| is_review_mode(&c.id));
    }
    options.retain(|o| o.id != "mode" || !o.choices.is_empty());
    tuki_protocol::SessionPreview {
        options,
        commands,
        legacy_mode,
    }
}

pub(crate) fn is_review_mode(mode: &str) -> bool {
    matches!(mode, "default" | "read-only" | "plan")
}

/// Older agents list approval modes apart from the other settings.
pub(super) fn with_modes(
    mut options: Vec<acp::SessionConfigOption>,
    modes: Option<acp::SessionModeState>,
) -> (Vec<acp::SessionConfigOption>, bool) {
    let Some(modes) = modes.filter(|_| !options.iter().any(|o| o.id.0.as_ref() == "mode")) else {
        return (options, false);
    };
    let choices = modes
        .available_modes
        .into_iter()
        .map(|m| acp::SessionConfigSelectOption::new(m.id.to_string(), m.name))
        .collect::<Vec<_>>();
    options.push(acp::SessionConfigOption::select(
        "mode",
        "Mode",
        modes.current_mode_id.to_string(),
        choices,
    ));
    (options, true)
}

// Count the wire entries before conversion hides unsupported settings. Never
// let one safe-looking row authorize work under a second, conflicting mode.
pub(super) fn review_mode(
    options: &[ConfigOption],
    mode_count: usize,
) -> Result<Option<&str>, Error> {
    match mode_count {
        0 => return Ok(None),
        1 => {}
        _ => return Err(unsafe_mode()),
    }
    let mode = options
        .iter()
        .find(|o| o.id == "mode")
        .ok_or_else(unsafe_mode)?;
    if is_review_mode(&mode.value) && mode.choices.iter().any(|c| c.id == mode.value) {
        return Ok(None);
    }
    mode.choices
        .iter()
        .find(|c| is_review_mode(&c.id))
        .map(|c| Some(c.id.as_str()))
        .ok_or_else(unsafe_mode)
}

pub(super) fn unsafe_mode() -> Error {
    Error::new(
        ErrorCode::INTERNAL_ERROR,
        "The provider did not confirm a safe approval mode. Check the agent settings.",
    )
}

pub(super) async fn set_mode(
    cx: &Connection,
    id: &acp::SessionId,
    value: &str,
) -> Result<(), Error> {
    // Legacy v1 acknowledges just the mode. Never replay unrelated settings.
    timeout(
        Duration::from_secs(20),
        cx.request(acp::SetSessionModeRequest::new(
            id.clone(),
            value.to_owned(),
        )),
    )
    .await
    .map_err(|_| Error::new(ErrorCode::INTERNAL_ERROR, "Timed out applying the setting."))??;
    Ok(())
}

pub(super) async fn set_config(
    cx: &Connection,
    id: &acp::SessionId,
    key: String,
    value: String,
    boolean: bool,
) -> Result<Option<Vec<ConfigOption>>, Error> {
    let model = key == "model";
    let expected_mode = (key == "mode").then(|| value.clone());
    let request = acp::SetSessionConfigOptionRequest::new(
        id.clone(),
        key,
        if boolean {
            acp::SessionConfigOptionValue::boolean(
                value.parse().map_err(|_| Error::invalid_params())?,
            )
        } else {
            acp::SessionConfigOptionValue::value_id(value)
        },
    );
    confirmed_settings(expected_mode, model, async {
        let response = cx.request(request.to_untyped_message()?).await;
        Ok(
            config_response::<acp::SetSessionConfigOptionResponse>(model, response)?
                .map(|response| config_options(response.config_options)),
        )
    })
    .await
}

// Some agents advertise retired or account-restricted models and reject
// their IDs with a JSON-RPC internal error. Handle only the actual request
// failure here. The SDK also uses -32602 for malformed successes, so decode
// those after checking the envelope. Mode and transport errors still stop work.
pub(super) fn config_response<T: serde::de::DeserializeOwned>(
    model: bool,
    reply: Result<serde_json::Value, Error>,
) -> Result<Option<T>, Error> {
    match reply {
        Err(error)
            if model
                && !agent_client_protocol::is_connection_terminated(&error)
                && !agent_client_protocol::is_incoming_transport_closed(&error)
                && (error.code == ErrorCode::INTERNAL_ERROR
                    || error.code == ErrorCode::INVALID_PARAMS) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
        // ACP v1 otherwise coerces a malformed list into an explicit clear.
        Ok(value) if !value["configOptions"].is_array() => Err(Error::invalid_params()),
        Ok(value) => serde_json::from_value(value)
            .map(Some)
            .map_err(|_| Error::invalid_params()),
    }
}

pub(super) fn setting_reply(
    id: String,
    confirmed_mode: Option<String>,
    options: Option<Vec<ConfigOption>>,
) -> ServerMessage {
    match options {
        Some(options) => ServerMessage::Config {
            options,
            confirmed_mode,
            confirmed_config: Some(id),
        },
        None => ServerMessage::ModelRejected,
    }
}

pub(crate) fn duplicate_modes(options: &[ConfigOption]) -> bool {
    options.iter().filter(|o| o.id == "mode").nth(1).is_some()
}

// A queued prompt must never run under an unconfirmed approval mode.
pub(super) async fn confirmed_settings(
    expected_mode: Option<String>,
    model: bool,
    request: impl Future<Output = Result<Option<Vec<ConfigOption>>, Error>>,
) -> Result<Option<Vec<ConfigOption>>, Error> {
    let Some(options) = timeout(Duration::from_secs(20), request)
        .await
        .map_err(|_| Error::new(ErrorCode::INTERNAL_ERROR, "Timed out applying the setting."))??
    else {
        return Ok(None);
    };
    let mode = options.iter().find(|o| o.id == "mode");
    if expected_mode
        .as_ref()
        .is_some_and(|expected| mode.is_none_or(|o| &o.value != expected))
        || duplicate_modes(&options)
        || mode.is_some_and(|o| !o.choices.iter().any(|choice| choice.id == o.value))
    {
        return Err(unsafe_mode());
    }
    if model {
        // The SDK skips malformed rows. Allow unknown extensions alongside a
        // usable model, but never accept a missing or ambiguous replacement.
        let mut models = options.iter().filter(|o| o.id == "model");
        let selected = models.next().ok_or_else(Error::invalid_params)?;
        if models.next().is_some()
            || selected.boolean
            || selected.value.trim().is_empty()
            || !selected.choices.iter().any(|c| c.id == selected.value)
        {
            return Err(Error::invalid_params());
        }
    }
    Ok(Some(options))
}

pub(super) async fn initialize(
    cx: &Connection,
    suggestions: bool,
) -> Result<acp::InitializeResponse, Error> {
    let suggestions = suggestions.then(|| {
        acp::PromptSuggestionsCapabilities::new()
            .image(acp::PromptSuggestionsImageCapabilities::new())
            .audio(acp::PromptSuggestionsAudioCapabilities::new())
            .embedded_context(acp::PromptSuggestionsEmbeddedContextCapabilities::new())
    });
    let init = timeout(
        Duration::from_secs(45),
        cx.request(tokens::advertise(
            acp::InitializeRequest::new(ProtocolVersion::V1)
                .client_capabilities(
                    acp::ClientCapabilities::new()
                        .auth(acp::AuthCapabilities::new().terminal(true))
                        .fs(acp::FileSystemCapabilities::new()
                            .read_text_file(true)
                            .write_text_file(true))
                        .terminal(true)
                        .elicitation(
                            acp::ElicitationCapabilities::new()
                                .form(acp::ElicitationFormCapabilities::new())
                                .url(acp::ElicitationUrlCapabilities::new()),
                        )
                        .plan(acp::PlanCapabilities::new())
                        .subagents(acp::SubagentCapabilities::new())
                        .session(
                            acp::ClientSessionCapabilities::new()
                                .notices(acp::NoticeCapabilities::new())
                                .cursors(acp::SessionCursorsCapabilities::new())
                                .prompt_suggestions(suggestions)
                                .compaction(acp::CompactionCapabilities::new())
                                .config_options(
                                    acp::SessionConfigOptionsCapabilities::new()
                                        .boolean(acp::BooleanConfigOptionCapabilities::new()),
                                ),
                        ),
                )
                .client_info(acp::Implementation::new("tuki", env!("CARGO_PKG_VERSION"))),
        )?),
    )
    .await
    .map_err(|_| Error::new(ErrorCode::INTERNAL_ERROR, "The agent took too long to start. Try again. If it keeps happening, update the agent in Settings > Agent Providers."))??;

    Ok(init)
}

pub(super) fn session_settings(
    servers: Option<&str>,
    initial: Option<&str>,
    caps: &acp::AgentCapabilities,
) -> Result<(Vec<acp::McpServer>, Vec<acp::InitialSessionConfigOption>), Error> {
    let invalid = || {
        Error::new(
            ErrorCode::INVALID_PARAMS,
            "Check the MCP servers and initial settings in Session setup.",
        )
    };
    let servers: Vec<acp::McpServer> =
        serde_json::from_str(servers.unwrap_or("[]")).map_err(|_| invalid())?;
    let initial = initial_settings(initial).map_err(|_| invalid())?;
    let mut names = std::collections::HashSet::from(["tuki"]);
    let web = |url: &str| {
        reqwest::Url::parse(url).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.username().is_empty()
                && u.password().is_none()
        })
    };
    for server in &servers {
        let name = match server {
            acp::McpServer::Http(h) if caps.mcp_capabilities.http && web(&h.url) => &h.name,
            acp::McpServer::Sse(h) if caps.mcp_capabilities.sse && web(&h.url) => &h.name,
            acp::McpServer::Stdio(s) if !s.command.as_os_str().is_empty() => &s.name,
            _ => return Err(invalid()),
        };
        if name.trim().is_empty() || !names.insert(name) {
            return Err(invalid());
        }
    }
    if !initial.is_empty() && caps.session_capabilities.options.is_none() {
        return Err(invalid());
    }
    Ok((servers, initial))
}

pub(crate) fn initial_settings(
    input: Option<&str>,
) -> Result<Vec<acp::InitialSessionConfigOption>, Error> {
    let options: Vec<acp::InitialSessionConfigOption> =
        serde_json::from_str(input.unwrap_or("[]")).map_err(|_| Error::invalid_params())?;
    let mut ids = std::collections::HashSet::new();
    for option in &options {
        let id = option.config_id.0.as_ref();
        if id.trim().is_empty() || !ids.insert(id) {
            return Err(Error::invalid_params());
        }
        if id == "mode"
            && !matches!(&option.value,
            acp::SessionConfigOptionValue::ValueId { value } if is_review_mode(&value.0))
        {
            return Err(unsafe_mode());
        }
    }
    Ok(options)
}

#[tokio::test(start_paused = true)]
async fn a_late_setting_reply_cannot_hold_queued_work_open() {
    let start = tokio::time::Instant::now();
    let result = confirmed_settings(None, false, async {
        tokio::time::sleep(Duration::from_secs(21)).await;
        Ok(Some(Vec::new()))
    })
    .await;
    assert_eq!(start.elapsed(), Duration::from_secs(20));
    assert_eq!(
        result.unwrap_err().message,
        "Timed out applying the setting."
    );
}
