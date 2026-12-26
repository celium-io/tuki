use super::*;

#[tokio::test]
async fn child_messages_keep_identity_and_clear_replaced_content() {
    for version in ["v1", "v2"] {
        let mut ws = protocol_fixture("", version).await;
        send(&mut ws, json!({"type":"prompt","text":"child-snapshots"})).await;
        for owner in ["one", "two"] {
            assert_eq!(check(&mut ws, "subagent").await["sessionId"], owner);
        }
        for (owner, role, id, text) in [
            ("one", "agent", "shared", "partial"),
            ("two", "user", "shared", "separate"),
            ("one", "agent", "second", "new message"),
            ("one", "agent", "shared", ""),
        ] {
            let chunk = check(&mut ws, "childMessage").await;
            assert_eq!(chunk["sessionId"], owner);
            assert_eq!(chunk["messageId"], id);
            assert!(chunk.get("metadata").is_none());
            assert_eq!(chunk["role"], role);
            assert_eq!(chunk["append"], true);
            assert_eq!(chunk["text"], text);
            if text.is_empty() {
                assert_eq!(chunk["attachments"][0]["data"], "AQ==");
            }
        }
        if version == "v2" {
            let image = check(&mut ws, "childMessage").await;
            assert_eq!(image["sessionId"], "one");
            assert_eq!(image["messageId"], "shared");
            assert_eq!(image["append"], false);
            assert_eq!(image["attachments"][0]["data"], "AQ==");
            let metadata = check(&mut ws, "childMessage").await;
            assert_eq!(metadata["contentChanged"], false);
            assert_eq!(image["metadata"], json!({"set":{"revision":1}}));
            assert_eq!(metadata["metadata"], json!({"set":{"revision":2}}));
            let clear = check(&mut ws, "childMessage").await;
            assert_eq!(clear["contentChanged"], true);
            assert_eq!(clear["attachments"], json!([]));
            assert_eq!(clear["text"], "");
            assert_eq!(clear["metadata"], "clear");
            let final_text = check(&mut ws, "childMessage").await;
            assert_eq!(final_text["text"], "final");
            assert_eq!(final_text["append"], false);
            let child_skill = check(&mut ws, "childMessage").await;
            assert_eq!(child_skill["sessionId"], "one");
            assert_eq!(child_skill["role"], "user");
            assert_eq!(child_skill["text"], "/review the changes");
            let root_skill = check(&mut ws, "snapshot").await;
            assert_eq!(root_skill["role"], "user_message");
            assert_eq!(root_skill["text"], "/review the changes");
            for text in ["/review ", "the changes"] {
                let thought = check(&mut ws, "childMessage").await;
                assert_eq!(thought["role"], "thought");
                assert_eq!(thought["sessionId"], "two");
                assert_eq!(thought["text"], text);
            }
        }
        check(&mut ws, "turnEnded").await;
    }
}

#[tokio::test]
async fn child_snapshots_cross_replay_without_restoring_authority() {
    let mut ws = peer(
        "--child-replay",
        "v2",
        "",
        json!({"type":"import","sessionId":"root"}),
    )
    .await;
    assert_eq!(check(&mut ws, "subagent").await["cancellable"], false);
    let history = check(&mut ws, "childMessage").await;
    assert_eq!(history["text"], "From history");
    for kind in ["session", "config", "commands"] {
        check(&mut ws, kind).await;
    }
    let live = check(&mut ws, "childMessage").await;
    assert_eq!(live["messageId"], history["messageId"]);
    assert_eq!(live["sessionId"], history["sessionId"]);
    assert_eq!(live["text"], " and live");
    assert_eq!(live["append"], true);
    send(&mut ws, json!({"type":"cancelChild","sessionId":"worker"})).await;
    assert_eq!(
        check(&mut ws, "notice").await["message"],
        "This subagent cannot be cancelled."
    );
}

#[tokio::test]
async fn child_state_and_settings_survive_duplicate_reports_without_reviving_cancel() {
    let mut ws = protocol_fixture("--child-state", "v2").await;
    send(&mut ws, json!({"type":"prompt","text":"child-state"})).await;
    assert_eq!(check(&mut ws, "subagent").await["sessionId"], "worker");
    for _ in 0..2 {
        let state = check(&mut ws, "subagent").await;
        assert_eq!(state["sessionId"], "worker");
        assert_eq!(state["state"], "Needs attention");
        assert_eq!(state["background"], json!(["Terminal build"]));
        assert_eq!(state["cancellable"], true);
    }
    let config = check(&mut ws, "subagent").await;
    assert_eq!(config["options"][0]["id"], "mode");
    assert_eq!(config["options"][0]["value"], "default");
    let commands = check(&mut ws, "subagent").await;
    assert_eq!(commands["commands"][0]["name"], "child-only");
    assert_eq!(commands["commands"][0]["hint"], "branch name");
    assert_eq!(commands["options"], config["options"]);
    let cancel = json!({"type":"cancelChild","sessionId":"worker"});
    send(&mut ws, cancel.clone()).await;
    let stopping = check(&mut ws, "subagent").await;
    assert_eq!(stopping["state"], "Cancelling");
    assert_eq!(stopping["cancellable"], false);
    let duplicate = check(&mut ws, "subagent").await;
    assert_eq!(duplicate["cancellable"], false);
    let unknown = check(&mut ws, "subagent").await;
    assert_eq!(unknown["state"], "Unknown");
    assert_eq!(unknown["background"], json!(["Tool stale"]));
    assert_eq!(unknown["cancellable"], false);
    assert_eq!(check(&mut ws, "subagent").await["commands"], json!([]));
    assert_eq!(check(&mut ws, "subagent").await["options"], json!([]));
    let idle = check(&mut ws, "subagent").await;
    assert_eq!(idle["state"], "Idle");
    assert_eq!(idle["background"], json!([]));
    assert_eq!(idle["cancellable"], false);
    assert_eq!(check(&mut ws, "turnEnded").await["stopReason"], "end_turn");
    send(&mut ws, cancel).await;
    assert_eq!(
        check(&mut ws, "notice").await["message"],
        "This subagent cannot be cancelled."
    );
}

#[tokio::test]
async fn stable_child_details_are_read_only_and_a_title_cannot_revive_a_cleared_state() {
    let mut ws = protocol_fixture("", "v1").await;
    send(&mut ws, json!({"type":"prompt","text":"child-settings"})).await;
    assert_eq!(check(&mut ws, "subagent").await["cancellable"], true);
    let config = check(&mut ws, "subagent").await;
    assert_eq!(config["options"][0]["value"], "child");
    let commands = check(&mut ws, "subagent").await;
    assert_eq!(commands["commands"][0]["name"], "analyze");
    let cleared = check(&mut ws, "subagent").await;
    assert!(cleared["state"].is_null());
    assert_eq!(cleared["cancellable"], false);
    assert_eq!(cleared["metadata"], json!({"set":{"revision":2}}));
    let changed = check(&mut ws, "subagent").await;
    assert_eq!(changed["title"], "Historical worker");
    assert_eq!(changed["cancellable"], false);
    assert_eq!(changed["commands"], commands["commands"]);
    check(&mut ws, "turnEnded").await;
}
