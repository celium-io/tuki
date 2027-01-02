//! Only a server's public connection details are durable. Resolve the credential
//! for a test or a live ACP connection, never for discovery or a snapshot.
use super::{Data, Hub, Result, Thread, Value, json, uuid};
use agent_client_protocol::v1::schema::{HttpHeader, McpServerHttp};
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, time::Duration};
use tuki_protocol::{ManagedMcp, McpAction, McpInventory};

const CHANGED: &str = "MCP settings changed. Refresh and try again.";
const STORE: &str = "Cannot access the system credential store. Unlock it and try again.";
const TEST: &str = "The server did not complete MCP initialization. Check its address and access.";
const INVALID: &str = "Use a public HTTPS endpoint or a loopback HTTP endpoint without credentials, query or fragment.";

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.eq_ignore_ascii_case("tuki")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}
fn endpoint(raw: &str) -> Result<String> {
    let url = reqwest::Url::parse(raw).map_err(|_| INVALID)?;
    let local = url.host_str() == Some("localhost")
        || url.host_str().is_some_and(|s| {
            s.trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|a| a.is_loopback())
        });
    if raw.len() > 512
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !(url.scheme() == "https" || (local && url.scheme() == "http"))
    {
        return Err(INVALID.into());
    }
    Ok(url.to_string())
}
fn active(rows: &[ManagedMcp], project: Option<&str>) -> Vec<ManagedMcp> {
    rows.iter()
        .filter(|r| {
            !r.removing
                && (r.project.is_none() || r.project.as_deref() == project)
                && project
                    .and_then(|p| r.overrides.get(p))
                    .copied()
                    .unwrap_or(r.enabled)
        })
        .cloned()
        .collect()
}

async fn credential<T: Send + 'static>(
    row: &ManagedMcp,
    f: impl FnOnce(keyring::Entry) -> keyring::Result<T> + Send + 'static,
) -> Result<T> {
    let profile = crate::paths::get().data.as_ref().ok_or(STORE)?;
    // A copied reference cannot make another endpoint receive this secret.
    let identity = serde_json::to_vec(&(&row.id, &row.project, &row.name, &row.url))?;
    let name = BASE64_URL_SAFE_NO_PAD.encode(
        Sha256::new()
            .chain_update(profile.as_os_str().as_encoded_bytes())
            .chain_update(identity)
            .finalize(),
    );
    tokio::task::spawn_blocking(move || f(keyring::Entry::new("Tuki MCP", &name)?))
        .await
        .map_err(|_| STORE)?
        .map_err(|_| STORE.into())
}
async fn bearer(row: &ManagedMcp) -> Result<Option<String>> {
    if !row.credential {
        return Ok(None);
    }
    let token = credential(row, |e| e.get_password()).await?;
    Ok(Some(format!("Bearer {token}")))
}

fn handshake(bytes: &[u8]) -> bool {
    let valid = |data: &[u8]| {
        serde_json::from_slice::<Value>(data).is_ok_and(|r| {
            r["jsonrpc"] == "2.0"
                && r["id"] == 1
                && r["result"]["protocolVersion"].is_string()
                && r["result"]["capabilities"].is_object()
                && r["result"]["serverInfo"]["name"].is_string()
                && r.get("error").is_none()
        })
    };
    valid(bytes)
        || bytes
            .split(|b| *b == b'\n')
            .any(|l| l.strip_prefix(b"data:").is_some_and(valid))
}
async fn test(row: &ManagedMcp) -> Result<()> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| TEST)?;
    let initialize = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "Tuki", "version": env!("CARGO_PKG_VERSION")}
        }
    });
    let mut request = client
        .post(endpoint(&row.url)?)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .body(initialize.to_string());
    if let Some(value) = bearer(row).await? {
        request = request.header("Authorization", value);
    }
    let mut response = request.send().await.map_err(|_| TEST)?;
    if response.status() == 401 {
        return Err("Sign in through the MCP server in your agent, or add a server token.".into());
    }
    if response.status() != 200 {
        return Err(TEST.into());
    }
    let mut buf = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| TEST)? {
        if buf.len() + chunk.len() > 65536 {
            return Err(TEST.into());
        }
        buf.extend_from_slice(&chunk);
        if handshake(&buf) {
            return Ok(());
        }
    }
    Err(TEST.into())
}

impl Data {
    fn mcp_rows(&self) -> Result<Vec<ManagedMcp>> {
        let Some(rows) = self.preferences.get("managedMcp") else {
            return Ok(vec![]);
        };
        serde_json::from_value(rows.clone()).map_err(|_| "Check your MCP server settings.".into())
    }
    fn applicable(&self, t: &Thread, rows: &[ManagedMcp]) -> Vec<ManagedMcp> {
        active(
            rows,
            self.folder(&t.meta.workspace).and_then(|p| p.id.as_deref()),
        )
    }
    fn inventory(&self, servers: Vec<ManagedMcp>, tested: bool) -> McpInventory {
        let discovered = self
            .predictions
            .discovered_servers()
            .filter(|s| valid_name(s) && !servers.iter().any(|row| row.name == **s))
            .cloned()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .take(64)
            .collect();
        let reconnect = self
            .threads
            .iter()
            .filter(|(_, t)| {
                t.live.is_some()
                    && self
                        .applicable(t, &servers)
                        .iter()
                        .map(|r| &r.id)
                        .ne(&t.connected_mcp)
            })
            .map(|(id, _)| id.clone())
            .collect();
        McpInventory {
            servers,
            discovered,
            reconnect,
            tested,
        }
    }
}

