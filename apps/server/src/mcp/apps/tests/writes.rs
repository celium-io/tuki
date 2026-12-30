use super::*;
use crate::storage::{
    RecordChange, RecordQuery,
    app_writes::{Policy, Rule},
};
use std::time::Instant;

const TOOL: &str = "app_propose_changes";

async fn configure(store: &Store, id: &str, expected: i64, policy: Policy) {
    let value = store
        .app_json(AppOperation::SetAppSettings {
            app: id.into(),
            expected,
            policy,
        })
        .await
        .unwrap();
    assert_eq!(value["revision"], expected + 1);
}

async fn rows(store: &Store, id: &str) -> Value {
    record(store, id, RecordOperation::List(RecordQuery::default())).await["items"].take()
}

fn create() -> Value {
    json!({"view":"catalog","decision":"apply","action":{"type":"create","fields":{"species":"Apple"}}})
}

async fn propose(
    store: &Store,
    id: &str,
    changes: Value,
    shutdown: watch::Receiver<bool>,
) -> Result<Outcome, &'static str> {
    let tools = Tools::default();
    let access = assistant(&tools, store, id);
    let grant = access.grant.clone();
    grant.load_settings().await?;
    let args = json!({"changes":changes});
    grant.call(TOOL, args.clone()).await.map_err(|_| DENIED)?;
    assert!(grant.call(TOOL, args).await.is_err());
    drop(access);
    grant
        .finish(shutdown, Instant::now() + Duration::from_secs(10))
        .await
}

