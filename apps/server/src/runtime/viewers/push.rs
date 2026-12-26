//! Best-effort delivery to the operator's optional, local phone relay.

use std::{num::NonZeroU16, path::Path, time::Duration};

use serde::Deserialize;
use serde_json::json;
use tuki_protocol::PushPlatform;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Relay {
    port: NonZeroU16,
    secret: String,
}

pub(in crate::runtime) async fn send(
    platform: PushPlatform,
    token: String,
    thread_id: String,
    approval: bool,
) {
    let file = std::env::var_os("TUKI_PUSH_RELAY_FILE");
    let path = file.as_deref().map(Path::new);
    if let Err(reason) = deliver(path, platform, &token, &thread_id, approval).await {
        // Neither the request nor an upstream error is safe to log.
        tracing::warn!("Phone notification skipped: {reason}");
    }
}

async fn deliver(
    path: Option<&Path>,
    platform: PushPlatform,
    token: &str,
    thread_id: &str,
    approval: bool,
) -> Result<(), &'static str> {
    let Some(path) = path else { return Ok(()) };
    const INVALID: &str = "invalid relay configuration";
    if !path.is_absolute() {
        return Err(INVALID);
    }
    // A new relay process chooses a fresh port and secret. Never accept a URL.
    let bytes = tokio::fs::read(path).await.map_err(|_| INVALID)?;
    let relay: Relay = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    if relay.secret.len() != 64 || !relay.secret.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(INVALID);
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "cannot initialize relay client")?;
    let response = client
        .post(format!("http://127.0.0.1:{}/push", relay.port))
        .bearer_auth(relay.secret)
        .header("content-type", "application/json")
        .body(json!({ "platform": platform, "token": token, "threadId": thread_id, "approval": approval }).to_string())
        .send()
        .await
        .map_err(|_| "relay unavailable")?;
    if !response.status().is_success() {
        return Err("relay rejected notification");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        http::{HeaderMap, StatusCode},
        routing::post,
    };
    use serde_json::Value;
    use tokio::{net::TcpListener, sync::mpsc};

    #[tokio::test]
    async fn disabled_or_invalid_configuration_never_posts() {
        let file = std::env::temp_dir().join(format!("push-{}", uuid::Uuid::new_v4()));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let secret = "a".repeat(64);
        let attempt = |path| deliver(path, PushPlatform::Ios, "aabb", "thread", true);
        assert_eq!(attempt(None).await, Ok(()));
        assert!(attempt(Some(Path::new("local.json"))).await.is_err());
        assert!(attempt(Some(&file)).await.is_err());
        for config in [
            json!({"port": 0, "secret": secret}),
            json!({"port": port, "secret": "too-short"}),
            json!({"port": port, "secret": "z".repeat(64)}),
            json!({"port": port, "secret": secret, "host": "example.com"}),
        ] {
            tokio::fs::write(&file, config.to_string()).await.unwrap();
            assert_eq!(
                attempt(Some(&file)).await,
                Err("invalid relay configuration")
            );
        }
        tokio::fs::remove_file(file).await.unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(50), listener.accept())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn exact_events_reach_the_relay_once_even_on_rejection_or_redirect() {
        let file = std::env::temp_dir().join(format!("push-{}", uuid::Uuid::new_v4()));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let secret = "a".repeat(64);
        tokio::fs::write(&file, json!({"port": port, "secret": secret}).to_string())
            .await
            .unwrap();
        let (tx, mut requests) = mpsc::unbounded_channel();
        let app = Router::new().route(
            "/push",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let status = match body["token"].as_str() {
                    Some("rejected") => StatusCode::BAD_GATEWAY,
                    Some("redirect") => StatusCode::TEMPORARY_REDIRECT,
                    _ => StatusCode::NO_CONTENT,
                };
                tx.send((headers, body)).unwrap();
                async move { (status, [("location", "/push")]) }
            }),
        );
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        for (platform, name, token, approval, success) in [
            (PushPlatform::Ios, "ios", "aabb", true, true),
            (PushPlatform::Android, "android", "device", false, true),
            (PushPlatform::Android, "android", "rejected", true, false),
            (PushPlatform::Android, "android", "redirect", false, false),
        ] {
            let thread = uuid::Uuid::new_v4().to_string();
            let result = deliver(Some(&file), platform, token, &thread, approval).await;
            assert_eq!(result.is_ok(), success);
            let (headers, body) = requests.try_recv().expect("relay received event");
            assert_eq!(headers["authorization"], format!("Bearer {secret}"));
            assert_eq!(
                body,
                json!({"platform":name, "token":token, "threadId":thread, "approval":approval})
            );
            assert!(requests.try_recv().is_err());
        }
        task.abort();
        let _ = task.await;
        assert_eq!(
            deliver(Some(&file), PushPlatform::Ios, "aabb", "thread", true).await,
            Err("relay unavailable")
        );
        tokio::fs::remove_file(file).await.unwrap();
    }
}
