use super::*;
use crate::storage::{
    Comparison, RecordChange as Change, RecordCursor, RecordFilter, RecordOperation,
    RecordOperation::*, RecordQuery, RecordSort,
};

fn equals(field: &str, value: Value) -> RecordFilter {
    RecordFilter {
        field: field.into(),
        op: Comparison::Eq,
        value,
    }
}

fn catalog() -> Value {
    let mut doc = sample("Orchard");
    doc["collections"][0]["fields"].as_array_mut().unwrap().extend([
        json!({"id":"price","label":"Price","required":false,"kind":{"type":"money","currency":"USD"}}),
        json!({"id":"kept","label":"Kept","required":false,"kind":{"type":"boolean"}}),
        json!({"id":"related","label":"Related","required":false,"kind":{"type":"references","collection":"plants"}}),
    ]);
    doc["views"][0]["fields"] = json!(["species", "price", "kept", "related"]);
    doc["views"][0]["actions"] = json!([{"type":"create"},{"type":"edit"},{"type":"toggle","field":"kept"},{"type":"delete"},{"type":"purge"}]);
    doc["views"].as_array_mut().unwrap().push(json!({"id":"labels","collection":"plants","fields":["species"],"layout":"list","actions":[]}));
    doc
}

fn published(db: &mut Sqlite, doc: &Value) -> Result<String> {
    let app = db.app_json(create_app(doc))?;
    let id = field(&app, "id")?;
    db.app_json(edit(id, 1, Publish))?;
    Ok(id.to_owned())
}

fn request(app: &str, published: i64, view: &str, operation: RecordOperation) -> AppOperation {
    Records {
        app: app.into(),
        published,
        view: view.into(),
        operation,
    }
}

fn run(db: &mut Sqlite, app: &str, op: RecordOperation) -> Result<Value> {
    db.app_json(request(app, 1, "catalog", op))
}

fn read(id: &str) -> RecordOperation {
    Read { id: id.into() }
}
fn change(id: &str, expected: i64, change: Change) -> RecordOperation {
    RecordOperation::Change {
        id: id.into(),
        expected,
        change,
    }
}
fn patch(set: Value, clear: &[&str]) -> Change {
    Change::Edit {
        set: set.as_object().unwrap().clone(),
        clear: clear.iter().map(|s| s.to_string()).collect(),
    }
}
fn flag() -> Change {
    Change::SetFlag {
        field: "kept".into(),
        value: true,
    }
}

