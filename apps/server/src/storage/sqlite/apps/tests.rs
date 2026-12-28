use super::*;
use crate::storage::{AppChange::*, Operation::*, Store};

mod records;

fn sample(name: &str) -> Value {
    json!({"format":1,"name":name,"collections":[{"id":"plants","fields":[
        {"id":"species","label":"Species","required":true,"kind":{"type":"text"}}
    ]}],"views":[{"id":"catalog","collection":"plants","fields":["species"],"layout":"list","actions":[]}]})
}

fn create_app(doc: &Value) -> Operation {
    CreateApp {
        definition: doc.to_string().into_bytes(),
    }
}
fn edit(id: &str, expected: i64, change: AppChange) -> Operation {
    ChangeApp {
        id: id.into(),
        expected,
        change,
    }
}
fn save(doc: &Value) -> AppChange {
    SaveDraft(doc.to_string().into_bytes())
}
fn read_app(id: &str) -> Operation {
    ReadApp { id: id.into() }
}
fn get_version(id: &str, version: i64) -> Operation {
    ReadAppVersion {
        id: id.into(),
        version,
    }
}
fn versions(id: &str) -> Operation {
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
    assert_eq!(db.execute(Apps { after: None })?, json!([]));
    assert_eq!(db.execute(Threads)?, json!([{"id":"old"}]));
    let row = db.execute(create_app(&sample("Orchard")))?;
    let id = field(&row, "id")?;
    db.execute(edit(id, 1, Publish))?;
    db.0.execute("DELETE FROM threads WHERE id='old'", [])?;
    drop(db);
    let mut db = profile.open()?;
    assert_eq!(db.execute(Threads)?, json!([]));
    assert_eq!(db.execute(read_app(id))?["current"], sample("Orchard"));
    Ok(())
}

#[test]
fn catalog_and_history_page_by_identity_without_loading_definitions() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let doc = sample("Orchard");
    let mut ids = Vec::new();
    for _ in 0..51 {
        ids.push(field(&db.execute(create_app(&doc))?, "id")?.to_owned());
    }
    ids.sort();
    let id = &ids[0];
    db.execute(edit(id, 1, Publish))?;
    db.execute(edit(&ids[1], 1, Publish))?;
    for i in 1..51 {
        db.execute(edit(id, 2 * i, save(&sample(&format!("Orchard {i}")))))?;
        db.execute(edit(id, 2 * i + 1, Publish))?;
    }
    let list = db.execute(Apps { after: None })?;
    let page = list.as_array().unwrap();
    assert_eq!(page.len(), 50);
    assert_eq!(page[0]["name"], "Orchard 50");
    assert_eq!(page[0]["hasDraft"], false);
    assert_eq!(page[49]["id"], ids[49]);
    let rest = db.execute(Apps {
        after: Some(ids[49].clone()),
    })?;
    assert_eq!(rest.as_array().unwrap().len(), 1);
    assert_eq!(rest[0]["id"], ids[50]);
    let changes = db.execute(versions(id))?;
    let page = changes.as_array().unwrap();
    assert_eq!(page.len(), 50);
    assert_eq!(page[0]["version"], 51);
    assert!(page[0]["created"].as_i64().unwrap() > 0);
    assert!(page[0].get("definition").is_none());
    assert_eq!(page[49]["version"], 2);
    let rest = db.execute(AppHistory {
        id: id.clone(),
        before: Some(2),
    })?;
    assert_eq!(rest.as_array().unwrap().len(), 1);
    assert_eq!(rest[0]["version"], 1);
    let neighbor = db.execute(versions(&ids[1]))?;
    assert_eq!(neighbor.as_array().unwrap().len(), 1);
    assert_eq!(neighbor[0]["version"], 1);
    assert_eq!(db.execute(get_version(&ids[1], 1))?, doc);
    assert!(db.execute(get_version(&ids[1], 2)).is_err());
    Ok(())
}

