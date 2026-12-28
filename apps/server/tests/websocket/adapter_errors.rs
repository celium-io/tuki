use super::*;

#[tokio::test]
async fn opening_errors_hide_adapter_text_and_keep_actionable_diagnostics() {
    for version in ["v1", "v2"] {
        for (method, query, message) in [
            (
                "initialize",
                "",
                "The agent reported a problem (error -32602).",
            ),
            (
                "session/new",
                "",
                "This agent needs you to sign in before it can answer.",
            ),
            (
                "session/resume",
                "&sessionId=root",
                "Could not reopen this session (error -32002). Try again or start a new thread.",
            ),
        ] {
            let flag = format!("--error-{method}");
            let mut ws = peer(&flag, version, query, json!({"type":"start"})).await;
            assert_eq!(
                check(&mut ws, "error").await["message"],
                message,
                "{version} {method}"
            );
        }
    }
}

#[tokio::test]
async fn rejected_prompts_do_not_expose_adapter_text() {
    for version in ["v1", "v2"] {
        let mut ws = protocol_fixture("--error-session/prompt", version).await;
        send(&mut ws, json!({"type":"prompt","text":"review"})).await;
        assert_eq!(
            check(&mut ws, "error").await["message"],
            "The agent reported a problem (error -32602).",
            "{version}"
        );
    }
}

#[tokio::test]
async fn only_the_submitted_session_can_signal_an_empty_codex_restart() {
    for version in ["v1", "v2"] {
        for (flag, message) in [
            (
                "--lost-current",
                "The empty session was lost when the Codex app-server restarted. Start a new session.",
            ),
            (
                "--lost-other",
                "The agent reported a problem (error -32603).",
            ),
            (
                "--lost-quoted",
                "The agent reported a problem (error -32603).",
            ),
        ] {
            let mut ws = protocol_fixture(flag, version).await;
            send(&mut ws, json!({"type":"prompt","text":"review"})).await;
            let error = check(&mut ws, "error").await;
            assert_eq!(error["message"], message, "{version} {flag}");
        }
    }
}
