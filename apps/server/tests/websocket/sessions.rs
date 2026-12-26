use super::*;

async fn list(ws: &mut Socket) -> Value {
    send(ws, json!({"type":"listSessions","cursor":null})).await;
    check(ws, "sessions").await
}

fn mutation(operation: &str, id: &str) -> Value {
    match operation {
        "delete" => json!({"type":"deleteSession","sessionId":id}),
        "archive" | "unarchive" => {
            json!({"type":"archiveSession","sessionId":id,"archived":operation=="archive"})
        }
        _ => unreachable!(),
    }
}

#[tokio::test]
async fn session_changes_update_the_list_in_both_versions() {
    for version in ["v2", "v1"] {
        let mut ws = protocol_fixture("--manage", version).await;
        let page = list(&mut ws).await;
        for key in ["canArchive", "canDelete"] {
            assert_eq!(page[key], true);
        }
        let target = &page["sessions"][0];
        assert_eq!(target["sessionId"], "previous");
        assert_eq!(target["archived"], false);
        let mut expected = page["sessions"].as_array().unwrap().clone();
        assert_eq!(expected.len(), 2);
        assert_eq!(expected[1]["sessionId"], "neighbor");
        assert_eq!(expected[1]["archived"], false);
        for operation in ["archive", "unarchive", "delete"] {
            send(&mut ws, mutation(operation, "previous")).await;
            if operation == "delete" {
                assert_eq!(check(&mut ws, "deleted").await["sessionId"], "previous");
                expected.remove(0);
                send(&mut ws, mutation("delete", "previous")).await;
                check(&mut ws, "notice").await;
            } else {
                let change = check(&mut ws, "archived").await;
                assert_eq!(change["sessionId"], "previous");
                assert_eq!(change["archived"], operation == "archive");
                expected[0]["archived"] = change["archived"].clone();
            }
            assert_eq!(
                list(&mut ws).await["sessions"],
                json!(expected),
                "session list after {version} {operation}"
            );
        }
    }
}

#[tokio::test]
async fn session_changes_reject_unavailable_active_foreign_and_expired_targets() {
    for version in ["v1", "v2"] {
        let mut unsupported = protocol_fixture("--manage-disabled", version).await;
        let page = list(&mut unsupported).await;
        assert_eq!(page["canArchive"], false);
        assert_eq!(page["canDelete"], false);
        let mut ws = protocol_fixture("--manage-stale", version).await;
        let original = list(&mut ws).await;
        assert_eq!(original["sessions"][2]["sessionId"], "root");
        assert_eq!(original["cursor"], "next");
        send(&mut ws, json!({"type":"listSessions","cursor":"next"})).await;
        let next = check(&mut ws, "sessions").await;
        assert_eq!(next["sessions"][0]["sessionId"], "neighbor");
        assert_eq!(next["sessions"][1]["sessionId"], "root");
        for operation in ["archive", "unarchive", "delete"] {
            send(&mut unsupported, mutation(operation, "previous")).await;
            check(&mut unsupported, "notice").await;
            for id in ["previous", "foreign", "root"] {
                send(&mut ws, mutation(operation, id)).await;
                check(&mut ws, "notice").await;
            }
        }
        assert_eq!(list(&mut ws).await, original);
        assert_eq!(list(&mut unsupported).await, page);
    }
}

#[tokio::test]
async fn failed_session_changes_redact_errors_and_revoke_uncertain_targets() {
    for version in ["v1", "v2"] {
        for flag in ["--manage-denied", "--manage-malformed"] {
            let mut ws = protocol_fixture(flag, version).await;
            let original = list(&mut ws).await;
            for operation in ["archive", "unarchive", "delete"] {
                send(&mut ws, mutation(operation, "previous")).await;
                let failure = check(&mut ws, "notice").await;
                assert_eq!(
                    failure["message"],
                    "Could not confirm the session change. Refresh the session list.",
                    "{version} {operation} {flag}"
                );
                assert_eq!(failure["failedSessionChange"]["sessionId"], "previous");
                let uncertain = flag == "--manage-malformed";
                assert_eq!(failure["failedSessionChange"]["uncertain"], uncertain);
                // Check access before a fresh list can restore the old target.
                send(&mut ws, mutation(operation, "previous")).await;
                let again = check(&mut ws, "notice").await;
                assert_eq!(again["message"] != failure["message"], uncertain);
                assert_eq!(list(&mut ws).await, original);
            }
        }
    }
}

#[tokio::test]
async fn failed_session_refresh_revokes_the_old_list() {
    for version in ["v1", "v2"] {
        let mut ws = protocol_fixture("--manage-list-failure", version).await;
        let original = list(&mut ws).await;
        send(&mut ws, json!({"type":"listSessions","cursor":null})).await;
        let notice = check(&mut ws, "notice").await;
        for operation in ["archive", "unarchive", "delete"] {
            send(&mut ws, mutation(operation, "previous")).await;
            check(&mut ws, "notice").await;
        }
        assert_eq!(notice["message"], "Could not refresh the session list.");
        assert_eq!(list(&mut ws).await, original);
    }
}

#[tokio::test]
async fn failed_session_details_and_titles_do_not_echo_private_errors() {
    for version in ["v1", "v2"] {
        for flag in ["--manage-status-error", "--manage-options-error"] {
            let mut ws = protocol_fixture(flag, version).await;
            let original = list(&mut ws).await;
            send(
                &mut ws,
                json!({"type":"inspectSession","sessionId":"previous"}),
            )
            .await;
            assert_eq!(
                check(&mut ws, "notice").await["message"],
                "Could not load session details.",
                "{version} {flag}"
            );
            assert_eq!(list(&mut ws).await, original);
        }
        let mut ws = protocol_fixture("--manage-title-error", version).await;
        send(&mut ws, json!({"type":"setTitle","title":"Updated"})).await;
        assert_eq!(
            check(&mut ws, "notice").await["message"],
            "Could not confirm the session title change.",
            "{version} title"
        );
    }
}