#[test]
fn ignored_create_never_acknowledges_a_missing_app() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    db.0.execute_batch(
        "CREATE TEMP TRIGGER skip_create BEFORE INSERT ON apps
        BEGIN SELECT RAISE(IGNORE); END;",
    )?;
    let response = db.execute(create_app(&sample("Orchard")));
    assert_eq!(db.execute(Apps { after: None })?, json!([]));
    assert!(response.is_err(), "create returned an ID for a missing app");
    Ok(())
}

#[test]
fn stored_definitions_are_checked_again_before_publication() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let row = db.execute(create_app(&sample("Orchard")))?;
    let id = field(&row, "id")?;
    db.execute(edit(id, 1, Publish))?;
    let mut changed = sample("Nursery");
    changed["collections"][0]["fields"][0]["required"] = json!(false);
    db.0.execute(
        "UPDATE apps SET draft=? WHERE id=?",
        params![changed.to_string(), id],
    )?;
    assert!(db.execute(edit(id, 2, Publish)).is_err());
    assert_eq!(db.execute(get_version(id, 1))?, sample("Orchard"));
    assert!(db.execute(get_version(id, 2)).is_err());
    db.0.execute("UPDATE app_versions SET definition='{}' WHERE app=?", [id])?;
    assert!(db.execute(get_version(id, 1)).is_err());
    assert!(db.execute(read_app(id)).is_err());
    Ok(())
}

#[tokio::test]
async fn stale_publisher_cannot_publish_another_editors_draft() -> Result<()> {
    let profile = Profile::new();
    let first = Store::new(profile.open()?);
    let second = Store::new(profile.open()?);
    let row = first.run(create_app(&sample("Seedlings"))).await?;
    let id = field(&row, "id")?;
    let original = second.run(read_app(id)).await?;
    let next = sample("Orchard");
    first.run(edit(id, 1, save(&next))).await?;
    let stale = original["revision"].as_i64().unwrap();
    let _ = second.run(edit(id, stale, Publish)).await;
    let reopened = profile.open()?.execute(read_app(id))?;
    assert_eq!(
        reopened["draft"], next,
        "stale publish consumed the newer draft"
    );
    assert_eq!(reopened["published"], Value::Null);
    assert_eq!(reopened["revision"], 2);
    assert_eq!(second.run(versions(id)).await?, json!([]));
    assert!(second.run(edit(id, stale, Publish)).await.is_err());
    assert!(
        second
            .run(edit(id, stale, save(&sample("Seeds"))))
            .await
            .is_err()
    );
    assert_eq!(first.run(read_app(id)).await?, reopened);
    Ok(())
}

