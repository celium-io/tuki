use super::*;
use crate::storage::{AppChange::*, AppOperation::*, Operation::Threads, Store};

mod records;

fn sample(name: &str) -> Value {
    json!({"format":1,"name":name,"collections":[{"id":"plants","fields":[
        {"id":"species","label":"Species","required":true,"kind":{"type":"text"}}
    ]}],"views":[{"id":"catalog","collection":"plants","fields":["species"],"layout":"list","actions":[]}]})
}

fn create_app(doc: &Value) -> AppOperation {
    CreateApp {
        definition: Definition::parse(doc.to_string().as_bytes()).unwrap(),
    }
}
fn edit(id: &str, expected: i64, change: AppChange) -> AppOperation {
    ChangeApp {
        id: id.into(),
        expected,
        change,
    }
}
fn save(doc: &Value) -> AppChange {
    SaveDraft(Definition::parse(doc.to_string().as_bytes()).unwrap())
}
fn read_app(id: &str) -> AppOperation {
    ReadApp { id: id.into() }
}
fn get_version(id: &str, version: i64) -> AppOperation {
    ReadAppVersion {
        id: id.into(),
        version,
    }
}
fn versions(id: &str) -> AppOperation {
    AppHistory {
        id: id.into(),
        before: None,
    }
}

struct Profile(std::path::PathBuf);
impl Profile {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("{}.sqlite3", Uuid::new_v4())))
    }
    fn open(&self) -> Result<Sqlite> {
        Sqlite::open(&self.0)
    }
}
impl Drop for Profile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[test]
fn existing_profiles_gain_empty_app_storage_and_keep_their_threads() -> Result<()> {
    let profile = Profile::new();
    let old = Connection::open(&profile.0)?;
    old.execute_batch(include_str!("../../001.sql"))?;
    old.execute(
        "INSERT INTO threads VALUES('old',?)",
        [json!({"id":"old"}).to_string()],
    )?;
    drop(old);
    let mut db = profile.open()?;
    assert_eq!(db.app_json(Apps { after: None })?, json!([]));
    assert_eq!(db.execute(Threads)?, json!([{"id":"old"}]));
    let row = db.app_json(create_app(&sample("Orchard")))?;
    let id = field(&row, "id")?;
    db.app_json(edit(id, 1, Publish))?;
    db.0.execute("DELETE FROM threads WHERE id='old'", [])?;
    drop(db);
    let mut db = profile.open()?;
    assert_eq!(db.execute(Threads)?, json!([]));
    assert_eq!(db.app_json(read_app(id))?["current"], sample("Orchard"));
    Ok(())
}

#[test]
fn catalog_and_history_page_by_identity_without_loading_definitions() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let doc = sample("Orchard");
    let mut ids = Vec::new();
    for _ in 0..51 {
        ids.push(field(&db.app_json(create_app(&doc))?, "id")?.to_owned());
    }
    ids.sort();
    let id = &ids[0];
    db.app_json(edit(id, 1, Publish))?;
    db.app_json(edit(&ids[1], 1, Publish))?;
    for i in 1..51 {
        db.app_json(edit(id, 2 * i, save(&sample(&format!("Orchard {i}")))))?;
        db.app_json(edit(id, 2 * i + 1, Publish))?;
    }
    let list = db.app_json(Apps { after: None })?;
    let page = list.as_array().unwrap();
    assert_eq!(page.len(), 50);
    assert_eq!(page[0]["name"], "Orchard 50");
    assert_eq!(page[0]["hasDraft"], false);
    assert_eq!(page[49]["id"], ids[49]);
    let rest = db.app_json(Apps {
        after: Some(ids[49].clone()),
    })?;
    assert_eq!(rest.as_array().unwrap().len(), 1);
    assert_eq!(rest[0]["id"], ids[50]);
    let changes = db.app_json(versions(id))?;
    let page = changes.as_array().unwrap();
    assert_eq!(page.len(), 50);
    assert_eq!(page[0]["version"], 51);
    assert!(page[0]["created"].as_i64().unwrap() > 0);
    assert!(page[0].get("definition").is_none());
    assert_eq!(page[49]["version"], 2);
    let rest = db.app_json(AppHistory {
        id: id.clone(),
        before: Some(2),
    })?;
    assert_eq!(rest.as_array().unwrap().len(), 1);
    assert_eq!(rest[0]["version"], 1);
    let neighbor = db.app_json(versions(&ids[1]))?;
    assert_eq!(neighbor.as_array().unwrap().len(), 1);
    assert_eq!(neighbor[0]["version"], 1);
    assert_eq!(db.app_json(get_version(&ids[1], 1))?, doc);
    assert!(db.app_json(get_version(&ids[1], 2)).is_err());
    Ok(())
}

