//! Web Push is scoped to a browser grant in the private device database.
use super::{DENIED, Devices, Grant, Registry, Result, URL_SAFE_NO_PAD, now, uuid};
use base64::Engine;
use futures_util::{StreamExt, stream};
use rusqlite::{OptionalExtension, params};
use std::time::Duration;
use tuki_protocol::{AlertKind, NotificationOptions, WebPushAction, WebPushState, WebSubscription};
use web_push_native::{
    WebPushBuilder,
    jwt_simple::algorithms::{ECDSAP256PublicKeyLike, ES256KeyPair},
    p256::PublicKey,
};

const INVALID: &str = "Invalid browser subscription.";
const STALE: &str = "Notifications changed. Reopen settings and try again.";

fn builder(sub: &WebSubscription) -> Option<WebPushBuilder> {
    // A paired client must never turn the host into an arbitrary HTTP client.
    if sub.endpoint.len() > 4096 || sub.auth.len() != 22 || sub.p256dh.len() != 87 {
        return None;
    }
    let url = reqwest::Url::parse(&sub.endpoint).ok()?;
    if url.as_str() != sub.endpoint
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
        || !matches!(
            url.host_str()?,
            "fcm.googleapis.com" | "updates.push.services.mozilla.com" | "web.push.apple.com"
        )
        || url.path().len() < 2
    {
        return None;
    }
    let key = PublicKey::from_sec1_bytes(&URL_SAFE_NO_PAD.decode(&sub.p256dh).ok()?).ok()?;
    let auth = URL_SAFE_NO_PAD.decode(&sub.auth).ok()?.try_into().ok()?;
    Some(WebPushBuilder::new(sub.endpoint.parse().ok()?, key, auth))
}

impl Devices {
    fn web_key(&self) -> Result<ES256KeyPair> {
        if let Some(bytes) = self
            .db
            .query_row("SELECT key FROM vapid WHERE id = 1", [], |r| {
                r.get::<_, Vec<u8>>(0)
            })
            .optional()?
        {
            return ES256KeyPair::from_bytes(&bytes)
                .map_err(|_| "Browser notifications unavailable.".into());
        }
        let key = ES256KeyPair::generate();
        self.db.execute(
            "INSERT INTO vapid (id, key) VALUES (1, ?1)",
            [key.to_bytes()],
        )?;
        Ok(key)
    }

    fn web_status(&self, id: &str) -> Result<WebPushState> {
        let key = self.web_key()?;
        let public_key =
            URL_SAFE_NO_PAD.encode(key.public_key().public_key().to_bytes_uncompressed());
        let (revision, choices) = self.db.query_row(
            "SELECT w.revision, w.choices FROM phones AS p LEFT JOIN web_push AS w ON p.id=w.device
             WHERE p.id=?1 AND p.expires>?2", params![id, now() as i64],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?))
        ).optional()?.ok_or(DENIED)?;
        Ok(WebPushState {
            public_key,
            revision,
            choices: choices.as_deref().map(serde_json::from_str).transpose()?,
        })
    }
}

impl Registry {
    pub(in crate::runtime) async fn web_push(
        &self,
        grant: &Grant,
        action: WebPushAction,
    ) -> Result<WebPushState> {
        grant.check()?;
        if grant.expires.is_none() || grant.host.is_some() {
            return Err(DENIED.into());
        }
        let id = grant.id.clone();
        self.run(move |d| {
            let current = d.web_status(&id)?;
            let mut invalidate = vec![id.clone()];
            match action {
                WebPushAction::Status => return Ok(current),
                WebPushAction::Disable {revision} => {
                    if current.revision.as_deref() != Some(&revision) {return Err(STALE.into());}
                    d.db.execute("DELETE FROM web_push WHERE device=?1", [&id])?;
                }
                WebPushAction::Subscribe {revision, subscription, choices} => {
                    if revision != current.revision {return Err(STALE.into());}
                    builder(&subscription).ok_or(INVALID)?;
                    let tx = d.db.transaction()?;
                    if let Some(other) = tx.query_row("SELECT device FROM web_push WHERE endpoint=?1", [&subscription.endpoint], |row| row.get::<_, String>(0)).optional()? {
                        invalidate.push(other);
                    }
                    tx.execute("DELETE FROM web_push WHERE device=?1 OR endpoint=?2", params![id, subscription.endpoint])?;
                    tx.execute("INSERT INTO web_push (device, endpoint, subscription, choices, revision, since)
                        VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![id, subscription.endpoint, serde_json::to_string(&subscription)?,
                            serde_json::to_string(&choices)?, uuid(), now() as i64])?;
                    tx.commit()?;
                }
            }
            for device in invalidate {
                if let Some(pending) = d.web_sends.remove(&device) {
                    pending.send_replace(true);
                }
            }
            d.web_status(&id)
        }).await
    }
}

