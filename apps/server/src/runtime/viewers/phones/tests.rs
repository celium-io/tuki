use super::*;

#[test]
fn only_one_canonical_https_origin_can_use_browser_credentials() {
    for site in [
        "https://phone.example.org",
        "https://phone.example.org:9443",
    ] {
        assert!(valid_origin(site));
        for suffix in ["/", "/path", "\\", "#pair", "?query", " ", "/..", "\n"] {
            assert!(!valid_origin(&format!("{site}{suffix}")));
        }
    }
    for site in [
        "http://phone.example.org",
        "capacitor://localhost",
        "https://localhost",
        "null",
        "",
        "https://user@phone.example.org",
        "https://phone.example.org:443",
    ] {
        assert!(!valid_origin(site));
    }
    let mut headers = HeaderMap::new();
    assert_eq!(origin(&headers), None);
    headers.append(header::ORIGIN, "https://phone.example.org".parse().unwrap());
    assert_eq!(origin(&headers), Some("https://phone.example.org"));
    headers.append(header::ORIGIN, "https://other.example.org".parse().unwrap());
    assert_eq!(origin(&headers), None);
}

#[test]
fn the_cookie_is_private_secure_and_unambiguous() {
    let response = set_cookie("value", LIFETIME);
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        response.headers()[header::SET_COOKIE],
        "__Host-tuki=value; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000"
    );
    let mut headers = HeaderMap::new();
    headers.insert(
        header::COOKIE,
        "session=other; tuki=ignored".parse().unwrap(),
    );
    assert_eq!(cookie(&headers), None);
    headers.append(header::COOKIE, "other=; __Host-tuki=one".parse().unwrap());
    assert_eq!(cookie(&headers).as_deref(), Some("one"));
    headers.append(header::COOKIE, "__Host-tuki=two".parse().unwrap());
    assert_eq!(cookie(&headers), None);
}

#[test]
fn thread_control_requires_a_current_view_and_host_admin_is_always_denied() {
    let check = |command| {
        let cmd: Cmd = serde_json::from_value(command).unwrap();
        allowed("current", [Some("watch"), Some("second")], &cmd)
    };
    for id in ["current", "watch", "second", "other"] {
        for action in [
            json!({"type":"respond","requestId":"request","optionId":"allow"}),
            json!({"type":"submit","text":"reply"}),
            json!({"type":"stop"}),
            json!({"type":"resumeQueue","revision":"reviewed"}),
            json!({"type":"scheduleQuotaResume","ticket":"current"}),
            json!({"type":"cancelQuotaResume","ticket":"current"}),
            json!({"type":"resumeQuota","ticket":"current"}),
            json!({"type":"dismissQuota","ticket":"current"}),
        ] {
            assert_eq!(
                check(json!({"type":"thread","threadId":id,"action":action})),
                id != "other"
            );
        }
        // Typing can overlap a switch. Any of these threads can be opened anyway.
        assert!(check(
            json!({"type":"thread","threadId":id,"action":{"type":"setDraft","draft":"reply"}})
        ));
        for action in [
            json!({"type":"deleteThread"}),
            json!({"type":"setBrowserAccess","enabled":true}),
            json!({"type":"setArchived","archived":true}),
            json!({"type":"changeProvider","provider":"other"}),
        ] {
            assert!(!check(
                json!({"type":"thread","threadId":id,"action":action})
            ));
        }
    }
    for command in [
        json!({"type":"phones","action":"pair"}),
        json!({"type":"phones","action":"list"}),
        json!({"type":"phones","action":"revoke","id":"other"}),
        json!({"type":"browser"}),
        json!({"type":"terminal","command":{"type":"open","id":uuid(),"root":"project","cols":80,"rows":24}}),
        json!({"type":"draftIssue","draft":{"threadId":"current","root":"project","repo":"example/project","id":"7","revision":"reviewed","title":"Search","description":""}}),
        json!({"type":"newThread","root":"project","draft":"","parentId":"parent"}),
        json!({"type":"setWorkspaceTools","threadId":"current","revision":"rev","enabled":true}),
        json!({"type":"answerSecret","threadId":"current","requestId":"request","value":"example"}),
    ] {
        assert!(!check(command));
    }
    for revision in [
        json!("working"),
        json!("staged"),
        json!("untracked"),
        Value::Null,
    ] {
        let allowed = revision == "working" || revision == "staged";
        assert_eq!(
            check(
                json!({"type":"query","root":"project","query":{"type":"document","path":"example.txt","revision":revision}})
            ),
            allowed
        );
    }
}

#[test]
fn paired_workspaces_can_stage_one_file_but_bulk_staging_stays_on_the_host() {
    let git = |action| Cmd::Git {
        target: None,
        root: "project".into(),
        action,
    };
    let stage = git(GitAction::Stage {
        path: "example.txt".into(),
        version: "reviewed".into(),
    });
    let batch = git(GitAction::StageAll {
        paths: vec!["example.txt".into()],
        versions: vec!["reviewed".into()],
    });
    assert!(!allowed("current", [None; 2], &stage));
    assert!(!allowed("current", [None; 2], &batch));
    for terminal in [false, true] {
        assert!(workspace_allowed("current", [None; 2], terminal, &stage));
        assert!(!workspace_allowed("current", [None; 2], terminal, &batch));
    }
}

#[test]
fn phone_views_exclude_private_setup_and_local_controls() {
    let mut chat = json!({"secretRequest":{},"workspaceTools":{},"accountState":{},"githubRequest":{},
        "pendingWorkspaceTools":{},"listing":{},"quota":[],"permissions":[{"requestId":"ask"}]});
    filter_chat(&mut chat, false);
    assert_eq!(chat, json!({"permissions":[{"requestId":"ask"}]}));
    let mut thread = json!({"title":"Review","restoredThrough":6,"setup":{"servers":"private"},"futureField":{},
        "organization":{"type":"settled"},"pinned":true,"organizationRevision":"owner",
        "lastUpload":{"id":"batch","revision":1},"lastShare":{"id":"share","revision":2}});
    filter_thread(&mut thread);
    assert_eq!(
        thread,
        json!({"title":"Review","restoredThrough":6,"organization":{"type":"settled"},"pinned":true,
            "lastUpload":{"id":"batch","revision":1}})
    );
    let mut prefs = json!({"theme":"light","projectActions":{},"futureField":{}});
    filter_preferences(&mut prefs);
    assert_eq!(prefs, json!({"theme":"light"}));
}

#[test]
fn chat_only_approval_excludes_preexisting_file_contents() {
    let mut chat = json!({"permissions":[{"requestId":"host-write","presentation":"patch",
        "detail":"Replace routes.txt\nLine endings · LF → mixed\n@@ -1,3 +1,3 @@\n Home\n-Lake\n+Garden\r Private\n"}]});
    let original = chat.clone();
    filter_chat(&mut chat, true);
    assert_eq!(chat, original);
    filter_chat(&mut chat, false);
    assert_eq!(chat["permissions"][0]["hasInput"], false);
    assert_eq!(
        chat["permissions"][0]["detail"],
        "Replace routes.txt\nOnly additions shown. Review the full change on the host.\n+Garden"
    );
}
