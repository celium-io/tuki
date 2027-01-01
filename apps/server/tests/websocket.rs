//! End-to-end checks of the WebSocket protocol against a real listener.

#[path = "websocket/adapter_errors.rs"]
mod adapter_errors;
#[path = "websocket/extensions.rs"]
mod extensions;
#[path = "websocket/patches.rs"]
mod patches;
#[path = "websocket/providers.rs"]
mod providers;
mod proxy;
#[path = "websocket/sessions.rs"]
mod sessions;

use futures_util::{SinkExt as _, StreamExt as _};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{self, Message};
use tuki_protocol::{BrowserHost, ClientMessage, PROTOCOL_VERSION, ServerMessage};
use tuki_server::browser::Browser;
use tuki_server::{AppState, router};

const CAPABILITIES: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../libs/testing/peers/capabilities.ts"
);
const TOKEN: &str = "test-token";

type Stream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

const FRAME_TIMEOUT: Duration = Duration::from_secs(8);
const ADAPTER_START_TIMEOUT: Duration = Duration::from_secs(45);

struct Socket {
    stream: Stream,
    next_timeout: Duration,
}

async fn spawn_server(configure: impl FnOnce(&mut AppState)) -> std::net::SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local addr");
    let (shutdown_tx, shutdown) = watch::channel(false);
    let mut state = AppState {
        jobs: Default::default(),
        storage: None,
        client: None,
        token: Some(TOKEN.into()),
        workspace: std::env::current_dir().expect("workspace"),
        claude: None,
        codex: None,
        agents_file: None,
        proxy_chains: Default::default(),
        mcp_url: None,
        tools: Default::default(),
        browser: Browser::new(BrowserHost::Headless),
        renderer_origin: None,
        shutdown,
    };
    configure(&mut state);
    if state.mcp_url.as_deref() == Some("loopback") {
        state.mcp_url = Some(format!("http://{addr}/mcp"));
    }
    tokio::spawn(async move {
        let _keep_open = shutdown_tx;
        axum::serve(listener, router(state)).await.expect("serve");
    });
    addr
}

/// Connects with the right token and consumes the hello.
async fn connect(addr: std::net::SocketAddr, extra: &str) -> Socket {
    let (stream, _) =
        tokio_tungstenite::connect_async(format!("ws://{addr}/ws?token={TOKEN}{extra}"))
            .await
            .expect("connect");
    hello(stream).await
}

async fn hello(stream: Stream) -> Socket {
    let mut ws = Socket {
        stream,
        next_timeout: FRAME_TIMEOUT,
    };
    match receive(&mut ws, "hello").await {
        ServerMessage::Hello {
            protocol_version, ..
        } => assert_eq!(protocol_version, PROTOCOL_VERSION),
        other => panic!("expected hello, got {other:?}"),
    }
    // The first command launches the adapter. Selecting v1 starts a second
    // process. Allow one initialization deadline, even for an opening error.
    ws.next_timeout = ADAPTER_START_TIMEOUT;
    ws
}

async fn receive(ws: &mut Socket, expected: &str) -> ServerMessage {
    let budget = ws.next_timeout;
    let deadline = tokio::time::Instant::now() + budget;
    loop {
        match tokio::time::timeout_at(deadline, ws.stream.next())
            .await
            .unwrap_or_else(|_| panic!("timed out waiting for {expected} after {budget:?}"))
            .expect("stream ended")
            .expect("read")
        {
            Message::Text(text) => {
                ws.next_timeout = FRAME_TIMEOUT;
                return serde_json::from_str(&text).expect("valid server message");
            }
            Message::Ping(_) | Message::Pong(_) => {}
            other => panic!("unexpected frame: {other:?}"),
        }
    }
}

#[tokio::test]
async fn prompt_without_an_agent_gets_an_error() {
    let mut ws = connect(spawn_server(|_| {}).await, "").await;
    let prompt =
        serde_json::to_string(&ClientMessage::Prompt { text: "hi".into() }).expect("serialize");
    ws.stream
        .send(Message::Text(prompt.into()))
        .await
        .expect("send");
    assert!(matches!(
        receive(&mut ws, "error").await,
        ServerMessage::Error { .. }
    ));
}

#[tokio::test]
async fn invalid_message_gets_an_error() {
    let mut ws = connect(spawn_server(|_| {}).await, "").await;
    ws.stream
        .send(Message::Text("{\"type\":\"nope\"}".into()))
        .await
        .expect("send");
    assert!(matches!(
        receive(&mut ws, "error").await,
        ServerMessage::Error { .. }
    ));
}

#[tokio::test]
async fn wrong_token_is_rejected() {
    let addr = spawn_server(|_| {}).await;
    let err = tokio_tungstenite::connect_async(format!("ws://{addr}/ws?token=wrong"))
        .await
        .expect_err("connection should be refused");
    match err {
        tungstenite::Error::Http(response) => assert_eq!(response.status(), 401),
        other => panic!("expected HTTP 401, got {other:?}"),
    }
}

async fn send(ws: &mut Socket, message: Value) {
    ws.stream
        .send(Message::Text(message.to_string().into()))
        .await
        .expect("send");
}

fn scripted_agent() -> Vec<String> {
    vec![
        "node".into(),
        concat!(env!("CARGO_MANIFEST_DIR"), "/tests/agent.ts").into(),
    ]
}

