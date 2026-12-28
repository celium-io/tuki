use super::super::Input;
use super::*;
use crate::storage::Operation::{
    AddProject, Entries, ManagedWorktrees, ProjectFolders, Projects, Threads,
};

fn fresh(id: &str) -> Result<Thread> {
    Thread::new(
        json!({"id":id,"workspace":"project","title":id,"provider":"claude","draft":"unsent"}),
        vec![],
        Value::Null,
    )
}

async fn reopen(store: &Store, id: &str) -> Result<Thread> {
    let meta = store.run(Threads).await?;
    let entries = store.run(Entries { id: id.into() }).await?;
    let outbox = store
        .run(crate::storage::Operation::Outbox { id: id.into() })
        .await?;
    Thread::new(
        meta.as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id)
            .unwrap()
            .clone(),
        serde_json::from_value(entries)?,
        outbox,
    )
}

#[tokio::test]
async fn delegated_result_survives_followups_reopen_and_wrong_owner() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut parent = fresh("parent")?;
    parent.save(&store).await?;
    let mut t = fresh("child")?;
    let (tx, mut rx) = mpsc::channel(8);
    t.live = Some(tx);
    t.chat.status = ThreadStatus::Ready;
    let id = t
        .stage_task(
            &store,
            "parent",
            "first".into(),
            vec![],
            Some(TaskParent {
                thread: &mut parent,
                checkout_project: None,
            }),
        )
        .await?;
    assert_eq!(
        reopen(&store, "parent").await?.entries[0].fields["childId"],
        "child"
    );
    assert!(t.task_status("other", &id).is_err());
    t.drain()?;
    assert!(
        matches!(rx.try_recv()?, Input::Prompt {prompt, retry: None, ..} if prompt.text=="first")
    );
    assert_eq!(t.meta.draft, "unsent");
    assert_eq!(t.task_status("parent", &id)?["status"], "running");
    t.receive_json(&store, json!({"type":"agentText","text":"first reply"}))
        .await?;
    t.receive_json(&store, json!({"type":"turnEnded","stopReason":"end_turn"}))
        .await?;
    assert!(!t.owns_active_task(&id));
    let followup = t
        .stage_task(&store, "parent", "second".into(), vec![], None)
        .await?;
    t.drain()?;
    assert!(t.owns_active_task(&followup));
    assert!(!t.owns_active_task(&id));
    t.receive_json(&store, json!({"type":"turnEnded","stopReason":"end_turn"}))
        .await?;
    t.save(&store).await?;
    let t = reopen(&store, "child").await?;
    assert_eq!(t.task_status("parent", &id)?["result"], "first reply");
    assert_eq!(t.task_status("parent", &followup)?["status"], "failed");
    assert!(t.task_status("other", &id).is_err());
    assert!(!t.has_active_task());
    Ok(())
}

#[tokio::test]
async fn direct_model_change_blocks_delegation_and_pauses_unbound_dispatch() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut t = fresh("child")?;
    let (tx, mut rx) = mpsc::channel(8);
    t.live = Some(tx);
    t.chat.status = ThreadStatus::Ready;
    assert!(t.accepts_delegation());
    t.chat.pending_model = Some("new-model".into());
    assert!(!t.accepts_delegation());
    assert!(t.prepare_task("parent", "new task".into(), vec![]).is_err());
    assert!(t.entries.is_empty());
    assert!(t.outbox.queue.is_empty());

    t.outbox_mut().queue.push_back(QueuedPrompt {
        queued_at: Some(crate::runtime::now()),
        next_model: None,
        revision: None,
        id: "waiting".into(),
        prompt: Prompt {
            text: "saved message".into(),
            ..Default::default()
        },
    });
    t.drain()?;
    assert!(t.chat.paused);
    t.chat.paused = false;
    t.dispatch_saved_queue(&store).await;
    assert!(t.chat.paused);
    assert_eq!(t.outbox.queue[0].id, "waiting");
    assert!(rx.try_recv().is_err());
    t.chat.pending_model = None;
    t.drain()?;
    assert!(rx.try_recv().is_err());
    t.chat.paused = false;
    t.drain()?;
    assert!(
        matches!(rx.try_recv()?, Input::Prompt { prompt, .. } if prompt.text == "saved message")
    );
    Ok(())
}