impl Hub {
    pub(super) async fn managed_servers(
        &self,
        id: &str,
        generation: u64,
    ) -> Result<Vec<McpServerHttp>> {
        let rows = {
            let d = self.data.lock().await;
            let t = d
                .threads
                .get(id)
                .filter(|t| t.generation == generation)
                .ok_or(CHANGED)?;
            d.applicable(t, &d.mcp_rows()?)
        };
        let mut servers = vec![];
        for row in &rows {
            if !valid_name(&row.name) {
                return Err(CHANGED.into());
            }
            let mut server = McpServerHttp::new(row.name.clone(), endpoint(&row.url)?);
            if let Some(value) = bearer(row).await? {
                server = server.headers(vec![HttpHeader::new("Authorization", value)]);
            }
            servers.push(server);
        }
        let mut d = self.data.lock().await;
        let t = d
            .threads
            .get(id)
            .filter(|t| t.generation == generation)
            .ok_or(CHANGED)?;
        if d.applicable(t, &d.mcp_rows()?) != rows {
            return Err(CHANGED.into());
        }
        d.thread(id)?.connected_mcp = rows.into_iter().map(|r| r.id).collect();
        Ok(servers)
    }

    pub(super) async fn manage_mcp(&self, action: McpAction) -> Result<McpInventory> {
        let mut d = self.data.lock().await;
        let mut before = d.mcp_rows()?;
        let mut rows = before.clone();
        let mut save = None;
        let mut project_id = None;
        match action {
            McpAction::List => return Ok(d.inventory(rows, false)),
            McpAction::Test { id } => {
                let row = rows
                    .iter()
                    .find(|r| r.id == id && !r.removing)
                    .ok_or(CHANGED)?;
                drop(d);
                test(row).await?;
                let d = self.data.lock().await;
                if d.mcp_rows()? != before {
                    return Err(CHANGED.into());
                }
                return Ok(d.inventory(rows, true));
            }
            McpAction::Add {
                project,
                name,
                url,
                secret,
            } => {
                if rows.len() >= 64
                    || !valid_name(&name)
                    || rows.iter().any(|r| {
                        r.name == name
                            && (project.is_none() || r.project.is_none() || r.project == project)
                    })
                {
                    return Err("Use a unique server name with up to 64 letters, digits, dots, hyphens or underscores. Keep at most 64 servers.".into());
                }
                project_id = project.clone();
                let row = ManagedMcp {
                    id: uuid(),
                    project,
                    name,
                    url: endpoint(&url)?,
                    credential: secret.is_some(),
                    removing: false,
                    enabled: true,
                    overrides: Default::default(),
                };
                if let Some(token) = secret {
                    if token.is_empty()
                        || token.len() > 2048
                        || !token.bytes().all(|b| b.is_ascii_graphic())
                    {
                        return Err("Enter a valid server token.".into());
                    }
                    save = Some((row.clone(), token));
                }
                rows.push(row);
            }
            McpAction::SetEnabled {
                id,
                project,
                enabled,
            } => {
                let row = rows
                    .iter_mut()
                    .find(|r| r.id == id && !r.removing)
                    .ok_or(CHANGED)?;
                project_id = project.clone();
                if row.project == project {
                    row.enabled = enabled
                } else if let (None, Some(p)) = (&row.project, project) {
                    row.overrides.insert(p, enabled);
                } else {
                    return Err(CHANGED.into());
                }
            }
            McpAction::Remove { id } => {
                let index = rows.iter().position(|r| r.id == id).ok_or(CHANGED)?;
                let row = rows.remove(index);
                if row.credential {
                    // A locked store or a crash must leave a retryable Remove.
                    before[index].removing = true;
                    before[index].enabled = false;
                    before[index].overrides.clear();
                    let mut prefs = d.preferences.clone();
                    prefs["managedMcp"] = json!(before);
                    d.save_preferences(&self.store, prefs).await?;
                    drop(d);
                    self.notify();
                    forget(&row).await?;
                    d = self.data.lock().await;
                }
            }
        }
        if project_id
            .as_deref()
            .is_some_and(|p| d.project_by_id(p).is_none())
        {
            return Err(CHANGED.into());
        }
        drop(d);
        let created = if let Some((row, token)) = save {
            credential(&row, move |entry| entry.set_password(&token)).await?;
            Some(row)
        } else {
            None
        };
        let result = async {
            let mut d = self.data.lock().await;
            if d.mcp_rows()? != before
                || project_id
                    .as_deref()
                    .is_some_and(|p| d.project_by_id(p).is_none())
            {
                return Err(CHANGED.into());
            }
            let mut prefs = d.preferences.clone();
            prefs["managedMcp"] = json!(rows);
            d.save_preferences(&self.store, prefs).await?;
            Ok(d.inventory(rows, false))
        }
        .await;
        if result.is_ok() {
            self.notify();
        }
        if result.is_err()
            && let Some(row) = created
        {
            forget(&row).await?;
        }
        result
    }
}

async fn forget(row: &ManagedMcp) -> Result<()> {
    credential(row, |e| match e.delete_credential() {
        Err(keyring::Error::NoEntry) => Ok(()),
        other => other,
    })
    .await
}
