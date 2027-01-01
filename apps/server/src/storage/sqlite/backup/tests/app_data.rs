use super::*;
use crate::storage::{AppChange, AppOperation, AppOperation::*, RecordChange, RecordOperation};

fn definition(name: &str) -> Value {
    json!({"format":1,"name":name,"collections":[{"id":"books","fields":[
        {"id":"title","label":"Title","required":true,"kind":{"type":"text"}},
        {"id":"related","label":"Related","required":false,"kind":{"type":"references","collection":"books"}}
    ]}],"views":[{"id":"shelf","collection":"books","layout":"list","fields":["title","related"],
        "actions":[{"type":"create"},{"type":"edit"},{"type":"delete"},{"type":"purge"}]}]})
}

fn checked(doc: &Value) -> crate::app_definition::Definition {
    crate::app_definition::Definition::parse(doc.to_string().as_bytes()).unwrap()
}

fn draft(db: &mut Sqlite, name: &str) -> Result<String> {
    let result = db.app_json(CreateApp {
        definition: checked(&definition(name)),
    })?;
    Ok(field(&result, "id")?.into())
}
fn change(app: &str, expected: i64, change: AppChange) -> AppOperation {
    ChangeApp {
        id: app.into(),
        expected,
        change,
    }
}
fn record(app: &str, published: i64, operation: RecordOperation) -> AppOperation {
    Records {
        app: app.into(),
        published,
        view: "shelf".into(),
        operation,
    }
}
fn edit(app: &str, version: i64, id: &str, expected: i64, change: RecordChange) -> AppOperation {
    record(
        app,
        version,
        RecordOperation::Change {
            id: id.into(),
            expected,
            change,
        },
    )
}
fn get(app: &str, version: i64, id: &str) -> AppOperation {
    record(app, version, RecordOperation::Read { id: id.into() })
}
fn pair(db: &mut Sqlite) -> Result<(String, String, String)> {
    let app = draft(db, "Library")?;
    db.app_json(change(&app, 1, AppChange::Publish))?;
    let target = db.app_json(record(
        &app,
        1,
        RecordOperation::Create(json!({"title":"Orchards"})),
    ))?;
    let target = field(&target, "id")?;
    let source = db.app_json(record(
        &app,
        1,
        RecordOperation::Create(json!({"title":"Flowers","related":[target]})),
    ))?;
    Ok((app, field(&source, "id")?.into(), target.into()))
}
fn open_copy(path: &Path, dir: &Fixture) -> Result<Sqlite> {
    let (_, review) = read(path, &mut |_| Ok(()))?;
    let result = restore(path, field(&review, "digest")?, &dir.0)?;
    Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))
}

#[test]
fn restoring_records_does_not_reactivate_external_sources() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let (app, record, _) = pair(&mut db)?;
    let state = json!({"revision":"scheduled","next":1,"checked":0,"status":"",
        "source":{"url":"https://example.org/books.json","key":"id",
            "columns":{"title":"title"},"refresh":"daily"}});
    db.0.execute(
        "INSERT INTO app_sources VALUES(?,'shelf','books',?,1)",
        params![app, state.to_string()],
    )?;
    db.0.execute(
        "INSERT INTO app_source_rows VALUES(?,'shelf',zeroblob(32),?,zeroblob(32))",
        params![app, record],
    )?;
    let path = dir.0.join("books.tuki");
    export(&dir.0, &path)?;
    let mut copy = open_copy(&path, &dir)?;
    assert_eq!(
        copy.app_json(get(&app, 1, &record))?,
        db.app_json(get(&app, 1, &record))?
    );
    let counts = |profile: &Sqlite| {
        profile.0.query_row(
            "SELECT (SELECT count(*) FROM app_sources),(SELECT count(*) FROM app_source_rows)",
            [],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )
    };
    assert_eq!(counts(&db)?, (1, 1));
    assert_eq!(counts(&copy)?, (0, 0));
    Ok(())
}