#[tokio::test]
async fn interrupted_start_never_replays_and_does_not_remove_other_prompts() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut t = fresh("child")?;
    let id = t
        .stage_task(&store, "owner", "agent message".into(), vec![], None)
        .await?;
    t.chat.status = ThreadStatus::Starting;
    t.outbox_mut().queue.push_back(QueuedPrompt {
        queued_at: Some(crate::runtime::now()),
        next_model: None,
        revision: None,
        id: "other".into(),
        prompt: Prompt {
            text: "mine".into(),
            images: vec![],
            ..Default::default()
        },
    });
    let order = [id.clone(), "other".into()];
    assert!(
        t.edit_queued(&id, None, "changed".into(), None, None)
            .is_err()
    );
    assert!(t.move_queued(&id, None, &order, None).is_err());
    assert!(t.move_queued("other", None, &order, Some(&id)).is_err());
    assert_eq!(t.outbox.queue[0].prompt.text, "agent message");
    t.save(&store).await?;
    let reopened = reopen(&store, "child").await?;
    assert!(reopened.chat.paused);
    assert_eq!(reopened.outbox.queue.len(), 1);
    assert_eq!(reopened.outbox.queue[0].id, "other");
    assert_eq!(reopened.task_status("owner", &id)?["status"], "failed");
    assert!(!reopened.owns_active_task(&id));
    t.finish_task(Err("cancelled"));
    t.disconnect();
    assert_eq!(t.outbox.queue.len(), 1);
    assert_eq!(t.outbox.queue[0].id, "other");
    assert_eq!(t.task_status("owner", &id)?["status"], "cancelled");
    Ok(())
}

#[tokio::test]
async fn missing_parent_rolls_back_launch_and_link() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut parent = fresh("missing")?;
    let mut t = fresh("child")?;
    assert!(
        t.stage_task(
            &store,
            "missing",
            "secret".into(),
            vec![],
            Some(TaskParent {
                thread: &mut parent,
                checkout_project: None
            })
        )
        .await
        .is_err()
    );
    assert!(t.entries.is_empty() && parent.entries.is_empty() && t.outbox.queue.is_empty());
    assert_eq!(store.run(Threads).await?, json!([]));
    Ok(())
}

#[tokio::test]
async fn failed_parent_link_rolls_back_checkout_and_context_membership() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    store
        .run(AddProject {
            root: "project".into(),
        })
        .await?;
    let before = store.run(ProjectFolders).await?;
    let mut parent = fresh("missing")?;
    let mut child = fresh("isolated")?;
    child.meta.workspace = "checkout".into();
    let error = child
        .stage_task(
            &store,
            "missing",
            "task".into(),
            vec![],
            Some(TaskParent {
                thread: &mut parent,
                checkout_project: Some(before[0]["id"].as_str().unwrap()),
            }),
        )
        .await
        .unwrap_err();
    // The parent link is the final write, after checkout registration and the child.
    assert!(error.to_string().contains("FOREIGN KEY"));
    assert_eq!(store.run(Threads).await?, json!([]));
    assert_eq!(store.run(Projects).await?, json!(["project"]));
    assert_eq!(store.run(ProjectFolders).await?, before);
    assert_eq!(store.run(ManagedWorktrees).await?, json!([]));
    assert!(child.entries.is_empty() && child.outbox.queue.is_empty() && parent.entries.is_empty());
    Ok(())
}

