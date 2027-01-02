use super::*;
use crate::storage::{Operation::*, ProfilePage};
use tuki_protocol::{ActivityKind, ProfileCategory};

fn write(id: &str, entry: i64, duration: u64) -> ProfileWrite {
    let category = ActivityKind::Responding;
    ProfileWrite {
        turn: ProfileTurn {
            id: id.into(),
            entry,
            started: 100,
            duration_ms: duration,
            queued_ms: 0,
            between_ms: 7,
            prompt: Some("viewer-only".into()),
            rewound: false,
            active: false,
            flags: vec![],
            categories: vec![ProfileCategory {
                category,
                ms: duration,
                count: 1,
                tool_ms: None,
            }],
            spans: Some(vec![]),
        },
        from: 0,
        spans: vec![ProfileSpan {
            category,
            ms: duration,
            offset_ms: 0,
            entry: Some(entry + 1),
            status: None,
        }],
        discard: false,
    }
}

fn save(thread: &str, draft: &str, profile: Vec<ProfileWrite>) -> Operation {
    SaveConversation {
        claim: None,
        thread: json!({"id":thread,"draft":draft}),
        entries: vec![],
        fork: None,
        folder: None,
        outbox: Some(json!({"id":thread,"queue":[draft]})),
        profile,
    }
}

fn page(
    db: &mut Sqlite,
    thread: &str,
    before: Option<&str>,
    turn: Option<&str>,
    limit: u32,
) -> Result<ProfilePage> {
    Ok(serde_json::from_value(db.execute(LoadProfile {
        thread_id: thread.into(),
        before: before.map(str::to_owned),
        turn: turn.map(str::to_owned),
        limit,
    })?)?)
}

fn read(db: &mut Sqlite, thread: &str, turn: Option<&str>) -> Result<Value> {
    let mut page = page(db, thread, None, turn, 50)?;
    page.rows.extend(page.active);
    Ok(json!(page.rows))
}

#[test]
fn changed_suffix_survives_failed_batches_without_losing_queue_edits() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let first = uuid::Uuid::new_v4().to_string();
    let next = uuid::Uuid::new_v4().to_string();
    let mut started = write(&first, 0, 5);
    started.turn.active = true;
    db.execute(save("t", "before", vec![started]))?;
    let before = read(&mut db, "t", Some(&first))?;
    assert_eq!(before[0]["betweenMs"], 0);
    assert!(!before.to_string().contains("viewer-only"));
    assert!(read(&mut db, "t", None)?[0].get("spans").is_none());
    let batch = || {
        let mut updated = write(&first, 0, 8);
        updated.from = 1;
        updated.spans[0].offset_ms = 5;
        updated.spans[0].ms = 3;
        let mut queued = write(&next, 2, 9);
        queued.turn.active = true;
        save("t", "after", vec![updated, queued])
    };
    db.0.execute_batch(
        "CREATE TRIGGER fail_transaction BEFORE INSERT ON profile_spans
         BEGIN SELECT RAISE(ROLLBACK,'transaction aborted'); END;",
    )?;
    assert!(db.execute(batch()).is_err());
    assert_eq!(read(&mut db, "t", Some(&first))?, before);
    assert_eq!(db.execute(Threads)?[0]["draft"], "before");
    assert_eq!(
        db.execute(Outbox { id: "t".into() })?["queue"],
        json!(["before"])
    );
    db.0.execute_batch("DROP TRIGGER fail_transaction")?;
    db.0.execute_batch(
        "CREATE TRIGGER reject_span BEFORE INSERT ON profile_spans
         WHEN json_extract(NEW.data,'$.entry')=3 BEGIN SELECT RAISE(ABORT,'full'); END;",
    )?;
    assert_eq!(db.execute(batch())?, false);
    assert_eq!(read(&mut db, "t", Some(&first))?, before);
    assert_eq!(checkpoint(&db.0, "t")?, ProfileCheckpoint::default());
    assert_eq!(db.execute(Threads)?[0]["draft"], "after");
    assert_eq!(
        db.execute(Outbox { id: "t".into() })?["queue"],
        json!(["after"])
    );
    db.0.execute_batch("DROP TRIGGER reject_span")?;
    for _ in 0..2 {
        assert_eq!(db.execute(batch())?, Value::Null);
        let rows = read(&mut db, "t", Some(&first))?;
        assert_eq!(rows[0]["durationMs"], 8);
        assert_eq!(rows[0]["spans"].as_array().unwrap().len(), 2);
        assert_eq!(rows[0]["spans"][0]["ms"], 5);
        assert_eq!(rows[0]["spans"][1]["ms"], 3);
        assert_eq!(rows[1]["id"], next);
        assert!(rows[1].get("spans").is_none());
        let p = page(&mut db, "t", Some(&next), None, 1)?;
        assert!(!p.before_found);
        assert_eq!(p.completed.revision, 1);
        assert_eq!(p.completed.totals.worked_ms, 8);
        assert_eq!(p.active.unwrap().id, next);
    }
    let mut rejected = write(&next, 2, 9);
    rejected.discard = true;
    db.execute(save("t", "rejected", vec![rejected]))?;
    let rows = read(&mut db, "t", None)?;
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["id"], first);
    assert_eq!(spans(&db.0, "t", &next)?, json!([]));
    Ok(())
}