#[test]
fn restored_links_protect_their_targets() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let (app, source, target) = pair(&mut db)?;
    db.app_json(SetAppSettings {
        app: app.clone(),
        expected: 0,
        policy: crate::storage::app_writes::Policy::FullAuto {},
    })?;
    let conversation = uuid::Uuid::new_v4().to_string();
    for (chat, answer) in [(None, "One."), (Some(conversation.clone()), "Two.")] {
        db.app_json(SaveAppExchange {
            app: app.clone(),
            published: 1,
            exchange: serde_json::from_value(json!({
                "id": uuid::Uuid::new_v4().to_string(),
                "conversation": chat,
                "question": "How many?", "answer": answer,
                "agent": "Example", "model": "Basic",
                "selected": 0, "scope": "wholeApp", "result": {"type": "answer"}
            }))?,
        })?;
    }
    let path = dir.0.join("library.tuki");
    export(&dir.0, &path)?;
    let mut copy = open_copy(&path, &dir)?;
    for (conversation, answer) in [(None, "One."), (Some(conversation), "Two.")] {
        let page = copy.app_json(Chat {
            conversation,
            target: tuki_protocol::AppTarget {
                app: app.clone(),
                published: 1,
                view: "shelf".into(),
            },
            before: None,
            selection: vec![],
            revision: None,
        })?;
        assert_eq!(page["history"].as_array().unwrap().len(), 1);
        assert_eq!(page["history"][0]["answer"], answer);
    }
    assert_eq!(
        copy.app_json(AppSettings { app: app.clone() })?["policy"]["mode"],
        "readOnly"
    );
    assert_eq!(
        db.app_json(AppSettings { app: app.clone() })?["policy"]["mode"],
        "fullAuto"
    );
    assert_eq!(
        copy.app_json(get(&app, 1, &source))?,
        db.app_json(get(&app, 1, &source))?
    );
    let delete = || edit(&app, 1, &target, 1, RecordChange::Delete);
    let result = copy.app_json(delete());
    assert_eq!(
        copy.app_json(get(&app, 1, &target))?["trashed"],
        false,
        "lost the restored reference"
    );
    assert!(result.is_err());
    copy.app_json(edit(&app, 1, &source, 1, RecordChange::Delete))?;
    copy.app_json(delete())?;
    assert_eq!(db.app_json(get(&app, 1, &target))?["trashed"], false);
    Ok(())
}

#[test]
fn full_restore_preserves_drafts_history_hidden_fields_and_the_bin() -> Result<()> {
    let (dir, mut db, thread) = legacy()?;
    let (app, source, target) = pair(&mut db)?;
    let unpublished = draft(&mut db, "Reading list")?;
    let mut expanded = definition("New library");
    expanded["collections"][0]["fields"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"saved","label":"Saved","required":false,"kind":{"type":"boolean"}}));
    expanded["views"][0]["fields"] = json!(["title", "related", "saved"]);
    expanded["views"][0]["actions"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"toggle","field":"saved"}));
    let save = || AppChange::SaveDraft(checked(&expanded));
    db.app_json(change(&app, 2, save()))?;
    db.app_json(change(&app, 3, AppChange::Publish))?;
    db.app_json(edit(
        &app,
        2,
        &source,
        1,
        RecordChange::SetFlag {
            field: "saved".into(),
            value: true,
        },
    ))?;
    db.app_json(change(&app, 4, AppChange::Restore { version: 1 }))?;
    db.app_json(change(&app, 5, save()))?;
    db.app_json(edit(&app, 3, &source, 2, RecordChange::Delete))?;
    db.app_json(edit(&app, 3, &target, 1, RecordChange::Delete))?;
    let gone = db.app_json(record(
        &app,
        3,
        RecordOperation::Create(json!({"title":"Purged title"})),
    ))?;
    let gone = field(&gone, "id")?;
    db.app_json(edit(&app, 3, gone, 1, RecordChange::Delete))?;
    db.app_json(edit(&app, 3, gone, 2, RecordChange::Purge))?;
    let path = dir.0.join("books.tuki");
    let report = export(&dir.0, &path)?;
    assert_eq!(report["threads"], 1);
    let text = fs::read_to_string(&path)?;
    assert!(text.starts_with("TUKI-BACKUP 4 "));
    assert!(!text.contains("Purged title") && !text.contains(gone));
    let mut copy = open_copy(&path, &dir)?;
    assert_eq!(copy.execute(Threads)?[0]["id"], thread);
    for id in [&app, &unpublished] {
        let read_app = || ReadApp { id: id.clone() };
        assert_eq!(copy.app_json(read_app())?, db.app_json(read_app())?);
    }
    let history = || AppHistory {
        id: app.clone(),
        before: None,
    };
    assert_eq!(copy.app_json(history())?, db.app_json(history())?);
    for version in 1..=3 {
        let old = || ReadAppVersion {
            id: app.clone(),
            version,
        };
        assert_eq!(copy.app_json(old())?, db.app_json(old())?);
    }
    assert_eq!(
        copy.app_json(get(&app, 3, &source))?,
        db.app_json(get(&app, 3, &source))?
    );
    assert!(
        copy.app_json(edit(&app, 3, &target, 2, RecordChange::Purge))
            .is_err()
    );
    assert!(
        copy.app_json(edit(&app, 3, &source, 3, RecordChange::Restore))
            .is_err()
    );
    copy.app_json(edit(&app, 3, &target, 2, RecordChange::Restore))?;
    copy.app_json(edit(&app, 3, &source, 3, RecordChange::Restore))?;
    copy.app_json(change(&app, 6, AppChange::Publish))?;
    let item = copy.app_json(get(&app, 4, &source))?;
    assert_eq!(item["revision"], 4);
    assert_eq!(
        item["fields"],
        json!({"title":"Flowers","saved":true,"related":[target]})
    );
    Ok(())
}