#[test]
fn ignored_create_never_acknowledges_a_missing_app() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    db.0.execute_batch(
        "CREATE TEMP TRIGGER skip_create BEFORE INSERT ON apps
        BEGIN SELECT RAISE(IGNORE); END;",
    )?;
    let response = db.app_json(create_app(&sample("Orchard")));
    assert_eq!(db.app_json(Apps { after: None })?, json!([]));
    assert!(response.is_err(), "create returned an ID for a missing app");
    Ok(())
}

#[test]
fn damaged_design_metadata_does_not_hide_neighboring_apps() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let row = db.app_json(create_app(&sample("Orchard")))?;
    let id = field(&row, "id")?;
    db.app_json(edit(id, 1, Publish))?;
    db.app_json(create_app(&sample("Nursery")))?;
    for draft in [
        "{",
        r#"{"name":42,"collections":[{"fields":[{"label":{}}]}]}"#,
    ] {
        db.0.execute(
            "UPDATE app_versions SET definition=? WHERE app=?",
            params![draft, id],
        )?;
        db.0.execute("UPDATE apps SET draft=? WHERE id=?", params![draft, id])?;
        let list = db.app_json(Apps { after: None })?;
        let rows = list.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        let bad = rows.iter().find(|row| row["id"] == id).unwrap();
        assert_eq!(bad["hasDraft"], true);
        assert_eq!(bad["draftName"], Value::Null);
        assert_eq!(bad["fieldLabels"], json!([]));
        let other = rows.iter().find(|row| row["id"] != id).unwrap();
        assert_eq!(other["draftName"], "Nursery");
        assert_eq!(other["fieldLabels"], json!(["Species"]));
        assert!(db.app_json(read_app(id)).is_err());
    }
    Ok(())
}

#[test]
fn stored_definitions_are_checked_again_before_publication() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let row = db.app_json(create_app(&sample("Orchard")))?;
    let id = field(&row, "id")?;
    db.app_json(edit(id, 1, Publish))?;
    let mut changed = sample("Nursery");
    changed["collections"][0]["fields"][0]["required"] = json!(false);
    db.0.execute(
        "UPDATE apps SET draft=? WHERE id=?",
        params![changed.to_string(), id],
    )?;
    assert!(db.app_json(edit(id, 2, Publish)).is_err());
    assert_eq!(db.app_json(get_version(id, 1))?, sample("Orchard"));
    assert!(db.app_json(get_version(id, 2)).is_err());
    db.0.execute("UPDATE app_versions SET definition='{}' WHERE app=?", [id])?;
    assert!(db.app_json(get_version(id, 1)).is_err());
    assert!(db.app_json(read_app(id)).is_err());
    Ok(())
}

