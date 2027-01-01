use super::*;
mod builder;
pub(crate) mod writes;
use crate::storage::{AppChange, RecordOperation, sqlite::Sqlite};
use tokio::sync::watch;
use tuki_protocol::BrowserHost;

fn definition(name: &str) -> crate::app_definition::Definition {
    crate::app_definition::Definition::parse(json!({"format":1,"name":name,"collections":[{"id":"plants","fields":[
        {"id":"species","label":"Species","required":true,"kind":{"type":"text"}},
        {"id":"cost","label":"Cost","required":false,"kind":{"type":"money","currency":"USD"}},
        {"id":"kept","label":"Kept","required":false,"kind":{"type":"boolean"}},
        {"id":"notes","label":"Private notes","required":false,"kind":{"type":"text"}}
    ]}],"views":[
        {"id":"catalog","collection":"plants","fields":["species","cost","kept"],"layout":"list","actions":[{"type":"create"},{"type":"delete"},{"type":"edit"},{"type":"toggle","field":"kept"}]},
        {"id":"cards","collection":"plants","fields":["species"],"layout":"table","actions":[]}
    ]}).to_string().as_bytes()).unwrap()
}

async fn change(store: &Store, id: &str, expected: i64, change: AppChange) {
    store
        .app_json(AppOperation::ChangeApp {
            id: id.into(),
            expected,
            change,
        })
        .await
        .unwrap();
}

