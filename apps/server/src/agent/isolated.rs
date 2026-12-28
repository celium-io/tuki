//! Shared restrictions for disposable ACP requests. No project or chat setup.
use super::*;
use serde_json::{Value, json};

pub(super) fn config(launch: &mut Launch, servers: &[String]) -> Result<AcpAgentConfig, Error> {
    if !launch.claude {
        // The adapter reads this once at startup, so each request needs its
        // own process. Keep the rest of a configured value, such as a provider.
        let base = launch
            .env
            .remove("CODEX_CONFIG")
            .or_else(|| std::env::var("CODEX_CONFIG").ok());
        launch.env.insert(
            "CODEX_CONFIG".into(),
            codex_config(base.as_deref(), servers)?,
        );
    }
    let mut args = std::mem::take(&mut launch.command).into_iter();
    let config = AcpAgentConfig::new(args.next().ok_or_else(Error::invalid_params)?)
        .args(args)
        .envs(std::mem::take(&mut launch.env));
    Ok(config)
}

pub(super) fn request(
    init: acp::InitializeResponse,
    claude: bool,
    cwd: PathBuf,
    instructions: &str,
    server: Option<acp::McpServer>,
) -> Result<acp::NewSessionRequest, Error> {
    let caps = init.agent_capabilities.session_capabilities;
    let system = caps.system_prompt.as_ref();
    let isolated = if claude {
        system
            .and_then(|s| s.mode.as_ref())
            .is_some_and(|mode| mode.override_.is_some())
    } else {
        system.is_some()
            && caps
                .meta
                .as_ref()
                .is_some_and(|meta| meta.get("ephemeral").is_some_and(Value::is_object))
    };
    if init.protocol_version != ProtocolVersion::V1 || !isolated {
        return Err(Error::new(
            ErrorCode::INVALID_PARAMS,
            "This agent cannot start an isolated session.",
        ));
    }
    let mut prompt = acp::SystemPrompt::new(vec![acp::ContentBlock::Text(acp::TextContent::new(
        instructions,
    ))]);
    let mut options = if claude {
        prompt = prompt.mode(acp::SystemPromptMode::Override);
        json!({"claudeCode":{"options":{
            "tools":[], "settingSources":[], "persistSession":false, "strictMcpConfig":true
        }}})
    } else {
        json!({"codex":{"ephemeral":true}})
    };
    if claude && server.is_none() {
        options["claudeCode"]["options"]["maxTurns"] = json!(1);
    }
    let meta: acp::Meta = serde_json::from_value(options).map_err(Error::into_internal_error)?;
    Ok(acp::NewSessionRequest::new(cwd)
        .mcp_servers(server.into_iter().collect::<Vec<_>>())
        .system_prompt(prompt)
        .meta(meta))
}

fn codex_config(base: Option<&str>, servers: &[String]) -> Result<String, Error> {
    let mut config: serde_json::Map<String, Value> =
        serde_json::from_str(base.unwrap_or("{}")).map_err(|_| Error::invalid_params())?;
    let off = |names: &[&str]| -> Value { names.iter().map(|n| (*n, false)).collect() };
    let trimmed = json!({
        "project_doc_max_bytes":0,
        "web_search":"disabled",
        "include_apps_instructions":false,
        "include_permissions_instructions":false,
        "include_environment_context":false,
        "include_collaboration_mode_instructions":false,
        "agents":{"enabled":false},
        "skills":{"include_instructions":false,"bundled":{"enabled":false}},
        "tools":{
            "update_plan":{"enabled":false},
            "experimental_request_user_input":{"enabled":false}
        },
        "mcp_servers":servers.iter().map(|n| (n.clone(), json!({"enabled":false}))).collect::<Value>(),
        "features":off(&[
            "shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "multi_agent_v2",
            "view_image", "view_image_tool", "skills", "memories", "image_generation", "tool_suggest",
            "code_mode", "code_mode_host", "goals", "hooks", "browser_use", "computer_use",
            "in_app_browser",
        ]),
    });
    if let Value::Object(trimmed) = trimmed {
        config.extend(trimmed);
    }
    serde_json::to_string(&config).map_err(Error::into_internal_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trimmed_settings_keep_the_provider_and_turn_off_each_named_server() {
        let config = codex_config(
            Some(r#"{"model_provider":"example","mcp_servers":{"docs":{"command":"docs"}}}"#),
            &["docs".into()],
        )
        .unwrap();
        let config: Value = serde_json::from_str(&config).unwrap();
        assert_eq!(config["model_provider"], "example");
        assert_eq!(config["mcp_servers"], json!({"docs":{"enabled":false}}));
        // Codex opens images without permission and without reporting a tool call.
        for tool in ["shell_tool", "view_image"] {
            assert_eq!(config["features"][tool], false);
        }
        assert!(codex_config(Some("[]"), &[]).is_err());
    }
}