#[test]
fn scheduled_source_rechecks_due_time_access_and_publication_before_writing() -> Result<()> {
    use crate::storage::{SourceAction, SourceRequest, SourceRows};
    use std::sync::Arc;
    use tuki_protocol::{AppRefresh, AppSource, AppTarget, AppValue};
    let profile = Profile::new();
    let mut db = profile.open()?;
    let id = published(&mut db, &catalog())?;
    let target = AppTarget {
        app: id.clone(),
        view: "catalog".into(),
        published: 1,
    };
    let access = Arc::new(());
    let (_stop, shutdown) = tokio::sync::watch::channel(false);
    let fetch = |revision: &str, now, action| {
        Source(Box::new(SourceRequest {
            shutdown: shutdown.clone(),
            deadline: std::time::Instant::now() + std::time::Duration::from_secs(60),
            access: Arc::downgrade(&access),
            target: target.clone(),
            revision: revision.into(),
            now,
            action,
        }))
    };
    let source = AppSource {
        url: Some("https://example.org/trees.json".into()),
        key: "id".into(),
        columns: [("species".into(), "name".into())].into(),
        refresh: AppRefresh::Hourly,
    };
    let rows = |name: &str| {
        SourceRows::from([(
            "1".into(),
            [("species".into(), AppValue::Text(name.into()))].into(),
        )])
    };
    let prepare = |db: &mut Sqlite, revision: &str, now: i64| -> Result<String> {
        let data = rows("Pear");
        let AppResult::Source(page) = db.app(fetch(
            revision,
            now,
            SourceAction::Preview(source.clone(), data.clone()),
        ))?
        else {
            panic!()
        };
        let AppResult::Source(result) = db.app(fetch(
            revision,
            now,
            SourceAction::Apply(source.clone(), data, page.preview.unwrap()),
        ))?
        else {
            panic!()
        };
        let next = now + 3_600_000;
        assert_eq!(result.state.next, Some(next));
        assert!(matches!(db.app(DueSource(next - 1))?, AppResult::Done));
        Ok(result.state.revision)
    };
    db.0.execute_batch("CREATE TEMP TRIGGER skip_link BEFORE INSERT ON app_source_rows BEGIN SELECT RAISE(IGNORE); END;")?;
    assert!(
        prepare(&mut db, "", 1).is_err(),
        "Missing link must roll back record creation"
    );
    db.0.execute_batch("DROP TRIGGER skip_link")?;
    assert_eq!(
        run(&mut db, &id, List(RecordQuery::default()))?["items"],
        json!([])
    );
    let revision = prepare(&mut db, "", 1)?;
    assert!(db.0.query_row(
        "SELECT typeof(external)='blob' AND length(external)=32 FROM app_source_rows",
        [],
        |r| r.get::<_, bool>(0)
    )?);
    drop(db);
    let mut db = profile.open()?;
    let due = 3_600_001;
    let AppResult::DueSource(dest, state) = db.app(DueSource(due))? else {
        panic!()
    };
    assert!(dest == target && state.revision == revision && state.source == Some(source.clone()));
    let refresh = || SourceAction::Refresh(rows("Olive"));
    assert!(db.app(fetch(&revision, due - 1, refresh())).is_err());
    let Source(mut revoked) = fetch(&revision, due, refresh()) else {
        panic!()
    };
    revoked.access = std::sync::Weak::new();
    assert!(db.app(Source(revoked)).is_err());
    let Source(mut expired) = fetch(&revision, due, refresh()) else {
        panic!()
    };
    expired.deadline = std::time::Instant::now();
    assert!(db.app(Source(expired)).is_err());
    let Source(mut stopped) = fetch(&revision, due, refresh()) else {
        panic!()
    };
    let (_shutdown, signal) = tokio::sync::watch::channel(true);
    stopped.shutdown = signal;
    assert!(db.app(Source(stopped)).is_err());
    let values = |db: &mut Sqlite| -> Result<Value> {
        Ok(run(db, &id, List(RecordQuery::default()))?["items"].clone())
    };
    let original = values(&mut db)?;
    assert_eq!(original[0]["fields"]["species"], "Pear");
    let mut invalid = rows("Olive");
    invalid.insert(
        "2".into(),
        [("species".into(), AppValue::Flag(true))].into(),
    );
    assert!(
        db.app(fetch(&revision, due, SourceAction::Refresh(invalid)))
            .is_err()
    );
    assert_eq!(values(&mut db)?, original);
    let refreshed = db.app_json(fetch(&revision, due, refresh()))?;
    assert_eq!(refreshed["state"]["next"], due + 3_600_000);
    assert_eq!(values(&mut db)?[0]["fields"]["species"], "Olive");
    assert!(db.app(fetch(&revision, due, SourceAction::Failed)).is_err());
    let current = field(&refreshed["state"], "revision")?;
    db.0.execute_batch("CREATE TEMP TRIGGER skip_pause BEFORE UPDATE ON app_sources BEGIN SELECT RAISE(IGNORE); END;")?;
    assert!(db.app(fetch(current, due, SourceAction::Pause)).is_err());
    db.0.execute_batch("DROP TRIGGER skip_pause;
        CREATE TEMP TRIGGER skip_unlink BEFORE DELETE ON app_source_rows BEGIN SELECT RAISE(IGNORE); END;")?;
    assert!(
        db.app(fetch(current, due, SourceAction::Disconnect))
            .is_err()
    );
    db.0.execute_batch("DROP TRIGGER skip_unlink")?;
    let paused = db.app_json(fetch(current, due, SourceAction::Pause))?;
    assert!(db.app(fetch(current, due * 2, refresh())).is_err());
    assert!(matches!(db.app(DueSource(i64::MAX))?, AppResult::Done));
    let revision = prepare(&mut db, field(&paused["state"], "revision")?, due * 2)?;
    let failed = db.app_json(fetch(&revision, due * 3, SourceAction::Failed))?;
    assert_eq!(failed["state"]["source"]["refresh"], "manual");
    assert!(matches!(db.app(DueSource(i64::MAX))?, AppResult::Done));
    let revision = prepare(&mut db, field(&failed["state"], "revision")?, due * 4)?;
    db.app_json(edit(&id, 2, save(&catalog())))?;
    db.0.execute_batch("CREATE TEMP TRIGGER skip_stop BEFORE UPDATE ON app_sources BEGIN SELECT RAISE(IGNORE); END;")?;
    assert!(db.app_json(edit(&id, 3, Publish)).is_err());
    db.0.execute_batch("DROP TRIGGER skip_stop")?;
    db.app_json(edit(&id, 3, Publish))?;
    assert!(db.app(fetch(&revision, due * 5, refresh())).is_err());
    assert!(matches!(db.app(DueSource(i64::MAX))?, AppResult::Done));
    let Source(mut read) = fetch("", due * 5, SourceAction::Read) else {
        panic!()
    };
    read.target.published = 2;
    let published = db.app_json(Source(read))?;
    assert_eq!(published["state"]["source"]["refresh"], "manual");
    assert_eq!(published["state"]["next"], Value::Null);
    Ok(())
}

#[test]
fn stale_purge_cannot_remove_a_later_deletion() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let app = published(&mut db, &catalog())?;
    let row = run(&mut db, &app, Create(json!({"species":"Olive"})))?;
    let id = field(&row, "id")?;
    let mut other = profile.open()?;
    let old = run(&mut other, &app, change(id, 1, Change::Delete))?;
    assert_eq!(old["revision"], 2);
    run(&mut db, &app, change(id, 2, Change::Restore))?;
    run(&mut db, &app, change(id, 3, flag()))?;
    let latest = run(&mut db, &app, change(id, 4, Change::Delete))?;
    let result = run(&mut other, &app, change(id, 2, Change::Purge));
    drop((db, other));
    let mut db = profile.open()?;
    assert_eq!(
        run(&mut db, &app, read(id)).ok(),
        Some(latest),
        "stale purge removed a newer record"
    );
    assert!(result.is_err());
    assert_eq!(
        run(&mut db, &app, List(RecordQuery::default()))?["items"],
        json!([])
    );
    let bin = run(
        &mut db,
        &app,
        List(RecordQuery {
            trash: true,
            ..Default::default()
        }),
    )?;
    assert_eq!(bin["items"][0]["fields"]["kept"], true);
    assert_eq!(
        run(&mut db, &app, change(id, 5, Change::Purge))?,
        json!({"id":id,"purged":true})
    );
    assert!(run(&mut profile.open()?, &app, read(id)).is_err());
    Ok(())
}