#[tokio::test]
async fn reused_provider_ids_cannot_overwrite_prior_task_results() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut t = fresh("child")?;
    let (tx, _rx) = mpsc::channel(8);
    t.live = Some(tx);
    t.chat.status = ThreadStatus::Ready;
    let mut ids = vec![];
    for text in ["first reply", "second reply"] {
        ids.push(
            t.stage_task(&store, "parent", "repeat".into(), vec![], None)
                .await?,
        );
        t.drain()?;
        t.receive_json(
            &store,
            json!({"type":"snapshot","role":"agent_message","messageId":"same","contentChanged":true,"text":text}),
        )
        .await?;
        t.receive_json(&store, json!({"type":"turnEnded","stopReason":"end_turn"}))
            .await?;
    }
    assert_eq!(t.task_status("parent", &ids[0])?["result"], "first reply");
    assert_eq!(t.task_status("parent", &ids[1])?["result"], "second reply");
    Ok(())
}

#[tokio::test]
async fn rejected_automated_prompt_never_returns_to_a_users_draft() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut t = fresh("child")?;
    let (tx, _rx) = mpsc::channel(8);
    t.live = Some(tx);
    t.chat.status = ThreadStatus::Ready;
    t.meta.provider = "codex".into();
    t.meta.fields["sessionId"] = json!("lost");
    let id = t
        .stage_task(&store, "parent", "agent task".into(), vec![], None)
        .await?;
    t.drain()?;
    t.receive_json(
        &store,
        json!({"type":"error","message":crate::agent::EMPTY_CODEX_SESSION}),
    )
    .await?;
    assert_eq!(t.meta.draft, "unsent");
    assert!(t.outbox.queue.is_empty());
    assert_eq!(t.task_status("parent", &id)?["status"], "failed");
    Ok(())
}

fn record_pending(t: &mut Thread) -> Result<()> {
    let position = t.entries.last().unwrap().position;
    t.outbox_mut().pending = Some(serde_json::from_value(json!({
        "position":position,"key":"server-key","session":"root","digest":vec![0;32]
    }))?);
    Ok(())
}

#[test]
fn retrying_an_automatic_message_stays_automatic() -> Result<()> {
    for (entry, automated) in [
        (json!({"type":"user","text":"typed"}), false),
        (
            json!({"type":"user","text":"scheduled","automated":true}),
            true,
        ),
        (
            json!({"type":"user","text":"resumed","continuation":true}),
            true,
        ),
    ] {
        let mut t = fresh("thread")?;
        let (tx, _rx) = mpsc::channel(8);
        t.live = Some(tx);
        t.add(entry);
        record_pending(&mut t)?;
        t.retry()?;
        assert_eq!(t.chat.automated_turn, automated);
    }
    Ok(())
}

#[tokio::test]
async fn uncertain_user_prompt_blocks_delegation_without_losing_recovery() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut child = fresh("child")?;
    child.add(json!({"type":"user","text":"mine"}));
    record_pending(&mut child)?;
    child.disconnect();
    let ticket = child.chat.fields["uncertainPrompt"].clone();
    assert!(ticket.is_string());
    assert!(!child.accepts_delegation());
    assert!(
        child
            .stage_task(&store, "parent", "agent task".into(), vec![], None)
            .await
            .is_err()
    );
    assert!(child.outbox.queue.is_empty() && !child.has_active_task());
    assert_eq!(child.chat.fields["uncertainPrompt"], ticket);
    assert_eq!(child.entries.len(), 1);
    assert_eq!(child.entries[0].fields["text"], "mine");
    Ok(())
}