fn write_stream(path: &Path, lines: &[Value]) -> Result<String> {
    let mut bytes = Vec::new();
    for line in lines {
        serde_json::to_writer(&mut bytes, line)?;
        bytes.push(b'\n');
    }
    let hash = digest(&bytes);
    fs::write(
        path,
        [format!("TUKI-BACKUP 4 {hash}\n").as_bytes(), &bytes].concat(),
    )?;
    Ok(hash)
}

#[test]
fn review_and_restore_reject_forged_app_data_even_with_a_new_checksum() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let (app, source, target) = pair(&mut db)?;
    db.app_json(change(
        &app,
        2,
        AppChange::SaveDraft(checked(&definition("Pending"))),
    ))?;
    db.app_json(change(
        &app,
        3,
        AppChange::SaveDraft(checked(&definition("Revised"))),
    ))?;
    let path = dir.0.join("invalid.tuki");
    let report = export(&dir.0, &path)?;
    let mut lines: Vec<Value> = fs::read_to_string(&path)?
        .lines()
        .skip(1)
        .map(serde_json::from_str)
        .collect::<std::result::Result<_, _>>()?;
    let find = |key: &str, val: &str| lines.iter().position(|line| line[key] == val).unwrap();
    let checkpoint = find("type", "checkpoint");
    let header = find("type", "app");
    let version = find("type", "version");
    let first = find("id", &source);
    let second = find("id", &target);
    assert_eq!(write_stream(&path, &lines)?, report["digest"]);
    let baseline = fs::read_dir(&dir.0)?.count();
    let reject = |changed: &[Value]| -> Result<()> {
        let hash = write_stream(&path, changed)?;
        assert!(
            read(&path, &mut |_| Ok(())).is_err(),
            "review accepted forged app data"
        );
        assert!(
            restore(&path, &hash, &dir.0).is_err(),
            "restored forged app data"
        );
        assert_eq!(fs::read_dir(&dir.0)?.count(), baseline);
        Ok(())
    };
    for (index, key, value) in [
        (header, "checkpoints", json!(0)),
        (header, "checkpoints", json!(21)),
        (checkpoint, "app", json!(Uuid::new_v4().to_string())),
        (checkpoint, "revision", json!(4)),
        (checkpoint, "definition", json!({"script":"invalid"})),
        (header, "published", json!(2)),
        (header, "revision", json!(1)),
        (header, "revision", json!(i64::MAX)),
        (header, "revision", json!(2)),
        (header, "records", json!(-1)),
        (header, "draft", json!({"script":"invalid"})),
        (header, "name", json!("Wrong name")),
        (version, "version", json!(2)),
        (version, "app", json!(Uuid::new_v4().to_string())),
        (
            version,
            "definition",
            json!({"format":1,"script":"invalid"}),
        ),
        (first, "data", json!({"title":false})),
        (first, "collection", json!("unknown")),
        (
            first,
            "data",
            json!({"title":"Unknown","related":[Uuid::new_v4().to_string()]}),
        ),
        (first, "app", json!(Uuid::new_v4().to_string())),
        (first, "id", json!(target)),
        (first, "command", json!("unexpected")),
        (first, "revision", json!(0)),
        (first, "revision", json!(i64::MAX)),
    ] {
        let mut changed = lines.clone();
        changed[index][key] = value;
        reject(&changed)?;
    }
    let mut impossible = lines.clone();
    impossible[header]["revision"] = json!(3);
    impossible[checkpoint]["revision"] = json!(1);
    reject(&impossible)?;
    let mut incompatible = lines.clone();
    incompatible[header]["draft"]["collections"][0]["fields"][0]["required"] = json!(false);
    reject(&incompatible)?;
    let mut trashed = lines.clone();
    trashed[second]["trashed"] = json!(true);
    trashed[second]["revision"] = json!(2);
    reject(&trashed)?;
    lines[first]["data"]["title"] = json!("changed after review");
    let hash = write_stream(&path, &lines)?;
    assert!(read(&path, &mut |_| Ok(())).is_ok());
    assert!(restore(&path, field(&report, "digest")?, &dir.0).is_err());
    assert_eq!(fs::read_dir(&dir.0)?.count(), baseline);
    let bytes = fs::read(&path)?;
    fs::write(&path, &bytes[..bytes.len() - 1])?;
    assert!(restore(&path, &hash, &dir.0).is_err());
    assert_eq!(fs::read_dir(&dir.0)?.count(), baseline);
    Ok(())
}