#[tokio::test]
async fn stale_publisher_cannot_publish_another_editors_draft() -> Result<()> {
    let profile = Profile::new();
    let first = Store::new(profile.open()?);
    let second = Store::new(profile.open()?);
    let row = first.app_json(create_app(&sample("Seedlings"))).await?;
    let id = field(&row, "id")?;
    let original = second.app_json(read_app(id)).await?;
    let next = sample("Orchard");
    first.app_json(edit(id, 1, save(&next))).await?;
    let stale = original["revision"].as_i64().unwrap();
    let _ = second.app_json(edit(id, stale, Publish)).await;
    let reopened = profile.open()?.app_json(read_app(id))?;
    assert_eq!(
        reopened["draft"], next,
        "stale publish consumed the newer draft"
    );
    assert_eq!(reopened["published"], Value::Null);
    assert_eq!(reopened["revision"], 2);
    assert_eq!(second.app_json(versions(id)).await?, json!([]));
    assert!(second.app_json(edit(id, stale, Publish)).await.is_err());
    assert!(
        second
            .app_json(edit(id, stale, save(&sample("Seeds"))))
            .await
            .is_err()
    );
    assert_eq!(first.app_json(read_app(id)).await?, reopened);
    Ok(())
}

#[test]
fn publish_and_restore_append_versions_without_rewriting_history() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let first = sample("Orchard");
    let created = db.app_json(create_app(&first))?;
    let id = field(&created, "id")?;
    let other = db.app_json(create_app(&first))?;
    let other_id = field(&other, "id")?;
    assert_ne!(id, other_id);
    let neighboring = db.app_json(read_app(other_id))?;
    assert!(db.app_json(edit(id, 1, DiscardDraft)).is_err());
    assert_eq!(db.app_json(edit(id, 1, Publish))?["published"], 1);
    assert!(db.app_json(edit(id, 2, Publish)).is_err());
    let mut second = sample("Nursery");
    let field =
        json!({"id":"favorite","label":"Favorite","required":false,"kind":{"type":"boolean"}});
    second["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(field.clone());
    second["views"][0]["fields"] = json!(["favorite", "species"]);
    db.app_json(edit(id, 2, save(&second)))?;
    let draft = db.app_json(read_app(id))?;
    assert_eq!(draft["current"], first);
    assert_eq!(draft["draft"], second);
    assert_eq!(draft["published"], 1);
    let list = db.app_json(Apps { after: None })?;
    let summary = list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap();
    assert_eq!(summary["name"], "Orchard");
    assert_eq!(summary["hasDraft"], true);
    assert_eq!(summary["draftName"], "Nursery");
    assert_eq!(summary["fieldLabels"], json!(["Species"]));
    assert_eq!(summary["created"], draft["created"]);
    assert!(summary.get("draft").is_none());
    drop(db);
    let mut db = profile.open()?;
    assert_eq!(db.app_json(read_app(id))?, draft);
    db.app_json(edit(id, 3, Publish))?;
    assert!(db.app_json(get_version(other_id, 1)).is_err());
    assert!(db.app_json(edit(id, 4, Restore { version: 2 })).is_err());
    assert!(db.app_json(edit(id, 4, Restore { version: 0 })).is_err());
    db.app_json(edit(id, 4, save(&second)))?;
    assert!(db.app_json(edit(id, 5, Restore { version: 1 })).is_err());
    assert!(db.app_json(edit(id, 4, DiscardDraft)).is_err());
    assert_eq!(db.app_json(read_app(id))?["draft"], second);
    db.app_json(edit(id, 5, DiscardDraft))?;
    assert!(db.app_json(edit(id, 5, Restore { version: 1 })).is_err());
    let result = db.app_json(edit(id, 6, Restore { version: 1 }))?;
    assert_eq!(result, json!({"id":id,"revision":7,"published":3}));
    drop(db);
    let mut db = profile.open()?;
    let mut restored = first.clone();
    restored["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(field);
    assert_eq!(db.app_json(get_version(id, 1))?, first);
    assert_eq!(db.app_json(get_version(id, 2))?, second);
    assert_eq!(db.app_json(get_version(id, 3))?, restored);
    let live = db.app_json(read_app(id))?;
    assert_eq!(live["current"], restored);
    assert_eq!(live["draft"], Value::Null);
    assert_eq!(live["created"], draft["created"]);
    assert_eq!(db.app_json(read_app(other_id))?, neighboring);
    Ok(())
}

#[test]
fn invalid_edits_and_interrupted_publish_leave_the_last_draft_intact() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let mut bad = sample("Nursery");
    bad["script"] = json!("example");
    assert!(Definition::parse(bad.to_string().as_bytes()).is_err());
    assert_eq!(db.app_json(Apps { after: None })?, json!([]));
    let row = db.app_json(create_app(&sample("Orchard")))?;
    let id = field(&row, "id")?;
    db.app_json(edit(id, 1, Publish))?;
    db.app_json(edit(id, 2, save(&sample("Greenhouse"))))?;
    let saved = db.app_json(read_app(id))?;
    let history = db.app_json(versions(id))?;
    let mut incompatible = sample("Orchard");
    incompatible["collections"][0]["fields"][0]["kind"] = json!({"type":"integer"});
    for invalid in [bad.to_string(), incompatible.to_string(), "{".into()] {
        let result = Definition::parse(invalid.as_bytes())
            .map_err(Into::into)
            .and_then(|draft| db.app_json(edit(id, 3, SaveDraft(draft))));
        assert!(result.is_err());
        assert_eq!(db.app_json(read_app(id))?, saved);
    }
    db.0.execute_batch(
        "CREATE TEMP TRIGGER stop_publish BEFORE UPDATE ON apps
        WHEN NEW.published = 2 BEGIN SELECT RAISE(ABORT,'interrupted'); END;",
    )?;
    let error = db.app_json(edit(id, 3, Publish)).unwrap_err();
    assert!(error.to_string().contains("interrupted"));
    drop(db);
    let mut reopened = profile.open()?;
    assert_eq!(reopened.app_json(read_app(id))?, saved);
    assert_eq!(reopened.app_json(versions(id))?, history);
    assert!(reopened.app_json(get_version(id, 2)).is_err());
    assert_eq!(reopened.app_json(edit(id, 3, Publish))?["published"], 2);
    assert_eq!(reopened.app_json(get_version(id, 2))?, sample("Greenhouse"));
    Ok(())
}