#[test]
fn publication_and_view_actions_control_record_changes() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let mut doc = catalog();
    doc["views"][0]["actions"] = json!([{"type":"purge"}]);
    assert!(Definition::parse(doc.to_string().as_bytes()).is_err());
    doc["views"][0]["actions"] = json!([{"type":"create"},{"type":"delete"}]);
    let draft = db.app_json(create_app(&doc))?;
    let app = field(&draft, "id")?;
    let create = || Create(json!({"species":"Pear","price":125}));
    assert!(run(&mut db, app, create()).is_err());
    db.app_json(edit(app, 1, Publish))?;
    db.app_json(edit(app, 2, save(&catalog())))?;
    for bad in [
        json!({}),
        json!(4),
        json!({"species":"Oak","price":1.5}),
        json!({"species":"Oak","id":"given"}),
        json!({"species":"x".repeat(16384)}),
    ] {
        assert!(run(&mut db, app, Create(bad)).is_err());
    }
    let row = run(&mut db, app, create())?;
    let id = field(&row, "id")?;
    assert_eq!(
        db.app_json(request(app, 1, "labels", read(id)))?["fields"],
        json!({"species":"Pear"})
    );
    for op in [
        create(),
        change(id, 1, Change::Delete),
        List(RecordQuery {
            trash: true,
            ..Default::default()
        }),
    ] {
        assert!(db.app_json(request(app, 1, "labels", op)).is_err());
    }
    assert!(run(&mut db, app, change(id, 1, flag())).is_err());
    assert!(run(&mut db, app, change(id, 1, patch(json!({"price":99}), &[]))).is_err());
    assert_eq!(run(&mut db, app, read(id))?, row);
    let deleted = run(&mut db, app, change(id, 1, Change::Delete))?;
    assert!(db.app_json(request(app, 1, "labels", read(id))).is_err());
    assert!(run(&mut db, app, change(id, 2, Change::Purge)).is_err());
    assert_eq!(run(&mut db, app, read(id))?, deleted);
    db.app_json(edit(app, 3, Publish))?;
    assert!(run(&mut db, app, read(id)).is_err());
    assert!(run(&mut db, app, change(id, 2, Change::Restore)).is_err());
    assert_eq!(db.app_json(request(app, 2, "catalog", read(id)))?, deleted);
    Ok(())
}

