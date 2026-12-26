//! Standalone profile ownership and discovery. Only the lock holder opens storage.
use std::path::Path;
use std::time::Duration;

use super::Launch;
use tuki_protocol::{BrowserHost, PROTOCOL_VERSION, RunningServer};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub fn launch(node: Option<&str>) -> Result<Launch> {
    let adapter = |key: &str| -> Result<Option<Vec<String>>> {
        let Some(script) = std::env::var(key).ok().filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        let node = node.ok_or("Node.js is required to run the configured adapter.")?;
        Ok(Some(vec![node.into(), script]))
    };
    Ok(Launch {
        host: std::net::Ipv4Addr::LOCALHOST.into(),
        port: 0,
        token: Some(token()?),
        public: token()?,
        claude: adapter("TUKI_CLAUDE_ADAPTER")?,
        codex: adapter("TUKI_CODEX_ADAPTER")?,
        browser_host: BrowserHost::Headless,
        renderer_origin: None,
        agents_file: None,
        proxy_chains: super::proxies()?,
    })
}

fn token() -> Result<String> {
    let mut bytes = [0u8; 32];
    aws_lc_rs::rand::fill(&mut bytes).map_err(|_| "Could not generate a client credential.")?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn ready(dir: &Path, port: u16, attached: bool) -> Result<()> {
    super::announce(&tuki_protocol::LaunchEvent::Standalone {
        port,
        profile: dir.into(),
        attached,
    })?;
    Ok(())
}

pub async fn attach(dir: &Path) -> Result<()> {
    const BUSY: &str = "This profile is in use but the server is unavailable. Try again.";
    // The owner locks its profile before restoring the database and publishing its port.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    let running: RunningServer = loop {
        if let Ok(bytes) = std::fs::read(dir.join("running.json"))
            && let Ok(info) = serde_json::from_slice(&bytes)
        {
            break info;
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(BUSY.into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    if running.pid == 0
        || running.port == 0
        || running.token.is_empty()
        || running.protocol_version != PROTOCOL_VERSION
        || running.client_token.is_empty()
        || !running
            .client_token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
    {
        return Err(BUSY.into());
    }
    let response = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(1500))
        .build()?
        .get(format!("http://127.0.0.1:{}/health", running.port))
        .send()
        .await
        .map_err(|_| BUSY)?;
    if !response.status().is_success() || response.text().await.map_err(|_| BUSY)? != "ok" {
        return Err(BUSY.into());
    }
    ready(dir, running.port, true)
}
