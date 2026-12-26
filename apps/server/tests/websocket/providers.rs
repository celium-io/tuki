use super::*;

fn configuration() -> Value {
    json!({
        "providerId":"local", "apiType":"openai", "baseUrl":"https://example.org/v1",
        "headers":{"Authorization":"Bearer fixture","X-Route":"team"}, "_meta":{"test/revision":3}
    })
}

async fn command(ws: &mut Socket, action: &str, data: &str) {
    send(
        ws,
        json!({"type":"providers", "action":action, "data":data}),
    )
    .await;
}

// Read the actual refresh returned to the client, including the unchanged provider.
// The peer asserts the secret headers on input. They cannot appear in this output.
async fn expect_list(ws: &mut Socket, enabled: bool) {
    let reply = check(ws, "providerList").await;
    let actual: Value = serde_json::from_str(reply["providers"].as_str().unwrap()).unwrap();
    let mut local = json!({"providerId":"local","required":false,"supported":["openai"]});
    if enabled {
        local["current"] = json!({"apiType":"openai","baseUrl":"https://example.org/v1"});
    }
    assert_eq!(
        actual,
        json!([
            {"providerId":"primary","supported":["openai"],"required":true,
             "current":{"apiType":"openai","baseUrl":"https://primary.example/v1"}}, local
        ])
    );
}

#[tokio::test]
async fn provider_changes_refresh_the_effective_route_in_both_versions() {
    for version in ["v1", "v2"] {
        let mut ws = protocol_fixture("--providers", version).await;
        command(&mut ws, "list", "").await;
        expect_list(&mut ws, false).await;
        command(&mut ws, "set", &configuration().to_string()).await;
        expect_list(&mut ws, true).await;
        command(&mut ws, "disable", "local").await;
        expect_list(&mut ws, false).await;
    }
}

#[tokio::test]
async fn provider_failures_keep_the_route_private_and_unchanged() {
    for version in ["v1", "v2"] {
        for action in ["set", "disable"] {
            let mut ws = protocol_fixture(&format!("--reject-{action}"), version).await;
            command(&mut ws, "set", &configuration().to_string()).await;
            if action == "disable" {
                expect_list(&mut ws, true).await;
                command(&mut ws, "disable", "local").await;
            }
            let notice = check(&mut ws, "notice").await;
            assert_eq!(notice["message"], "The agent rejected the provider change.");
            command(&mut ws, "list", "").await;
            expect_list(&mut ws, action == "disable").await;
        }
    }
}

#[tokio::test]
async fn mandatory_unknown_and_inactive_providers_cannot_be_disabled() {
    for version in ["v1", "v2"] {
        let mut ws = protocol_fixture("--providers", version).await;
        for id in ["primary", "missing", "local"] {
            command(&mut ws, "disable", id).await;
            let notice = check(&mut ws, "notice").await;
            assert_eq!(notice["message"], "This provider cannot be disabled.");
        }
        command(&mut ws, "list", "").await;
        expect_list(&mut ws, false).await;
    }
}

#[tokio::test]
async fn disabling_rechecks_the_current_provider_policy() {
    for version in ["v1", "v2"] {
        let mut ws = protocol_fixture("--now-required", version).await;
        command(&mut ws, "set", &configuration().to_string()).await;
        expect_list(&mut ws, true).await;
        command(&mut ws, "disable", "local").await;
        let notice = check(&mut ws, "notice").await;
        assert_eq!(notice["message"], "This provider cannot be disabled.");
        command(&mut ws, "list", "").await;
        let reply = check(&mut ws, "providerList").await;
        let providers: Value = serde_json::from_str(reply["providers"].as_str().unwrap()).unwrap();
        assert_eq!(providers[1]["required"], true);
        assert_eq!(providers[1]["current"]["baseUrl"], "https://example.org/v1");
    }
}

#[tokio::test]
async fn failed_provider_refresh_never_exposes_adapter_error_details() {
    for version in ["v1", "v2"] {
        let mut ws = protocol_fixture("--reject-list", version).await;
        let config = configuration().to_string();
        for (action, data) in [("set", config.as_str()), ("list", ""), ("disable", "local")] {
            command(&mut ws, action, data).await;
            let notice = check(&mut ws, "notice").await;
            assert_eq!(notice["message"], "Could not refresh the provider list.");
        }
    }
}

#[tokio::test]
async fn unsupported_provider_requests_never_reach_the_adapter() {
    for version in ["v1", "v2"] {
        let mut ws = protocol_fixture("--no-providers", version).await;
        for (action, data) in [
            ("list", ""),
            ("set", &configuration().to_string()),
            ("disable", "local"),
        ] {
            command(&mut ws, action, data).await;
            let notice = check(&mut ws, "notice").await;
            let message = notice["message"].as_str().unwrap();
            assert!(message.contains("unavailable") || message.contains("does not support"));
        }
        send(&mut ws, json!({"type":"listSessions","cursor":null})).await;
        assert_eq!(
            check(&mut ws, "sessions").await["sessions"][0]["sessionId"],
            "previous"
        );
    }
}
