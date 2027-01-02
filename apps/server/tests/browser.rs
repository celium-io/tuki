//! Drives the headless browser end to end through the MCP tools and a viewer socket.
//!
//! Needs a real Chromium: the first run downloads Chrome for Testing (about 120 MB),
//! or set `TUKI_BROWSER`. Run with `cargo test -p tuki-server --test browser -- --ignored`.

use std::sync::Arc;
use std::time::Duration;

use axum::response::Html;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use futures_util::{SinkExt as _, StreamExt as _};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;
use tuki_protocol::{BrowserEvent, BrowserHost, FrameHeader};
use tuki_server::browser::Browser;
use tuki_server::mcp::Tools;
use tuki_server::{AppState, router};

const TOKEN: &str = "browser-test-token";

const PAGE: &str = r#"<!doctype html><title>Fixture</title>
<h1 id="status">waiting</h1>
<button onclick="document.getElementById('status').textContent='clicked'">Press me</button>
<input aria-label="Name" oninput="document.getElementById('status').textContent='hello '+this.value">
<p>needle one, needle two, needle three</p>
<button onmouseenter="this.dataset.hover='yes'" onpointerdown="this.dataset.down='yes'">From</button>
<button onpointerup="this.dataset.up='yes'">To</button>
<button onclick="this.dataset.answer=prompt('Continue?')">Question</button>
<input type=file aria-label="Upload" onchange="this.files[0].text().then(s=>document.querySelector('h1').textContent=s)">
"#;

struct Fixture {
    addr: std::net::SocketAddr,
    page: String,
    tools: Arc<Tools>,
    browser: Browser,
    client: reqwest::Client,
}

async fn start() -> Fixture {
    let site = TcpListener::bind("127.0.0.1:0").await.expect("bind site");
    let page = format!("http://{}/", site.local_addr().expect("site addr"));
    tokio::spawn(async move {
        let app = axum::Router::new()
            .route("/", axum::routing::get(|| async { Html(PAGE) }))
            .route(
                "/errors.html",
                axum::routing::get(|| async {
                    Html(
                        r#"<!doctype html><title>Errors</title>
<script>setTimeout(() => { throw new TypeError("private-value") }, 10)</script>
<img src="/missing.png?secret=private-query">
<meta http-equiv="Content-Security-Policy" content="script-src 'none'">
<script src="/blocked.js?token=private-query"></script>"#,
                    )
                }),
            );
        axum::serve(site, app).await.expect("serve site");
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let tools = Arc::new(Tools::default());
    let browser = Browser::new(BrowserHost::Headless);
    let (shutdown_tx, shutdown) = watch::channel(false);
    let state = AppState {
        jobs: Default::default(),
        storage: None,
        client: None,
        token: Some(TOKEN.into()),
        workspace: std::env::current_dir().expect("workspace"),
        claude: None,
        codex: None,
        agents_file: None,
        proxy_chains: Default::default(),
        mcp_url: Some(format!("http://{addr}/mcp")),
        tools: tools.clone(),
        browser: browser.clone(),
        renderer_origin: None,
        shutdown,
    };
    tokio::spawn(async move {
        let _keep_open = shutdown_tx;
        axum::serve(listener, router(state)).await.expect("serve");
    });
    Fixture {
        addr,
        page,
        tools,
        browser,
        client: reqwest::Client::new(),
    }
}

impl Fixture {
    async fn action(&self, token: &str, tab: &str, mut args: Value) -> Value {
        args["tabId"] = json!(tab);
        parse(&self.call(token, "preview_action", args).await)["result"].take()
    }

    /// Calls an MCP tool and returns its content blocks, failing on tool errors.
    async fn call(&self, token: &str, name: &str, arguments: Value) -> Vec<Value> {
        let result = self.try_call(token, name, arguments).await;
        assert!(result["isError"].is_null(), "{name} failed: {result}");
        result["content"].as_array().expect("content").clone()
    }

    async fn try_call(&self, token: &str, name: &str, arguments: Value) -> Value {
        let body = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": name, "arguments": arguments },
        });
        let reply: Value = self
            .client
            .post(format!("http://{}/mcp", self.addr))
            .bearer_auth(token)
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .expect("mcp request")
            .text()
            .await
            .map(|text| serde_json::from_str(&text).expect("mcp json"))
            .expect("mcp body");
        reply["result"].clone()
    }
}

