use super::super::{Client, Login};
use super::*;
use serde_json::json;

const SITE: &str = "https://phone.example.org";

fn registry() -> Result<Registry> {
    Registry::new(SITE.into(), Connection::open_in_memory()?)
}

async fn issue(db: &Registry) -> Result<String> {
    db.manage(PhoneAction::Pair)
        .await?
        .pair
        .ok_or_else(|| "Missing pair".into())
}

#[tokio::test]
async fn migration_never_upgrades_a_companion_and_only_browsers_can_redeem_workspace_access()
-> Result<()> {
    let connection = Connection::open_in_memory()?;
    connection.execute_batch(
        "CREATE TABLE phones (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, digest BLOB NOT NULL UNIQUE,
            expires INTEGER, push TEXT
         ) STRICT;",
    )?;
    for (id, expires) in [("native", None), ("browser", Some(i64::MAX))] {
        connection.execute(
            "INSERT INTO phones (id,name,digest,expires) VALUES (?1,?1,?2,?3)",
            params![id, &Sha256::digest(id)[..], expires],
        )?;
    }
    let db = Registry::new(SITE.into(), connection)?;
    for (id, browser) in [("native", false), ("browser", true)] {
        let access = db.login(id.into(), browser).await?.access();
        assert!(!access.workspace && !access.terminal);
    }
    for terminal in [false, true] {
        let code = db
            .manage(PhoneAction::PairWorkspace { terminal })
            .await?
            .pair
            .unwrap();
        assert!(db.pair(code.clone(), "App".into(), false).await.is_err());
        let key = db.pair(code, "Browser".into(), true).await?;
        assert!(db.login(key.clone(), false).await.is_err());
        let access = db.login(key, true).await?.access();
        assert!(access.workspace);
        assert_eq!(access.terminal, terminal);
        let next = db.pair(issue(&db).await?, "Companion".into(), true).await?;
        assert!(!db.login(next, true).await?.workspace());
    }
    Ok(())
}

#[tokio::test]
async fn one_unexpired_challenge_can_enrol_exactly_one_device() -> Result<()> {
    let db = registry()?;
    let expired = issue(&db).await?;
    db.inner
        .lock()
        .unwrap()
        .challenge
        .as_mut()
        .unwrap()
        .code
        .expire();
    assert!(db.pair(expired, "Test".into(), false).await.is_err());
    let replaced = issue(&db).await?;
    let code = issue(&db).await?;
    assert!(db.pair(replaced, "Test".into(), false).await.is_err());
    for name in ["", "   ", "bad\nname", &"x".repeat(161)] {
        assert!(db.pair(code.clone(), name.into(), false).await.is_err());
    }
    let (native, web) = tokio::join!(
        db.pair(code.clone(), "Native".into(), false),
        db.pair(code.clone(), "Browser".into(), true)
    );
    assert_ne!(native.is_ok(), web.is_ok());
    let browser = web.is_ok();
    let key = native.or(web)?;
    assert!(db.pair(code, "Again".into(), false).await.is_err());
    assert!(db.login(key.clone(), !browser).await.is_err());
    let grant = db.login(key, browser).await?;
    let list = db.manage(PhoneAction::List).await?;
    let name = if browser { "Browser" } else { "Native" };
    assert_eq!(
        json!(list),
        json!({"origin":SITE, "devices":[{"id":grant.id, "name":name,"online":true}]})
    );
    Ok(())
}