#[test]
fn app_settings_survive_restart_and_reject_stale_changes() -> Result<()> {
    use crate::storage::app_writes::Policy;
    let profile = Profile::new();
    let mut db = profile.open()?;
    let first = db.app_json(create_app(&sample("First")))?;
    let second = db.app_json(create_app(&sample("Second")))?;
    let id = field(&first, "id")?;
    let configure = |expected, policy| SetAppSettings {
        app: id.into(),
        expected,
        policy,
    };
    let read = |app: &str| AppSettings { app: app.into() };
    let default = json!({"revision":0,"policy":{"mode":"readOnly"}});
    assert_eq!(db.app_json(read(id))?, default);
    let mut other = profile.open()?;
    let saved = db.app_json(configure(0, Policy::AgentDecides {}))?;
    assert!(other.app_json(configure(0, Policy::FullAuto {})).is_err());
    drop((db, other));
    let mut db = profile.open()?;
    assert_eq!(db.app_json(read(id))?, saved);
    assert_eq!(db.app_json(read(field(&second, "id")?))?, default);
    db.app_json(configure(1, Policy::ReadOnly {}))?;
    assert_eq!(db.app_json(read(id))?["revision"], 2);
    assert!(db.app_json(read("missing")).is_err());
    Ok(())
}

#[test]
fn recover_drafts_by_revision_after_restart_without_touching_publication() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let created = db.app_json(create_app(&sample("First")))?;
    let id = field(&created, "id")?;
    let history = || DraftHistory { id: id.into() };
    for revision in 1..=21 {
        db.app_json(edit(
            id,
            revision,
            save(&sample(&format!("Edit {revision}"))),
        ))?;
    }
    let before = db.app_json(history())?;
    assert_eq!(before.as_array().unwrap().len(), 20);
    assert_eq!(before[0]["revision"], 21);
    assert_eq!(before[19]["name"], "Edit 1");
    drop(db);
    let mut db = profile.open()?;
    let recover = |revision| RecoverDraft { revision };
    assert!(db.app_json(edit(id, 22, recover(1))).is_err());
    assert!(db.app_json(edit(id, 21, recover(2))).is_err());
    assert_eq!(db.app_json(history())?, before);
    db.app_json(edit(id, 22, recover(2)))?;
    assert_eq!(db.app_json(read_app(id))?["draft"], sample("Edit 1"));
    assert_eq!(db.app_json(history())?[0]["revision"], 22);
    db.app_json(edit(id, 23, Publish))?;
    db.app_json(edit(id, 24, recover(22)))?;
    let app = db.app_json(read_app(id))?;
    assert_eq!(app["current"], sample("Edit 1"));
    assert_eq!(app["draft"], sample("Edit 21"));
    assert_eq!(app["published"], 1);
    db.app_json(edit(id, 25, DiscardDraft))?;
    assert_eq!(db.app_json(history())?[0]["revision"], 25);
    let other = db.app_json(create_app(&sample("Other")))?;
    let other = field(&other, "id")?;
    db.app_json(edit(other, 1, Publish))?;
    assert!(db.app_json(edit(other, 2, recover(1))).is_err());
    Ok(())
}

