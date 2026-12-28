//! Exercise server startup and the real SDK conductor with two scripted proxies.

use super::{TOKEN, check, connect, send};
use serde_json::{Value, json};
use std::process::Stdio;
use std::time::Duration;
use std::{fs, path::PathBuf, sync::LazyLock};
use tokio::io::{AsyncBufReadExt as _, BufReader};
use tokio::process::{Child, Command};
use tokio::time::timeout;

const AGENT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/capabilities.ts");
const RELAY: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/proxy/relay.ts");

fn relay(name: &str) -> Value {
    static NODE: LazyLock<String> = LazyLock::new(|| {
        let node = std::process::Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        assert!(node.status.success());
        String::from_utf8(node.stdout).unwrap().trim().into()
    });
    json!({
        "command": *NODE,
        "args": [RELAY, name],
        "env": {"PROXY_NAME":name, "TUKI_TOKEN":"override", "tuki_CLIENT_TOKEN":"override",
            "TUKI_REMOTE_ORIGIN":"override", "TUKI_REMOTE_PORT":"override"}
    })
}

fn server(version: &str, chains: Option<Value>) -> (Child, PathBuf) {
    let profile = std::env::temp_dir().join(format!("tuki-proxies-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&profile).unwrap();
    let config = profile.join("proxies.json");
    if let Some(chains) = chains {
        fs::write(&config, chains.to_string()).unwrap();
    }
    let trace = profile.join("agent.log");
    let command = json!(["node", AGENT, "--negotiate", version, trace]);
    fs::write(profile.join("agents.json"), json!({
        "registry-demo": { "enabled":true, "command":command, "env":{"PRIVATE_ADAPTER_VAR":"private"} },
        "registry-disabled": { "enabled":false, "command":command }
    }).to_string()).unwrap();
    let child = Command::new(env!("CARGO_BIN_EXE_tuki-server"))
        .env("TUKI_HOST", "127.0.0.1")
        .env("TUKI_PORT", "0")
        .env("TUKI_TOKEN", TOKEN)
        .env("TUKI_CLIENT_TOKEN", "test-client")
        .env("TUKI_ACP_PROXY_CHAINS", &config)
        .env("TUKI_WORKFLOW_KEYS_FILE", profile.join("keys.json"))
        .env("TUKI_PUSH_RELAY_FILE", profile.join("push.json"))
        .env_remove("TUKI_REMOTE_ORIGIN")
        .env_remove("TUKI_REMOTE_PORT")
        .env(
            "TUKI_CODEX_COMMAND",
            json!(["node", AGENT, "--negotiate", version]).to_string(),
        )
        .env("TUKI_DATA_DIR", &profile)
        .env("RUST_LOG", "error")
        .env_remove("TUKI_AGENTS_FILE")
        .args([
            "--exit-on-stdin-eof",
            "--",
            "node",
            AGENT,
            "--negotiate",
            version,
        ])
        .arg(&trace)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    (child, profile)
}

async fn listening(child: &mut Child) -> std::net::SocketAddr {
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let line = timeout(Duration::from_secs(8), lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let tuki_protocol::LaunchEvent::Listening { port } = serde_json::from_str(&line).unwrap()
    else {
        panic!("A source launch must not request a project");
    };
    ([127, 0, 0, 1], port).into()
}

async fn shutdown(mut child: Child) {
    assert!(
        timeout(Duration::from_secs(8), child.wait())
            .await
            .unwrap()
            .unwrap()
            .success()
    );
}

#[tokio::test]
async fn both_versions_route_prompts_and_reverse_requests_through_the_ordered_chain() {
    for (version, provider) in [("v2", "claude"), ("v1", "registry-demo")] {
        let (mut child, profile) = server(
            version,
            Some(json!({(provider):[relay("first"), relay("second")]})),
        );
        let addr = listening(&mut child).await;
        let mut ws = connect(addr, &format!("&provider={provider}")).await;
        send(&mut ws, json!({"type":"start"})).await;
        check(&mut ws, "session").await;
        check(&mut ws, "config").await;
        if version == "v2" {
            check(&mut ws, "commands").await;
        }
        send(&mut ws, json!({"type":"prompt","text":"ask"})).await;
        let question = check(&mut ws, "question").await;
        assert_eq!(question["message"], "Connect account second first");
        assert_eq!(question["url"], "https://example.org/auth");
        send(&mut ws, json!({"type":"answer","requestId":question["requestId"],"action":"accept","content":null})).await;
        assert_eq!(
            check(&mut ws, "notice").await["message"],
            "Completed: Connect account second first"
        );
        assert_eq!(check(&mut ws, "turnEnded").await["stopReason"], "end_turn");
        ws.stream.close(None).await.unwrap();
        shutdown(child).await;
        let expected = if version == "v1" {
            "v2\nv1\nsession/new\nsession/prompt\n"
        } else {
            "v2\nsession/new\nsession/prompt\nsession/close\n"
        };
        assert_eq!(
            fs::read_to_string(profile.join("agent.log")).unwrap(),
            expected
        );
        fs::remove_dir_all(profile).unwrap();
    }
}

#[tokio::test]
async fn incompatible_proxy_cannot_be_bypassed_and_other_providers_stay_direct() {
    let (mut child, profile) = server(
        "v2",
        Some(json!({
            "claude":[relay("incompatible")], "registry-disabled":[relay("first")]
        })),
    );
    let addr = listening(&mut child).await;
    let disabled = tokio_tungstenite::connect_async(format!(
        "ws://{addr}/ws?token={TOKEN}&provider=registry-disabled"
    ))
    .await;
    assert!(
        matches!(disabled, Err(super::tungstenite::Error::Http(response)) if response.status() == 400)
    );
    let mut ws = connect(addr, "").await;
    send(&mut ws, json!({"type":"start"})).await;
    let failure = check(&mut ws, "error").await;
    // A proxy's initialization error can contain credentials, just like the agent's.
    assert_eq!(
        failure["message"],
        "The agent reported a problem (error -32601)."
    );
    assert!(
        !profile.join("agent.log").exists(),
        "unprotected initialize reached the agent"
    );
    let mut other = connect(addr, "&provider=codex").await;
    send(&mut other, json!({"type":"start"})).await;
    check(&mut other, "session").await;
    other.stream.close(None).await.unwrap();
    shutdown(child).await;
    fs::remove_dir_all(profile).unwrap();
}

#[tokio::test]
async fn invalid_proxy_configuration_blocks_startup() {
    for chains in [
        None,
        Some(json!({"claude":[]})),
        Some(json!({"claude":[{"command":"relative"}]})),
        Some(
            json!({"claude":[{"command": std::env::temp_dir().join(uuid::Uuid::new_v4().to_string())}]}),
        ),
        Some(json!({"typo":[relay("first")]})),
        Some(json!({"claude":[{"command":"x", "env":"private-credential"}]})),
    ] {
        let (child, profile) = server("v2", chains);
        let output = timeout(Duration::from_secs(8), child.wait_with_output())
            .await
            .unwrap()
            .unwrap();
        fs::remove_dir_all(profile).unwrap();
        assert!(!output.status.success() && output.stdout.is_empty());
        let reason = String::from_utf8_lossy(&output.stderr);
        assert!(
            reason.contains("ACP") && !reason.contains("private-credential"),
            "{reason}"
        );
    }
}