#[test]
fn edit_preserves_hidden_values_across_layout_restore() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let mut first = sample("Orchard");
    first["views"][0]["actions"] = json!([{"type":"create"},{"type":"edit"}]);
    let app = published(&mut db, &first)?;
    let row = run(&mut db, &app, Create(json!({"species":"Fig"})))?;
    let id = field(&row, "id")?;
    let mut next = catalog();
    next["views"].as_array_mut().unwrap().pop();
    db.app_json(edit(&app, 2, save(&next)))?;
    db.app_json(edit(&app, 3, Publish))?;
    let op = |version, op| request(&app, version, "catalog", op);
    assert_eq!(db.app_json(op(2, read(id)))?, row);
    for expected in [1, 2] {
        let kept = db.app_json(op(2, change(id, expected, flag())))?;
        assert_eq!(kept["fields"]["kept"], true);
    }
    db.app_json(edit(&app, 4, Restore { version: 1 }))?;
    for bad in [
        Create(json!({"species":"Elm","kept":true})),
        change(id, 3, patch(json!({"kept":false}), &[])),
        change(id, 3, patch(json!({}), &["kept"])),
        List(RecordQuery {
            filters: vec![equals("kept", json!(true))],
            ..Default::default()
        }),
    ] {
        assert!(db.app_json(op(3, bad)).is_err());
    }
    let updated = db.app_json(op(3, change(id, 3, patch(json!({"species":"Apple"}), &[]))))?;
    assert_eq!(updated["fields"], json!({"species":"Apple"}));
    db.app_json(edit(&app, 5, Restore { version: 2 }))?;
    drop(db);
    let mut db = profile.open()?;
    let restored = db.app_json(op(4, read(id)))?;
    assert_eq!(restored["fields"], json!({"species":"Apple","kept":true}));
    for bad in [
        patch(json!({}), &[]),
        patch(json!({}), &["species"]),
        patch(json!({"kept":false}), &["kept"]),
        patch(json!({"price":"free"}), &[]),
        patch(json!({"price":null}), &[]),
        Change::Purge,
        Change::Restore,
    ] {
        assert!(db.app_json(op(4, change(id, 4, bad))).is_err());
        assert_eq!(db.app_json(op(4, read(id)))?, restored);
    }
    let cleared = db.app_json(op(4, change(id, 4, patch(json!({"price":0}), &["kept"]))))?;
    assert_eq!(cleared["fields"], json!({"species":"Apple","price":0}));
    Ok(())
}