#[test]
fn rewinding_detaches_reused_positions_and_deleting_removes_only_owned_rows() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let first = uuid::Uuid::new_v4().to_string();
    let second = uuid::Uuid::new_v4().to_string();
    let mut started = write(&first, 0, 2);
    started.turn.active = true;
    let mut original = save("t", "draft", vec![started]);
    let SaveConversation {
        ref mut entries,
        ref mut fork,
        ..
    } = original
    else {
        unreachable!()
    };
    *entries = vec![
        json!({"threadId":"t","position":0,"type":"user"}),
        json!({"threadId":"t","position":1,"type":"agent"}),
    ];
    *fork = Some((json!({"id":"fork","parentId":"t"}), None));
    db.execute(original)?;
    assert_eq!(read(&mut db, "fork", Some(&first))?, json!([]));
    db.execute(save("fork", "own", vec![write(&first, 0, 3)]))?;
    let neighbor = read(&mut db, "fork", Some(&first))?;
    let before = read(&mut db, "t", Some(&first))?;
    let truncate = |positions| Truncate {
        thread: json!({"id":"t"}),
        outbox: None,
        notice: None,
        positions,
    };
    assert!(db.execute(truncate(vec![1, 20])).is_err());
    assert_eq!(read(&mut db, "t", Some(&first))?, before);
    db.execute(truncate(vec![1]))?;
    let mut retry = write(&first, 0, 2);
    retry.from = 1;
    retry.spans.clear();
    db.execute(save("t", "retry", vec![retry]))?;
    let mut replacement = save("t", "reused", vec![write(&second, 1, 5)]);
    let SaveConversation {
        ref mut entries, ..
    } = replacement
    else {
        unreachable!()
    };
    *entries = vec![json!({"threadId":"t","position":1,"type":"user"})];
    db.execute(replacement)?;
    let rows = read(&mut db, "t", Some(&first))?;
    assert_eq!(rows[0]["rewound"], true);
    assert!(rows[0]["spans"][0]["entry"].is_null());
    assert_eq!(rows[0]["spans"][0]["ms"], 2);
    assert_eq!(read(&mut db, "t", None)?[1]["rewound"], false);
    db.execute(Recover {
        thread: json!({"id":"t"}),
        position: 1,
        outbox: json!({"id":"t"}),
        entry: json!({"threadId":"t","position":1,"type":"notice"}),
    })?;
    assert_eq!(read(&mut db, "t", None)?[1]["rewound"], true);
    db.execute(ArchiveThreads {
        schedules: vec![],
        boards: Default::default(),
        ids: vec!["t".into()],
        owner: "t".into(),
        archived: true,
        replacement: None,
    })?;
    assert_eq!(read(&mut db, "t", None)?.as_array().unwrap().len(), 2);
    db.execute(Remove {
        boards: Default::default(),
        ids: vec!["t".into()],
        parent: None,
        replacement: None,
    })?;
    assert_eq!(read(&mut db, "t", None)?, json!([]));
    assert_eq!(checkpoint(&db.0, "t")?, ProfileCheckpoint::default());
    assert_eq!(spans(&db.0, "t", &first)?, json!([]));
    assert_eq!(read(&mut db, "fork", Some(&first))?, neighbor);
    Ok(())
}

#[test]
fn summary_and_stale_turn_requests_do_not_read_timeline_rows() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let id = uuid::Uuid::new_v4().to_string();
    assert_eq!(
        db.execute(save("t", "", vec![write("remote-id", 0, 2)]))?,
        false
    );
    assert_eq!(read(&mut db, "t", None)?, json!([]));
    db.execute(save("t", "", vec![write(&id, 0, 2)]))?;
    let summaries = read(&mut db, "t", None)?;
    db.0.execute_batch("DROP TABLE profile_spans")?;
    assert_eq!(read(&mut db, "t", None)?, summaries);
    assert_eq!(read(&mut db, "t", Some("missing"))?, json!([]));
    assert!(read(&mut db, "t", Some(&id)).is_err());
    Ok(())
}