#[test]
fn old_profiles_export_without_migrating_the_source() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    db.0.execute_batch(
        "DROP TABLE app_checkpoints; DROP TABLE app_record_links; DROP TABLE app_records;",
    )?;
    let id = draft(&mut db, "Draft")?;
    let path = dir.0.join("draft.tuki");
    export(&dir.0, &path)?;
    let mut copy = open_copy(&path, &dir)?;
    assert_eq!(
        copy.app_json(ReadApp { id: id.clone() })?,
        db.app_json(ReadApp { id })?
    );
    assert!(db.0.prepare("SELECT * FROM app_records").is_err());
    db.0.execute_batch("DELETE FROM apps; DROP TABLE app_versions; DROP TABLE apps;")?;
    let path = dir.0.join("legacy.tuki");
    assert!(
        export(&dir.0, &path).is_err(),
        "orphaned chat table ignored"
    );
    db.0.execute_batch("DROP TABLE app_exchanges;")?;
    export(&dir.0, &path)?;
    assert!(fs::read_to_string(&path)?.starts_with("TUKI-BACKUP 2 "));
    assert!(db.0.prepare("SELECT * FROM apps").is_err());
    assert_eq!(
        open_copy(&path, &dir)?.app_json(Apps { after: None })?,
        json!([])
    );
    Ok(())
}

#[test]
fn app_text_uses_the_same_credential_and_private_link_checks_as_conversations() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let (app, _, _) = pair(&mut db)?;
    let value = format!("tuki_secret_{}", Uuid::new_v4());
    let item = db.app_json(record(
        &app,
        1,
        RecordOperation::Create(json!({"title":value})),
    ))?;
    let path = dir.0.join("private.tuki");
    export(&dir.0, &path)?;
    let bytes = fs::read_to_string(&path)?;
    assert!(!bytes.contains(&value));
    let copy = open_copy(&path, &dir)?.app_json(get(&app, 1, field(&item, "id")?))?;
    assert_eq!(copy["fields"]["title"], "[credential hidden]");
    let stamp = crate::backups::identity(&path)?;
    fs::write(
        dir.0.join("running.json"),
        r#"{"clientToken":"private-link-example"}"#,
    )?;
    db.app_json(record(
        &app,
        1,
        RecordOperation::Create(json!({"title":"private-link-example"})),
    ))?;
    assert!(crate::backups::publish(&dir.0, &path, Some(&stamp)).is_err());
    assert_eq!(fs::read_to_string(&path)?, bytes);
    assert!(
        !fs::read_dir(&dir.0)?
            .flatten()
            .any(|entry| entry.path().extension().is_some_and(|s| s == "partial"))
    );
    Ok(())
}