#[test]
fn checkpoint_and_draft_are_atomic_and_recovery_obeys_published_schema() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let created = db.app_json(create_app(&sample("Original")))?;
    let id = field(&created, "id")?;
    let history = || DraftHistory { id: id.into() };
    let mut replacement = sample("Changed");
    replacement["collections"][0]["fields"][0]["kind"]["type"] = json!("integer");
    db.0.execute_batch("CREATE TRIGGER interrupt_edit BEFORE UPDATE ON apps BEGIN SELECT RAISE(ABORT,'interrupted'); END;")?;
    assert!(db.app_json(edit(id, 1, save(&replacement))).is_err());
    assert_eq!(db.app_json(history())?, json!([]));
    db.0.execute_batch("DROP TRIGGER interrupt_edit;")?;
    db.app_json(edit(id, 1, save(&replacement)))?;
    db.app_json(edit(id, 2, Publish))?;
    assert!(
        db.app_json(edit(id, 3, RecoverDraft { revision: 1 }))
            .is_err()
    );
    assert_eq!(db.app_json(read_app(id))?["current"], replacement);
    assert_eq!(db.app_json(history())?.as_array().unwrap().len(), 1);
    Ok(())
}

#[test]
fn prompt_context_stops_at_the_first_exchange_over_budget_without_truncating_the_page() -> Result<()>
{
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let app = db.app_json(create_app(&sample("Orchard")))?;
    let id = field(&app, "id")?;
    db.app_json(edit(id, 1, Publish))?;
    for answer in [
        "Earlier".to_owned(),
        "x".repeat(12_000),
        "Latest".to_owned(),
    ] {
        db.app(SaveAppExchange {
            app: id.into(),
            published: 1,
            exchange: AppExchange {
                conversation: None,
                id: Uuid::new_v4().to_string(),
                question: "Which tree?".into(),
                answer,
                agent: "Example".into(),
                model: "Basic".into(),
                selected: 0,
                scope: tuki_protocol::AppScope::WholeApp,
                result: tuki_protocol::AppChatResult::Answer {},
            },
        })?;
    }
    let mut history = |revision| -> Result<Vec<AppExchange>> {
        let AppResult::Chat { history, .. } = db.app(Chat {
            conversation: None,
            target: tuki_protocol::AppTarget {
                app: id.into(),
                published: 1,
                view: "catalog".into(),
            },
            before: None,
            selection: Vec::new(),
            revision,
        })?
        else {
            panic!("Missing chat")
        };
        Ok(history)
    };
    let recent = history(Some(0))?;
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].answer, "Latest");
    assert_eq!(history(None)?.len(), 3);
    Ok(())
}