async fn fixture(extra: &str) -> Socket {
    let addr = spawn_server(|state| {
        state.claude = Some(scripted_agent());
        state.mcp_url = Some("http://127.0.0.1:4321/mcp".into());
    })
    .await;
    let mut ws = connect(addr, extra).await;
    send(&mut ws, json!({"type":"start"})).await;
    let session = receive(&mut ws, "session").await;
    let resumed = extra.contains("sessionId=");
    assert_eq!(
        session,
        ServerMessage::Session {
            session_id: if resumed {
                "old-session"
            } else {
                "new-session"
            }
            .into(),
            resumed,
            can_fork: false,
            can_list: false,
            can_title: false,
        }
    );
    let ServerMessage::Config {
        options,
        confirmed_mode: None,
        confirmed_config: None,
    } = receive(&mut ws, "config").await
    else {
        panic!("expected available settings");
    };
    assert_eq!(options[0].value, "default");
    assert_eq!(options[0].choices.len(), 2, "must not expose bypass mode");
    ws
}

#[tokio::test]
async fn selects_the_requested_provider_and_decodes_the_workspace() {
    let project = std::env::temp_dir().join(format!("Sample + project {}", uuid::Uuid::new_v4()));
    let cwd = project.to_str().expect("workspace path");
    let addr = spawn_server(|state| {
        let mut command = scripted_agent();
        command.push(cwd.into());
        state.codex = Some(command);
    })
    .await;
    let mut url = reqwest::Url::parse(&format!("ws://{addr}/ws?token={TOKEN}&provider=codex"))
        .expect("socket URL");
    url.query_pairs_mut().append_pair("workspace", cwd);
    let missing = tokio_tungstenite::connect_async(url.as_str())
        .await
        .expect_err("missing workspace must not launch an agent");
    assert!(matches!(missing, tungstenite::Error::Http(response) if response.status() == 424));

    std::fs::create_dir(&project).expect("create workspace");
    let (stream, _) = tokio_tungstenite::connect_async(url.as_str())
        .await
        .expect("connect after restoring workspace");
    let mut ws = hello(stream).await;
    send(&mut ws, json!({"type":"start"})).await;
    assert!(matches!(
        receive(&mut ws, "session").await,
        ServerMessage::Session { resumed: false, .. }
    ));
    std::fs::remove_dir(project).expect("remove workspace");
}

#[tokio::test]
async fn registry_requires_an_enabled_entry_and_never_falls_back_to_claude() {
    let path = std::env::temp_dir().join(format!("tuki-agents-{}.json", std::process::id()));
    let addr = spawn_server(|state| {
        state.claude = Some(scripted_agent());
        state.agents_file = Some(path.clone());
    })
    .await;
    for enabled in [false, true] {
        tokio::fs::write(
            &path,
            json!({
                "registry-demo": { "enabled": enabled, "command": scripted_agent() },
                "local-agent": { "enabled": true, "command": scripted_agent() }
            })
            .to_string(),
        )
        .await
        .expect("write temporary manifest");
        for id in ["registry-demo", "registry-unknown", "local-agent"] {
            let result = tokio_tungstenite::connect_async(format!(
                "ws://{addr}/ws?token={TOKEN}&provider={id}"
            ))
            .await;
            if enabled && id == "registry-demo" {
                let (stream, _) = result.expect("approved");
                let mut ws = hello(stream).await;
                send(&mut ws, json!({"type":"start"})).await;
                assert!(matches!(
                    receive(&mut ws, "session").await,
                    ServerMessage::Session { .. }
                ));
            } else {
                assert!(
                    matches!(result, Err(tungstenite::Error::Http(res)) if res.status() == 400)
                );
            }
        }
    }
    tokio::fs::remove_file(path).await.expect("remove manifest");
}

#[tokio::test]
async fn missing_session_never_silently_runs_the_prompt_in_a_fresh_session() {
    let addr = spawn_server(|state| state.claude = Some(scripted_agent())).await;
    let mut ws = connect(addr, "&sessionId=missing").await;
    send(&mut ws, json!({"type":"prompt","text":"continue"})).await;
    assert!(
        matches!(receive(&mut ws, "resume error").await, ServerMessage::Error { message, .. } if message.contains("Could not reopen"))
    );
}

#[tokio::test]
async fn resume_preserves_commands_discovered_before_the_session_is_ready() {
    let addr = spawn_server(|state| {
        let mut command = scripted_agent();
        command.push("--resume-only".into());
        state.claude = Some(command);
    })
    .await;
    let mut ws = connect(addr, "&sessionId=old-session").await;
    send(&mut ws, json!({"type":"start"})).await;
    assert_eq!(
        receive(&mut ws, "session").await,
        ServerMessage::Session {
            session_id: "old-session".into(),
            resumed: true,
            can_fork: false,
            can_list: false,
            can_title: false,
        }
    );
    assert_eq!(
        serde_json::to_value(receive(&mut ws, "commands").await).expect("slash commands"),
        json!({"type":"commands","commands":[{"name":"review","description":"Review changes","hint":"branch"}]})
    );
}

async fn permission(ws: &mut Socket) -> String {
    send(ws, json!({"type":"prompt","text":"inspect file"})).await;
    assert!(
        matches!(receive(ws, "plan").await, ServerMessage::Plan { entries } if entries[0].status == "in_progress")
    );
    assert!(
        matches!(receive(ws, "tool").await, ServerMessage::Tool { status, .. } if status == "pending")
    );
    match receive(ws, "permission").await {
        ServerMessage::Permission {
            request_id,
            title,
            detail,
            options,
            ..
        } => {
            assert_eq!(title, "Inspect");
            assert!(detail.contains("a.txt"));
            assert_eq!(options[0].kind, "allow_once");
            assert_eq!(
                options.len(),
                2,
                "must not offer a bypass via plan approval"
            );
            request_id
        }
        other => panic!("expected permission, got {other:?}"),
    }
}

