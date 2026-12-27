use super::*;
use crate::backups::{LEGACY_MAGIC, MAGIC, digest, export, read, restore, snapshot};
use crate::storage::Operation::*;
use std::{fs, path::PathBuf};
mod profiles;

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn legacy() -> Result<(Fixture, Sqlite, String)> {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&dir)?;
    let path = dir.join("tuki.sqlite3");
    let root = dir.to_string_lossy().into_owned();
    let old = Connection::open(&path)?;
    old.execute_batch(include_str!("../../001.sql"))?;
    old.execute("INSERT INTO projects VALUES(?)", [&root])?;
    drop(old);
    let mut db = Sqlite::open(&path)?;
    let id = Uuid::new_v4().to_string();
    db.execute(SaveAgent {
        id: "registry-other".into(),
        agent: json!({"command":["forbidden-adapter"],"enabled":true}),
    })?;
    db.execute(SaveAccount {
        provider: "claude".into(),
        root: root.clone(),
        account: json!({"token":"forbidden-auth"}),
    })?;
    db.0.execute("INSERT INTO managed_worktrees VALUES(?)", [&root])?;
    db.execute(SavePreferences {
        value: json!({"fontSize":18,"token":"forbidden-pref",
            "trackedRepositories":{&root:[{"id":"forbidden-id","path":root}]},
            "projectActions":{&root:[{"id":"clean","command":"forbidden-script","label":"Clean","hook":"cleanup"}]}
        }),
    })?;
    db.execute(ImportThread {
        thread: json!({"id":id,"title":"Imported","workspace":root,"provider":"claude","draft":"keep",
            "sessionId":"forbidden-session","setup":{"instructions":"forbidden-instruction"},
            "githubLinks":[{"watch":true}],"workspaceTools":{"enabled":true},"metadata":{"key":"forbidden-meta"}}),
        entries: vec![
            json!({"threadId":id,"position":0,"type":"agent","text":"safe tuki_secret_01234567-89ab-cdef-0123-456789abcdef",
                "metadata":{"authToken":"forbidden-token"}}),
            json!({"threadId":id,"position":3,"type":"visual","title":"Offline","html":"<script>confirm(1)</script>"}),
        ],
        outbox: Some(json!({"id":id,"queue":[{"text":"wait"}],"images":[{"mimeType":"text/plain","data":"YQ=="}]})),
        usage: vec![json!({"id":"record","threadId":id,"workspace":root,"provider":"claude","time":23,"inputTokens":10})],
    })?;
    Ok((Fixture(dir), db, id))
}

#[test]
fn migrated_roots_keep_their_identity_and_restore_gets_fresh_private_contexts() -> Result<()> {
    let (dir, mut source, _) = legacy()?;
    let before = source.execute(ProjectFolders)?;
    let path = dir.0.join("tuki.sqlite3");
    let mut reopened = Sqlite::open(&path)?;
    assert_eq!(reopened.execute(ProjectFolders)?, before);
    assert_eq!(before[0]["kind"], "external");
    let mut linked: ProjectFolder = serde_json::from_value(before[0].clone())?;
    linked.primary = false;
    linked.kind = ProjectFolderKind::Linked;
    linked.root = dir.0.join("second").to_string_lossy().into_owned();
    source.execute(RegisterFolder {
        folder: linked,
        thread: None,
    })?;
    let root = &before[0]["root"];
    for invalid in [
        json!([root, root]),
        json!(["/unknown"]),
        json!([dir.0.join("second")]),
    ] {
        let mut backup = Backup::capture(&mut source)?;
        backup.preferences["removedProjects"] = invalid;
        assert!(backup.validate().is_err());
    }
    let mut backup = Backup::capture(&mut source)?;
    backup.folders[1].id = Some("missing".into());
    assert!(backup.validate().is_err());
    let mut copy = Sqlite::open(Path::new(":memory:"))?;
    populate(&mut copy, Backup::capture(&mut source)?)?;
    let restored = copy.execute(ProjectFolders)?;
    assert_ne!(restored[0]["id"], before[0]["id"]);
    assert_eq!(restored[0]["id"], restored[1]["id"]);
    assert_eq!(restored[1]["kind"], "linked");
    assert_eq!(copy.execute(Projects)?, source.execute(Projects)?);
    Ok(())
}

#[test]
fn backups_before_and_after_project_removal_restore_the_reviewed_list() -> Result<()> {
    let (dir, mut source, _) = legacy()?;
    let mut backup = Backup::capture(&mut source)?;
    let root = backup.projects[0].clone();
    let path = dir.0.join("projects.tuki");
    for removed in [Value::Null, json!([root])] {
        if removed.is_null() {
            backup
                .preferences
                .as_object_mut()
                .unwrap()
                .shift_remove("removedProjects");
        } else {
            backup.preferences["removedProjects"] = removed.clone();
            backup.validate()?;
        }
        let payload = backup.encode()?;
        let hash = digest(&payload);
        fs::write(
            &path,
            [format!("{MAGIC}{hash}\n").into_bytes(), payload].concat(),
        )?;
        let result = restore(&path, &hash, &dir.0)?;
        let mut copy = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
        assert_eq!(copy.execute(Preferences)?["removedProjects"], removed);
    }
    Ok(())
}

