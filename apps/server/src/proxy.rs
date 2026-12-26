//! Local process configuration. The SDK conductor owns all proxy wire traffic.

use std::{collections::HashMap, io, path::Path};

use agent_client_protocol::{AcpAgent, AcpAgentConfig, Client, DynConnectTo};
use agent_client_protocol_conductor::{ConductorImpl, ProxiesAndAgent};

#[derive(Default)]
pub struct ProxyChains(HashMap<String, Vec<AcpAgentConfig>>);

impl ProxyChains {
    /// Fail startup on an invalid configured chain. Never fall back to a direct connection.
    pub fn load(path: &Path) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(io::Error::other(
                "TUKI_ACP_PROXY_CHAINS requires an absolute path",
            ));
        }
        let file = std::fs::File::open(path).map_err(|error| {
            io::Error::new(
                error.kind(),
                format!("Cannot open TUKI_ACP_PROXY_CHAINS: {error}"),
            )
        })?;
        let chains: HashMap<String, Vec<AcpAgentConfig>> =
            serde_json::from_reader(file).map_err(|error| {
                // An invalid field may contain a credential. Only report its location.
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!(
                        "Invalid ACP proxy configuration at line {}, column {}",
                        error.line(),
                        error.column()
                    ),
                )
            })?;
        for (provider, chain) in &chains {
            if !matches!(provider.as_str(), "claude" | "codex")
                && !provider
                    .strip_prefix("registry-")
                    .is_some_and(|id| !id.is_empty())
            {
                return Err(io::Error::other("Invalid ACP proxy provider ID"));
            }
            if chain.is_empty()
                || chain
                    .iter()
                    .any(|p| !p.command().is_absolute() || !p.command().is_file())
            {
                return Err(io::Error::other(
                    "Each ACP proxy chain needs existing absolute executable paths",
                ));
            }
        }
        Ok(Self(chains))
    }

    pub(crate) fn for_provider(&self, provider: &str) -> Vec<AcpAgentConfig> {
        self.0.get(provider).cloned().unwrap_or_default()
    }
}

pub(crate) type Endpoint = DynConnectTo<Client>;

pub(crate) fn endpoint(agent: AcpAgentConfig, proxies: &[AcpAgentConfig]) -> Endpoint {
    let agent = process(agent);
    if proxies.is_empty() {
        return Endpoint::new(agent);
    }
    let chain = ProxiesAndAgent::new(agent).proxies(proxies.iter().cloned().map(process));
    Endpoint::new(ConductorImpl::new_agent("tuki", chain))
}

fn process(config: AcpAgentConfig) -> AcpAgent {
    // The SDK inherits the server environment. Clear reserved variables last,
    // including mixed-case overrides on Windows. Only a scoped MCP bearer travels over ACP.
    const RESERVED: [&str; 13] = [
        "TUKI_MANAGED_HOME",
        "TUKI_WORKFLOW_KEYS_FILE",
        "TUKI_PUSH_RELAY_FILE",
        "TUKI_REMOTE_ORIGIN",
        "TUKI_REMOTE_PORT",
        "TUKI_TOKEN",
        "TUKI_CLIENT_TOKEN",
        "TUKI_LAUNCHER_PID",
        "TUKI_DATA_DIR", // running.json holds the launcher's connection tokens.
        "TUKI_AGENTS_FILE",
        "TUKI_CODEX_COMMAND",
        "TUKI_MCP_URL",
        "TUKI_ACP_PROXY_CHAINS",
    ];
    let overrides: Vec<_> = config
        .environment()
        .keys()
        .filter(|key| RESERVED.iter().any(|name| key.eq_ignore_ascii_case(name)))
        .cloned()
        .collect();
    AcpAgent::new(
        config
            .envs(RESERVED.map(|name| (name, "")))
            .envs(overrides.into_iter().map(|name| (name, ""))),
    )
}