#[tokio::test]
async fn only_hashed_access_survives_restart_and_revocation_stops_all_viewers() -> Result<()> {
    let file = std::env::temp_dir().join(format!("tuki-phones-{}.sqlite3", uuid()));
    let db = Registry::open(SITE.into(), &file)?;
    let code = issue(&db).await?;
    let key = db.pair(code.clone(), "Tablet".into(), false).await?;
    let other = db.pair(issue(&db).await?, "Other".into(), false).await?;
    let pending = issue(&db).await?;
    drop(db);
    let bytes = std::fs::read(&file)?;
    for secret in [&code, &key, &other, &pending] {
        assert!(!bytes.windows(secret.len()).any(|b| b == secret.as_bytes()));
    }
    let db = Registry::open(SITE.into(), &file)?;
    assert!(db.pair(pending, "Unknown".into(), false).await.is_err());
    let mut first = db.login(key.clone(), false).await?;
    let second = db.login(key.clone(), false).await?;
    let neighbor = db.login(other.clone(), false).await?;
    let id = first.id.clone();
    for _ in 0..2 {
        let reply = db.manage(PhoneAction::Revoke { id: id.clone() }).await?;
        assert_eq!(
            json!(reply.devices),
            json!([{"id":neighbor.id,"name":"Other","online":true}])
        );
    }
    tokio::time::timeout(Duration::from_secs(1), first.revoked()).await?;
    assert!(first.invalid() && second.invalid() && !neighbor.invalid());
    drop(neighbor);
    assert_eq!(db.manage(PhoneAction::List).await?.devices[0].online, None);
    drop(db);
    let db = Registry::open(SITE.into(), &file)?;
    assert!(db.login(key, false).await.is_err());
    db.login(other, false).await?.check()?;
    drop(db);
    std::fs::remove_file(file)?;
    Ok(())
}

#[tokio::test]
async fn browser_login_expires_and_forget_uses_only_the_authenticated_cookie() -> Result<()> {
    let db = registry()?;
    let native = db.pair(issue(&db).await?, "App".into(), false).await?;
    let token = db.pair(issue(&db).await?, "Web".into(), true).await?;
    let auth = || serde_json::from_value(json!({"version":1,"cookie":true})).unwrap();
    for client in [
        Client::Native,
        Client::Browser(None),
        Client::Browser(Some(native.clone())),
    ] {
        assert!(db.authenticate(client, auth()).await.is_err());
    }
    let Login::Device(mut grant, _) = db
        .authenticate(Client::Browser(Some(token.clone())), auth())
        .await?
    else {
        panic!("Expected a browser login")
    };
    assert!(
        db.register(&grant, PushPlatform::Ios, "registration".into())
            .await
            .is_err()
    );
    db.forget_cookie(native.clone()).await?;
    db.login(native, false).await?.check()?;
    db.forget_cookie(token.clone()).await?;
    assert!(db.login(token, true).await.is_err());
    assert!(grant.invalid());
    let expired = db.pair(issue(&db).await?, "Web".into(), true).await?;
    grant = db.login(expired.clone(), true).await?;
    grant.expires = Some(now() as i64);
    tokio::time::timeout(Duration::from_secs(1), grant.revoked()).await?;
    assert!(grant.invalid());
    db.inner
        .lock()
        .unwrap()
        .db
        .execute("UPDATE phones SET expires=1 WHERE expires IS NOT NULL", [])?;
    assert!(db.login(expired, true).await.is_err());
    let list = db.manage(PhoneAction::List).await?;
    assert_eq!(list.devices.len(), 1);
    Ok(())
}

#[tokio::test]
async fn push_registration_rotates_and_revocation_removes_only_the_right_device() -> Result<()> {
    let db = registry()?;
    let mut grants = Vec::new();
    for (name, address) in [("First", "aabb"), ("Other", "ccdd")] {
        let key = db.pair(issue(&db).await?, name.into(), false).await?;
        let grant = db.login(key, false).await?;
        db.register(&grant, PushPlatform::Ios, address.into())
            .await?;
        grants.push(grant);
    }
    let stale = &grants[0];
    for invalid in ["", "x\ny", "bad/token", &"a".repeat(4097)] {
        assert!(
            db.register(stale, PushPlatform::Android, invalid.into())
                .await
                .is_err()
        );
    }
    for invalid in ["abc", "xyz0"] {
        assert!(
            db.register(stale, PushPlatform::Ios, invalid.into())
                .await
                .is_err()
        );
    }
    db.register(stale, PushPlatform::Android, "replacement".into())
        .await?;
    let addresses = db.recipients().await?;
    assert_eq!(addresses.len(), 2);
    let (_, _, revoked) = addresses
        .iter()
        .find(|(p, t, _)| matches!(p, PushPlatform::Android) && t == "replacement")
        .unwrap();
    db.forget(stale).await?;
    assert!(*revoked.borrow());
    assert!(
        db.register(stale, PushPlatform::Ios, "ccdd".into())
            .await
            .is_err()
    );
    let remaining = db.recipients().await?;
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].1, "ccdd");
    assert!(!*remaining[0].2.borrow());
    Ok(())
}

