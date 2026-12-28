use super::*;
use crate::storage::{AppChange, RecordOperation, sqlite::Sqlite};
use tokio::sync::watch;
use tuki_protocol::BrowserHost;

fn definition(name: &str) -> Vec<u8> {
    json!({"format":1,"name":name,"collections":[{"id":"plants","fields":[
        {"id":"species","label":"Species","required":true,"kind":{"type":"text"}},
        {"id":"notes","label":"Private notes","required":false,"kind":{"type":"text"}}
    ]}],"views":[
        {"id":"catalog","collection":"plants","fields":["species"],"layout":"list","actions":[{"type":"create"}]},
        {"id":"cards","collection":"plants","fields":["species"],"layout":"table","actions":[]}
    ]}).to_string().into_bytes()
}

async fn change(store: &Store, id: &str, expected: i64, change: AppChange) {
    store
        .run(Operation::ChangeApp {
            id: id.into(),
            expected,
            change,
        })
        .await
        .unwrap();
}

async fn profile() -> (Store, String) {
    let store = Store::new(Sqlite::open(std::path::Path::new(":memory:")).unwrap());
    let app = store
        .run(Operation::CreateApp {
            definition: definition("Orchard"),
        })
        .await
        .unwrap();
    let id = app["id"].as_str().unwrap().to_owned();
    change(&store, &id, 1, AppChange::Publish).await;
    store
        .run(Operation::Records {
            app: id.clone(),
            published: 1,
            view: "catalog".into(),
            operation: RecordOperation::Create(json!({"species":"Lemon"})),
        })
        .await
        .unwrap();
    change(
        &store,
        &id,
        2,
        AppChange::SaveDraft(definition("Next orchard")),
    )
    .await;
    (store, id)
}