#[tokio::test]
async fn resumes_without_replaying_transcript_and_validates_settings() {
    let mut ws = fixture("&sessionId=old-session").await;
    for value in ["bypassPermissions", "auto"] {
        send(
            &mut ws,
            json!({"type":"setConfig","configId":"mode","value":value}),
        )
        .await;
    }
    assert!(matches!(
        receive(&mut ws, "notice").await,
        ServerMessage::Notice { .. }
    ));
    assert!(
        matches!(receive(&mut ws, "config").await, ServerMessage::Config { options, confirmed_mode: Some(mode), confirmed_config: Some(key) } if key == "mode" && options[0].value == "auto" && mode == "auto")
    );
}

#[tokio::test]
async fn only_offered_permission_options_can_resolve_a_tool() {
    let mut ws = fixture("").await;
    let id = permission(&mut ws).await;
    for choice in ["exit-plan-bypass", "yes"] {
        send(
            &mut ws,
            json!({"type":"permissionResponse","requestId":id,"optionId":choice}),
        )
        .await;
    }
    assert!(matches!(
        receive(&mut ws, "notice").await,
        ServerMessage::Notice { .. }
    ));
    assert!(
        matches!(receive(&mut ws, "completed tool").await, ServerMessage::Tool { title, status, detail, .. }
        if title == "Inspect" && status == "completed" && detail.contains("a.txt"))
    );
    assert_eq!(
        receive(&mut ws, "agent reply").await,
        ServerMessage::AgentText { text: "yes".into() }
    );
    assert_eq!(
        receive(&mut ws, "turn end").await,
        ServerMessage::TurnEnded {
            stop_reason: "end_turn".into()
        }
    );
}

#[tokio::test]
async fn cancelling_a_pending_permission_allows_the_next_prompt() {
    let mut ws = fixture("").await;
    let id = permission(&mut ws).await;
    send(&mut ws, json!({"type":"cancel"})).await;
    assert_eq!(
        receive(&mut ws, "cancelled turn").await,
        ServerMessage::TurnEnded {
            stop_reason: "cancelled".into()
        }
    );
    send(
        &mut ws,
        json!({"type":"permissionResponse","requestId":id,"optionId":"yes"}),
    )
    .await;
    assert!(matches!(
        receive(&mut ws, "stale permission notice").await,
        ServerMessage::Notice { .. }
    ));

    for mime in ["text/plain", "image/png"] {
        send(&mut ws, json!({"type":"promptWithImages","text":"","images":[{"mimeType":mime,"data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="}]})).await;
    }
    assert!(matches!(
        receive(&mut ws, "invalid attachment error").await,
        ServerMessage::Error { .. }
    ));
    assert_eq!(
        receive(&mut ws, "agent reply").await,
        ServerMessage::AgentText {
            text: "image/png".into()
        }
    );
    assert_eq!(
        serde_json::to_value(receive(&mut ws, "context usage").await).expect("context snapshot"),
        json!({"type":"usage","used":120,"size":8000,"cost":{"amount":0.25,"currency":"USD"}})
    );
    assert_eq!(
        serde_json::to_value(receive(&mut ws, "turn usage").await).expect("turn counters"),
        json!({"type":"usage","totalTokens":50,"inputTokens":30,"outputTokens":20})
    );
    assert!(matches!(
        receive(&mut ws, "turn end").await,
        ServerMessage::TurnEnded { .. }
    ));
}

#[tokio::test]
async fn rejects_foreign_origins_and_untrusted_workspace_overrides() {
    let addr = spawn_server(|_| {}).await;
    let mut request = format!("ws://{addr}/ws?token={TOKEN}")
        .into_client_request()
        .expect("request");
    request.headers_mut().insert(
        "Origin",
        "https://untrusted.example".parse().expect("header"),
    );
    let error = tokio_tungstenite::connect_async(request)
        .await
        .expect_err("foreign origin");
    assert!(matches!(error, tungstenite::Error::Http(response) if response.status() == 403));

    let addr = spawn_server(|state| state.token = None).await;
    let error = tokio_tungstenite::connect_async(format!("ws://{addr}/ws?workspace=/other"))
        .await
        .expect_err("untrusted workspace");
    assert!(matches!(error, tungstenite::Error::Http(response) if response.status() == 403));
}

#[tokio::test]
async fn unsafe_defaults_must_be_changed_and_verified_before_prompting() {
    for flag in ["--unsafe-only", "--ignore-mode"] {
        let addr = spawn_server(|state| {
            let mut command = scripted_agent();
            command.push(flag.into());
            state.claude = Some(command);
        })
        .await;
        let mut ws = connect(addr, "").await;
        send(&mut ws, json!({"type":"prompt", "text":"must never run"})).await;
        assert!(matches!(
            receive(&mut ws, "mode error").await,
            ServerMessage::Error { message, .. } if message.contains("approval mode")
        ));
    }
}