#[tokio::test]
async fn a_failed_write_does_not_consume_a_code_or_partially_revoke_a_phone() -> Result<()> {
    let db = registry()?;
    let code = issue(&db).await?;
    let readonly = |yes| {
        db.inner
            .lock()
            .unwrap()
            .db
            .pragma_update(None, "query_only", yes)
    };
    readonly(true)?;
    assert!(db.pair(code.clone(), "Phone".into(), false).await.is_err());
    readonly(false)?;
    let key = db.pair(code, "Phone".into(), false).await?;
    let grant = db.login(key.clone(), false).await?;
    readonly(true)?;
    assert!(db.forget(&grant).await.is_err());
    grant.check()?;
    db.login(key, false).await?.check()?;
    Ok(())
}

#[tokio::test]
async fn web_push_is_private_revision_checked_and_bound_to_a_live_browser() -> Result<()> {
    use tuki_protocol::WebPushAction;
    let db = registry()?;
    let device = db.pair(issue(&db).await?, "App".into(), false).await?;
    let app = db.login(device, false).await?;
    assert!(db.web_push(&app, WebPushAction::Status).await.is_err());
    let device = db.pair(issue(&db).await?, "Browser".into(), true).await?;
    let grant = db.login(device, true).await?;
    let original = db.web_push(&grant, WebPushAction::Status).await?;
    assert!(original.choices.is_none());
    let endpoint = "https://web.push.apple.com/test-subscription";
    let action = |url: &str, revision: Option<String>| -> Result<WebPushAction> {
        Ok(serde_json::from_value(json!({
            "action":"subscribe","revision":revision,"subscription":{
                "endpoint":url, "auth":URL_SAFE_NO_PAD.encode([1;16]), "p256dh":original.public_key
            },
            "choices":{"approvals":true,"questions":false,"finished":true,"failures":true,
                "sideChats":false,"sound":false,"preview":"private"}
        }))?)
    };
    let enabled = db.web_push(&grant, action(endpoint, None)?).await?;
    let revision = enabled.revision.clone().unwrap();
    let reply = json!(enabled).to_string();
    assert!(!reply.contains("test-subscription") && !reply.contains("p256dh"));
    assert_eq!(enabled.public_key, original.public_key);
    assert!(db.web_push(&grant, action(endpoint, None)?).await.is_err());
    for invalid in [
        "https://127.0.0.1/test",
        "http://web.push.apple.com/test",
        "https://web.push.apple.com.example.org/test",
        "https://somebody@web.push.apple.com/test",
        "https://web.push.apple.com:8080/test",
    ] {
        assert!(
            db.web_push(&grant, action(invalid, Some(revision.clone()))?)
                .await
                .is_err()
        );
    }
    let choices = db
        .web_push(&grant, WebPushAction::Status)
        .await?
        .choices
        .unwrap();
    assert!(choices.approvals && !choices.questions && !choices.sound);
    let id = grant.id.clone();
    let pending = db
        .run(move |d| {
            Ok(d.web_sends
                .entry(id)
                .or_insert_with(|| watch::channel(false).0)
                .subscribe())
        })
        .await?;
    let next = db
        .web_push(&grant, action(endpoint, Some(revision.clone()))?)
        .await?;
    assert!(*pending.borrow());
    assert!(
        db.web_push(&grant, WebPushAction::Disable { revision })
            .await
            .is_err()
    );
    let disabled = db
        .web_push(
            &grant,
            WebPushAction::Disable {
                revision: next.revision.unwrap(),
            },
        )
        .await?;
    assert!(disabled.choices.is_none());
    db.web_push(&grant, action(endpoint, None)?).await?;
    db.manage(PhoneAction::Revoke {
        id: grant.id.clone(),
    })
    .await?;
    assert!(db.web_push(&grant, WebPushAction::Status).await.is_err());
    db.run(|d| {
        assert_eq!(
            d.db.query_row("SELECT COUNT(*) FROM web_push", [], |r| r.get::<_, i64>(0))?,
            0
        );
        Ok(())
    })
    .await
}