#[test]
fn theme_migration_preserves_the_reviewed_backup_and_exports_the_new_id() -> Result<()> {
    let (dir, mut source, _) = legacy()?;
    let palette = json!({"appearance":"dark","colors":{"accent":"#123456"}});
    let original = json!({"theme":"laser","customThemes":{"tuki":palette}});
    source.execute(SavePreferences {
        value: original.clone(),
    })?;
    let mut backup = Backup::capture(&mut source)?;
    assert_eq!(backup.preferences["theme"], "tuki");
    assert_eq!(
        backup.preferences["customThemes"],
        json!({"tuki-custom":palette})
    );
    assert_eq!(source.execute(Preferences)?, original);

    backup.preferences["theme"] = json!("laser");
    backup.preferences["customThemes"] = original["customThemes"].clone();
    let payload = backup.encode()?;
    let hash = digest(&payload);
    let path = dir.0.join("previous.tuki");
    let bytes = [format!("{MAGIC}{hash}\n").into_bytes(), payload].concat();
    fs::write(&path, &bytes)?;
    let result = restore(&path, &hash, &dir.0)?;
    let mut restored = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
    let settings = restored.execute(Preferences)?;
    assert_eq!(settings["theme"], "tuki");
    assert_eq!(settings["customThemes"], json!({"tuki-custom":palette}));
    assert_eq!(fs::read(&path)?, bytes);
    Ok(())
}

#[test]
fn legacy_profile_stays_intact_and_only_portable_records_reopen() -> Result<()> {
    let (dir, mut source, id) = legacy()?;
    let before = source.execute(Threads)?;
    let path = dir.0.join("save.tuki");
    let review = export(&dir.0, &path)?;
    let text = fs::read_to_string(&path)?;
    for forbidden in [
        "forbidden-",
        "tuki_secret_",
        "githubLinks",
        "workspaceTools",
        "running.json",
    ] {
        assert!(!text.contains(forbidden));
    }
    let result = restore(&path, field(&review, "digest")?, &dir.0)?;
    let mut restored = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
    assert_eq!(
        source.execute(ManagedWorktrees)?.as_array().unwrap().len(),
        1
    );
    assert_eq!(restored.execute(ManagedWorktrees)?, json!([]));
    assert_eq!(restored.execute(Agents)?, json!({}));
    assert_eq!(restored.execute(Accounts)?, json!([]));
    assert_eq!(restored.execute(Usage { start: 0 })?[0]["inputTokens"], 10);
    assert_eq!(restored.execute(Preferences)?["fontSize"], 18);
    assert_eq!(restored.execute(Threads)?[0]["draft"], "keep");
    assert_eq!(restored.execute(Threads)?[0]["restoredThrough"], 3);
    assert_eq!(
        restored.execute(Imported {
            source: "desktop-file:".into()
        })?,
        true
    );
    let entries = restored.execute(Entries { id: id.clone() })?;
    assert_eq!(entries[0]["text"], "safe [credential hidden]");
    assert_eq!(entries[1]["type"], "notice");
    assert!(field(&entries[1], "text")?.contains("<script>confirm(1)</script>"));
    let outbox = restored.execute(Outbox { id: id.clone() })?;
    assert!(outbox["queue"][0]["id"].is_string());
    assert_eq!(outbox["images"][0]["data"], "YQ==");
    assert_eq!(source.execute(Threads)?, before);
    assert!(source.execute(Outbox { id })?["images"][0]["id"].is_null());
    assert_eq!(
        source.execute(Accounts)?[0]["account"]["token"],
        "forbidden-auth"
    );
    Ok(())
}

#[test]
fn restore_preserves_queued_work_without_transferring_retry_authority() -> Result<()> {
    let (dir, mut source, id) = legacy()?;
    let thread = source.execute(Threads)?[0].take();
    let prompt = json!({"threadId":id,"position":4,"type":"user","text":"awaiting receipt"});
    let digest = [7_u8; 32];
    let outbox = json!({
        "id":id,
        "pending":{"position":4,"key":"private-retry-key","session":thread["sessionId"],"digest":digest},
        "queue":[{"id":"neighbor","text":"send later","queuedAt":123}],
        "images":[]
    });
    source.execute(SaveConversation {
        profile: vec![],
        fork: None,
        folder: None,
        thread: thread.clone(),
        entries: vec![prompt.clone()],
        outbox: Some(outbox.clone()),
    })?;

    let path = dir.0.join("pending.tuki");
    let review = export(&dir.0, &path)?;
    let text = fs::read_to_string(&path)?;
    assert!(!text.contains("private-retry-key"));
    assert!(!text.contains(field(&thread, "sessionId")?));
    let result = restore(&path, field(&review, "digest")?, &dir.0)?;
    let mut restored = Sqlite::open(&Path::new(field(&result, "profile")?).join("tuki.sqlite3"))?;
    let copy = restored.execute(Outbox { id: id.clone() })?;
    assert!(copy.get("pending").is_none());
    assert_eq!(copy["queue"], outbox["queue"]);
    assert!(restored.execute(Threads)?[0].get("sessionId").is_none());
    let entries = restored.execute(Entries { id: id.clone() })?;
    assert_eq!(entries[2]["position"], prompt["position"]);
    assert_eq!(entries[2]["text"], prompt["text"]);
    assert_eq!(source.execute(Threads)?[0], thread);
    assert_eq!(source.execute(Entries { id: id.clone() })?[2], prompt);
    assert_eq!(source.execute(Outbox { id })?, outbox);
    Ok(())
}