#[tokio::test]
async fn rejected_mode_change_stops_queued_work() {
    for flag in ["--refuse-change", "--mismatch"] {
        let addr = spawn_server(|state| {
            let mut command = scripted_agent();
            command.push(flag.into());
            state.claude = Some(command);
        })
        .await;
        let mut ws = connect(addr, "").await;
        send(&mut ws, json!({"type":"start"})).await;
        assert!(matches!(
            receive(&mut ws, "session").await,
            ServerMessage::Session { .. }
        ));
        assert!(matches!(
            receive(&mut ws, "config").await,
            ServerMessage::Config { .. }
        ));
        send(
            &mut ws,
            json!({"type":"setConfig", "configId":"mode", "value":"auto"}),
        )
        .await;
        assert!(
            matches!(receive(&mut ws, "config").await, ServerMessage::Config { options, confirmed_mode: Some(mode), confirmed_config: Some(key) } if key == "mode" && options[0].value == "auto" && mode == "auto")
        );
        send(
            &mut ws,
            json!({"type":"setConfig", "configId":"mode", "value":"default"}),
        )
        .await;
        send(&mut ws, json!({"type":"prompt", "text":"never in auto"})).await;
        assert!(matches!(
            receive(&mut ws, "mode error").await,
            ServerMessage::Error { .. }
        ));
    }
}

#[tokio::test]
async fn unsupported_permission_update_ends_the_session() {
    let mut ws = fixture("").await;
    send(&mut ws, json!({"type":"prompt","text":"mode changed"})).await;
    assert!(matches!(
        receive(&mut ws, "mode error").await,
        ServerMessage::Error { .. }
    ));
}

async fn scripted(flag: &str, query: &str, first: Value) -> Socket {
    peer(flag, "v1", query, first).await
}
async fn peer(flag: &str, version: &str, query: &str, first: Value) -> Socket {
    let addr = spawn_server(|s| {
        if flag == "--mcp" {
            s.mcp_url = Some("loopback".into());
        }
        s.claude = Some(vec![
            "node".into(),
            CAPABILITIES.into(),
            flag.to_string(),
            version.to_string(),
        ])
    })
    .await;
    let mut ws = connect(addr, query).await;
    send(&mut ws, first).await;
    ws
}
async fn capabilities(first: Value) -> Socket {
    let mut ws = scripted("", "", first).await;
    check(&mut ws, "session").await;
    check(&mut ws, "config").await;
    ws
}
async fn check(ws: &mut Socket, kind: &str) -> Value {
    let msg = json!(receive(ws, kind).await);
    assert_eq!(msg["type"], kind, "{msg}");
    msg
}
#[tokio::test]
async fn child_requests_are_isolated_and_survive_parent_turn() {
    let mut ws = capabilities(json!({"type":"start"})).await;
    send(&mut ws, json!({"type":"prompt","text":"family"})).await;
    check(&mut ws, "subagent").await;
    assert_eq!(check(&mut ws, "subagent").await["parentId"], "child");
    let mut ids = Vec::new();
    for name in ["root", "child", "nested"] {
        check(&mut ws, if name == "root" { "tool" } else { "childText" }).await;
        let p = check(&mut ws, "permission").await;
        assert_eq!(p["title"], format!("{name} tool"));
        assert_eq!(p["owner"].as_str().unwrap_or("root"), name);
        assert!(p["detail"].as_str().unwrap().contains(name));
        ids.push(p["requestId"].clone());
    }
    send(
        &mut ws,
        json!({"type":"permissionResponse","requestId":ids[0],"optionId":"ok"}),
    )
    .await;
    check(&mut ws, "turnEnded").await;
    send(&mut ws, json!({"type":"cancelChild","sessionId":"child"})).await;
    assert_eq!(check(&mut ws, "subagent").await["cancellable"], false);
    assert_eq!(check(&mut ws, "withdraw").await["requestId"], ids[1]);
    assert_eq!(check(&mut ws, "agentText").await["text"], "cancel:child");
    send(
        &mut ws,
        json!({"type":"permissionResponse","requestId":ids[2],"optionId":"ok"}),
    )
    .await;
    assert_eq!(
        check(&mut ws, "childText").await["text"],
        "background complete"
    );
}
#[tokio::test]
async fn cancelled_request_is_withdrawn() {
    let mut ws = capabilities(json!({"type":"start"})).await;
    send(&mut ws, json!({"type":"prompt","text":"withdraw"})).await;
    let p = check(&mut ws, "permission").await;
    assert_eq!(
        check(&mut ws, "withdraw").await["requestId"],
        p["requestId"]
    );
}
#[tokio::test]
async fn preview_uses_structured_skills_and_waits_for_idle() {
    let mut ws = peer("", "v2", "", json!({"type":"start"})).await;
    check(&mut ws, "session").await;
    check(&mut ws, "config").await;
    assert_eq!(
        check(&mut ws, "commands").await["commands"][0]["hint"],
        "Skill"
    );
    send(&mut ws, json!({"type":"prompt","text":"/review changes"})).await;
    assert_eq!(check(&mut ws, "chunk").await["text"], "Reviewed");
    assert_eq!(check(&mut ws, "turnEnded").await["stopReason"], "end_turn");
}
#[tokio::test]
async fn url_completions_are_correlated_once() {
    let mut ws = capabilities(json!({"type":"start"})).await;
    send(&mut ws, json!({"type":"prompt","text":"questions"})).await;
    let p = check(&mut ws, "question").await;
    send(
        &mut ws,
        json!({"type":"answer","requestId":p["requestId"],"action":"accept","content":null}),
    )
    .await;
    assert_eq!(
        check(&mut ws, "notice").await["message"],
        "Completed: Connect account"
    );
    check(&mut ws, "turnEnded").await;
}
#[tokio::test]
async fn rich_content_and_usage_survive_projection() {
    let mut ws = capabilities(json!({"type":"start"})).await;
    send(&mut ws, json!({"type":"prompt","text":"rich"})).await;
    let info = check(&mut ws, "sessionInfo").await;
    assert!(info["title"].is_null() && info["titleChanged"] == true && info["timeChanged"] == true);
    assert_eq!(check(&mut ws, "activity").await["title"], "writer → editor");
    assert_eq!(
        check(&mut ws, "suggestions").await["attachments"][0][0]["mimeType"],
        "image/png"
    );
    let tool = check(&mut ws, "tool").await;
    assert!(tool["detail"].as_str().unwrap().contains(":42"));
    assert!(tool["detail"].as_str().unwrap().contains("editor"));
    assert_eq!(tool["attachments"][0]["data"], "AQ==");
    let usage = check(&mut ws, "usage").await;
    assert_eq!(
        (
            usage["thoughtTokens"].as_u64(),
            usage["cachedReadTokens"].as_u64(),
            usage["cachedWriteTokens"].as_u64()
        ),
        (Some(3), Some(4), Some(1))
    );
    check(&mut ws, "turnEnded").await;
}
#[tokio::test]
async fn initial_settings_and_external_servers_on_list_only_agent() {
    let servers = json!([{"type":"http","name":"docs","url":"https://example.org/mcp","headers":[]},{"type":"sse","name":"stream","url":"https://example.org/sse","headers":[]},{"name":"local","command":"example","args":[],"env":[]}]);
    let mut ws=capabilities(json!({"type":"startConfigured","instructions":"","replace":false,"directories":[],"initial":json!([{"configId":"model","value":"test"}]).to_string(),"servers":servers.to_string()})).await;
    send(&mut ws, json!({"type":"listSessions","cursor":null})).await;
    let page = check(&mut ws, "sessions").await;
    assert!(page["canLoad"] == false && page["canResume"] == true);
    assert_eq!(
        page["sessions"][0]["directories"].as_array().unwrap().len(),
        1
    );
}