#[test]
fn a_late_write_failure_rolls_back_apps_and_conversations_together() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let (app, _, _) = pair(&mut db)?;
    for (revision, title) in [(2, "Earlier"), (3, "Later")] {
        db.app_json(change(
            &app,
            revision,
            AppChange::SaveDraft(checked(&definition(title))),
        ))?;
    }
    assert_eq!(
        db.app_json(DraftHistory { id: app })?
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let path = dir.0.join("rollback.tuki");
    export(&dir.0, &path)?;
    let mut target = Sqlite::open(Path::new(":memory:"))?;
    target.0.execute_batch(
        "CREATE TRIGGER fail BEFORE INSERT ON usage BEGIN SELECT RAISE(ABORT, 'full'); END;",
    )?;
    let result = import(&mut target, |write, apps| {
        let (backup, _) = crate::backups::read_into(&path, write, Some(apps))?;
        Ok(backup)
    });
    assert!(result.unwrap_err().to_string().contains("full"));
    for table in [
        "apps",
        "app_versions",
        "app_checkpoints",
        "app_records",
        "app_record_links",
        "threads",
        "entries",
    ] {
        let count: i64 = target
            .0
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))?;
        assert_eq!(count, 0, "partial import in {table}");
    }
    Ok(())
}

#[test]
fn app_data_does_not_make_an_incomplete_workspace_valid() -> Result<()> {
    let dir = Fixture(std::env::temp_dir().join(Uuid::new_v4().to_string()));
    fs::create_dir(&dir.0)?;
    let mut db = Sqlite::open(&dir.0.join("tuki.sqlite3"))?;
    draft(&mut db, "Books")?;
    let path = dir.0.join("incomplete.tuki");
    assert!(export(&dir.0, &path).is_err());
    assert!(!path.exists());
    Ok(())
}

#[test]
fn large_app_streams_all_records_and_versions() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let app = draft(&mut db, "Books")?;
    db.app_json(change(&app, 1, AppChange::Publish))?;
    for n in 1..=50 {
        let doc = definition(&format!("Library {n}"));
        db.app_json(change(&app, 2 * n, AppChange::SaveDraft(checked(&doc))))?;
        db.app_json(change(&app, 2 * n + 1, AppChange::Publish))?;
    }
    let mut ids = Vec::new();
    for n in 0..540 {
        let title = format!("{n} {}", "x".repeat(16_000));
        let row = db.app_json(record(
            &app,
            51,
            RecordOperation::Create(json!({"title":title})),
        ))?;
        ids.push(field(&row, "id")?.to_owned());
    }
    let path = dir.0.join("many.tuki");
    let report = export(&dir.0, &path)?;
    assert_eq!(report["threads"], 1);
    assert!(fs::metadata(&path)?.len() > 8 * 1024 * 1024);
    let mut copy = open_copy(&path, &dir)?;
    let total: i64 = copy
        .0
        .query_row("SELECT count(*) FROM app_records", [], |row| row.get(0))?;
    assert_eq!(total, 540);
    for id in [&ids[0], &ids[539]] {
        assert_eq!(
            copy.app_json(get(&app, 51, id))?,
            db.app_json(get(&app, 51, id))?
        );
    }
    for version in [1, 51] {
        let read = || ReadAppVersion {
            id: app.clone(),
            version,
        };
        assert_eq!(copy.app_json(read())?, db.app_json(read())?);
    }
    Ok(())
}

#[test]
fn restored_profile_can_recover_an_unpublished_draft() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let app = draft(&mut db, "Earlier")?;
    db.app_json(change(
        &app,
        1,
        AppChange::SaveDraft(checked(&definition("Later"))),
    ))?;
    let path = dir.0.join("draft-history.tuki");
    export(&dir.0, &path)?;
    let mut copy = open_copy(&path, &dir)?;
    assert_eq!(
        copy.app_json(DraftHistory { id: app.clone() })?,
        json!([{"revision":1,"name":"Earlier"}])
    );
    copy.app_json(change(&app, 2, AppChange::RecoverDraft { revision: 1 }))?;
    assert_eq!(
        copy.app_json(ReadApp { id: app })?["draft"],
        definition("Earlier")
    );
    Ok(())
}
