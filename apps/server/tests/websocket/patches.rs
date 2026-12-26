use super::*;

#[tokio::test]
async fn inspection_reports_the_listed_session_foreground_and_background() {
    let mut ws = protocol_fixture("--status", "v2").await;
    send(&mut ws, json!({"type":"listSessions","cursor":null})).await;
    check(&mut ws, "sessions").await;
    for _ in 0..2 {
        send(
            &mut ws,
            json!({"type":"inspectSession","sessionId":"previous"}),
        )
        .await;
        let report = check(&mut ws, "sessionDetails").await;
        assert_eq!(report["sessionId"], "previous");
        assert_eq!(report["details"][0], "open");
        assert_eq!(report["foreground"], "requires_action");
        assert_eq!(report["background"], json!(["Terminal build"]));
    }
}

#[tokio::test]
async fn root_patches_and_extensions_survive_the_wire() {
    let mut ws = preview_peer("").await;
    send(&mut ws, json!({"type":"prompt","text":"patches"})).await;
    let m = check(&mut ws, "snapshot").await;
    assert_eq!(m["metadata"], json!({"set":{"keep":1,"remove":2}}));
    assert_eq!(m["text"], "Hello");
    let m = check(&mut ws, "snapshot").await;
    assert_eq!(m["contentChanged"], false);
    assert_eq!(m["metadata"], json!({"set":{"remove":null}}));
    let file = check(&mut ws, "chunk").await;
    assert_eq!(file["messageId"], "m");
    assert_eq!(file["images"][0]["data"], "AQ==");
    let m = check(&mut ws, "snapshot").await;
    assert_eq!(m["contentChanged"], true);
    assert_eq!(m["metadata"], "clear");
    assert_eq!(
        check(&mut ws, "sessionInfo").await["metadata"]["set"]["label"],
        "session"
    );
    assert_eq!(
        check(&mut ws, "work").await["metadata"]["set"]["label"],
        "tool"
    );
    assert_eq!(check(&mut ws, "work").await["metadata"], "clear");
    let usage = check(&mut ws, "usage").await;
    assert_eq!(usage["metadata"]["set"]["label"], "meter");
    assert_eq!(usage["cleared"], json!(["used"]));
    let ext = check(&mut ws, "extension").await;
    assert_eq!(ext["owner"], "root");
    assert_eq!(ext["name"], "_example/status");
    assert_eq!(ext["fields"]["type"], "permission");
    assert_eq!(ext["fields"]["nested"]["x"], 2);
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn a_skill_capable_session_starts_with_no_skills_when_commands_are_omitted() {
    let mut ws = peer("--omit-commands", "v2", "", json!({"type":"start"})).await;
    check(&mut ws, "session").await;
    check(&mut ws, "config").await;
    let initial = check(&mut ws, "commands").await;
    assert_eq!(initial["commands"], json!([]));
    assert_eq!(initial["skills"], json!([]));
}

#[tokio::test]
async fn advertised_skills_keep_paths_and_replace_the_invocation_set() {
    async fn check_prompt(ws: &mut Socket, text: &str, expected: Value) {
        send(ws, json!({"type":"prompt","text":text})).await;
        let echo = check(ws, "snapshot").await;
        let blocks: Value = serde_json::from_str(echo["text"].as_str().unwrap()).unwrap();
        assert_eq!(blocks, expected);
        check(ws, "turnEnded").await;
    }

    let mut ws = peer("--contexts", "v2", "", json!({"type":"start"})).await;
    check(&mut ws, "session").await;
    check(&mut ws, "config").await;
    let initial = check(&mut ws, "commands").await;
    let path = std::env::current_dir()
        .expect("workspace")
        .join(".agents")
        .join("skills")
        .join("review")
        .join("SKILL.md");
    assert_eq!(
        initial["skills"],
        json!([{"name":"review","description":"Review changes","path":path}])
    );
    send(&mut ws, json!({"type":"prompt","text":"replace-skills"})).await;
    let revised = check(&mut ws, "commands").await;
    assert_eq!(
        revised["skills"],
        json!([{"name":"outline","description":"Outline files"}])
    );
    assert_eq!(revised["commands"][1]["hint"], "Skill");
    check(&mut ws, "turnEnded").await;
    check_prompt(
        &mut ws,
        "$review",
        json!([{"type":"text","text":"$review"}]),
    )
    .await;
    check_prompt(
        &mut ws,
        "$outline",
        json!([{"type":"skill","name":"outline"}]),
    )
    .await;
    send(&mut ws, json!({"type":"prompt","text":"clear-skills"})).await;
    assert_eq!(check(&mut ws, "commands").await["skills"], json!([]));
    check(&mut ws, "turnEnded").await;
    check_prompt(
        &mut ws,
        "$outline",
        json!([{"type":"text","text":"$outline"}]),
    )
    .await;
}

#[tokio::test]
async fn inline_skills_require_both_agent_support_and_a_listed_name() {
    for flag in ["--inline", "--only-leading", "--no-skills"] {
        let mut ws = peer(flag, "v2", "", json!({"type":"start"})).await;
        check(&mut ws, "session").await;
        check(&mut ws, "config").await;
        let commands = check(&mut ws, "commands").await;
        assert_eq!(commands.get("skills").is_some(), flag != "--no-skills");
        send(
            &mut ws,
            json!({"type":"prompt","text":"Start $review then /other /review now"}),
        )
        .await;
        assert_eq!(
            check(&mut ws, "turnEnded").await["stopReason"],
            "end_turn",
            "{flag}"
        );
    }
}

#[tokio::test]
async fn compaction_updates_preserve_omissions_and_clear_independently() {
    let mut ws = preview_peer("").await;
    send(&mut ws, json!({"type":"prompt","text":"summaries"})).await;
    let first = check(&mut ws, "activity").await;
    assert_eq!(first["metadata"]["set"]["source"], 1);
    assert_eq!(first["id"], "compact:c");
    assert_eq!(first["text"], "First");
    for (text, status) in [
        ("First part", "in_progress"),
        ("problem", "failed"),
        ("First part", "failed"),
        ("", "completed"),
    ] {
        let next = check(&mut ws, "activity").await;
        assert_eq!(next["text"], text);
        assert_eq!(next["title"], format!("Context compaction - {status}"));
        assert_eq!(next["append"], false);
        if status == "completed" {
            assert_eq!(next["metadata"], "clear");
        }
    }
    let message = check(&mut ws, "activity").await;
    assert_eq!(message["metadata"]["set"]["id"], 1);
    assert_eq!(message["attachments"][0]["data"], "AQ==");
    assert_eq!(message["title"], "writer / source \u{2192} editor / target");
    let meta = check(&mut ws, "activity").await;
    assert_eq!(meta["metadata"], "clear");
    assert_eq!(meta["append"], true);
    assert_eq!(message["title"], meta["title"]);
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn v1_vendor_updates_are_scoped_and_inert() {
    let mut ws = protocol_fixture("", "v1").await;
    send(&mut ws, json!({"type":"prompt","text":"extension"})).await;
    let event = check(&mut ws, "extension").await;
    assert_eq!(event["owner"], "root");
    assert_eq!(event["name"], "_test/event");
    assert_eq!(
        event["fields"],
        json!({"value":"known","type":"permission"})
    );
    check(&mut ws, "turnEnded").await;
}

#[tokio::test]
async fn held_prompt_streams_state_and_output_before_receipt_and_accepts_stop() {
    let mut ws = preview_peer("--state-held").await;
    send(&mut ws, json!({"type":"prompt","text":"wait"})).await;
    for state in ["requires_action", "unknown"] {
        assert_eq!(check(&mut ws, "workState").await["state"], state);
    }
    assert_eq!(check(&mut ws, "chunk").await["text"], "Waiting");
    assert_eq!(check(&mut ws, "work").await["cancellable"], true);
    send(
        &mut ws,
        json!({"type":"cancelWork","kind":"tool","owner":"root","id":"same"}),
    )
    .await;
    let item = check(&mut ws, "work").await;
    assert_eq!(item["id"], "same");
    assert_eq!(item["cancellable"], false);
    send(&mut ws, json!({"type":"cancel"})).await;
    assert_eq!(check(&mut ws, "workState").await["state"], "idle");
    assert_eq!(check(&mut ws, "turnEnded").await["stopReason"], "cancelled");
}

#[tokio::test]
async fn resume_restores_live_foreground_cancellation_even_without_a_local_prompt() {
    for import in [false, true] {
        let mut ws = if import {
            peer(
                "--resume-running",
                "v2",
                "",
                json!({"type":"import","sessionId":"root"}),
            )
            .await
        } else {
            peer(
                "--resume-running",
                "v2",
                "&sessionId=root",
                json!({"type":"start"}),
            )
            .await
        };
        for kind in ["session", "config", "commands"] {
            check(&mut ws, kind).await;
        }
        assert_eq!(check(&mut ws, "workState").await["state"], "running");
        send(&mut ws, json!({"type":"cancel"})).await;
        assert_eq!(check(&mut ws, "workState").await["state"], "idle");
        assert_eq!(check(&mut ws, "turnEnded").await["stopReason"], "cancelled");
    }
}