pub(super) async fn scripted(state: &AppState, id: &str, path: &std::path::Path) {
    let store = state.storage.as_ref().unwrap();
    let ask_once = |scenario: &str| {
        std::fs::write(path, scenario).unwrap();
        ask(
            state,
            "codex",
            Role::Assistant {
                id: id.into(),
                published: 1,
            },
            "Describe the views".into(),
        )
    };
    configure(store, id, 0, Policy::AgentDecides {}).await;
    let Outcome::Review(review) = ask_once("write-review").await.unwrap().changes else {
        panic!("review missing")
    };
    assert_eq!(
        review.preview()["changes"][0]["after"]["fields"]["species"],
        "Almond"
    );
    drop(review);
    assert_eq!(rows(store, id).await.as_array().unwrap().len(), 1);
    let Outcome::Applied(created) = ask_once("write-apply").await.unwrap().changes else {
        panic!("expected automatic create")
    };
    record(
        store,
        id,
        RecordOperation::Change {
            id: created[0]["id"].as_str().unwrap().into(),
            expected: 1,
            change: RecordChange::Delete,
        },
    )
    .await;
    configure(store, id, 1, Policy::FullAuto {}).await;
    assert!(ask_once("write-failure").await.is_err());
    assert_eq!(rows(store, id).await.as_array().unwrap().len(), 1);
    assert!(matches!(
        ask_once("write-review").await.unwrap().changes,
        Outcome::Applied(_)
    ));
    assert_eq!(rows(store, id).await.as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn full_auto_cannot_expand_a_selection() {
    let (store, id) = profile().await;
    configure(&store, &id, 0, Policy::FullAuto {}).await;
    let original = rows(&store, &id).await;
    let tools = Tools::default();
    let access = assistant(&tools, &store, &id);
    let grant = access.grant.clone();
    grant.load_settings().await.unwrap();
    let selected = original[0]["id"].as_str().unwrap();
    let edit = json!({"view":"catalog","decision":"apply","action":{"type":"edit","id":selected,"revision":1,"set":{"cost":220},"clear":[]}});
    grant
        .call(TOOL, json!({"changes":[edit,create()]}))
        .await
        .unwrap();
    drop(access);
    if let Some(Plan::Records(batch)) = grant.pending.lock().unwrap().as_mut() {
        batch.selection = Some((
            "catalog".into(),
            vec![tuki_protocol::AppRowKey {
                id: selected.into(),
                revision: 1,
            }],
        ));
    }
    let (_stop, shutdown) = watch::channel(false);
    let outcome = grant
        .finish(shutdown, Instant::now() + Duration::from_secs(10))
        .await;
    assert_eq!(
        rows(&store, &id).await,
        original,
        "selection allowed an unrelated creation"
    );
    assert!(outcome.is_err());
}

#[tokio::test]
async fn mandatory_review_holds_the_whole_batch() {
    let (store, id) = profile().await;
    let (_stop, shutdown) = watch::channel(false);
    let original = rows(&store, &id).await;
    configure(
        &store,
        &id,
        0,
        Policy::Custom {
            create: Rule::Automatic,
            edit: Rule::Ask,
            toggle: Rule::Automatic,
            delete: Rule::Deny,
        },
    )
    .await;
    let edit = json!({"view":"catalog","decision":"apply","action":{"type":"edit","id":original[0]["id"],
        "revision":1,"set":{"cost":180},"clear":[]}});
    let result = propose(&store, &id, json!([create(), edit]), shutdown).await;
    assert_eq!(
        rows(&store, &id).await,
        original,
        "unapproved batch changed records"
    );
    let Outcome::Review(review) = result.unwrap() else {
        panic!("expected a single review")
    };
    let diff = &review.preview()["changes"];
    assert_eq!(diff[1]["before"]["fields"]["cost"], 120);
    assert_eq!(diff[1]["after"]["fields"]["cost"], 180);
    assert!(diff[0]["after"].get("id").is_none());
    let applied = review.approve().await.unwrap();
    assert_eq!(applied[0]["fields"]["species"], "Apple");
    assert_eq!(applied[1]["revision"], 2);
    assert_eq!(rows(&store, &id).await.as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_review_expires_after_changes_to_the_row_policy_or_publication() {
    let (store, id) = profile().await;
    let (stop, shutdown) = watch::channel(false);
    configure(&store, &id, 0, Policy::AskFirst {}).await;
    let original = rows(&store, &id).await;
    let key = &original[0]["id"];
    let delete = json!({"view":"catalog","decision":"apply","action":{"type":"delete","id":key,"revision":1}});
    let Outcome::Review(review) = propose(&store, &id, json!([create(), delete]), shutdown.clone())
        .await
        .unwrap()
    else {
        panic!()
    };
    let newer = record(
        &store,
        &id,
        RecordOperation::Change {
            id: key.as_str().unwrap().into(),
            expected: 1,
            change: RecordChange::SetFlag {
                field: "kept".into(),
                value: false,
            },
        },
    )
    .await;
    assert!(review.approve().await.is_err());
    let pending = || propose(&store, &id, json!([create()]), shutdown.clone());
    let Outcome::Review(stale) = pending().await.unwrap() else {
        panic!()
    };
    configure(&store, &id, 1, Policy::ReadOnly {}).await;
    configure(&store, &id, 2, Policy::AskFirst {}).await;
    assert!(stale.approve().await.is_err());
    let Outcome::Review(stale) = pending().await.unwrap() else {
        panic!()
    };
    change(&store, &id, 3, AppChange::Publish).await;
    assert!(stale.approve().await.is_err());
    let current = store
        .app_json(AppOperation::Records {
            app: id,
            view: "catalog".into(),
            published: 2,
            operation: RecordOperation::List(RecordQuery::default()),
        })
        .await
        .unwrap();
    assert_eq!(current["items"], json!([newer]));
    drop(stop);
}

#[tokio::test]
async fn policy_and_view_limits_survive_direct_calls() {
    let (store, id) = profile().await;
    let (_stop, shutdown) = watch::channel(false);
    let original = rows(&store, &id).await;
    let key = &original[0]["id"];
    let attempt = |changes| propose(&store, &id, changes, shutdown.clone());
    assert!(attempt(json!([create()])).await.is_err());
    configure(
        &store,
        &id,
        0,
        Policy::Custom {
            create: Rule::Automatic,
            edit: Rule::Automatic,
            toggle: Rule::Deny,
            delete: Rule::Deny,
        },
    )
    .await;
    let edit = json!({"view":"catalog","decision":"apply","action":{"type":"edit","id":key,"revision":1,"set":{"kept":false},"clear":[]}});
    let delete = json!({"view":"catalog","decision":"review","action":{"type":"delete","id":key,"revision":1}});
    assert!(attempt(json!([create(), edit])).await.is_err());
    assert!(attempt(json!([create(), delete])).await.is_err());
    let mut flagged = create();
    flagged["action"]["fields"]["kept"] = json!(true);
    assert!(attempt(json!([flagged])).await.is_err());
    configure(
        &store,
        &id,
        1,
        Policy::Custom {
            create: Rule::Automatic,
            edit: Rule::Automatic,
            toggle: Rule::Ask,
            delete: Rule::Deny,
        },
    )
    .await;
    for change in [flagged, edit] {
        assert!(matches!(
            attempt(json!([change])).await.unwrap(),
            Outcome::Review(_)
        ));
    }
    configure(&store, &id, 2, Policy::FullAuto {}).await;
    let toggle = json!({"view":"catalog","decision":"review","action":{"type":"toggle","id":key,"revision":1,"field":"kept","value":false}});
    let mut malformed = create();
    malformed["approved"] = json!(true);
    for invalid in [
        json!([]),
        json!(vec![create(); 51]),
        json!([malformed]),
        json!([toggle, delete]),
        json!([create(),{"view":"cards","decision":"apply","action":{"type":"create","fields":{"species":"Elm"}}}]),
        json!([create(),{"view":"catalog","decision":"apply","action":{"type":"create","fields":{"species":"Elm","notes":"hidden"}}}]),
        json!([{"view":"catalog","decision":"apply","action":{"type":"purge","id":key,"revision":1}}]),
        json!([{"view":"catalog","decision":"apply","action":{"type":"restore","id":key,"revision":1}}]),
    ] {
        assert!(attempt(invalid).await.is_err());
    }
    assert_eq!(rows(&store, &id).await, original);
    let Outcome::Applied(updated) = attempt(json!([toggle])).await.unwrap() else {
        panic!()
    };
    assert_eq!(updated[0]["fields"]["kept"], false);
    let mut delete = delete;
    delete["action"]["revision"] = json!(2);
    let Outcome::Applied(deleted) = attempt(json!([delete])).await.unwrap() else {
        panic!()
    };
    assert_eq!(deleted[0]["trashed"], true);
    assert_eq!(
        record(
            &store,
            &id,
            RecordOperation::Read {
                id: key.as_str().unwrap().into()
            }
        )
        .await,
        deleted[0]
    );
}

#[tokio::test]
async fn expired_or_revoked_turns_cannot_apply_changes() {
    let (store, id) = profile().await;
    let original = rows(&store, &id).await;
    let (_stop, shutdown) = watch::channel(false);
    configure(&store, &id, 0, Policy::FullAuto {}).await;
    let tools = Tools::default();
    for revoke in [false, true] {
        let access = assistant(&tools, &store, &id);
        let grant = access.grant.clone();
        grant.load_settings().await.unwrap();
        grant
            .call(TOOL, json!({"changes":[create()]}))
            .await
            .unwrap();
        drop(access);
        let deadline = if revoke {
            configure(&store, &id, 1, Policy::ReadOnly {}).await;
            Instant::now() + Duration::from_secs(10)
        } else {
            Instant::now()
        };
        assert!(grant.finish(shutdown.clone(), deadline).await.is_err());
        assert_eq!(rows(&store, &id).await, original);
    }
}

#[tokio::test]
async fn queued_changes_check_shutdown_at_commit_without_repolling_the_caller() {
    for interruption in [
        Interruption::Shutdown,
        Interruption::Drop,
        Interruption::AfterCommit,
        Interruption::ExpiredReview,
    ] {
        held_write(interruption).await;
    }
}

enum Interruption {
    Shutdown,
    Drop,
    AfterCommit,
    ExpiredReview,
}

async fn held_write(interruption: Interruption) {
    use crate::storage::{Result as DbResult, Storage};
    use tokio::sync::oneshot;
    struct Held {
        db: Sqlite,
        expire_review: bool,
        started: Option<oneshot::Sender<Instant>>,
        resume: std::sync::mpsc::Receiver<()>,
        done: Option<oneshot::Sender<()>>,
    }
    impl Storage for Held {
        fn execute(&mut self, op: crate::storage::Operation) -> DbResult<Value> {
            self.db.execute(op)
        }
        fn app(&mut self, op: AppOperation) -> DbResult<AppResult> {
            let AppOperation::SubmitAppChanges(mut submission) = op else {
                return self.db.app(op);
            };
            if self.expire_review && submission.reviewed.is_none() {
                return self.db.app(AppOperation::SubmitAppChanges(submission));
            }
            self.started
                .take()
                .unwrap()
                .send(submission.deadline)
                .unwrap();
            self.resume.recv_timeout(Duration::from_secs(15))?;
            if self.expire_review {
                // Model the deadline passing while the approval waits for the writer.
                submission.deadline = Instant::now();
            }
            let result = self.db.app(AppOperation::SubmitAppChanges(submission));
            self.done.take().unwrap().send(()).unwrap();
            result
        }
    }
    let (started, wait) = oneshot::channel();
    let (release, resume) = std::sync::mpsc::channel();
    let (done, finished) = oneshot::channel();
    let store = Store::new(Held {
        db: Sqlite::open(std::path::Path::new(":memory:")).unwrap(),
        expire_review: matches!(interruption, Interruption::ExpiredReview),
        started: Some(started),
        resume,
        done: Some(done),
    });
    let app = store
        .app_json(AppOperation::CreateApp {
            definition: definition("Park"),
        })
        .await
        .unwrap();
    let id = app["id"].as_str().unwrap();
    change(&store, id, 1, AppChange::Publish).await;
    let policy = if matches!(interruption, Interruption::ExpiredReview) {
        Policy::AskFirst {}
    } else {
        Policy::FullAuto {}
    };
    configure(&store, id, 0, policy).await;
    let (stop, shutdown) = watch::channel(false);
    let original_deadline = std::cell::Cell::new(None);
    let mut request = Box::pin(async {
        let outcome = propose(&store, id, json!([create()]), shutdown).await?;
        if let Outcome::Review(ticket) = outcome {
            assert!(matches!(interruption, Interruption::ExpiredReview));
            original_deadline.set(Some(ticket.deadline()));
            return ticket.approve().await.map(Outcome::Applied);
        }
        Ok(outcome)
    });
    let submitted_deadline = tokio::select! {
        _=&mut request=>panic!("unexpected early completion"),
        ready=wait=>ready.unwrap(),
    };
    match interruption {
        Interruption::ExpiredReview => {
            assert_eq!(original_deadline.get(), Some(submitted_deadline));
            release.send(()).unwrap();
            finished.await.unwrap();
            assert!(request.await.is_err());
            assert_eq!(
                rows(&store, id).await,
                json!([]),
                "expired approval committed a row"
            );
        }
        Interruption::Shutdown => {
            stop.send_replace(true);
            release.send(()).unwrap();
            finished.await.unwrap();
            assert_eq!(
                rows(&store, id).await,
                json!([]),
                "shutdown allowed an app write"
            );
            assert!(request.await.is_err());
        }
        Interruption::Drop => {
            drop(request);
            release.send(()).unwrap();
            finished.await.unwrap();
            assert_eq!(rows(&store, id).await, json!([]));
        }
        Interruption::AfterCommit => {
            release.send(()).unwrap();
            finished.await.unwrap();
            stop.send_replace(true);
            let Outcome::Applied(saved) = request.await.unwrap() else {
                panic!()
            };
            assert_eq!(saved.as_array().unwrap().len(), 1);
            assert_eq!(rows(&store, id).await, saved);
        }
    }
}

pub(crate) async fn pending_review() -> (Box<Review>, watch::Sender<bool>) {
    let (store, id) = profile().await;
    configure(&store, &id, 0, Policy::AskFirst {}).await;
    let (stop, shutdown) = watch::channel(false);
    let Outcome::Review(ticket) = propose(&store, &id, json!([create()]), shutdown)
        .await
        .unwrap()
    else {
        panic!("review missing")
    };
    (ticket, stop)
}