fn enabled(options: &NotificationOptions, kind: AlertKind, side: bool) -> bool {
    (!side || options.side_chats)
        && match kind {
            AlertKind::Approval => options.approvals,
            AlertKind::Question => options.questions,
            AlertKind::Completed => options.finished,
            AlertKind::Failure => options.failures,
        }
}

use crate::runtime::{Arc, Data, Hub};
use tuki_protocol::{NotificationPreview, ThreadAlert};

fn payload(
    data: &Data,
    event: &ThreadAlert,
    device: &str,
    options: &NotificationOptions,
) -> Option<Vec<u8>> {
    let t = data.threads.get(&event.thread_id)?;
    if !t.accepts_alert(event) || !enabled(options, event.kind, t.meta.fields["sideChat"] == true) {
        return None;
    }
    let project = data.preferences["projectTitles"][&t.meta.workspace]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| t.meta.workspace.rsplit(['/', '\\']).find(|s| !s.is_empty()));
    let title = t.meta.fields["title"].as_str();
    let parts = match options.preview {
        NotificationPreview::Private => [None, None],
        NotificationPreview::Project => [project, None],
        NotificationPreview::Thread => [project, title],
    };
    let context: String = parts
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
        .chars()
        .filter(|c| !c.is_control())
        .take(160)
        .collect();
    serde_json::to_vec(&serde_json::json!({
        "event":{"id":event.id, "threadId":event.thread_id, "kind":event.kind},
        "device":device, "context":context, "sound":options.sound
    }))
    .ok()
}

struct Recipient {
    id: String,
    revision: String,
    subscription: WebSubscription,
    choices: NotificationOptions,
    revoked: tokio::sync::watch::Receiver<bool>,
    replaced: tokio::sync::watch::Receiver<bool>,
    expires: i64,
}

impl Registry {
    async fn recipients_for_web(&self, at: u64) -> Result<Vec<Recipient>> {
        self.run(move |d| {
            let rows =
                d.db.prepare(
                    "SELECT p.id, w.revision, w.subscription, w.choices, p.expires
                 FROM web_push AS w JOIN phones AS p ON p.id=w.device
                 WHERE p.expires>?1 AND w.since<=?2",
                )?
                .query_map(params![now() as i64, at as i64], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows
                .into_iter()
                .filter_map(|(id, revision, subscription, choices, expires)| {
                    Some(Recipient {
                        replaced: d
                            .web_sends
                            .entry(id.clone())
                            .or_insert_with(|| tokio::sync::watch::channel(false).0)
                            .subscribe(),
                        revoked: d.subscribe(id.clone()),
                        id,
                        revision,
                        expires,
                        subscription: serde_json::from_str(&subscription).ok()?,
                        choices: serde_json::from_str(&choices).ok()?,
                    })
                })
                .collect())
        })
        .await
    }