#[test]
fn publish_and_restore_append_versions_without_rewriting_history() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let first = sample("Orchard");
    let created = db.execute(create_app(&first))?;
    let id = field(&created, "id")?;
    let other = db.execute(create_app(&first))?;
    let other_id = field(&other, "id")?;
    assert_ne!(id, other_id);
    let neighboring = db.execute(read_app(other_id))?;
    assert!(db.execute(edit(id, 1, DiscardDraft)).is_err());
    assert_eq!(db.execute(edit(id, 1, Publish))?["published"], 1);
    assert!(db.execute(edit(id, 2, Publish)).is_err());
    let mut second = sample("Nursery");
    let field =
        json!({"id":"favorite","label":"Favorite","required":false,"kind":{"type":"boolean"}});
    second["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(field.clone());
    second["views"][0]["fields"] = json!(["favorite", "species"]);
    db.execute(edit(id, 2, save(&second)))?;
    let draft = db.execute(read_app(id))?;
    assert_eq!(draft["current"], first);
    assert_eq!(draft["draft"], second);
    assert_eq!(draft["published"], 1);
    let list = db.execute(Apps { after: None })?;
    let summary = list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap();
    assert_eq!(summary["name"], "Orchard");
    assert_eq!(summary["hasDraft"], true);
    assert_eq!(summary["created"], draft["created"]);
    assert!(summary.get("draft").is_none());
    drop(db);
    let mut db = profile.open()?;
    assert_eq!(db.execute(read_app(id))?, draft);
    db.execute(edit(id, 3, Publish))?;
    assert!(db.execute(get_version(other_id, 1)).is_err());
    assert!(db.execute(edit(id, 4, Restore { version: 2 })).is_err());
    assert!(db.execute(edit(id, 4, Restore { version: 0 })).is_err());
    db.execute(edit(id, 4, save(&second)))?;
    assert!(db.execute(edit(id, 5, Restore { version: 1 })).is_err());
    assert!(db.execute(edit(id, 4, DiscardDraft)).is_err());
    assert_eq!(db.execute(read_app(id))?["draft"], second);
    db.execute(edit(id, 5, DiscardDraft))?;
    assert!(db.execute(edit(id, 5, Restore { version: 1 })).is_err());
    let result = db.execute(edit(id, 6, Restore { version: 1 }))?;
    assert_eq!(result, json!({"id":id,"revision":7,"published":3}));
    drop(db);
    let mut db = profile.open()?;
    let mut restored = first.clone();
    restored["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(field);
    assert_eq!(db.execute(get_version(id, 1))?, first);
    assert_eq!(db.execute(get_version(id, 2))?, second);
    assert_eq!(db.execute(get_version(id, 3))?, restored);
    let live = db.execute(read_app(id))?;
    assert_eq!(live["current"], restored);
    assert_eq!(live["draft"], Value::Null);
    assert_eq!(live["created"], draft["created"]);
    assert_eq!(db.execute(read_app(other_id))?, neighboring);
    Ok(())
}

#[test]
fn invalid_edits_and_interrupted_publish_leave_the_last_draft_intact() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let mut bad = sample("Nursery");
    bad["script"] = json!("example");
    assert!(db.execute(create_app(&bad)).is_err());
    assert_eq!(db.execute(Apps { after: None })?, json!([]));
    let row = db.execute(create_app(&sample("Orchard")))?;
    let id = field(&row, "id")?;
    db.execute(edit(id, 1, Publish))?;
    db.execute(edit(id, 2, save(&sample("Greenhouse"))))?;
    let saved = db.execute(read_app(id))?;
    let history = db.execute(versions(id))?;
    let mut incompatible = sample("Orchard");
    incompatible["collections"][0]["fields"][0]["kind"] = json!({"type":"integer"});
    for invalid in [save(&bad), save(&incompatible), SaveDraft(b"{".to_vec())] {
        assert!(db.execute(edit(id, 3, invalid)).is_err());
        assert_eq!(db.execute(read_app(id))?, saved);
    }
    db.0.execute_batch(
        "CREATE TEMP TRIGGER stop_publish BEFORE UPDATE ON apps
        WHEN NEW.published = 2 BEGIN SELECT RAISE(ABORT,'interrupted'); END;",
    )?;
    let error = db.execute(edit(id, 3, Publish)).unwrap_err();
    assert!(error.to_string().contains("interrupted"));
    drop(db);
    let mut reopened = profile.open()?;
    assert_eq!(reopened.execute(read_app(id))?, saved);
    assert_eq!(reopened.execute(versions(id))?, history);
    assert!(reopened.execute(get_version(id, 2)).is_err());
    assert_eq!(reopened.execute(edit(id, 3, Publish))?["published"], 2);
    assert_eq!(reopened.execute(get_version(id, 2))?, sample("Greenhouse"));
    Ok(())
}