#[tokio::test]
async fn a_lost_delegated_ack_is_never_a_viewer_retry_on_disconnect_or_restart() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut child = fresh("child")?;
    let (tx, _rx) = mpsc::channel(8);
    child.live = Some(tx);
    child.chat.status = ThreadStatus::Ready;
    let id = child
        .stage_task(&store, "parent", "agent task".into(), vec![], None)
        .await?;
    child.drain()?;
    record_pending(&mut child)?;
    child.outbox_mut().queue.push_back(QueuedPrompt {
        queued_at: Some(crate::runtime::now()),
        next_model: None,
        revision: None,
        id: "viewer".into(),
        prompt: Prompt {
            text: "mine".into(),
            images: vec![],
            ..Default::default()
        },
    });
    child.save(&store).await?;
    let restored = reopen(&store, "child").await?;
    child
        .receive_json(
            &store,
            json!({"type":"error","message":"connection dropped"}),
        )
        .await?;
    child.save(&store).await?;
    let reopened = reopen(&store, "child").await?;
    for target in [&child, &restored, &reopened] {
        assert_eq!(target.task_status("parent", &id)?["status"], "failed");
        assert!(target.outbox.pending.is_none());
        assert!(target.chat.fields["uncertainPrompt"].is_null());
        assert!(!target.has_active_task());
        assert!(target.chat.paused);
        assert_eq!(target.outbox.queue.len(), 1);
        assert_eq!(target.outbox.queue[0].id, "viewer");
        assert_eq!(target.meta.draft, "unsent");
    }
    Ok(())
}

#[tokio::test]
async fn wake_claim_is_durable_before_dispatch_and_duplicate_notifications_do_nothing() -> Result<()>
{
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut parent = fresh("parent")?;
    let (tx, mut rx) = mpsc::channel(1);
    parent.live = Some(tx);
    parent.chat.status = ThreadStatus::Ready;
    parent
        .wake(
            &store,
            "completion:first",
            "first".into(),
            vec!["child".into()],
            None,
        )
        .await?;
    let mut saved = reopen(&store, "parent").await?;
    assert_eq!(saved.entries[0].fields["wakeId"], "completion:first");
    assert_eq!(saved.entries[0].fields["wakeChildren"], json!(["child"]));
    assert!(matches!(rx.try_recv()?,Input::Prompt{prompt,retry:None,..} if prompt.text=="first"));
    saved.live = parent.live.take();
    saved.chat.status = ThreadStatus::Ready;
    saved
        .wake(
            &store,
            "completion:first",
            "duplicate".into(),
            vec!["child".into()],
            None,
        )
        .await?;
    assert!(rx.try_recv().is_err());
    assert_eq!(saved.entries.len(), 1);
    assert!(saved.outbox.queue.is_empty());
    assert_eq!(saved.meta.draft, "unsent");
    Ok(())
}

#[tokio::test]
async fn a_normal_finish_during_a_stop_pauses_later_messages() -> Result<()> {
    let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
        ":memory:",
    ))?);
    let mut t = fresh("child")?;
    let (tx, mut rx) = mpsc::channel(8);
    t.live = Some(tx);
    t.chat.status = ThreadStatus::Ready;
    t.meta.fields["scheduleStatus"] = json!("running");
    let message = |text: &str| QueuedPrompt {
        queued_at: Some(crate::runtime::now()),
        next_model: None,
        revision: None,
        id: text.into(),
        prompt: Prompt {
            text: text.into(),
            ..Default::default()
        },
    };
    t.outbox_mut().queue.push_back(message("first"));
    t.drain()?;
    assert!(matches!(rx.try_recv()?, Input::Prompt { .. }));
    t.stop()?;
    assert!(!matches!(rx.try_recv()?, Input::Prompt { .. }));
    t.outbox_mut().queue.push_back(message("second"));
    t.drain()?;
    assert!(!t.chat.paused);
    // The agent finished before the cancellation reached it.
    t.receive_json(&store, json!({"type":"turnEnded","stopReason":"end_turn"}))
        .await?;
    assert!(t.chat.status == ThreadStatus::Ready);
    assert!(t.chat.paused, "The queue must offer Resume");
    assert_eq!(t.outbox.queue[0].id, "second");
    assert!(rx.try_recv().is_err());
    assert_eq!(t.meta.fields["scheduleStatus"], "stopped");
    Ok(())
}
