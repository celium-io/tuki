use super::*;

async fn open(scenario: &str, first: Value) -> Socket {
    let addr = spawn_server(|s| {
        s.claude = Some(vec![
            "node".into(),
            concat!(env!("CARGO_MANIFEST_DIR"), "/tests/extensions.ts").into(),
            scenario.into(),
        ]);
    })
    .await;
    let mut ws = connect(addr, "").await;
    send(&mut ws, first).await;
    ws
}

async fn prompt(scenario: &str) -> Socket {
    let mut ws = open(scenario, json!({"type":"start"})).await;
    check(&mut ws, "session").await;
    let config = check(&mut ws, "config").await;
    if scenario == "config" {
        assert_toggle(&config, "false");
    }
    check(&mut ws, "commands").await;
    send(&mut ws, json!({"type":"prompt","text":"test"})).await;
    ws
}

fn assert_toggle(message: &Value, value: &str) {
    let options = message["options"].as_array().unwrap();
    assert_eq!(options.len(), 1);
    assert_eq!(options[0]["id"], "fast");
    assert_eq!(options[0]["value"], value);
}

#[tokio::test]
async fn custom_options_leave_supported_settings_in_initial_root_and_child_updates() {
    let mut ws = prompt("config").await;
    assert_toggle(&check(&mut ws, "config").await, "true");
    check(&mut ws, "subagent").await;
    let child = check(&mut ws, "subagent").await;
    assert_eq!(child["sessionId"], "worker");
    assert_toggle(&child, "false");
    check(&mut ws, "turnEnded").await;
    send(
        &mut ws,
        json!({"type":"setConfig","configId":"size","value":"1"}),
    )
    .await;
    assert_eq!(
        check(&mut ws, "notice").await["message"],
        "That setting is no longer available."
    );
    send(
        &mut ws,
        json!({"type":"setConfig","configId":"fast","value":"false"}),
    )
    .await;
    assert_toggle(&check(&mut ws, "config").await, "false");
}

#[tokio::test]
async fn an_opaque_approval_mode_still_stops_startup_and_live_work() {
    for scenario in ["mode", "live-mode"] {
        let mut ws = if scenario == "mode" {
            open(scenario, json!({"type":"start"})).await
        } else {
            prompt(scenario).await
        };
        let error = check(&mut ws, "error").await;
        assert!(
            error["message"]
                .as_str()
                .unwrap()
                .contains("safe approval mode"),
            "{error}"
        );
    }
}

fn assert_message(message: &Value, files: &str) {
    assert_eq!(message["messageId"], "note");
    assert_eq!(message["text"], "Before[Unsupported content]After");
    assert_eq!(message[files][0]["data"], "AQ==");
    assert_eq!(message["metadata"]["set"]["source"], "test");
}