    async fn send_web(&self, hub: &Hub, event: &ThreadAlert, target: &Recipient) -> Result<()> {
        let body = {
            let data = hub.data.lock().await;
            let Some(body) = payload(&data, event, &target.id, &target.choices) else {
                return Ok(());
            };
            body
        };
        let revision = target.revision.clone();
        let origin = self.origin.clone();
        let sub = target.subscription.clone();
        let request = self
            .run(move |d| {
                let key = d.web_key()?;
                let request = builder(&sub)
                    .ok_or(INVALID)?
                    .with_vapid(&key, &origin)
                    .build(body)
                    .map_err(|_| INVALID)?;
                if !d.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM web_push WHERE revision=?1)",
                    [revision],
                    |r| r.get::<_, bool>(0),
                )? {
                    return Err(STALE.into());
                }
                Ok(request)
            })
            .await?;
        let (mut parts, body) = request.into_parts();
        parts
            .headers
            .insert("ttl", axum::http::HeaderValue::from_static("30"));
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(10))
            .build()?;
        let request = client
            .post(&target.subscription.endpoint)
            .headers(parts.headers)
            .body(body);
        // A reply or withdrawal may have arrived while encrypting.
        if !hub
            .data
            .lock()
            .await
            .threads
            .get(&event.thread_id)
            .is_some_and(|t| t.accepts_alert(event))
        {
            return Ok(());
        }
        let mut revoked = target.revoked.clone();
        let mut replaced = target.replaced.clone();
        let remaining = Duration::from_millis((target.expires as u64).saturating_sub(now()));
        if remaining.is_zero() {
            return Ok(());
        }
        let response = tokio::select! {
            biased;
            _ = revoked.wait_for(|stop| *stop) => return Ok(()),
            _ = replaced.wait_for(|stop| *stop) => return Ok(()),
            _ = tokio::time::sleep(remaining) => return Ok(()),
            reply = request.send() => reply?,
        };
        if matches!(response.status().as_u16(), 404 | 410) {
            let revision = target.revision.clone();
            self.run(move |d| {
                d.db.execute("DELETE FROM web_push WHERE revision=?1", [revision])?;
                Ok(())
            })
            .await?;
        }
        response.error_for_status()?;
        Ok(())
    }

    pub(in crate::runtime) fn notify_web(&self, hub: &Arc<Hub>, event: ThreadAlert) {
        let devices = self.clone();
        let hub = Arc::downgrade(hub);
        let at = now();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let Some(hub) = hub.upgrade() else { return };
            let Ok(recipients) = devices.recipients_for_web(at).await else {
                return;
            };
            let (devices, hub, event) = (&devices, &hub, &event);
            stream::iter(recipients)
                .for_each_concurrent(4, |target| async move {
                    // Provider errors can include the endpoint, a capability URL.
                    if devices.send_web(hub, event, &target).await.is_err() {
                        tracing::warn!("Browser notification skipped.");
                    }
                })
                .await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::Thread;
    use serde_json::{Value, json};

    #[test]
    fn only_selected_names_reach_the_encrypted_notification() -> Result<()> {
        let mut data = Data::default();
        data.threads.insert("thread".into(), Thread::new(json!({
            "id":"thread","workspace":"example/orchard","provider":"example","title":"Review"
        }),vec![],Value::Null)?);
        let mut event = ThreadAlert {
            id: "turn".into(),
            thread_id: "thread".into(),
            kind: AlertKind::Completed,
            last_position: Some(15),
        };
        let mut options = NotificationOptions {
            approvals: true,
            questions: false,
            finished: true,
            failures: false,
            sound: false,
            side_chats: false,
            preview: NotificationPreview::Private,
        };
        let read = |options: &NotificationOptions| -> Value {
            serde_json::from_slice(&payload(&data, &event, "phone", options).unwrap()).unwrap()
        };
        assert_eq!(
            read(&options),
            json!({"event":{"id":"turn","threadId":"thread","kind":"completed"},
            "device":"phone","context":"","sound":false})
        );
        options.preview = NotificationPreview::Project;
        assert_eq!(read(&options)["context"], "orchard");
        options.preview = NotificationPreview::Thread;
        assert_eq!(read(&options)["context"], "orchard · Review");
        assert!(!enabled(&options, AlertKind::Completed, true));
        assert!(!enabled(&options, AlertKind::Failure, false));
        event.kind = AlertKind::Approval;
        // No pending request has this ID anymore.
        assert!(payload(&data, &event, "phone", &options).is_none());
        Ok(())
    }

    #[test]
    fn signs_and_encrypts_without_sending_to_a_provider() -> Result<()> {
        let server = ES256KeyPair::generate();
        let browser = ES256KeyPair::generate();
        let subscription = WebSubscription {
            endpoint: "https://web.push.apple.com/test".into(),
            p256dh: URL_SAFE_NO_PAD
                .encode(browser.public_key().public_key().to_bytes_uncompressed()),
            auth: URL_SAFE_NO_PAD.encode([1; 16]),
        };
        let request = builder(&subscription)
            .unwrap()
            .with_vapid(&server, "https://example.org")
            .build(b"Example notification".to_vec())
            .map_err(|_| INVALID)?;
        assert_eq!(request.headers()["content-encoding"], "aes128gcm");
        assert!(request.headers().contains_key("authorization"));
        assert!(!request.body().windows(7).any(|b| b == b"Example"));
        Ok(())
    }
}