fn parse(content: &[Value]) -> Value {
    serde_json::from_str(content[0]["text"].as_str().expect("text")).expect("json text")
}

fn control<'a>(snapshot: &'a Value, name: &str) -> &'a str {
    snapshot["controls"]
        .as_array()
        .expect("controls")
        .iter()
        .find(|c| c["name"] == name)
        .and_then(|c| c["ref"].as_str())
        .unwrap_or_else(|| panic!("no control {name} in {snapshot}"))
}

async fn eventually(mut check: impl AsyncFnMut() -> bool) {
    for _ in 0..50 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("condition never became true");
}

/// One test checks which browser profiles are left, so only one may run Chromium.
static CHROMIUM: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tokio::test]
#[ignore = "needs a real Chromium"]
async fn refused_popups_release_their_page_without_a_request() {
    let _only = CHROMIUM.lock().await;
    let site = TcpListener::bind("127.0.0.1:0").await.expect("bind site");
    let origin = format!("http://{}", site.local_addr().expect("site addr"));
    let hits = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let seen = hits.clone();
    tokio::spawn(async move {
        let app = axum::Router::new().fallback(async move |uri: axum::http::Uri| {
            seen.lock().expect("hits").push(uri.path().to_owned());
            let run = uri.path().rsplit('/').next().unwrap_or_default();
            Html(format!(
                "<title>Opener</title><script>window.open('/refused/{run}');\
                 window.open('about:blank')?.fetch('/refused/blank-{run}').catch(() => {{}});\
                 fetch('/released/{run}')</script>"
            ))
        });
        axum::serve(site, app).await.expect("serve site");
    });
    let hit = |path: String| hits.lock().expect("hits").contains(&path);
    let browser = Browser::new(BrowserHost::Headless);
    // Nobody clicked in a personal tab. An agent may open popups without a
    // click, but not past the tab limit.
    for owner in [None, Some("agent".to_owned())] {
        if owner.is_some() {
            for _ in 0..23 {
                browser.open(None, None).await.expect("fill the tab limit");
            }
        }
        for n in 0..40 {
            let run = format!("{}-{n}", owner.as_deref().unwrap_or("personal"));
            let tab = browser
                .open(Some(&format!("{origin}/opener/{run}")), owner.clone())
                .await
                .expect("open the page");
            // A frozen page never recovers, so a slow machine can have more time.
            tokio::time::timeout(Duration::from_secs(30), async {
                while !hit(format!("/released/{run}")) {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .expect("a refused popup froze its page");
            browser.close(&tab).await;
        }
    }
    let refused = hits
        .lock()
        .expect("hits")
        .iter()
        .filter(|path| path.starts_with("/refused/"))
        .count();
    browser.shutdown().await;
    assert_eq!(refused, 0, "a refused popup reached the website");
}

#[tokio::test]
#[ignore = "needs a real Chromium"]
async fn agents_preview_and_drive_their_own_tabs() {
    let _only = CHROMIUM.lock().await;
    let profiles_before = browser_profiles();
    let fixture = start().await;
    let (agent, _events) = fixture
        .tools
        .grant(std::env::current_dir().expect("cwd"), true);
    let (other, _other_events) = fixture
        .tools
        .grant(std::env::current_dir().expect("cwd"), false);
    let token = agent.token();

    // Offline preview: rendered, screenshotted, and readable.
    let preview = fixture
        .call(
            token,
            "html_preview",
            json!({ "html": PAGE, "title": "Offline" }),
        )
        .await;
    let preview_id = parse(&preview)["previewId"]
        .as_str()
        .expect("id")
        .to_owned();
    assert_eq!(preview[1]["type"], "image", "preview returns a screenshot");
    let snapshot = parse(
        &fixture
            .call(token, "preview_snapshot", json!({ "tabId": preview_id }))
            .await,
    );
    assert!(
        snapshot["text"]
            .as_str()
            .expect("text")
            .contains("needle one")
    );

    // A web tab: click and fill change the page.
    let opened = parse(
        &fixture
            .call(token, "preview_open", json!({ "url": fixture.page }))
            .await,
    );
    let tab = opened["id"].as_str().expect("tab").to_owned();
    let snapshot = parse(
        &fixture
            .call(token, "preview_snapshot", json!({ "tabId": tab }))
            .await,
    );
    assert_eq!(snapshot["title"], "Fixture");
    let press = control(&snapshot, "Press me").to_owned();
    fixture
        .call(
            token,
            "preview_action",
            json!({ "tabId": tab, "action": "click", "ref": press }),
        )
        .await;
    let after = parse(
        &fixture
            .call(token, "preview_snapshot", json!({ "tabId": tab }))
            .await,
    );
    assert!(
        after["text"].as_str().expect("text").starts_with("clicked"),
        "{after}"
    );
    let name = control(&after, "Name").to_owned();
    fixture
        .call(
            token,
            "preview_action",
            json!({ "tabId": tab, "action": "fill", "ref": name, "value": "tuki" }),
        )
        .await;
    let filled = parse(
        &fixture
            .call(token, "preview_snapshot", json!({ "tabId": tab }))
            .await,
    );
    assert!(
        filled["text"]
            .as_str()
            .expect("text")
            .starts_with("hello tuki"),
        "{filled}"
    );

    // Another thread can't see or touch this tab, and file URLs never open.
    let denied = fixture
        .try_call(other.token(), "preview_snapshot", json!({ "tabId": tab }))
        .await;
    assert_eq!(denied["isError"], true);
    let status = parse(
        &fixture
            .call(other.token(), "preview_status", json!({}))
            .await,
    );
    assert_eq!(status["tabs"], json!([]));
    let diagnostic = parse(
        &fixture
            .call(
                token,
                "preview_open",
                json!({
                    "url": format!("{}errors.html?token=private-query",fixture.page)
                }),
            )
            .await,
    );
    let diagnostic_id = &diagnostic["id"];
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let status = parse(&fixture.call(token, "preview_status", json!({})).await);
            assert!(!status.to_string().contains("private-query"));
            let rows = &status["tabs"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["id"] == *diagnostic_id)
                .unwrap()["diagnostics"];
            let rows = rows.to_string();
            assert!(!rows.contains("private-"), "{rows}");
            if rows.contains("TypeError in errors.html:2")
                && rows.contains("Request failed")
                && rows.contains("Browser blocked a resource")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("agent should receive sanitized script, network and policy failures");
    fixture
        .call(
            token,
            "preview_action",
            json!({"action":"close","tabId":diagnostic_id}),
        )
        .await;
    let file = fixture
        .try_call(
            token,
            "preview_open",
            json!({ "url": "file:///C:/Windows/win.ini" }),
        )
        .await;
    assert_eq!(file["isError"], true);

    // A viewer gets state, finds text and receives streamed frames of the tab.
    let url = format!("ws://{}/browser?token={TOKEN}", fixture.addr);
    let (mut viewer, _) = tokio_tungstenite::connect_async(url).await.expect("viewer");
    for (id, command) in [
        json!({ "type": "viewport", "id": tab, "width": 800, "height": 600, "scale": 1.0, "mobile": false }),
        json!({ "type": "watch", "id": tab }),
        json!({ "type": "find", "id": tab, "text": "needle" }),
    ]
    .into_iter()
    .enumerate()
    {
        let message = json!({ "id": id, "command": command }).to_string();
        viewer.send(Message::text(message)).await.expect("send");
    }
    let (mut frame, mut matches) = (None, None);
    let mut replies = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while (frame.is_none() || matches.is_none() || replies.len() < 3)
        && tokio::time::Instant::now() < deadline
    {
        let next = tokio::time::timeout(Duration::from_secs(15), viewer.next()).await;
        match next
            .expect("viewer timed out")
            .expect("viewer closed")
            .expect("viewer error")
        {
            Message::Binary(bytes) => {
                let length = usize::from(u16::from_be_bytes([bytes[0], bytes[1]]));
                let header: FrameHeader =
                    serde_json::from_slice(&bytes[2..2 + length]).expect("header");
                assert_eq!(
                    &bytes[2 + length..2 + length + 2],
                    &[0xFF, 0xD8],
                    "JPEG payload"
                );
                frame = Some(header);
            }
            Message::Text(text) => match serde_json::from_str(&text).expect("event") {
                BrowserEvent::Reply { id, error, .. } => {
                    assert_eq!(error, None, "viewer command {id}");
                    replies.push(id);
                }
                BrowserEvent::Popup { .. }
                | BrowserEvent::Transfer { .. }
                | BrowserEvent::Challenge { .. }
                | BrowserEvent::ChallengeClosed { .. } => panic!("unsolicited browser interaction"),
                BrowserEvent::Element { .. } => panic!("unsolicited element"),
                BrowserEvent::Comparison { .. } => panic!("unsolicited comparison"),
                BrowserEvent::Picker { .. } => panic!("unsolicited page picker"),
                BrowserEvent::State { state } => {
                    if let Some(found) = state
                        .tabs
                        .iter()
                        .find(|t| t.id == tab)
                        .and_then(|t| t.matches)
                    {
                        matches = Some(found);
                    }
                }
            },
            _ => {}
        }
    }
    assert_eq!(replies, [0, 1, 2], "size the tab before watching it");
    let frame = frame.expect("a streamed frame");
    assert_eq!(
        (frame.id.as_str(), frame.width, frame.height),
        (tab.as_str(), 800, 600)
    );
    let matches = matches.expect("find results");
    assert_eq!((matches.current, matches.count), (1, 3));

    for (id, x) in [(7, -0.1), (8, 1.0), (9, 0.5)] {
        let request = json!({"id":id,"command":{"type":"inspectElement","id":tab,"x":x,"y":0.5}});
        viewer
            .send(Message::text(request.to_string()))
            .await
            .unwrap();
        let event = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                if let Message::Text(text) = viewer.next().await.unwrap().unwrap() {
                    let event: Value = serde_json::from_str(&text).unwrap();
                    if event["id"] == id {
                        break event;
                    }
                }
            }
        })
        .await
        .expect("element reply");
        if id == 9 {
            assert_eq!(event["type"], "element");
            assert!(event["inspection"]["revision"].is_string());
            assert!(event["inspection"].get("element").is_some());
        } else {
            assert_eq!(event["error"], "Choose a point inside the page.");
        }
    }

    let mut original = Value::Null;
    for (id, scale) in [
        (10, 1.0),
        (11, 1.0),
        (12, 2.0),
        (13, 1.0),
        (14, 1.0),
        (15, 1.0),
    ] {
        let width = if id == 14 { 700 } else { 800 };
        if id == 13 || id == 15 {
            let y = if id == 13 { 50 } else { 0 };
            let expression =
                format!("(document.body.style.minHeight={y}?'1300px':'',scrollTo(0,{y}),scrollY)");
            let result = fixture
                .action(
                    token,
                    &tab,
                    json!({"action":"evaluate","expression":expression}),
                )
                .await;
            assert_eq!(result, y);
        }
        for request in [
            json!({"id":id+10, "command":{"type":"viewport", "id":tab, "width":width, "height":600, "scale":scale, "mobile":false}}),
            json!({"id":id, "command":{"type":"captureComparison","id":tab}}),
        ] {
            viewer
                .send(Message::text(request.to_string()))
                .await
                .unwrap();
        }
        let shot = tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                if let Message::Text(text) = viewer.next().await.unwrap().unwrap() {
                    let event: Value = serde_json::from_str(&text).unwrap();
                    if event["id"] == id {
                        assert_eq!(
                            event["type"], "comparison",
                            "capture {id}: {}",
                            event["error"]
                        );
                        break event["shot"].clone();
                    }
                }
            }
        })
        .await
        .unwrap();
        let png = BASE64_STANDARD
            .decode(shot["data"].as_str().unwrap())
            .unwrap();
        let pixels = u32::from_be_bytes(png[16..20].try_into().unwrap());
        assert_eq!(pixels, if id == 12 { 1600 } else { width });
        assert!(shot["view"].as_str().is_some_and(|key| !key.is_empty()));
        match id {
            10 => original = shot["view"].clone(),
            11 | 15 => assert_eq!(original, shot["view"], "same page and viewport"),
            13 | 14 => assert_ne!(original, shot["view"], "different scroll or size"),
            _ => {}
        }
    }

    // After unwatch, late input must not reach a guest whose native file
    // chooser can now be active. The final watch orders the replies.
    for (id, command) in [
        json!({"type":"watch","id":null}),
        json!({"type":"mouse","id":tab,"action":"down","button":"left","buttons":1,"clickCount":1,"modifiers":0,"x":15,"y":15,"deltaX":0,"deltaY":0}),
        json!({"type":"key","id":tab,"action":"down","key":"Enter","code":"Enter","keyCode":13,"modifiers":0}),
        json!({"type":"insertText","id":tab,"text":"late paste"}),
        json!({"type":"watch","id":tab}),
    ].into_iter().enumerate() {
        let message = json!({"id": 30 + id, "command":command}).to_string();
        viewer.send(Message::text(message)).await.unwrap();
    }
    let mut rejected = vec![];
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Message::Text(text) = viewer.next().await.unwrap().unwrap()
                && let BrowserEvent::Reply { id, error, .. } = serde_json::from_str(&text).unwrap()
            {
                if error.is_some() {
                    rejected.push(id);
                }
                if id == 34 {
                    break;
                }
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(rejected, [31, 32, 33]);

    check_automation(&fixture, &agent, &other, &tab, &preview_id).await;

    // Closing through the tools removes the tab for every client.
    fixture
        .call(
            token,
            "preview_action",
            json!({ "tabId": tab, "action": "close" }),
        )
        .await;
    let browser_url = format!("ws://{}/browser?token={TOKEN}", fixture.addr);
    eventually(async || {
        let (mut probe, _) = tokio_tungstenite::connect_async(browser_url.as_str())
            .await
            .expect("probe");
        let Some(Ok(Message::Text(text))) = probe.next().await else {
            return false;
        };
        let Ok(BrowserEvent::State { state }) = serde_json::from_str(&text) else {
            return false;
        };
        state.tabs.iter().all(|t| t.id != tab)
    })
    .await;

    // A viewer-approved close must discard the last agent web context just
    // like a tool close. The next tab must not inherit the previous storage.
    let open = async || {
        let result = parse(
            &fixture
                .call(token, "preview_open", json!({ "url": fixture.page }))
                .await,
        );
        result["id"].as_str().unwrap().to_owned()
    };
    let temporary = open().await;
    assert_eq!(
        fixture
            .action(
                token,
                &temporary,
                json!({
                    "action":"evaluate","expression":"localStorage.marker = 'old'"
                })
            )
            .await,
        "old"
    );
    let close = json!({"id":55, "command":{"type":"close","id":temporary}});
    // The viewer may still have screencast frames buffered from the first tab.
    // Read through them and require both the close reply and the resulting state.
    viewer.send(Message::text(close.to_string())).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        let (mut observed, mut acknowledged, mut removed) = (false, false, false);
        while !acknowledged || !removed {
            let Message::Text(text) = viewer.next().await.unwrap().unwrap() else {
                continue;
            };
            match serde_json::from_str::<BrowserEvent>(&text).unwrap() {
                BrowserEvent::Reply { id: 55, error, .. } => {
                    assert_eq!(error, None, "close failed");
                    acknowledged = true;
                }
                BrowserEvent::State { state } => {
                    let open = state.tabs.iter().any(|t| t.id == temporary);
                    observed |= open;
                    removed = observed && !open;
                }
                _ => {}
            }
        }
    })
    .await
    .expect("viewer did not observe the close");
    let fresh = open().await;
    assert_eq!(
        fixture
            .action(
                token,
                &fresh,
                json!({
                    "action":"evaluate","expression":"localStorage.getItem('marker')"
                })
            )
            .await,
        Value::Null
    );

    // Closing Electron can deliver stdin EOF just before its viewer disconnects.
    // Dropping the last watch must not launch a replacement Chromium.
    assert_eq!(
        browser_profiles().difference(&profiles_before).count(),
        1,
        "the live browser must have exactly one profile"
    );
    fixture.browser.watch(&preview_id, 1);
    tokio::join!(
        biased;
        fixture.browser.shutdown(),
        async { fixture.browser.watch(&preview_id, -1) },
    );
    let relaunched = browser_profiles().difference(&profiles_before).count();
    let closed = fixture.browser.list().tabs.is_empty();
    let late_open = fixture.browser.open(None, None).await;
    fixture.browser.shutdown().await;
    assert_eq!(relaunched, 0, "viewer teardown restarted Chromium");
    assert!(closed, "shutdown left tabs in the viewer");
    assert!(late_open.is_err(), "a late command restarted Chromium");
    let leftovers: Vec<_> = browser_profiles()
        .difference(&profiles_before)
        .cloned()
        .collect();
    assert!(leftovers.is_empty(), "browser profiles left: {leftovers:?}");
}