#[test]
fn validation_rejects_forged_data_even_with_a_new_checksum() -> Result<()> {
    let (dir, _db, _) = legacy()?;
    let path = dir.0.join("fake.tuki");
    let source: Value = serde_json::from_slice(&snapshot(&dir.0)?.encode()?)?;
    for (pointer, bad) in [
        ("/conversations/0/thread/parentId", json!("missing")),
        (
            "/conversations/0/thread/worktreeProposal",
            json!({"branch":"-b","base":null}),
        ),
        ("/conversations/0/entries/1/position", json!(0)),
        ("/conversations/0/entries/0/threadId", json!("someone-else")),
        ("/conversations/0/outbox/images/0/data", json!("???")),
        ("/conversations/0/outbox/queue/0/queuedAt", json!(u64::MAX)),
        ("/conversations/0/outbox/id", json!("wrong-owner")),
        ("/preferences/fontSize", json!(75)),
        ("/schedules", json!([{"enabled":true}])),
        ("/projects/0", json!("../elsewhere")),
        ("/projects/0", json!("//host/share")),
    ] {
        let mut changed = source.clone();
        let (owner, key) = pointer.rsplit_once('/').unwrap();
        if let Some(slot) = changed.pointer_mut(pointer) {
            *slot = bad;
        } else {
            changed.pointer_mut(owner).unwrap()[key] = bad;
        }
        let payload = changed.to_string();
        let hash = digest(payload.as_bytes());
        fs::write(&path, format!("{MAGIC}{hash}\n{payload}"))?;
        assert!(restore(&path, &hash, &dir.0).is_err(), "{pointer}");
    }
    for (owner, field) in [
        ("", "agents"),
        ("", "running.json"),
        ("", "accounts"),
        ("/conversations/0/thread", "sessionId"),
        ("/conversations/0/thread", "workspaceTools"),
        ("/conversations/0/thread", "pendingSession"),
        ("/conversations/0/thread", "githubLinks"),
        ("/conversations/0/entries/0", "metadata"),
    ] {
        let mut changed = source.clone();
        changed.pointer_mut(owner).unwrap()[field] = json!({"command":["forged"]});
        let payload = changed.to_string();
        let hash = digest(payload.as_bytes());
        fs::write(&path, format!("{MAGIC}{hash}\n{payload}"))?;
        assert!(read(&path).is_err());
    }
    assert!(!fs::read_dir(&dir.0)?.flatten().any(|e| e.path().is_dir()));
    Ok(())
}

#[test]
fn late_write_failure_rolls_back_every_table() -> Result<()> {
    let (dir, _db, id) = profiles::recording()?;
    let mut target = Sqlite::open(Path::new(":memory:"))?;
    target.0.execute_batch(
        "CREATE TRIGGER fail BEFORE INSERT ON usage BEGIN SELECT RAISE(ABORT, 'full'); END;",
    )?;
    assert!(populate(&mut target, snapshot(&dir.0)?).is_err());
    for op in [
        Threads,
        Projects,
        Schedules,
        Usage { start: 0 },
        BackupProfile { thread_id: id },
    ] {
        assert_eq!(target.execute(op)?, json!([]));
    }
    assert_eq!(target.execute(Preferences)?, Value::Null);
    Ok(())
}

#[test]
fn live_connection_token_in_user_text_blocks_publication() -> Result<()> {
    let (dir, mut db, _) = legacy()?;
    let mut thread = db.execute(Threads)?[0].take();
    thread["draft"] = json!("http://127.0.0.1/#private-token");
    db.execute(SaveConversation {
        profile: vec![],
        fork: None,
        folder: None,
        thread,
        entries: vec![],
        outbox: None,
    })?;
    let path = dir.0.join("unsafe.tuki");
    for key in ["clientToken", "token", "web"] {
        let descriptor = serde_json::to_vec(&json!({(key):"private-token"}))?;
        fs::write(dir.0.join("running.json"), descriptor)?;
        assert!(export(&dir.0, &path).is_err(), "exported {key}");
        assert!(!path.exists());
    }
    Ok(())
}
