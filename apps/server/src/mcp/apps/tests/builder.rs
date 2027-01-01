use super::*;
use std::time::Instant;

async fn read(store: &Store, id: &str) -> Value {
    store
        .app_json(AppOperation::ReadApp { id: id.into() })
        .await
        .unwrap()
}

fn builder(id: &str, revision: i64) -> Role {
    Role::Builder {
        id: id.into(),
        revision,
    }
}

pub(super) async fn scripted(
    state: &AppState,
    id: &str,
    path: &std::path::Path,
    trace: &std::path::Path,
) {
    let store = state.storage.as_ref().unwrap();
    let build = |scenario: &str, role: Role| {
        std::fs::write(path, scenario).unwrap();
        ask(state, "claude", role, "Build a reading list".into())
    };
    let list = || store.app_json(AppOperation::Apps { after: None });
    let before = list().await.unwrap();
    for invalid in [
        "build-version",
        "build-no-mode",
        "build-auto",
        "build-model",
    ] {
        std::fs::write(trace, "").unwrap();
        assert!(build(invalid, Role::NewApp).await.is_err());
        let stages = std::fs::read_to_string(trace).unwrap();
        assert!(stages.contains("initialize"));
        assert_eq!(stages.contains("session/new"), invalid != "build-version");
        assert!(!stages.contains("session/prompt"), "{invalid}");
        assert_eq!(list().await.unwrap(), before);
    }
    assert!(build("build-cancel", Role::NewApp).await.is_err());
    assert_eq!(list().await.unwrap(), before);
    let Outcome::Applied(saved) = build("build-new", Role::NewApp).await.unwrap().changes else {
        panic!()
    };
    let new = saved["id"].as_str().unwrap();
    assert_ne!(new, id);
    assert_eq!(saved["sample"]["simulated"], true);
    let app = read(store, new).await;
    assert_eq!(app["draft"]["name"], "Library");
    assert_eq!(app["revision"], 1);
    assert_eq!(app["published"], Value::Null);
    assert_eq!(
        store
            .app_json(AppOperation::AppSettings { app: new.into() })
            .await
            .unwrap()["policy"]["mode"],
        "readOnly"
    );

    let original = read(store, id).await;
    assert!(build("build-cancel", builder(id, 3)).await.is_err());
    assert_eq!(read(store, id).await, original);
    let Outcome::Applied(saved) = build("build-layout", builder(id, 3)).await.unwrap().changes
    else {
        panic!()
    };
    assert_eq!(saved["revision"], 4);
    let after = read(store, id).await;
    assert_eq!(after["draft"]["views"][0]["layout"], "table");
    assert_eq!(after["current"], original["current"]);
    // Even with full automatic record writes, changing actions waits for review.
    let Outcome::Review(review) = build("build-review", builder(id, 4)).await.unwrap().changes
    else {
        panic!()
    };
    assert_eq!(review.preview()["before"], after["draft"]);
    assert_eq!(read(store, id).await, after);
    let expected = review.preview()["after"].clone();
    assert_eq!(review.approve().await.unwrap()["revision"], 5);
    let changed = read(store, id).await;
    assert_eq!(changed["draft"], expected);
    assert_eq!(changed["current"], original["current"]);
    assert_eq!(changed["published"], 1);
    assert_eq!(
        store
            .app_json(AppOperation::DraftHistory { id: id.into() })
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    change(store, id, 5, AppChange::RecoverDraft { revision: 3 }).await;
    assert_eq!(read(store, id).await["draft"], original["draft"]);
}

async fn submit(
    store: &Store,
    role: Role,
    definition: Value,
    shutdown: watch::Receiver<bool>,
) -> Result<Outcome, &'static str> {
    let tools = Tools::default();
    let access = tools.app(store.clone(), role, None);
    let grant = access.grant.clone();
    grant.active.store(true, Ordering::Release);
    grant
        .call("app_propose_draft", json!({"definition":definition}))
        .await
        .map_err(|_| DENIED)?;
    drop(access);
    grant
        .finish(shutdown, Instant::now() + Duration::from_secs(15))
        .await
}