async fn check_automation(
    f: &Fixture,
    agent: &tuki_server::mcp::Access,
    other: &tuki_server::mcp::Access,
    tab: &str,
    preview_id: &str,
) {
    let token = agent.token();
    let act = |args| f.action(token, tab, args);
    let eval = |expression: &str| act(json!({"action":"evaluate", "expression":expression}));
    let reject = async |mut args: Value| {
        args["tabId"] = json!(tab);
        let reply = f.try_call(token, "preview_action", args).await;
        assert_eq!(reply["isError"], true, "{reply}");
    };
    let first = parse(
        &f.call(token, "preview_snapshot", json!({"tabId":tab}))
            .await,
    );
    // A viewer can capture the previous viewport while the agent resizes it.
    let (image, _) = tokio::join!(
        biased;
        f.browser.screenshot(tab),
        act(json!({"action":"resize", "width":640, "height":480})),
    );
    let png = BASE64_STANDARD
        .decode(image.expect("viewer screenshot"))
        .unwrap();
    assert_eq!(&png[12..16], b"IHDR");
    assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 800);
    assert_eq!(u32::from_be_bytes(png[20..24].try_into().unwrap()), 600);
    act(json!({"action":"appearance", "scheme":"dark"})).await;
    assert_eq!(
        eval("[innerWidth, innerHeight, matchMedia('(prefers-color-scheme: dark)').matches]").await,
        json!([640, 480, true])
    );
    reject(json!({"action":"resize","width":0,"height":600})).await;
    reject(json!({"action":"wait","text":"not-present","timeoutMs":100})).await;
    act(json!({"action":"wait", "text":"hello tuki"})).await;
    act(json!({"action":"hover","ref":control(&first,"From")})).await;
    assert_eq!(
        eval("document.querySelector('[data-hover]').innerText").await,
        "From"
    );
    act(json!({"action":"drag","ref":control(&first,"From"), "toRef":control(&first,"To")})).await;
    assert_eq!(eval("[document.querySelector('[data-down]').innerText,document.querySelector('[data-up]').innerText]").await,json!(["From","To"]));
    act(json!({"action":"press","ref":control(&first,"Name"), "key":"!"})).await;
    assert_eq!(eval("document.querySelector('input').value").await, "tuki!");
    act(json!({"action":"dialog","accept":true, "message":"Continue?", "promptText":"done"})).await;
    act(json!({"action":"click","ref":control(&first,"Question")})).await;
    assert_eq!(
        eval("document.querySelector('[data-answer]').dataset.answer").await,
        "done"
    );
    // The agent's match is single-use. A second identical question now waits
    // for a viewer, even while the agent's click is in flight.
    let url = format!("ws://{}/browser?token={TOKEN}", f.addr);
    let (mut viewer, _) = tokio_tungstenite::connect_async(url).await.expect("viewer");
    let cancel = async {
        while let Some(Ok(Message::Text(text))) = viewer.next().await {
            let event: Value = serde_json::from_str(&text).unwrap();
            if event["id"] == 42 {
                assert_eq!(event["type"], "reply");
                assert!(event["error"].is_null());
                return;
            }
            let Some(tabs) = event["state"]["tabs"].as_array() else {
                continue;
            };
            let Some(dialog) = tabs
                .iter()
                .find(|t| t["id"] == tab)
                .and_then(|t| t.get("dialog"))
            else {
                continue;
            };
            assert_eq!(dialog["kind"], "prompt");
            assert_eq!(dialog["message"], "Continue?");
            let request = json!({"id":42, "command":{
                "type":"answerDialog","id":tab,"dialogId":dialog["id"],"accept":false,"promptText":""
            }});
            viewer
                .send(Message::text(request.to_string()))
                .await
                .unwrap();
        }
        panic!("The viewer disconnected before the website received its reply");
    };
    tokio::join!(
        act(json!({"action":"click","ref":control(&first,"Question")})),
        async {
            tokio::time::timeout(Duration::from_secs(10), cancel)
                .await
                .unwrap()
        }
    );
    assert_eq!(
        eval("document.querySelector('[data-answer]').dataset.answer").await,
        "null"
    );
    let upload =
        |path: &str| json!({"action":"upload", "ref":control(&first,"Upload"),"path":path});
    reject(upload("../Cargo.toml")).await;
    reject(upload(".env")).await;
    act(upload("Cargo.toml")).await;
    act(json!({"action":"wait","text":"tuki-server"})).await;
    let id = act(json!({"action":"recordingStart"})).await["recordingId"].clone();
    assert!(id.is_string());
    reject(json!({"action":"recordingStop","recordingId":"stale"})).await;
    eval("void(document.body.style.minHeight = '1500px')").await;
    act(json!({"action":"scroll","deltaY":350})).await;
    eventually(async || eval("scrollY > 0").await == true).await;
    let video = act(json!({"action":"recordingStop","recordingId":id})).await;
    let path = std::path::Path::new(video["path"].as_str().expect("recording path"));
    let bytes = std::fs::read(path).expect("recording data");
    std::fs::remove_file(path).expect("remove recording");
    assert_eq!(&bytes[8..12], b"WEBP");
    // Decode the actual artifact in Chromium, including its last frame.
    for chunk in BASE64_STANDARD.encode(bytes).as_bytes().chunks(24000) {
        let data = std::str::from_utf8(chunk).unwrap();
        eval(&format!(
            "void(window.video = (window.video || '') + '{data}')"
        ))
        .await;
    }
    let decoded = eval(
        "(async () => {
            const decoder = new ImageDecoder({type:'image/webp',data:Uint8Array.fromBase64(window.video)});
            await decoder.tracks.ready;
            const count = decoder.tracks.selectedTrack.frameCount;
            await decoder.decode({frameIndex: count-1});
            return count;
        })()"
    ).await;
    assert_eq!(decoded, video["frames"]);
    assert!(video["frames"].as_u64().unwrap() >= 2, "{video}");
    reject(json!({"action":"recordingStop","recordingId":id})).await;
    let _ = f
        .call(token, "preview_snapshot", json!({"tabId":tab}))
        .await;
    reject(json!({"action":"hover","ref":control(&first,"From")})).await;
    other.set_browser(true);
    let evaluate = json!({"tabId":tab,"action":"evaluate","expression":"document.title"});
    assert_eq!(
        f.try_call(other.token(), "preview_action", evaluate.clone())
            .await["isError"],
        true
    );
    let started = act(json!({"action":"recordingStart"})).await;
    let pending = f.try_call(
        token,
        "preview_action",
        json!({"tabId":tab,"action":"wait","text":"never","timeoutMs":10000}),
    );
    let revoke = async {
        tokio::time::sleep(Duration::from_millis(150)).await;
        agent.set_browser(false);
    };
    let (reply, ()) = tokio::join!(pending, revoke);
    assert!(
        reply["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("turned off"),
        "{reply}"
    );
    reject(evaluate).await;
    assert_eq!(
        f.action(
            token,
            preview_id,
            json!({"action":"evaluate","expression":"document.title"})
        )
        .await,
        "Fixture"
    );
    agent.set_browser(true);
    reject(json!({"action":"recordingStop","recordingId":started["recordingId"]})).await;
}

/// Other servers and worktrees can launch Chromium in the same temp folder.
fn browser_profiles() -> std::collections::HashSet<std::ffi::OsString> {
    let prefix = format!("tuki-browser-{}-", std::process::id());
    std::fs::read_dir(std::env::temp_dir())
        .expect("temp")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name())
        .filter(|name| name.to_string_lossy().starts_with(&prefix))
        .collect()
}