#[test]
fn upgrading_existing_timings_counts_each_turn_once_and_recomputes_the_gap() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let first = write(&uuid::Uuid::new_v4().to_string(), 0, 15);
    let mut active = write(&uuid::Uuid::new_v4().to_string(), 2, 10);
    active.turn.started = 200;
    active.turn.queued_ms = 20;
    active.turn.active = true;
    db.execute(save("t", "", vec![first, active]))?;
    db.0.execute_batch("DROP TABLE profile_totals")?;
    for _ in 0..2 {
        let tx = db.0.transaction()?;
        open(&tx)?;
        tx.commit()?;
        let p = page(&mut db, "t", None, None, 50)?;
        assert!(p.active.is_none());
        assert_eq!(p.completed.revision, 2);
        assert_eq!(p.completed.totals.worked_ms, 25);
        assert_eq!(p.completed.totals.between_ms, 65);
        assert_eq!(p.rows[1].between_ms, 65);
        assert_eq!(p.rows[1].flags, [ProfileFlag::Interrupted]);
        let portable = db.execute(BackupProfile {
            thread_id: "t".into(),
        })?;
        assert_eq!(portable[1]["betweenMs"], 0);
    }
    Ok(())
}

// A short response alone doesn't bound time under the shared storage lock.
fn check_index(db: &Connection, sql: &str, args: impl Params) -> Result<()> {
    let mut statement = db.prepare(sql)?;
    let mut rows = statement.query(args)?;
    while rows.next()?.is_some() {}
    drop(rows);
    let steps = statement.get_status(rusqlite::StatementStatus::VmStep);
    assert!(steps < 5000, "{steps} SQLite steps for {sql}");
    Ok(())
}

#[test]
fn profile_read_5000_turns() -> Result<()> {
    let mut db = Sqlite::open(Path::new(":memory:"))?;
    let mut entries = vec![];
    let mut profile = vec![];
    for i in 0..5000 {
        let position = i * 2;
        entries.push(json!({"threadId":"t","position":position,"type":"user","text":"Check this"}));
        entries
            .push(json!({"threadId":"t","position":position+1,"type":"agent","text":"All done"}));
        let mut update = write(&uuid::Uuid::new_v4().to_string(), position, 40);
        update.turn.started = 100 + i as u64 * 50;
        update.turn.queued_ms = 2;
        update.turn.categories[0].ms = 20;
        update.turn.categories.push(ProfileCategory {
            category: ActivityKind::WaitingForModel,
            ms: 20,
            count: 1,
            tool_ms: None,
        });
        update.spans[0].ms = 20;
        update.spans[0].offset_ms = 20;
        update.spans.insert(
            0,
            ProfileSpan {
                category: ActivityKind::WaitingForModel,
                ms: 20,
                offset_ms: 0,
                entry: Some(position),
                status: None,
            },
        );
        profile.push(update);
    }
    let oldest = profile[0].turn.id.clone();
    let cursor = profile[1].turn.id.clone();
    let latest = profile.last().unwrap().turn.id.clone();
    assert!(
        db.execute(SaveConversation {
            claim: None,
            thread: json!({"id":"t"}),
            entries,
            profile,
            outbox: None,
            folder: None,
            fork: None,
        })?
        .is_null()
    );
    for turn in [None, None, Some(oldest.as_str())] {
        let start = std::time::Instant::now();
        let result = db.execute(LoadProfile {
            thread_id: "t".into(),
            before: None,
            turn: turn.map(str::to_owned),
            limit: 50,
        })?;
        let locked = start.elapsed();
        let loaded: ProfilePage = serde_json::from_value(result)?;
        let rows = loaded.rows;
        eprintln!(
            "5000 turns / 10000 entries, detail={}, storage={locked:?}, decoded={:?}, rows={}",
            turn.is_some(),
            start.elapsed(),
            rows.len()
        );
        assert_eq!(loaded.completed.revision, 5000);
        assert_eq!(loaded.completed.totals.worked_ms, 200_000);
        assert_eq!(loaded.completed.totals.between_ms, 4999 * 8);
        assert_eq!(loaded.completed.totals.categories[0].count, 5000);
        assert_eq!(loaded.completed.end, Some(250_090));
        if turn.is_some() {
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].id, oldest);
            assert_eq!(rows[0].between_ms, 0);
            assert_eq!(rows[0].spans.as_ref().unwrap().len(), 2);
        } else {
            assert_eq!(rows.len(), 51);
            assert_eq!(rows[50].id, latest);
            assert!(rows.iter().all(|t| t.spans.is_none() && t.between_ms == 8));
        }
    }
    check_index(&db.0, ACTIVE, ["t"])?;
    check_index(&db.0, PAGE, params!["t", i64::MAX, 51])?;
    let previous = page(&mut db, "t", Some(&cursor), None, 50)?;
    assert!(previous.before_found);
    assert_eq!(previous.rows.len(), 1);
    assert_eq!(previous.rows[0].id, oldest);
    assert!(page(&mut db, "t", Some(&oldest), None, 50)?.rows.is_empty());
    let missing = page(&mut db, "t", Some("missing"), None, 0)?;
    assert!(!missing.before_found);
    assert_eq!(missing.rows.len(), 1);
    assert_eq!(missing.rows[0].id, latest);
    Ok(())
}
