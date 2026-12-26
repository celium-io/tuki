use super::*;

#[tokio::test]
async fn opening_errors_hide_adapter_text_and_keep_actionable_diagnostics() {
    for version in ["v1", "v2"] {
        for (method, query, message) in [
            ("initialize", "", "Invalid params"),
            (
                "session/new",
                "",
                "Authentication required. Open Agent account to sign in.",
            ),
            (
                "session/resume",
                "&sessionId=root",
                "Could not resume this session (Resource not found). Retry or start a new thread.",
            ),
        ] {
            let flag = format!("--error-{method}");
            let mut ws = peer(&flag, version, query, json!({"type":"start"})).await;
            assert_eq!(
                check(&mut ws, "error").await["message"],
                format!("Agent stopped: {message}"),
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
        let message = if version == "v1" {
            "Invalid params"
        } else {
            "Agent stopped: Invalid params"
        };
        assert_eq!(
            check(&mut ws, "error").await["message"],
            message,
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
            ("--lost-other", "Internal error"),
            ("--lost-quoted", "Internal error"),
        ] {
            let mut ws = protocol_fixture(flag, version).await;
            send(&mut ws, json!({"type":"prompt","text":"review"})).await;
            let error = check(&mut ws, "error").await;
            let prefix = if version == "v2" {
                "Agent stopped: "
            } else {
                ""
            };
            assert_eq!(
                error["message"],
                format!("{prefix}{message}"),
                "{version} {flag}"
            );
        }
    }
}