async fn profile() -> (Store, String) {
    let store = Store::in_memory();
    let app = store
        .app_json(AppOperation::CreateApp {
            definition: definition("Orchard"),
        })
        .await
        .unwrap();
    let id = app["id"].as_str().unwrap().to_owned();
    change(&store, &id, 1, AppChange::Publish).await;
    store
        .app_json(AppOperation::Records {
            app: id.clone(),
            published: 1,
            view: "catalog".into(),
            operation: RecordOperation::Create(json!({"species":"Lemon","cost":120,"kept":true})),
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
    let assistant = tools.app(
        store.clone(),
        Role::Assistant {
            id: id.clone(),
            published: 1,
        },
        None,
    );
    let builder = tools.app(
        store.clone(),
        Role::Builder {
            id: id.clone(),
            revision: 3,
        },
        None,
    );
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
    assert!(
        a.call("app_query", json!({"view":"catalog"}))
            .await
            .is_err()
    );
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
    impl Storage for (Option<HeldRead>, Arc<AtomicUsize>) {
        fn execute(&mut self, _: crate::storage::Operation) -> Result<Value> {
            unreachable!()
        }
        fn app(&mut self, op: AppOperation) -> Result<AppResult> {
            self.1.fetch_add(1, Ordering::Relaxed);
            assert!(matches!(
                op,
                AppOperation::Records {
                    operation: RecordOperation::List(_),
                    ..
                }
            ));
            let held = self.0.take().unwrap();
            held.started.send(()).unwrap();
            held.resume.recv_timeout(Duration::from_secs(15))?;
            Ok(AppResult::Rows {
                items: vec![crate::storage::ProjectedRow {
                    row: tuki_protocol::AppRow {
                        id: "held".into(),
                        revision: 1,
                        fields: std::collections::BTreeMap::from([(
                            "species".into(),
                            tuki_protocol::AppValue::Text("Lemon".into()),
                        )]),
                    },
                    trashed: false,
                }],
                next: None,
            })
        }
    }
    let (started, wait) = tokio::sync::oneshot::channel();
    let (release, resume) = std::sync::mpsc::channel();
    let reads = Arc::new(AtomicUsize::new(0));
    let store = Store::new((Some(HeldRead { started, resume }), reads.clone()));
    let tools = Tools::default();
    let access = tools.app(
        store,
        Role::Assistant {
            id: "orchard".into(),
            published: 1,
        },
        None,
    );
    let held = access.grant.clone();
    held.active.store(true, Ordering::Release);
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        "authorization",
        format!("Bearer {}", access.token).parse().unwrap(),
    );
    assert!(tools.find(&headers).is_some());
    let call = tokio::spawn(async move { held.call("app_query", json!({"view":"catalog"})).await });
    wait.await.unwrap();
    let queued = access.grant.clone();
    let next = queued.call("app_query", json!({"view":"catalog","summary":{}}));
    tokio::pin!(next);
    tokio::select! {
        biased;
        _=&mut next=>panic!("second query finished during a held read"),
        _=tokio::task::yield_now()=>{}
    }
    assert_eq!(queued.reads.load(Ordering::Relaxed), 2);
    drop(access);
    assert!(tools.find(&headers).is_none());
    release.send(()).unwrap();
    assert_eq!(next.await, Err(DENIED.into()));
    assert_eq!(
        reads.load(Ordering::Relaxed),
        1,
        "revoked query reached storage"
    );
    assert_eq!(
        call.await.unwrap(),
        Err(DENIED.into()),
        "revoked app read returned data"
    );
}

async fn revoke_during_upload(state: &Arc<AppState>) {
    use axum::{
        body::Body,
        extract::{Request, State},
        http::StatusCode,
    };
    let (access, mut events) = state.tools.grant(std::path::PathBuf::new(), false);
    let mut request = Request::builder()
        .header("authorization", format!("Bearer {}", access.token()))
        .header("content-type", "application/json");
    let headers = request.headers_mut().unwrap().clone();
    let upload = futures_util::stream::once(async move {
        drop(access);
        Ok::<_, std::convert::Infallible>(json!({
            "jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":"delegate_task","arguments":{"title":"Delayed","task":"Read a file"}}
        }).to_string())
    });
    let response = super::super::endpoint(
        State(state.clone()),
        headers,
        request.body(Body::from_stream(upload)).unwrap(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(
        events.try_recv().is_err(),
        "revoked upload delivered a workspace event"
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
const writing=scenario.startsWith('write-');
const building=scenario.startsWith('build-');
const builder=scenario==='claude'||building;
const claude=process.argv[1]==='claude';
const names=builder?['app_read_draft','app_preview_draft','app_propose_draft']:['app_describe','app_query','app_get',...(writing?['app_propose_changes']:[])];
const rpc=async(method,params={},encode=JSON.stringify)=>{
    stage(method);
    const res=await fetch(server.url,{method:'POST',headers:{
        'Content-Type':'application/json',Authorization:server.headers[0].value
    },body:encode({jsonrpc:'2.0',id:1,method,params})});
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
        reply({protocolVersion:1,agentInfo:{name:'@agentclientprotocol/claude-agent-acp',version:scenario==='build-version'?'0.0.0':'0.120.1'},
          agentCapabilities:{mcpCapabilities:{http:true},
          sessionCapabilities:{options:{},systemPrompt:{mode:{override:{}}},_meta:{ephemeral}}}});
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
            assert.equal(opts.allowDangerouslySkipPermissions,false);
            assert.deepEqual(params.configOptions,[{configId:'model',value:'selected'},{configId:'mode',value:'default'}]);
            assert.deepEqual(opts.allowedTools,names.map(tool=>'mcp__'+server.name+'__'+tool));
        }else{
            assert(params._meta.codex.ephemeral);
            assert.equal(JSON.parse(process.env.CODEX_CONFIG).features.shell_tool,false);
        }
        const init=await rpc('initialize');
        assert(!init.instructions);
        const tools=(await rpc('tools/list')).tools;
        assert.deepEqual(tools.map(t=>t.name),names);
        assert((await rpc('tools/call',{name:tools[0].name})).isError);
        assert((await rpc('tools/call',{name:'app_query',arguments:{view:'catalog'}})).isError);
        const model={type:'select',id:'model',name:'Model',currentValue:'initial',
            options:['initial','selected'].map(value=>({value,name:value}))};
        if(claude){
            const mode={type:'select',id:'mode',name:'Mode',currentValue:scenario==='build-auto'?'auto':'default',
                options:[{value:'default',name:'Default'},{value:'auto',name:'Auto'}]};
            if(scenario!=='build-model')model.currentValue='selected';
            reply({sessionId:'fresh',configOptions:scenario==='build-no-mode'?[model]:[model,mode]});
        }else reply({sessionId:'fresh',configOptions:scenario==='missing-model'?[]:[model]});
    }else if(method==='session/set_config_option'){
        assert.equal(params.sessionId,'fresh');
        assert(!claude);
        assert.equal(params.configId,'model');
        assert.equal(params.value,'selected');
        assert((await rpc('tools/call',{name:builder?'app_read_draft':'app_describe',arguments:{}})).isError);
        const model={type:'select',id:'model',name:'Model',currentValue:scenario==='wrong-model'?'initial':'selected',
            options:['initial','selected'].map(value=>({value,name:value}))};
        const mode={type:'select',id:'mode',name:'Mode',currentValue:'full-access',
            options:[{value:'full-access',name:'Full access'}]};
        reply({configOptions:scenario==='unsafe-switch'?[model,mode]:scenario==='duplicate-model'?[model,model]:
            scenario==='hidden-model'?[model,{...model,currentValue:'initial',options:[]}]:[model]});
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
            say('**MCP servers:** '+count+' ('+count+' connected)\n\n**Connected**\n- '+'`'+server.name+'`'+(scenario==='wrong-tools'?': 1 tool':writing?': 4 tools':': 3 tools'));
        }else{
            assert.deepEqual(params.prompt,[{type:'text',text:building?'Build a reading list':'Describe the views'}]);
            for(const name of ['preview_status','delegate_task','tuki_tasks',builder?'app_describe':'app_read_draft'])
                assert((await rpc('tools/call',{name})).isError);
            const result=await rpc('tools/call',{name:builder?'app_read_draft':'app_describe'});
            assert(!result.isError);
            say('foreign reply','previous');
            const app=JSON.parse(result.content[0].text);
            const call=(name,args)=>rpc('tools/call',{name,arguments:args});
            const query={view:'catalog',filters:[{field:'kept',op:'eq',value:true},
                {field:'cost',op:'lt',value:130},{field:'species',op:'contains',value:'EMO'}]};
            const page=await call('app_query',query);
            if(builder){
                assert(page.isError);
                assert((await call('app_get',{view:'catalog',id:'unknown'})).isError);
            }else{
                assert.equal(app.views[0].fields[1].kind.currency,'USD');
                const {items,next}=JSON.parse(page.content[0].text);
                assert.equal(items.length,1);
                assert.equal(next,null);
                const summary=await call('app_query',{...query,summary:{field:'cost'}});
                assert.equal(JSON.parse(summary.content[0].text).sum,'120');
                const row=await call('app_get',{view:'cards',id:items[0].id});
                assert.deepEqual(JSON.parse(row.content[0].text).fields,{species:'Lemon'});
                assert((await call('app_query',{view:'cards',summary:{field:'cost'}})).isError);
                assert((await call('app_query',{...query,trash:true})).isError);
            }
            const args={changes:[{view:'catalog',decision:scenario==='write-review'?'review':'apply',
                action:{type:'create',fields:{species:'Almond'}}}]};
            const proposal=await call('app_propose_changes',args);
            assert((await call('app_approve',args)).isError);
            if(writing){
                assert(app.writePolicy);
                assert.equal(JSON.parse(proposal.content[0].text).staged,1);
                assert((await call('app_propose_changes',args)).isError);
                const count=await call('app_query',{view:'catalog',summary:{}});
                assert.equal(JSON.parse(count.content[0].text).count,1);
                if(scenario==='write-failure'){reply({stopReason:'cancelled'});continue;}
            }else assert(proposal.isError);
            if(building){
                const definition=app.definition??{format:1,name:'Library',
                    collections:[{id:'books',fields:[{id:'title',label:'Title',required:true,kind:{type:'text'}}]}],
                    views:[{id:'shelf',collection:'books',layout:'list',fields:['title'],actions:[]}]};
                definition.views[0].layout='table';
                if(scenario==='build-review') definition.views[0].actions=[{type:'edit'}];
                assert((await call('app_propose_draft',{definition,approved:true})).isError);
                for (const name of ['app_preview_draft','app_propose_draft']) {
                    const duplicate=await rpc('tools/call',{name,arguments:{definition}},
                        value=>JSON.stringify(value).replace('"definition":{','"definition":{"name":"duplicate",'));
                    assert(duplicate.isError);
                }
                const reflected={...definition,name:server.headers[0].value.slice(7)};
                const rejected=await call('app_propose_draft',{definition:reflected});
                assert(rejected.isError && !JSON.stringify(rejected).includes(reflected.name));
                const preview=JSON.parse((await call('app_preview_draft',{definition})).content[0].text);
                assert(preview.sample.simulated && !preview.staged);
                assert(!JSON.stringify(preview).includes('Lemon'));
                const saved=JSON.parse((await call('app_propose_draft',{definition})).content[0].text);
                assert(saved.staged && saved.requiresReview===(scenario==='build-review'));
                assert((await call('app_propose_draft',{definition})).isError);
                assert((await call('app_publish',{})).isError);
                if(scenario==='build-cancel'){reply({stopReason:'cancelled'});continue;}
                say('Draft proposed');
            }else say(builder?app.definition.name:app.name);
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
    revoke_during_upload(&state).await;
    let routes = crate::routes(state.clone());
    let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
    let assistant = Role::Assistant {
        id: id.clone(),
        published: 1,
    };
    for (provider, role, expected) in [
        ("codex", assistant.clone(), "Orchard"),
        (
            "claude",
            Role::Builder {
                id: id.clone(),
                revision: 3,
            },
            "Next orchard",
        ),
        ("codex", assistant.clone(), "Orchard"),
    ] {
        let answer = ask(&state, provider, role, "Describe the views".into()).await;
        assert_eq!(
            answer.as_ref().map(|a| a.text.as_str()),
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
    std::fs::write(&scenario, "chat").unwrap();
    let answer = ask(
        &state,
        "claude",
        assistant.clone(),
        "Describe the views".into(),
    )
    .await
    .unwrap();
    assert_eq!(answer.text, "Orchard");
    std::fs::write(&trace, "").unwrap();
    for invalid in ["disabled", "malformed"] {
        std::fs::write(&scenario, invalid).unwrap();
        let result = ask(
            &state,
            "codex",
            assistant.clone(),
            "Describe the views".into(),
        )
        .await;
        let stages = std::fs::read_to_string(&trace).unwrap();
        assert_eq!(
            stages.trim(),
            "initialize",
            "an unsupported adapter must not receive a session"
        );
        assert_eq!(result.err(), Some(DENIED));
        assert!(state.tools.grants.lock().unwrap().is_empty());
        std::fs::write(&trace, "").unwrap();
    }
    for invalid in [
        "missing-model",
        "wrong-model",
        "duplicate-model",
        "hidden-model",
        "unsafe-switch",
    ] {
        std::fs::write(&trace, "").unwrap();
        std::fs::write(&scenario, invalid).unwrap();
        let result = ask(
            &state,
            "codex",
            assistant.clone(),
            "Describe the views".into(),
        )
        .await;
        assert_eq!(result.err(), Some(DENIED));
        let stages = std::fs::read_to_string(&trace).unwrap();
        assert!(stages.contains("session/new"));
        assert!(!stages.contains("session/prompt"), "{invalid}");
        assert!(state.tools.grants.lock().unwrap().is_empty());
    }
    for invalid in ["mode", "config", "extra", "wrong-tools"] {
        std::fs::write(&trace, "").unwrap();
        std::fs::write(&scenario, invalid).unwrap();
        let refused = ask(
            &state,
            "codex",
            assistant.clone(),
            "Describe the views".into(),
        )
        .await;
        let stages = std::fs::read_to_string(&trace).unwrap();
        assert!(stages.lines().any(|s| s == "probe"));
        assert!(
            !stages.lines().any(|s| s == "prompt"),
            "unsafe session received app prompt: {invalid}"
        );
        assert_eq!(refused.err(), Some(DENIED));
        assert!(state.tools.grants.lock().unwrap().is_empty());
    }
    writes::scripted(&state, &id, &scenario).await;
    builder::scripted(&state, &id, &scenario, &trace).await;
    std::fs::remove_file(scenario).unwrap();
    std::fs::write(&trace, "").unwrap();
    stop.send_replace(true);
    assert!(
        ask(&state, "codex", assistant, "Describe the views".into())
            .await
            .is_err()
    );
    assert!(std::fs::read_to_string(&trace).unwrap().is_empty());
    assert!(state.tools.grants.lock().unwrap().is_empty());
    server.abort();
}

async fn result(grant: &Grant, name: &str, args: Value) -> Value {
    let blocks = grant.call(name, args).await.unwrap();
    serde_json::from_str(blocks[0]["text"].as_str().unwrap()).unwrap()
}

async fn record(store: &Store, id: &str, operation: RecordOperation) -> Value {
    store
        .app_json(AppOperation::Records {
            app: id.into(),
            published: 1,
            view: "catalog".into(),
            operation,
        })
        .await
        .unwrap()
}

fn assistant<'a>(tools: &'a Tools, store: &Store, id: &str) -> Access<'a> {
    let access = tools.app(
        store.clone(),
        Role::Assistant {
            id: id.into(),
            published: 1,
        },
        None,
    );
    access.grant.active.store(true, Ordering::Release);
    access
}

#[tokio::test]
async fn deleted_records_are_unavailable_even_to_views_with_delete() {
    let (store, id) = profile().await;
    let tools = Tools::default();
    let access = assistant(&tools, &store, &id);
    let a = &access.grant;
    let page = result(a, "app_query", json!({"view":"catalog"})).await;
    let key = page["items"][0]["id"].as_str().unwrap();
    let args = json!({"view":"catalog","id":key});
    assert_eq!(
        result(a, "app_get", args.clone()).await["fields"]["species"],
        "Lemon"
    );
    record(
        &store,
        &id,
        RecordOperation::Change {
            id: key.into(),
            expected: 1,
            change: crate::storage::RecordChange::Delete,
        },
    )
    .await;
    assert_eq!(
        a.call("app_get", args).await.err(),
        Some(DENIED.into()),
        "app lookup exposed a deleted record"
    );
    assert_eq!(
        result(a, "app_query", json!({"view":"catalog"})).await["items"],
        json!([])
    );
    let summary = result(
        a,
        "app_query",
        json!({"view":"catalog","summary":{"field":"cost"}}),
    )
    .await;
    assert_eq!(summary["count"], 0);
    assert!(summary["min"].is_null() && summary["sum"].is_null() && summary["average"].is_null());
}

#[tokio::test]
async fn queries_keep_the_view_filter_and_order_within_one_grant() {
    let (store, id) = profile().await;
    let tools = Tools::default();
    let access = assistant(&tools, &store, &id);
    let a = &access.grant;
    for (species, cost, kept) in [
        ("Lime", 200, true),
        ("Olive", 130, false),
        ("Fig", 180, true),
        ("Plum", 500, true),
        ("Lemon", 90, true),
    ] {
        record(
            &store,
            &id,
            RecordOperation::Create(json!({"species":species,"cost":cost,"kept":kept})),
        )
        .await;
    }
    let filters = json!([{"field":"species","op":"contains","value":"L"},
        {"field":"cost","op":"gte","value":120},{"field":"cost","op":"lte","value":200},
        {"field":"kept","op":"eq","value":true}]);
    let page = result(
        a,
        "app_query",
        json!({"view":"catalog","filters":filters,
        "sort":{"field":"cost","descending":true},"limit":1}),
    )
    .await;
    assert_eq!(page["items"][0]["fields"]["species"], "Lime");
    let next = json!({"cursor":page["next"]});
    let other = assistant(&tools, &store, &id);
    assert!(other.grant.call("app_query", next.clone()).await.is_err());
    assert!(
        a.call("app_query", json!({"cursor":page["next"],"view":"cards"}))
            .await
            .is_err()
    );
    let last = result(a, "app_query", next.clone()).await;
    assert_eq!(last["items"][0]["fields"]["species"], "Lemon");
    assert!(last["next"].is_null());
    assert_eq!(
        result(
            a,
            "app_query",
            json!({"view":"catalog","filters":filters,"summary":{"field":"cost"}})
        )
        .await,
        json!({"count":2,"values":2,"field":"cost","kind":{"type":"money","currency":"USD"},
        "sum":"320","average":160.0,"min":120,"max":200})
    );
    let key = page["items"][0]["id"].as_str().unwrap();
    record(
        &store,
        &id,
        RecordOperation::Change {
            id: key.into(),
            expected: 1,
            change: crate::storage::RecordChange::Delete,
        },
    )
    .await;
    assert!(a.call("app_query", next).await.is_err());
    assert_eq!(
        result(
            a,
            "app_query",
            json!({"view":"catalog","filters":filters,"summary":{}})
        )
        .await,
        json!({"count":1})
    );
}

#[tokio::test]
async fn queries_reject_out_of_scope_and_malformed_arguments() {
    let (store, id) = profile().await;
    let tools = Tools::default();
    let access = assistant(&tools, &store, &id);
    let a = &access.grant;
    let other = store
        .app_json(AppOperation::CreateApp {
            definition: definition("Second"),
        })
        .await
        .unwrap();
    let foreign = other["id"].as_str().unwrap();
    change(&store, foreign, 1, AppChange::Publish).await;
    let row = record(
        &store,
        foreign,
        RecordOperation::Create(json!({"species":"Other"})),
    )
    .await;
    assert!(
        a.call("app_get", json!({"view":"catalog","id":row["id"]}))
            .await
            .is_err()
    );
    assert_eq!(
        result(a, "app_query", json!({"view":"catalog","summary":{}})).await,
        json!({"count":1})
    );
    let page = result(a, "app_query", json!({"view":"catalog"})).await;
    let args = json!({"view":"catalog","id":page["items"][0]["id"]});
    let b = tools.app(
        store.clone(),
        Role::Builder {
            id: id.clone(),
            revision: 3,
        },
        None,
    );
    b.grant.active.store(true, Ordering::Release);
    assert!(b.grant.call("app_get", args.clone()).await.is_err());
    assert!(
        b.grant
            .call("app_query", json!({"view":"catalog"}))
            .await
            .is_err()
    );
    assert!(
        a.call(
            "app_get",
            json!({"view":"catalog","id":args["id"],"trash":true})
        )
        .await
        .is_err()
    );
    for args in [
        json!({}),
        json!({"view":"unknown"}),
        json!({"view":"catalog","app":foreign}),
        json!({"view":"catalog","published":1}),
        json!({"view":"catalog","trash":true}),
        json!({"view":"catalog","limit":0}),
        json!({"view":"catalog","limit":51}),
        json!({"view":"catalog","filters":null}),
        json!({"view":"catalog","sort":["cost",true]}),
        json!({"view":"catalog","summary":{"field":"cost"},"limit":1}),
        json!({"view":"catalog","summary":{"field":"kept"}}),
        json!({"view":"cards","summary":{"field":"cost"}}),
        json!({"view":"cards","sort":{"field":"cost","descending":true}}),
        json!({"view":"cards","filters":[{"field":"cost","op":"gt","value":0}]}),
        json!({"view":"catalog","filters":[{"field":"cost","op":"contains","value":1}]}),
        json!({"view":"catalog","filters":[{"field":"species","op":"lt","value":"x"}]}),
        json!({"view":"catalog","filters":[{"field":"species","op":"eq","value":1}]}),
        json!({"view":"catalog","filters":vec![json!({"field":"cost","op":"gt","value":0});9]}),
    ] {
        assert_eq!(a.call("app_query", args).await, Err(DENIED.into()));
    }
}

#[tokio::test]
async fn one_record_budget_covers_pages_and_lookups_until_the_request_ends() {
    let (store, id) = profile().await;
    let tools = Tools::default();
    let access = assistant(&tools, &store, &id);
    let page = json!({"view":"catalog"});
    for _ in 0..32 {
        let rows = result(&access.grant, "app_query", page.clone()).await;
        let get = json!({"view":"catalog","id":rows["items"][0]["id"]});
        let row = result(&access.grant, "app_get", get).await;
        assert_eq!(row, rows["items"][0]);
    }
    let fresh = assistant(&tools, &store, &id);
    let rows = result(&fresh.grant, "app_query", page.clone()).await;
    let get = json!({"view":"catalog","id":rows["items"][0]["id"]});
    assert!(access.grant.call("app_get", get).await.is_err());
    assert!(access.grant.call("app_query", page).await.is_err());
}
