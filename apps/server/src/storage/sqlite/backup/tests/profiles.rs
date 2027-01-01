use super::*;
use crate::storage::ProfileWrite;

pub(super) fn recording() -> Result<(Fixture, Sqlite, String)> {
    let (dir, mut db, id) = legacy()?;
    let thread = db.execute(Threads)?[0].take();
    let turn = serde_json::from_value(json!({
        "id":Uuid::new_v4().to_string(), "started":100, "durationMs":12,
        "queuedMs":3, "betweenMs":0, "entry":4, "prompt":null,
        "active":true, "flags":["stalled"], "rewound":false,
        "categories":[{"category":"read","ms":12,"count":2,"toolMs":19}]
    }))?;
    let spans = serde_json::from_value(json!([
        {"category":"read","offsetMs":0,"ms":12,"entry":5,"status":"unfinished"},
        {"category":"read","offsetMs":3,"ms":7,"entry":6,"status":"completed"}
    ]))?;
    let tool = |p| {
        json!({"threadId":id,"position":p,"type":"tool","id":format!("remote-{p}"),
        "title":"Private title","status":"running","detail":"Private arguments"})
    };
    assert!(
        db.execute(SaveConversation {
            pull_wake: None,
            fork: None,
            folder: None,
            thread,
            outbox: None,
            entries: vec![
                json!({"threadId":id,"position":4,"type":"user","text":"Private question"}),
                tool(5),
                tool(6),
            ],
            profile: vec![ProfileWrite {
                turn,
                spans,
                from: 0,
                discard: false
            }],
        })?
        .is_null()
    );
    Ok((dir, db, id))
}

#[test]
fn snapshot_interrupts_only_its_copy_and_reopening_stops_at_the_last_durable_time() -> Result<()> {
    let (dir, mut db, id) = recording()?;
    let read_profile = |db: &mut Sqlite| {
        db.execute(BackupProfile {
            thread_id: id.clone(),
        })
    };
    let before = read_profile(&mut db)?;
    assert_eq!(before[0]["active"], true);
    assert_eq!(before[0]["spans"][0]["offsetMs"], 0);
    assert_eq!(before[0]["spans"][1]["offsetMs"], 3);
    assert!(!before.to_string().contains("Private"));
    assert!(!before.to_string().contains("remote-"));
    let path = dir.0.join("active.tuki");
    let review = export(&dir.0, &path)?;
    assert!(fs::read_to_string(&path)?.starts_with("TUKI-BACKUP 2 "));
    assert_eq!(read_profile(&mut db)?, before);
    let result = restore(&path, field(&review, "digest")?, &dir.0)?;
    let mut restored = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
    let mut expected = before;
    expected[0]["active"] = json!(false);
    expected[0]["flags"] = json!(["stalled", "interrupted"]);
    assert_eq!(read_profile(&mut restored)?, expected);
    assert_eq!(profile::checkpoint(&restored.0, &id)?.totals.worked_ms, 12);
    drop(db);
    for _ in 0..2 {
        let mut reopened = Sqlite::open(&dir.0.join("tuki.sqlite3"))?;
        assert_eq!(read_profile(&mut reopened)?, expected);
        let page = reopened.execute(LoadProfile {
            thread_id: id.clone(),
            turn: Some(field(&expected[0], "id")?.to_owned()),
            before: None,
            limit: 1,
        })?;
        assert_eq!(page["completed"]["revision"], 1);
        let rows = &page["rows"];
        assert_eq!(rows, &expected);
        assert_eq!(rows[0]["durationMs"], 12);
        assert_eq!(rows[0]["spans"][1]["ms"], 7);
    }
    Ok(())
}

#[test]
fn legacy_files_restore_without_timings_or_migrating_the_source() -> Result<()> {
    let (dir, db, id) = legacy()?;
    db.0.execute_batch("DROP TABLE profile_spans; DROP TABLE profile_turns;")?;
    let data = snapshot(&dir.0)?.encode()?;
    assert!(!db.0.table_exists(None, "profile_turns")?);
    let hash = digest(&data);
    let path = dir.0.join("legacy.tuki");
    fs::write(
        &path,
        format!("TUKI-BACKUP 1 {hash}\n{}", std::str::from_utf8(&data)?),
    )?;
    let result = restore(&path, &hash, &dir.0)?;
    let mut restored = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
    assert_eq!(
        restored.execute(LoadProfile {
            thread_id: id,
            turn: None,
            before: None,
            limit: 50,
        })?["rows"],
        json!([])
    );
    assert_eq!(restored.execute(Threads)?[0]["draft"], "keep");
    Ok(())
}

#[test]
fn forged_timelines_are_rejected_even_with_a_valid_checksum() -> Result<()> {
    let (dir, _db, _) = recording()?;
    let path = dir.0.join("tampered.tuki");
    let source: Value = serde_json::from_slice(&snapshot(&dir.0)?.encode()?)?;
    let reject = |v: &Value, magic: &str| -> Result<bool> {
        let payload = v.to_string();
        let hash = digest(payload.as_bytes());
        fs::write(&path, format!("{magic}{hash}\n{payload}"))?;
        Ok(restore(&path, &hash, &dir.0).is_err())
    };
    assert!(reject(&source, LEGACY_MAGIC)?);
    let mut legacy = source.clone();
    let conversation = &mut legacy["conversations"][0];
    conversation.as_object_mut().unwrap().remove("profile");
    conversation["outbox"]["queue"][0]["queuedAt"] = json!(10);
    assert!(reject(&legacy, LEGACY_MAGIC)?);
    for (field, invalid) in [
        ("id", json!("remote-id")),
        ("prompt", json!("Private question")),
        ("title", json!("Private title")),
        ("entry", json!(5)),
        ("active", json!(true)),
        ("betweenMs", json!(1)),
        ("started", json!(u64::MAX)),
        ("queuedMs", json!(u64::MAX)),
        ("queuedMs", json!(101)),
        ("durationMs", json!(11)),
        ("flags", json!(["stalled", "stalled"])),
        ("spans", json!([])),
    ] {
        let mut changed = source.clone();
        changed["conversations"][0]["profile"][0][field] = invalid;
        assert!(reject(&changed, MAGIC)?, "{field}");
    }
    for (field, invalid) in [
        ("offsetMs", json!(u64::MAX)),
        ("ms", json!(11)),
        ("entry", json!(99)),
        ("category", json!("search")),
        ("status", Value::Null),
        ("agentId", json!("remote-id")),
    ] {
        let mut changed = source.clone();
        changed["conversations"][0]["profile"][0]["spans"][0][field] = invalid;
        assert!(reject(&changed, MAGIC)?, "{field}");
    }
    for field in ["/profile", "/profile/0/categories"] {
        let mut changed = source.clone();
        let rows = changed["conversations"][0]
            .pointer_mut(field)
            .unwrap()
            .as_array_mut()
            .unwrap();
        rows.push(rows[0].clone());
        assert!(reject(&changed, MAGIC)?, "{field}");
    }
    assert!(!fs::read_dir(&dir.0)?.flatten().any(|e| e.path().is_dir()));
    Ok(())
}