#[test]
fn invalid_targets_roll_back_both_fields_and_links() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let mut doc = catalog();
    doc["collections"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"trees","fields":[
        {"id":"name","label":"Name","required":true,"kind":{"type":"text"}}]}));
    doc["views"].as_array_mut().unwrap().push(json!({"id":"trees","collection":"trees","layout":"list","fields":["name"],"actions":[{"type":"create"}]}));
    let app = published(&mut db, &doc)?;
    let neighbor = published(&mut db, &doc)?;
    let tree = db.app_json(request(&app, 1, "trees", Create(json!({"name":"Pear"}))))?;
    let foreign = run(&mut db, &neighbor, Create(json!({"species":"Plum"})))?;
    let row = run(&mut db, &app, Create(json!({"species":"Elm"})))?;
    let target = field(&row, "id")?;
    assert!(run(&mut db, &neighbor, read(target)).is_err());
    let linked = run(
        &mut db,
        &app,
        Create(json!({"species":"Oak","related":[target]})),
    )?;
    let id = field(&linked, "id")?;
    for invalid in [field(&tree, "id")?, field(&foreign, "id")?, "absent"] {
        assert!(
            run(
                &mut db,
                &app,
                Create(json!({"species":"Fir","related":[invalid]}))
            )
            .is_err()
        );
        let replacement = patch(json!({"species":"Pine","related":[invalid]}), &[]);
        assert!(run(&mut db, &app, change(id, 1, replacement)).is_err());
    }
    drop(db);
    let mut db = profile.open()?;
    assert_eq!(run(&mut db, &app, read(id))?, linked);
    assert_eq!(
        run(&mut db, &app, List(RecordQuery::default()))?["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(run(&mut db, &app, change(target, 1, Change::Delete)).is_err());
    let trashed = run(&mut db, &app, change(id, 1, Change::Delete))?;
    assert!(run(&mut db, &app, change(id, 2, flag())).is_err());
    run(&mut db, &app, change(target, 1, Change::Delete))?;
    assert!(run(&mut db, &app, change(target, 2, Change::Purge)).is_err());
    assert!(run(&mut db, &app, change(id, 2, Change::Restore)).is_err());
    assert_eq!(run(&mut db, &app, read(id))?, trashed);
    run(&mut db, &app, change(target, 2, Change::Restore))?;
    run(&mut db, &app, change(id, 2, Change::Restore))?;
    run(&mut db, &app, change(id, 3, patch(json!({}), &["related"])))?;
    run(&mut db, &app, change(target, 3, Change::Delete))?;
    run(&mut db, &app, change(target, 4, Change::Purge))?;
    assert_eq!(
        run(&mut db, &app, read(id))?["fields"],
        json!({"species":"Oak"})
    );
    Ok(())
}

fn cursor(page: &Value) -> RecordCursor {
    RecordCursor {
        id: page["next"]["id"].as_str().unwrap().into(),
        revision: page["next"]["revision"].as_i64().unwrap(),
    }
}

#[test]
fn pages_keep_ties_and_distinguish_missing_from_zero_in_both_directions() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let app = published(&mut db, &catalog())?;
    let mut expected = vec![];
    for price in [Some(10), Some(0), None, Some(2), Some(0), None, Some(-1)] {
        let mut fields = json!({"species":"Elm","kept":true});
        if let Some(price) = price {
            fields["price"] = json!(price);
        }
        let row = run(&mut db, &app, Create(fields))?;
        expected.push((price, field(&row, "id")?.to_owned()));
    }
    run(&mut db, &app, Create(json!({"species":"Fir","kept":false})))?;
    expected.sort();
    let query = |descending, after| {
        List(RecordQuery {
            sort: Some(RecordSort {
                field: "price".into(),
                descending,
            }),
            filters: vec![equals("kept", json!(true))],
            after,
            limit: Some(2),
            ..Default::default()
        })
    };
    for descending in [false, true] {
        let mut after = None;
        for (i, chunk) in expected.chunks(2).enumerate() {
            let page = run(&mut db, &app, query(descending, after))?;
            let ids: Vec<_> = page["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| item["id"].as_str().unwrap())
                .collect();
            assert_eq!(
                ids,
                chunk.iter().map(|(_, id)| id.as_str()).collect::<Vec<_>>()
            );
            assert_eq!(page["next"].is_null(), i == 3);
            after = (!page["next"].is_null()).then(|| cursor(&page));
        }
        expected.reverse();
    }
    let page = run(&mut db, &app, query(false, None))?;
    run(
        &mut db,
        &app,
        change(&cursor(&page).id, 1, patch(json!({"price":7}), &[])),
    )?;
    assert!(run(&mut db, &app, query(false, Some(cursor(&page)))).is_err());
    for bad in [
        RecordQuery {
            limit: Some(0),
            ..Default::default()
        },
        RecordQuery {
            limit: Some(51),
            ..Default::default()
        },
        RecordQuery {
            filters: vec![equals("price", json!(true))],
            ..Default::default()
        },
        RecordQuery {
            sort: Some(RecordSort {
                field: "related".into(),
                descending: false,
            }),
            ..Default::default()
        },
        RecordQuery {
            filters: vec![equals("unknown", json!(0))],
            ..Default::default()
        },
    ] {
        assert!(run(&mut db, &app, List(bad)).is_err());
    }
    Ok(())
}

#[tokio::test]
async fn store_pages_by_id_and_returns_only_visible_fields() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let app = published(&mut db, &catalog())?;
    let mut ids = vec![];
    for _ in 0..51 {
        let row = run(&mut db, &app, Create(json!({"species":"Fig","price":90})))?;
        ids.push(row["id"].clone());
    }
    ids.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
    let store = Store::new(db);
    let list = |after| {
        request(
            &app,
            1,
            "labels",
            List(RecordQuery {
                after,
                ..Default::default()
            }),
        )
    };
    let page = store.app_json(list(None)).await?;
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 50);
    assert_eq!(items[49]["fields"], json!({"species":"Fig"}));
    assert_eq!(items[49]["id"], ids[49]);
    let last = store.app_json(list(Some(cursor(&page)))).await?;
    assert_eq!(last["items"].as_array().unwrap().len(), 1);
    assert_eq!(last["items"][0]["id"], ids[50]);
    assert!(last["next"].is_null());
    Ok(())
}

