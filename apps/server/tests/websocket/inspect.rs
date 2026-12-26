use super::*;

#[tokio::test]
async fn inspect_uses_the_listed_roots_and_keeps_advisory_commands_out_of_the_live_session() {
    for version in ["v1", "v2"] {
        for flag in [
            "--inspect-roots",
            "--inspect-no-roots",
            "--inspect-disabled",
        ] {
            let mut ws = protocol_fixture(flag, version).await;
            send(&mut ws, json!({"type":"listSessions","cursor":null})).await;
            let page = check(&mut ws, "sessions").await;
            assert_eq!(page["canInspect"], flag != "--inspect-disabled");
            let roots = page["sessions"][0]["directories"].as_array().unwrap();
            assert_eq!(roots.len(), 2);
            assert!(roots[0].as_str().unwrap().ends_with("docs"));
            assert!(roots[1].as_str().unwrap().ends_with("tests"));
            for id in ["unlisted", "previous"] {
                send(&mut ws, json!({"type":"inspectSession","sessionId":id})).await;
                if id == "unlisted" || flag == "--inspect-disabled" {
                    check(&mut ws, "notice").await;
                    continue;
                }
                let details = check(&mut ws, "sessionDetails").await;
                assert_eq!(details["sessionId"], "previous");
                let expected = if version == "v2" {
                    json!(["Model = local", "Command /tidy", "Skill /outline"])
                } else {
                    json!(["Model = local"])
                };
                assert_eq!(details["details"], expected);
            }
            if version == "v2" {
                send(&mut ws, json!({"type":"prompt","text":"/review changes"})).await;
                assert_eq!(check(&mut ws, "chunk").await["text"], "Reviewed");
                check(&mut ws, "turnEnded").await;
            }
        }
    }
}