#[tokio::test]
async fn configured_sessions_deliver_typed_settings_on_every_start_path() {
    let initial = json!([
        {"configId":"model","value":"plus","_meta":{"source":"fixture"}},
        {"configId":"fast","type":"boolean","value":false}
    ]);
    for version in ["v1", "v2"] {
        for operation in ["new", "fork", "resume", "import"] {
            let query = if operation == "resume" {
                "&sessionId=root"
            } else {
                ""
            };
            let mut ws = peer(&format!("--settings-{operation}"),version,query,
                json!({"type":"startConfigured","operation":operation,"sourceId":"root",
                    "initial":initial.to_string(),"instructions":"","replace":false,"directories":[]}),
            ).await;
            let id = if matches!(operation, "new" | "fork") {
                "created"
            } else {
                "root"
            };
            assert_eq!(check(&mut ws, "session").await["sessionId"], id);
            let config = check(&mut ws, "config").await;
            assert_eq!(config["options"][0]["value"], "plus");
            assert_eq!(config["options"][1]["value"], "false");
            assert_eq!(config["options"][1]["boolean"], true);
        }
    }
}

#[tokio::test]
async fn configured_reopen_preserves_settings_but_replay_is_not_live() {
    for (op, query) in [("import", ""), ("fork", ""), ("resume", "&sessionId=root")] {
        let mut ws=scripted("--replay",query,json!({"type":"startConfigured","operation":op,"sourceId":if op=="fork"{"parent"}else{"root"},"initial":r#"[{"configId":"model","value":"test"}]"#,"instructions":"","replace":false,"directories":[]})).await;
        if op == "import" {
            assert_eq!(check(&mut ws, "subagent").await["cancellable"], false);
            assert_eq!(check(&mut ws, "childText").await["text"], "Historical");
            assert_eq!(check(&mut ws, "media").await["role"], "user");
        }
        check(&mut ws, "session").await;
        check(&mut ws, "config").await;
        if op == "import" {
            send(&mut ws, json!({"type":"cancelChild","sessionId":"child"})).await;
            check(&mut ws, "notice").await;
        }
    }
}
#[tokio::test]
async fn startup_forms_require_an_outstanding_request() {
    let mut ws = scripted("--form", "", json!({"type":"start"})).await;
    let q = check(&mut ws, "question").await;
    assert_eq!(q["message"], "Startup");
    send(&mut ws,json!({"type":"answer","requestId":q["requestId"],"action":"accept","content":r#"{"ready":false}"#})).await;
    check(&mut ws, "session").await;
    check(&mut ws, "config").await;
}
#[tokio::test]
async fn child_files_and_terminals_are_scoped_and_output_survives_release() {
    let mut ws = capabilities(json!({"type":"start"})).await;
    send(&mut ws, json!({"type":"prompt","text":"resources"})).await;
    check(&mut ws, "subagent").await;
    for title in ["Read project file", "Run command on this computer"] {
        let p = check(&mut ws, "permission").await;
        assert_eq!(p["owner"], "child");
        assert_eq!(p["title"], title);
        send(
            &mut ws,
            json!({"type":"permissionResponse","requestId":p["requestId"],"optionId":"once"}),
        )
        .await;
    }
    check(&mut ws, "childText").await;
    assert!(
        check(&mut ws, "childText").await["text"]
            .as_str()
            .unwrap()
            .contains("retained")
    );
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn preview_replay_and_grouped_configuration() {
    let mut ws=peer("--v2-history","v2","",json!({"type":"startConfigured","operation":"import","sourceId":"root","instructions":"","directories":[],"replace":false})).await;
    assert_eq!(check(&mut ws, "snapshot").await["text"], "Recovered");
    check(&mut ws, "session").await;
    assert_eq!(
        check(&mut ws, "config").await["options"][0]["choices"][0]["group"],
        "Local"
    );
    assert_eq!(check(&mut ws, "commands").await["skills"], json!([]));
}
#[tokio::test]
async fn preview_approvals_and_usage() {
    let mut ws = peer(
        "--v2-approve",
        "v2",
        "",
        json!({"type":"startConfigured","instructions":"","directories":[],"replace":false}),
    )
    .await;
    for kind in ["session", "config", "commands"] {
        check(&mut ws, kind).await;
    }
    send(&mut ws, json!({"type":"prompt","text":"test"})).await;
    let p = check(&mut ws, "permission").await;
    assert_eq!(p["title"], "Review command");
    send(
        &mut ws,
        json!({"type":"permissionResponse","requestId":p["requestId"],"optionId":"ok"}),
    )
    .await;
    assert_eq!(check(&mut ws, "usage").await["totalTokens"], 7);
    check(&mut ws, "turnEnded").await;
}
#[tokio::test]
async fn custom_modes_require_explicit_selection() {
    let mut ws = scripted("--mode", "", json!({"type":"start"})).await;
    check(&mut ws, "session").await;
    check(&mut ws, "config").await;
    send(
        &mut ws,
        json!({"type":"setConfig","configId":"mode","value":"project-review"}),
    )
    .await;
    assert_eq!(
        check(&mut ws, "config").await["options"][0]["value"],
        "project-review"
    );
}

async fn protocol_fixture(flag: &str, protocol: &str) -> Socket {
    let mut ws = peer(flag, protocol, "", json!({"type":"start"})).await;
    check(&mut ws, "session").await;
    check(&mut ws, "config").await;
    if protocol == "v2" {
        check(&mut ws, "commands").await;
    }
    ws
}

#[tokio::test]
async fn cold_adapter_negotiation_can_outlast_a_normal_frame() {
    let addr = spawn_server(|state| state.claude = Some(scripted_agent())).await;
    for (query, expected) in [("", "session"), ("&sessionId=missing", "error")] {
        let mut ws = connect(addr, query).await;
        // Keep the real socket idle so the first reply cannot race the clock.
        tokio::time::pause();
        let early = tokio::time::timeout(Duration::from_secs(9), receive(&mut ws, expected)).await;
        tokio::time::resume();
        assert!(early.is_err(), "unexpected reply before start");

        send(&mut ws, json!({"type":"start"})).await;
        let reply = check(&mut ws, expected).await;
        assert_eq!(ws.next_timeout, Duration::from_secs(8));
        if expected == "session" {
            assert_eq!(reply["sessionId"], "new-session");
            check(&mut ws, "config").await;
        } else {
            assert!(
                reply["message"]
                    .as_str()
                    .unwrap()
                    .contains("Could not reopen")
            );
        }
    }
}

#[tokio::test]
async fn mcp_over_acp_reaches_only_the_granted_server() {
    for protocol in ["v1", "v2"] {
        let mut ws = protocol_fixture("--mcp", protocol).await;
        send(&mut ws, json!({"type":"prompt","text":"mcp"})).await;
        check(&mut ws, "turnEnded").await;
    }
}
#[tokio::test]
async fn per_call_tokens_do_not_double_count_turn_totals() {
    for protocol in ["v1", "v2"] {
        let mut ws = protocol_fixture("--tokens", protocol).await;
        send(&mut ws, json!({"type":"prompt","text":"usage"})).await;
        assert_eq!(check(&mut ws, "usage").await["totalTokens"], 3);
        let report = check(&mut ws, "usage").await;
        assert_eq!(report["totalTokens"], 10);
        assert_eq!(report["thoughtTokens"], 2);
        // The turn's own total was removed from the protocol and must not
        // replace the counts reported for each model call.
        check(&mut ws, "turnEnded").await;
    }
}

#[tokio::test]
async fn preview_session_controls_respect_listing() {
    let mut ws = protocol_fixture("--manage", "v2").await;
    send(&mut ws, json!({"type":"listSessions","cursor":null})).await;
    let page = check(&mut ws, "sessions").await;
    for key in ["canInspect", "canArchive", "canDelete"] {
        assert_eq!(page[key], true);
    }
    send(
        &mut ws,
        json!({"type":"deleteSession","sessionId":"unlisted"}),
    )
    .await;
    check(&mut ws, "notice").await;
    send(
        &mut ws,
        json!({"type":"inspectSession","sessionId":"previous"}),
    )
    .await;
    assert_eq!(
        check(&mut ws, "sessionDetails").await["details"][0],
        "saved"
    );
    for archive in [true, false] {
        send(
            &mut ws,
            json!({"type":"archiveSession","sessionId":"previous","archived":archive}),
        )
        .await;
        assert_eq!(check(&mut ws, "archived").await["archived"], archive);
    }
    send(
        &mut ws,
        json!({"type":"deleteSession","sessionId":"previous"}),
    )
    .await;
    check(&mut ws, "deleted").await;
    send(&mut ws, json!({"type":"setTitle","title":" Updated "})).await;
    assert_eq!(check(&mut ws, "sessionTitle").await["title"], "Updated");
}

#[tokio::test]
async fn preview_can_stop_before_prompt_acknowledgement() {
    let mut ws = protocol_fixture("--v2-stop", "v2").await;
    send(&mut ws, json!({"type":"prompt","text":"wait"})).await;
    check(&mut ws, "permission").await;
    send(&mut ws, json!({"type":"cancel"})).await;
    assert_eq!(check(&mut ws, "turnEnded").await["stopReason"], "cancelled");
}

#[tokio::test]
async fn child_media_stays_with_its_owner() {
    let mut ws = capabilities(json!({"type":"start"})).await;
    send(&mut ws, json!({"type":"prompt","text":"child-media"})).await;
    check(&mut ws, "subagent").await;
    for mime in ["image/png", "audio/wav"] {
        let part = check(&mut ws, "childText").await;
        assert_eq!(part["sessionId"], "worker");
        assert_eq!(part["attachments"][0]["mimeType"], mime);
    }
    check(&mut ws, "turnEnded").await;
}

async fn preview_peer(flag: &str) -> Socket {
    let mut ws = peer(flag, "v2", "", json!({"type":"start"})).await;
    for kind in ["session", "config", "commands"] {
        check(&mut ws, kind).await;
    }
    ws
}
#[tokio::test]
async fn load_only_reconnect_routes_live_child_without_replaying_controls() {
    for import in [false, true] {
        let mut ws = if import {
            scripted(
                "--load-only",
                "",
                json!({"type":"import","sessionId":"root"}),
            )
            .await
        } else {
            scripted("--load-only", "&sessionId=root", json!({"type":"start"})).await
        };
        if import {
            assert_eq!(check(&mut ws, "subagent").await["cancellable"], false);
            assert_eq!(check(&mut ws, "childText").await["text"], "old");
        }
        check(&mut ws, "session").await;
        check(&mut ws, "config").await;

        assert_eq!(check(&mut ws, "childText").await["text"], "live");
        let p = check(&mut ws, "permission").await;
        assert_eq!(p["owner"], "child");
        send(
            &mut ws,
            json!({"type":"permissionResponse","requestId":p["requestId"],"optionId":"ok"}),
        )
        .await;
        assert_eq!(check(&mut ws, "childText").await["text"], "approved");
        send(&mut ws, json!({"type":"cancelChild","sessionId":"child"})).await;
        check(&mut ws, "notice").await;
    }
}
#[tokio::test]
async fn preview_snapshot_preserves_and_clears_media() {
    let mut ws = preview_peer("").await;
    send(&mut ws, json!({"type":"prompt","text":"media"})).await;
    let m = check(&mut ws, "snapshot").await;
    assert_eq!(m["images"][0]["data"], "AQ==");
    let thought = check(&mut ws, "snapshot").await;
    assert_eq!(thought["role"], "agent_thought");
    assert_eq!(thought["images"][0]["mimeType"], "audio/wav");
    assert_eq!(thought["images"][1]["data"], "YWJj");
    let next = check(&mut ws, "snapshot").await;
    assert_eq!(next["messageId"], m["messageId"]);
    assert_eq!(next["images"], json!([]));
    check(&mut ws, "turnEnded").await;
}
#[tokio::test]
async fn cumulative_session_usage_survives_both_protocols() {
    for mut ws in [
        capabilities(json!({"type":"start"})).await,
        preview_peer("").await,
    ] {
        send(&mut ws, json!({"type":"prompt","text":"totals"})).await;
        let m = check(&mut ws, "usage").await;
        assert_eq!(m["used"], 10);
        assert_eq!(m["cumulative"]["totalTokens"], 70);
        assert_eq!(m["cumulative"]["models"][0]["model"], "small");
        check(&mut ws, "turnEnded").await;
    }
}
#[tokio::test]
async fn preview_items_stream_and_cancel_independently() {
    let mut ws = preview_peer("").await;
    send(&mut ws, json!({"type":"prompt","text":"work"})).await;
    for status in ["pending", "in_progress", "pending", "in_progress"] {
        let tool = check(&mut ws, "work").await;
        assert_eq!(tool["title"], "Build");
        assert_eq!(tool["status"], status, "tool status after patch");
    }
    let chunk = check(&mut ws, "work").await;
    assert_eq!(chunk["text"], "Built");
    assert_eq!(chunk["status"], "in_progress");
    let terminal = check(&mut ws, "work").await;
    assert_eq!(terminal["text"], "Hel");
    assert_eq!(terminal["status"], "in_progress");
    let mut next = receive(&mut ws, "first live update").await;
    let first = matches!(next, ServerMessage::LiveOutput { .. });
    if first {
        assert_eq!(json!(next)["previews"][0]["text"], "Hello\n");
        next = receive(&mut ws, "work state").await;
    }
    let state = json!(next);
    if !first {
        assert_eq!(
            check(&mut ws, "liveOutput").await["previews"][0]["text"],
            "Hello\n"
        );
    }
    assert_eq!(state["state"], "requires_action");
    assert_eq!(state["background"][0], "Terminal same");
    for kind in ["tool", "terminal"] {
        send(
            &mut ws,
            json!({"type":"cancelWork","kind":kind,"owner":"root","id":"same"}),
        )
        .await;
        let item = check(&mut ws, "work").await;
        assert_eq!(item["kind"], kind);
        assert_eq!(item["cancellable"], false);
        assert_eq!(
            item["text"],
            if kind == "tool" { "Built" } else { "Hello\n" }
        );
    }
    let idle = check(&mut ws, "workState").await;
    assert_eq!(idle["state"], "idle");
    assert_eq!(idle["background"], json!(["Tool watcher"]));
    check(&mut ws, "turnEnded").await;
    assert_eq!(check(&mut ws, "workState").await["background"], json!([]));
    send(
        &mut ws,
        json!({"type":"cancelWork","owner":"root","kind":"tool","id":"same"}),
    )
    .await;
    check(&mut ws, "notice").await;
}

#[tokio::test]
async fn preview_account_login_status_quota_and_logout() {
    for logout in [false, true] {
        let mut ws = peer(
            "--account",
            "v2",
            "",
            json!({"type":"account","logout":logout,"method":if logout{None}else{Some("test")}}),
        )
        .await;
        let account = check(&mut ws, "account").await;
        assert_eq!(account["canLogout"], true);
        assert_eq!(account["methods"][0]["id"], "test");
        if logout {
            assert_eq!(account["state"], "unauthenticated");
            assert_eq!(account["quota"], json!([]));
        } else {
            assert_eq!(account["state"], "authenticated / Work (active)");
            assert!(account["quota"][0].as_str().unwrap().contains("89%"));
        }
    }
    let mut ws = peer(
        "--account",
        "v2",
        "",
        json!({"type":"account","logout":false,"method":"unknown"}),
    )
    .await;
    check(&mut ws, "error").await;
}
#[tokio::test]
async fn preview_request_form_and_session_url() {
    let mut ws = peer(
        "--form",
        "v2",
        "",
        json!({"type":"startConfigured","instructions":"","replace":false,"directories":[]}),
    )
    .await;
    let q = check(&mut ws, "question").await;
    assert_eq!(q["message"], "Startup");
    send(&mut ws,json!({"type":"answer","requestId":q["requestId"],"action":"accept","content":r#"{"ready":false}"#})).await;
    for kind in ["session", "config", "commands"] {
        check(&mut ws, kind).await;
    }
    send(&mut ws, json!({"type":"prompt","text":"questions"})).await;
    let q = check(&mut ws, "question").await;
    assert_eq!(q["url"], "https://example.org/auth");
    send(
        &mut ws,
        json!({"type":"answer","requestId":q["requestId"],"action":"accept","content":null}),
    )
    .await;
    assert_eq!(
        check(&mut ws, "notice").await["message"],
        "Completed: Connect account"
    );
    check(&mut ws, "turnEnded").await;
}
#[tokio::test]
async fn preview_gates_rich_prompts_and_rejects_unknown_cancellation() {
    let mut ws = preview_peer("").await;
    send(
        &mut ws,
        json!({"type":"cancelWork","owner":"root","kind":"tool","id":"missing"}),
    )
    .await;
    check(&mut ws, "notice").await;
    let mut files = vec![];
    for mime in ["image/png", "audio/wav", "text/plain"] {
        let image = json!({"mimeType":mime,"data":"QQ=="});
        send(
            &mut ws,
            json!({"type":"promptWithImages","text":"unsupported","images":[image]}),
        )
        .await;
        check(&mut ws, "notice").await;
        assert_eq!(
            check(&mut ws, "turnEnded").await["stopReason"],
            "unsupported_attachment"
        );
        files.push(image);
    }
    let mut ws = preview_peer("--rich").await;
    send(
        &mut ws,
        json!({"type":"promptWithImages","text":"rich","images":files}),
    )
    .await;
    assert_eq!(check(&mut ws, "turnEnded").await["stopReason"], "end_turn");
}

async fn negotiation_trace(flag: &str, version: &str, first: Value, expected: &[&str]) {
    let log = std::env::temp_dir().join(format!("tuki-acp-{}.log", uuid::Uuid::new_v4()));
    let addr = spawn_server(|s| {
        s.claude = Some(vec![
            "node".into(),
            CAPABILITIES.into(),
            flag.into(),
            version.into(),
            log.to_string_lossy().into_owned(),
        ]);
    })
    .await;
    let mut ws = connect(addr, "").await;
    send(&mut ws, first).await;
    if flag == "--negotiate" {
        check(&mut ws, "session").await;
        check(&mut ws, "config").await;
        if version == "v2" {
            check(&mut ws, "commands").await;
        }
    } else {
        check(&mut ws, "error").await;
    }
    let trace = std::fs::read_to_string(&log).expect("handshake log");
    std::fs::remove_file(log).unwrap();
    assert_eq!(trace.lines().collect::<Vec<_>>(), expected, "{flag}");
}

#[tokio::test]
async fn negotiation_ignores_saved_preferences_and_preserves_v1_capabilities() {
    for (supported, stale, expected) in [
        ("v1", "v2", &["v2", "v1", "session/new"][..]),
        ("v2", "v1", &["v2", "session/new"][..]),
    ] {
        negotiation_trace(
            "--negotiate",
            supported,
            json!({
                "type":"startConfigured", "protocol":stale, "instructions":"",
                "replace":false, "directories":[]
            }),
            expected,
        )
        .await;
    }
}

#[tokio::test]
async fn negotiation_does_not_retry_unrelated_or_invalid_responses() {
    for flag in ["--init-error", "--unsupported", "--bad-version"] {
        negotiation_trace(flag, "v2", json!({"type":"start"}), &["v2"]).await;
    }
    negotiation_trace(
        "--session-error",
        "v2",
        json!({"type":"start"}),
        &["v2", "session/new"],
    )
    .await;
}

#[tokio::test]
async fn negotiated_v2_confirms_a_safe_mode_before_opening() {
    for (flag, expected) in [("--claude-mode", "default"), ("--codex-mode", "read-only")] {
        let mut ws = peer(flag, "v2", "", json!({"type":"start"})).await;
        assert_eq!(check(&mut ws, "session").await["sessionId"], "root");
        assert_eq!(
            check(&mut ws, "config").await["options"][0]["value"],
            expected
        );
    }
    negotiation_trace(
        "--unsafe-mode",
        "v2",
        json!({"type":"start"}),
        &["v2", "session/new"],
    )
    .await;
    negotiation_trace(
        "--mismatch-mode",
        "v2",
        json!({"type":"start"}),
        &["v2", "session/new", "session/set_config_option"],
    )
    .await;
}

#[path = "websocket/child_messages.rs"]
mod child_messages;

#[path = "websocket/inspect.rs"]
mod inspect;