#[test]
fn app_settings_survive_restart_and_reject_stale_changes() -> Result<()> {
    use crate::storage::app_writes::Policy;
    let profile = Profile::new();
    let mut db = profile.open()?;
    let first = db.execute(create_app(&sample("First")))?;
    let second = db.execute(create_app(&sample("Second")))?;
    let id = field(&first, "id")?;
    let configure = |expected, policy| SetAppSettings {
        app: id.into(),
        expected,
        policy,
    };
    let read = |app: &str| AppSettings { app: app.into() };
    let default = json!({"revision":0,"policy":{"mode":"readOnly"}});
    assert_eq!(db.execute(read(id))?, default);
    let mut other = profile.open()?;
    let saved = db.execute(configure(0, Policy::AgentDecides {}))?;
    assert!(other.execute(configure(0, Policy::FullAuto {})).is_err());
    drop((db, other));
    let mut db = profile.open()?;
    assert_eq!(db.execute(read(id))?, saved);
    assert_eq!(db.execute(read(field(&second, "id")?))?, default);
    db.execute(configure(1, Policy::ReadOnly {}))?;
    assert_eq!(db.execute(read(id))?["revision"], 2);
    assert!(db.execute(read("missing")).is_err());
    Ok(())
}

#[test]
fn recover_drafts_by_revision_after_restart_without_touching_publication() -> Result<()> {
    let profile = Profile::new();
    let mut db = profile.open()?;
    let created = db.execute(create_app(&sample("First")))?;
    let id = field(&created, "id")?;
    let history = || DraftHistory { id: id.into() };
    for revision in 1..=21 {
        db.execute(edit(
            id,
            revision,
            save(&sample(&format!("Edit {revision}"))),
        ))?;
    }
    let before = db.execute(history())?;
    assert_eq!(before.as_array().unwrap().len(), 20);
    assert_eq!(before[0]["revision"], 21);
    assert_eq!(before[19]["name"], "Edit 1");
    drop(db);
    let mut db = profile.open()?;
    let recover = |revision| RecoverDraft { revision };
    assert!(db.execute(edit(id, 22, recover(1))).is_err());
    assert!(db.execute(edit(id, 21, recover(2))).is_err());
    assert_eq!(db.execute(history())?, before);
    db.execute(edit(id, 22, recover(2)))?;
    assert_eq!(db.execute(read_app(id))?["draft"], sample("Edit 1"));
    assert_eq!(db.execute(history())?[0]["revision"], 22);
    db.execute(edit(id, 23, Publish))?;
    db.execute(edit(id, 24, recover(22)))?;
    let app = db.execute(read_app(id))?;
    assert_eq!(app["current"], sample("Edit 1"));
    assert_eq!(app["draft"], sample("Edit 21"));
    assert_eq!(app["published"], 1);
    db.execute(edit(id, 25, DiscardDraft))?;
    assert_eq!(db.execute(history())?[0]["revision"], 25);
    let other = db.execute(create_app(&sample("Other")))?;
    let other = field(&other, "id")?;
    db.execute(edit(other, 1, Publish))?;
    assert!(db.execute(edit(other, 2, recover(1))).is_err());
    Ok(())
}

#[test]
fn checkpoint_and_draft_are_atomic_and_recovery_obeys_published_schema() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let created = db.execute(create_app(&sample("Original")))?;
    let id = field(&created, "id")?;
    let history = || DraftHistory { id: id.into() };
    let mut replacement = sample("Changed");
    replacement["collections"][0]["fields"][0]["kind"]["type"] = json!("integer");
    db.0.execute_batch("CREATE TRIGGER interrupt_edit BEFORE UPDATE ON apps BEGIN SELECT RAISE(ABORT,'interrupted'); END;")?;
    assert!(db.execute(edit(id, 1, save(&replacement))).is_err());
    assert_eq!(db.execute(history())?, json!([]));
    db.0.execute_batch("DROP TRIGGER interrupt_edit;")?;
    db.execute(edit(id, 1, save(&replacement)))?;
    db.execute(edit(id, 2, Publish))?;
    assert!(
        db.execute(edit(id, 3, RecoverDraft { revision: 1 }))
            .is_err()
    );
    assert_eq!(db.execute(read_app(id))?["current"], replacement);
    assert_eq!(db.execute(history())?.as_array().unwrap().len(), 1);
    Ok(())
}