#[test]
fn self_reference_survives_restore_and_does_not_block_purge() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let app = published(&mut db, &catalog())?;
    let row = run(&mut db, &app, Create(json!({"species":"Ash"})))?;
    let id = field(&row, "id")?;
    run(
        &mut db,
        &app,
        change(id, 1, patch(json!({"related":[id]}), &[])),
    )?;
    run(&mut db, &app, change(id, 2, Change::Delete))?;
    let live = run(&mut db, &app, change(id, 3, Change::Restore))?;
    assert_eq!(live["fields"]["related"], json!([id]));
    run(&mut db, &app, change(id, 4, Change::Delete))?;
    run(&mut db, &app, change(id, 5, Change::Purge))?;
    assert!(run(&mut db, &app, read(id)).is_err());
    Ok(())
}

#[test]
fn ignored_writes_never_acknowledge_record_changes() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let app = published(&mut db, &catalog())?;
    let create = || Create(json!({"species":"Apple"}));
    let row = run(&mut db, &app, create())?;
    let id = field(&row, "id")?;
    db.0.execute_batch("CREATE TEMP TRIGGER skip_insert BEFORE INSERT ON app_records BEGIN SELECT RAISE(IGNORE); END;
        CREATE TEMP TRIGGER skip_update BEFORE UPDATE ON app_records BEGIN SELECT RAISE(IGNORE); END;
        CREATE TEMP TRIGGER skip_purge BEFORE DELETE ON app_records BEGIN SELECT RAISE(IGNORE); END;")?;
    assert!(run(&mut db, &app, create()).is_err());
    assert!(run(&mut db, &app, change(id, 1, flag())).is_err());
    assert_eq!(run(&mut db, &app, read(id))?, row);
    db.0.execute_batch("DROP TRIGGER skip_update")?;
    let trashed = run(&mut db, &app, change(id, 1, Change::Delete))?;
    assert!(run(&mut db, &app, change(id, 2, Change::Purge)).is_err());
    assert_eq!(run(&mut db, &app, read(id))?, trashed);
    Ok(())
}