#[tokio::test]
async fn unknown_blocks_do_not_interrupt_snapshots_chunks_or_clears() {
    let mut ws = prompt("messages").await;
    assert_message(&check(&mut ws, "snapshot").await, "images");
    let chunk = check(&mut ws, "chunk").await;
    assert_eq!(chunk["messageId"], "note");
    assert_eq!(chunk["text"], "[Unsupported content]");
    let clear = check(&mut ws, "snapshot").await;
    assert_eq!(clear["messageId"], "note");
    assert_eq!(clear["contentChanged"], true);
    assert_eq!(clear["text"], "");
    assert_eq!(clear["images"], json!([]));
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn replay_keeps_unknown_blocks_in_their_own_session_without_restoring_grants() {
    let mut ws = open("history", json!({"type":"import","sessionId":"root"})).await;
    assert_message(&check(&mut ws, "snapshot").await, "images");
    assert_eq!(check(&mut ws, "subagent").await["cancellable"], false);
    let child = check(&mut ws, "childMessage").await;
    assert_eq!(child["sessionId"], "worker");
    assert_message(&child, "attachments");
    assert_eq!(check(&mut ws, "session").await["resumed"], true);
    check(&mut ws, "config").await;
    check(&mut ws, "commands").await;
    send(&mut ws, json!({"type":"prompt","text":"continue"})).await;
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn custom_tool_blocks_keep_their_supported_neighbors_and_future_chunks() {
    let mut ws = prompt("work").await;
    let work = check(&mut ws, "work").await;
    assert_eq!(work["id"], "build");
    assert_eq!(work["owner"], "root");
    assert_eq!(work["text"], "Before[Unsupported content]After");
    assert_eq!(work["metadata"]["set"]["step"], 1);
    assert_eq!(work["attachments"][0]["data"], "AQ==");
    let next = check(&mut ws, "work").await;
    assert_eq!(
        next["text"],
        "Before[Unsupported content]After[Unsupported content]"
    );
    assert_eq!(next["attachments"], work["attachments"]);
    let diff = check(&mut ws, "work").await;
    assert_eq!(diff["id"], "change");
    assert_eq!(diff["text"], "[Unsupported change]\nvisible patch");
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn suggested_prompts_never_include_opaque_data_or_display_placeholders() {
    let mut ws = prompt("suggestions").await;
    let suggestions = check(&mut ws, "suggestions").await;
    assert_eq!(suggestions["prompts"], json!(["Before\nAfter"]));
    assert_eq!(suggestions["attachments"][0][0]["data"], "AQ==");
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn future_plans_replace_old_content_and_keep_unfamiliar_checklist_entries() {
    let mut ws = prompt("plans").await;
    for text in ["First", "[Unsupported plan]", "future / queued - Later"] {
        let plan = check(&mut ws, "activity").await;
        assert_eq!(plan["id"], "plan:steps");
        assert_eq!(plan["append"], false);
        assert_eq!(plan["text"], text);
        if text.ends_with("Later") {
            assert_eq!(plan["planEntries"][0]["content"], "Later");
            assert_eq!(plan["planEntries"][0]["status"], "queued");
        } else {
            assert_eq!(plan["planEntries"], json!([]));
        }
        assert_eq!(plan["metadata"]["set"]["source"], "test");
    }
    check(&mut ws, "subagent").await;
    for text in ["[Unsupported plan]", ""] {
        let plan = check(&mut ws, "activity").await;
        assert_eq!(plan["owner"], "worker");
        assert_eq!(plan["id"], "plan:steps");
        assert_eq!(plan["text"], text);
    }
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn directed_messages_and_compaction_keep_mixed_blocks_and_chunk_order() {
    let mut ws = prompt("activity").await;
    for id in ["message:note", "compact:history"] {
        let activity = check(&mut ws, "activity").await;
        assert_eq!(activity["id"], id);
        assert_eq!(activity["text"], "Before[Unsupported content]After");
        assert_eq!(activity["attachments"][0]["data"], "AQ==");
        assert_eq!(activity["metadata"]["set"]["source"], "test");
        let chunk = check(&mut ws, "activity").await;
        assert_eq!(chunk["id"], id);
        if id == "message:note" {
            assert_eq!(chunk["append"], true);
            assert_eq!(chunk["text"], "[Unsupported content]");
        } else {
            assert_eq!(chunk["append"], false);
            assert_eq!(
                chunk["text"],
                "Before[Unsupported content]After[Unsupported content]"
            );
        }
    }
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn opaque_permissions_cannot_be_selected_or_approved() {
    let mut ws = prompt("permission").await;
    let permission = check(&mut ws, "permission").await;
    assert_eq!(
        permission["options"],
        json!([{"id":"no","name":"Deny","kind":"reject_once"}])
    );
    for option in ["later", "no"] {
        send(&mut ws, json!({"type":"permissionResponse","requestId":permission["requestId"],"optionId":option})).await;
        if option == "later" {
            assert_eq!(
                check(&mut ws, "notice").await["message"],
                "Invalid permission option."
            );
        }
    }
    check(&mut ws, "notice").await;
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn stable_permissions_with_no_safe_unambiguous_choice_are_declined() {
    let mut ws = open("stable", json!({"type":"start"})).await;
    check(&mut ws, "session").await;
    check(&mut ws, "config").await;
    send(&mut ws, json!({"type":"prompt","text":"test"})).await;
    for _ in 0..2 {
        assert_eq!(
            check(&mut ws, "notice").await["message"],
            "No safe permission choice was available. Request declined."
        );
    }
    check(&mut ws, "turnEnded").await;
}