#[tokio::test]
async fn requests_are_bound_to_one_role_version_and_turn() {
    let (store, id) = profile().await;
    let tools = Tools::default();
    let assistant = tools.app(store.clone(), id.clone(), Role::Assistant { published: 1 });
    let builder = tools.app(store.clone(), id.clone(), Role::Builder { revision: 3 });
    let a = &assistant.grant;
    let b = &builder.grant;
    assert!(a.call("app_describe", json!({})).await.is_err());
    for (grant, tool, other) in [
        (a, "app_describe", "app_read_draft"),
        (b, "app_read_draft", "app_describe"),
    ] {
        grant.active.store(true, Ordering::Release);
        assert_eq!(grant.definitions()[0]["name"], tool);
        for hidden in [
            other,
            "app_records",
            "app_publish",
            "preview_status",
            "html_render",
            "delegate_task",
            "tuki_tasks",
        ] {
            assert!(grant.call(hidden, json!({})).await.is_err());
        }
        for args in [
            json!({"app":"another"}),
            json!({"role":"builder"}),
            json!(null),
            json!([]),
        ] {
            assert!(grant.call(tool, args).await.is_err());
        }
    }
    let description = a.call("app_describe", json!({})).await.unwrap();
    let data: Value = serde_json::from_str(description[0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(data["name"], "Orchard");
    assert_eq!(data["views"].as_array().unwrap().len(), 2);
    assert!(!data.to_string().contains("notes"));
    let draft = b.call("app_read_draft", json!({})).await.unwrap();
    let text = draft[0]["text"].as_str().unwrap();
    assert!(text.contains("Next orchard"));
    assert!(!text.contains("Lemon"));
    change(
        &store,
        &id,
        3,
        AppChange::SaveDraft(definition("New draft")),
    )
    .await;
    assert!(b.call("app_read_draft", json!({})).await.is_err());
    assert!(a.call("app_describe", json!({})).await.is_ok());
    change(&store, &id, 4, AppChange::Publish).await;
    assert!(a.call("app_describe", json!({})).await.is_err());
    drop(builder);
    drop(assistant);
    assert!(tools.grants.lock().unwrap().is_empty());
}

#[tokio::test]
async fn revoking_access_discards_an_in_flight_result() {
    use crate::storage::{Result, Storage};
    struct HeldRead {
        started: tokio::sync::oneshot::Sender<()>,
        resume: std::sync::mpsc::Receiver<()>,
    }
    impl Storage for Option<HeldRead> {
        fn execute(&mut self, op: Operation) -> Result<Value> {
            assert!(matches!(op, Operation::ReadApp { .. }));
            let held = self.take().unwrap();
            held.started.send(()).unwrap();
            held.resume.recv_timeout(Duration::from_secs(15))?;
            Ok(json!({"published":1,"current":{"name":"Orchard","views":[]}}))
        }
    }
    let (started, wait) = tokio::sync::oneshot::channel();
    let (release, resume) = std::sync::mpsc::channel();
    let store = Store::new(Some(HeldRead { started, resume }));
    let tools = Tools::default();
    let access = tools.app(store, "orchard".into(), Role::Assistant { published: 1 });
    let held = access.grant.clone();
    held.active.store(true, Ordering::Release);
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        "authorization",
        format!("Bearer {}", access.token).parse().unwrap(),
    );
    assert!(tools.find(&headers).is_some());
    let call = tokio::spawn(async move { held.call("app_describe", json!({})).await });
    wait.await.unwrap();
    drop(access);
    assert!(tools.find(&headers).is_none());
    release.send(()).unwrap();
    assert_eq!(
        call.await.unwrap(),
        Err(DENIED.into()),
        "revoked app read returned data"
    );
}

// A real ACP subprocess. Check the inputs before sending the reply and call
// the actual HTTP endpoint with the credential received from session/new.
const ADAPTER: &str = r#"
const assert = require('node:assert/strict');
const send = value => console.log(JSON.stringify({jsonrpc:'2.0',...value}));
let server, promptCount=0;
const fs=require('node:fs');
const fixture=process.argv[2]+'.scenario';
const scenario=fs.existsSync(fixture)?fs.readFileSync(fixture,'utf8'):process.argv[1];
const stage=name=>fs.appendFileSync(process.argv[2],name+'\n');
const claude=scenario==='claude';
const rpc=async(method,params={})=>{
    stage(method);
    const res=await fetch(server.url,{method:'POST',headers:{
        'Content-Type':'application/json',Authorization:server.headers[0].value
    },body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    assert.equal(res.status,200);
    return (await res.json()).result;
};
(async()=>{
for await(const line of require('node:readline').createInterface({input:process.stdin})){
    const {id,method,params}=JSON.parse(line);
    stage(method);
    const reply=result=>send({id,result});
    const say=(text,sessionId='fresh')=>send({method:'session/update',params:{sessionId,
        update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
    if(method==='initialize'){
        assert(!params.clientCapabilities.fs?.readTextFile && !params.clientCapabilities.fs?.writeTextFile && !params.clientCapabilities.terminal);
        const ephemeral=scenario==='disabled'?false:scenario==='malformed'?'yes':{};
        reply({protocolVersion:1,agentCapabilities:{mcpCapabilities:{http:true},
          sessionCapabilities:{systemPrompt:{mode:{override:{}}},_meta:{ephemeral}}}});
    }else if(method==='session/new'){
        assert(!server && !params.sessionId);
        assert.equal(params.mcpServers.length,1);
        server=params.mcpServers[0];
        assert.equal(server.type,'http');
        assert.deepEqual(require('node:fs').readdirSync(params.cwd),[]);
        if(claude){
            const opts=params._meta.claudeCode.options;
            assert.deepEqual(opts.tools,[]);
            assert.deepEqual(opts.settingSources,[]);
            assert(opts.strictMcpConfig && !opts.persistSession);
        }else{
            assert(params._meta.codex.ephemeral);
            assert.equal(JSON.parse(process.env.CODEX_CONFIG).features.shell_tool,false);
        }
        const init=await rpc('initialize');
        assert(!init.instructions);
        const tools=(await rpc('tools/list')).tools;
        assert.deepEqual(tools.map(t=>t.name),[claude?'app_read_draft':'app_describe']);
        assert((await rpc('tools/call',{name:tools[0].name})).isError);
        reply({sessionId:'fresh'});
    }else if(method==='session/prompt'){
        assert(server);
        assert.equal(params.sessionId,'fresh');
        const text=params.prompt[0].text;
        stage(text==='/mcp'?'probe':'prompt');
        if(!claude && promptCount++===0){
            assert.equal(text,'/mcp');
            if(scenario==='mode'||scenario==='config'){
                const update=scenario==='mode'
                    ? {sessionUpdate:'current_mode_update',currentModeId:'full-access'}
                    : {sessionUpdate:'config_option_update',configOptions:[{id:'mode',name:'Mode',type:'select',
                        currentValue:'full-access',options:[{value:'full-access',name:'Full access'}]}]};
                send({method:'session/update',params:{sessionId:'fresh',update}});
            }
            const count=scenario==='extra'?2:1;
            say('**MCP servers:** '+count+' ('+count+' connected)\n\n**Connected**\n- '+'`'+server.name+'`'+': 1 tool');
        }else{
            assert.deepEqual(params.prompt,[{type:'text',text:'Describe the views'}]);
            for(const name of ['preview_status','delegate_task','tuki_tasks',claude?'app_describe':'app_read_draft'])
                assert((await rpc('tools/call',{name})).isError);
            const result=await rpc('tools/call',{name:claude?'app_read_draft':'app_describe'});
            assert(!result.isError);
            say('foreign reply','previous');
            const app=JSON.parse(result.content[0].text);
            say(claude?app.definition.name:app.name);
        }
        reply({stopReason:'end_turn'});
    }else throw Error('Unexpected ACP method');
}
})().catch(e=>{stage('failed '+e.stack.split('\n').find(s=>s.includes('at [eval]:')));process.exit(1)});
"#;

#[tokio::test]
async fn only_the_app_endpoint_is_available_during_a_fresh_request() {
    let (store, id) = profile().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (stop, shutdown) = watch::channel(false);
    let folder = Folder::new().unwrap();
    let trace = folder.0.join("stages");
    let adapter = |scenario: &str| {
        vec![
            "node".into(),
            "-e".into(),
            ADAPTER.into(),
            scenario.into(),
            trace.to_string_lossy().into_owned(),
        ]
    };
    let state = Arc::new(AppState {
        jobs: Default::default(),
        storage: Some(store),
        client: None,
        token: None,
        workspace: std::env::current_dir().unwrap(),
        claude: Some(adapter("claude")),
        codex: Some(adapter("codex")),
        agents_file: None,
        proxy_chains: Default::default(),
        mcp_url: Some(format!("http://{}/mcp", listener.local_addr().unwrap())),
        tools: Default::default(),
        browser: crate::browser::Browser::new(BrowserHost::Headless),
        renderer_origin: None,
        shutdown,
    });
    let routes = crate::routes(state.clone());
    let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
    let assistant = Role::Assistant { published: 1 };
    for (provider, role, expected) in [
        ("codex", assistant, "Orchard"),
        ("claude", Role::Builder { revision: 3 }, "Next orchard"),
        ("codex", assistant, "Orchard"),
    ] {
        let answer = ask(
            &state,
            provider,
            id.clone(),
            role,
            "Describe the views".into(),
        )
        .await;
        assert_eq!(
            answer.as_deref(),
            Ok(expected),
            "{:?}",
            std::fs::read_to_string(&trace)
        );
        assert!(state.tools.grants.lock().unwrap().is_empty());
    }
    let stages = std::fs::read_to_string(&trace).unwrap();
    assert_eq!(stages.lines().filter(|s| *s == "session/new").count(), 3);
    assert_eq!(stages.lines().filter(|s| *s == "prompt").count(), 3);
    std::fs::write(&trace, "").unwrap();
    let scenario = folder.0.join("stages.scenario");
    for invalid in ["disabled", "malformed"] {
        std::fs::write(&scenario, invalid).unwrap();
        let result = ask(
            &state,
            "codex",
            id.clone(),
            assistant,
            "Describe the views".into(),
        )
        .await;
        let stages = std::fs::read_to_string(&trace).unwrap();
        assert_eq!(
            stages.trim(),
            "initialize",
            "an unsupported adapter must not receive a session"
        );
        assert_eq!(result, Err(DENIED));
        assert!(state.tools.grants.lock().unwrap().is_empty());
        std::fs::write(&trace, "").unwrap();
    }
    for invalid in ["mode", "config", "extra"] {
        std::fs::write(&trace, "").unwrap();
        std::fs::write(&scenario, invalid).unwrap();
        let refused = ask(
            &state,
            "codex",
            id.clone(),
            assistant,
            "Describe the views".into(),
        )
        .await;
        let stages = std::fs::read_to_string(&trace).unwrap();
        assert!(stages.lines().any(|s| s == "probe"));
        assert!(
            !stages.lines().any(|s| s == "prompt"),
            "unsafe session received app prompt: {invalid}"
        );
        assert_eq!(refused, Err(DENIED));
        assert!(state.tools.grants.lock().unwrap().is_empty());
    }
    std::fs::remove_file(scenario).unwrap();
    std::fs::write(&trace, "").unwrap();
    stop.send_replace(true);
    assert!(
        ask(&state, "codex", id, assistant, "Describe the views".into())
            .await
            .is_err()
    );
    assert!(std::fs::read_to_string(&trace).unwrap().is_empty());
    assert!(state.tools.grants.lock().unwrap().is_empty());
    server.abort();
}