#[test]
fn ignored_link_removal_rolls_back_the_edit_and_allows_retry() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let app = published(&mut db, &catalog())?;
    let row = run(&mut db, &app, Create(json!({"species":"Lime"})))?;
    let target = field(&row, "id")?;
    let source = run(
        &mut db,
        &app,
        Create(json!({"species":"Orange","related":[target]})),
    )?;
    let id = field(&source, "id")?;
    let clear = || change(id, 1, patch(json!({}), &["related"]));
    db.0.execute_batch(
        "CREATE TEMP TRIGGER skip_link_removal BEFORE DELETE ON app_record_links
        BEGIN SELECT RAISE(IGNORE); END;",
    )?;
    let result = run(&mut db, &app, clear());
    assert_eq!(
        run(&mut db, &app, read(id))?,
        source,
        "a partial link update changed the record"
    );
    assert!(result.is_err());
    assert!(run(&mut db, &app, change(target, 1, Change::Delete)).is_err());
    db.0.execute_batch("DROP TRIGGER skip_link_removal")?;
    let updated = run(&mut db, &app, clear())?;
    assert_eq!(updated["fields"], json!({"species":"Orange"}));
    run(&mut db, &app, change(target, 1, Change::Delete))?;
    Ok(())
}

#[test]
fn summaries_span_pages_skip_missing_values_and_keep_exact_totals() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let app = published(&mut db, &catalog())?;
    let stats = |filters| Summary {
        field: Some("price".into()),
        filters,
    };
    for _ in 0..51 {
        run(&mut db, &app, Create(json!({"species":"Elm","price":0})))?;
    }
    run(&mut db, &app, Create(json!({"species":"Elm"})))?;
    for price in [i64::MAX, i64::MAX, -1] {
        run(
            &mut db,
            &app,
            Create(json!({"species":"Fir %_","price":price})),
        )?;
    }
    let all = run(&mut db, &app, stats(vec![]))?;
    assert_eq!(all["count"], 55);
    assert_eq!(all["values"], 54);
    assert_eq!(all["sum"], "18446744073709551613");
    assert_eq!(all["min"], -1);
    assert_eq!(all["max"], i64::MAX);
    let filtered = run(
        &mut db,
        &app,
        stats(vec![
            RecordFilter {
                field: "species".into(),
                op: Comparison::Contains,
                value: json!("%_"),
            },
            RecordFilter {
                field: "price".into(),
                op: Comparison::Gt,
                value: json!(-1),
            },
        ]),
    )?;
    assert_eq!(filtered["count"], 2);
    assert_eq!(filtered["sum"], "18446744073709551614");
    let missing = run(&mut db, &app, stats(vec![equals("species", json!("Elm"))]))?;
    assert_eq!(missing["values"], 51);
    assert_eq!(missing["count"], 52);
    assert_eq!(missing["average"], 0.0);
    Ok(())
}