#[tokio::test]
async fn consequential_changes_hold_the_draft_and_its_history() {
    let (store, id) = profile().await;
    let (_stop, shutdown) = watch::channel(false);
    let original = read(&store, &id).await;
    let mut definition = original["draft"].clone();
    definition["views"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(json!("notes"));
    let held = submit(
        &store,
        builder(&id, 3),
        definition.clone(),
        shutdown.clone(),
    )
    .await;
    assert_eq!(
        read(&store, &id).await,
        original,
        "unapproved draft replaced prior work"
    );
    assert_eq!(
        store
            .app_json(AppOperation::DraftHistory { id: id.clone() })
            .await
            .unwrap(),
        json!([])
    );
    let Outcome::Review(review) = held.unwrap() else {
        panic!()
    };
    assert_eq!(review.preview()["after"], definition);
    assert!(!review.preview().to_string().contains("Lemon"));
    change(
        &store,
        &id,
        3,
        AppChange::SaveDraft(super::definition("Other editor")),
    )
    .await;
    assert!(review.approve().await.is_err());
    assert_eq!(read(&store, &id).await["draft"]["name"], "Other editor");
    assert!(
        submit(&store, builder(&id, 3), definition, shutdown)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn repeated_previews_leave_room_for_a_final_proposal() {
    let (store, id) = profile().await;
    let tools = Tools::default();
    let access = tools.app(store.clone(), builder(&id, 3), None);
    let grant = &access.grant;
    grant.active.store(true, Ordering::Release);
    let original = read(&store, &id).await;
    let mut definition = original["draft"].clone();
    definition["name"] = json!("Garden log");
    let args = json!({"definition":definition});
    for _ in 0..15 {
        result(grant, "app_preview_draft", args.clone()).await;
    }
    assert!(grant.call("app_preview_draft", args.clone()).await.is_err());
    let proposal = result(grant, "app_propose_draft", args).await;
    assert_eq!(proposal["staged"], true);
    assert_eq!(read(&store, &id).await, original);
}

#[tokio::test]
async fn builder_stages_only_valid_compatible_definitions_for_its_own_turn() {
    let (store, id) = profile().await;
    let tools = Tools::default();
    let original = read(&store, &id).await;
    let access = tools.app(store.clone(), builder(&id, 3), None);
    let b = &access.grant;
    b.active.store(true, Ordering::Release);
    let mut definition = original["draft"].clone();
    definition["name"] = json!("Updated");
    let args = json!({"definition":definition});
    let a = assistant(&tools, &store, &id);
    for tool in ["app_preview_draft", "app_propose_draft"] {
        assert!(a.grant.call(tool, args.clone()).await.is_err());
        for arg in [
            json!({"definition":definition,"app":"other"}),
            json!({"definition":definition,"publish":true}),
            json!({"definition":{"script":"invalid"}}),
            json!([definition]),
        ] {
            assert!(b.call(tool, arg).await.is_err());
        }
    }
    let mut invalid = definition.clone();
    invalid["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .pop();
    assert!(
        b.call("app_propose_draft", json!({"definition":invalid}))
            .await
            .is_err()
    );
    for tool in [
        "app_publish",
        "app_approve",
        "app_restore",
        "app_query",
        "app_settings",
        "app_propose_changes",
    ] {
        assert!(b.call(tool, json!({})).await.is_err());
    }
    let sample = result(b, "app_preview_draft", args.clone()).await;
    assert_eq!(sample["sample"]["views"][0]["cells"][1]["value"], 1299);
    assert_eq!(sample["staged"], false);
    assert_eq!(read(&store, &id).await, original);
    result(b, "app_propose_draft", args.clone()).await;
    let grant = b.clone();
    drop(access);
    assert!(grant.call("app_preview_draft", args).await.is_err());
    let (_stop, shutdown) = watch::channel(false);
    assert!(grant.finish(shutdown, Instant::now()).await.is_err());
    assert_eq!(read(&store, &id).await, original);
}

#[tokio::test]
async fn an_additive_draft_leaves_publication_and_records_under_owner_control() {
    let (store, id) = profile().await;
    let (_stop, shutdown) = watch::channel(false);
    let original = read(&store, &id).await;
    let mut definition = original["draft"].clone();
    definition["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(json!(
            {"id":"photo","label":"Photo","required":false,"kind":{"type":"image"}}
        ));
    definition["views"].as_array_mut().unwrap().push(json!(
        {"id":"photos","collection":"plants","layout":"gallery","fields":["species","photo"],"actions":[]}
    ));
    let Outcome::Applied(saved) = submit(&store, builder(&id, 3), definition.clone(), shutdown)
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(saved["revision"], 4);
    let app = read(&store, &id).await;
    assert_eq!(app["draft"], definition);
    assert_eq!(app["current"], original["current"]);
    change(&store, &id, 4, AppChange::Publish).await;
    change(&store, &id, 5, AppChange::Restore { version: 1 }).await;
    let restored = read(&store, &id).await;
    assert_eq!(restored["current"]["views"][2], definition["views"][2]);
    let rows = store
        .app_json(AppOperation::Records {
            app: id,
            published: 3,
            view: "photos".into(),
            operation: RecordOperation::Summary {
                filters: vec![],
                field: None,
            },
        })
        .await
        .unwrap();
    assert_eq!(rows["count"], 1);
}
