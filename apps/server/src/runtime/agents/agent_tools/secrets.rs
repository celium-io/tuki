//! One pending prompt or one redeemable credential per live agent. Neither
//! state is serialized. Only the public prompt is projected to a selected UI.
use super::{
    Arc, Caller, Data, Duration, HeaderMap, Hub, IntoResponse, Response, Result, State, StatusCode,
    Thread, Value, json, now, tool, uuid,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::{sync::oneshot, time::Instant};
use tuki_protocol::SecretRequest;

// Leave time for the ACP relay's 60-second HTTP timeout.
const PROMPT_TTL: Duration = Duration::from_secs(50);
const REDEEM_TTL: Duration = Duration::from_secs(60);
const EXPIRED: &str = "Credential request expired or already resolved.";
pub(in crate::runtime) const PREFIX: &str = "tuki_secret_";
const MASK: &str = "[credential hidden]";
// A hyphenated UUID. Keep trailing shell syntax visible.
const BODY_LEN: usize = 36;

fn token() -> String {
    format!("{PREFIX}{}", uuid())
}

pub(crate) fn output_preview(text: &str) -> String {
    // Keep one extra character to distinguish a clipped view from a complete one.
    // Mask before clipping. Redaction can shorten the tail by an arbitrary amount.
    let mut masked;
    let clean = if text.contains(PREFIX) {
        masked = text.to_owned();
        redact_text(&mut masked, 0, &mut 0);
        &masked
    } else {
        text
    };
    let start = clean.floor_char_boundary(clean.len().saturating_sub(8193));
    clean[start..].to_owned()
}

// Providers may echo a live bearer in tool output, shell commands, approval
// details or messages. Redact before projection, including historical replay.
pub(crate) fn redact(value: &mut Value) {
    match value {
        Value::String(text) => redact_text(text, 0, &mut 0),
        Value::Array(items) => items.iter_mut().for_each(redact),
        Value::Object(object) => {
            // Metadata and extension keys are provider-supplied too. Renaming
            // them to a common mask could overwrite an unrelated field.
            object.retain(|key, value| {
                if key.contains(PREFIX) {
                    let mut filtered = key.clone();
                    redact_text(&mut filtered, 0, &mut 0);
                    if filtered != *key {
                        return false;
                    }
                }
                redact(value);
                true
            });
        }
        _ => {}
    }
}

pub(in crate::runtime) fn redact_event(event: &mut Value) {
    // Incremental text is filtered as it is assembled per transcript entry.
    let streaming = matches!(
        event["type"].as_str(),
        Some(
            "agentText"
                | "userText"
                | "thought"
                | "chunk"
                | "childText"
                | "childMessage"
                | "activity"
                | "snapshot"
        )
    );
    if let Some(object) = event.as_object_mut() {
        for (key, value) in object {
            if key != "text" || !streaming {
                redact(value);
            }
        }
    }
}

// Scan only new text and a possible prefix spanning the chunk boundary.
// Retain a count of masked bytes, never the secret or a copy of its bearer.
pub(crate) fn redact_text(text: &mut String, previous: usize, remaining: &mut usize) {
    fn body_len(s: &str, limit: usize) -> usize {
        s.bytes()
            .take(limit)
            .take_while(|b| b.is_ascii_hexdigit() || *b == b'-')
            .count()
    }
    if *remaining > 0 {
        let n = body_len(&text[previous..], *remaining);
        text.replace_range(previous..previous + n, "");
        *remaining = if previous == text.len() {
            *remaining - n
        } else {
            0
        };
    }
    let start = text.floor_char_boundary(previous.saturating_sub(PREFIX.len() - 1));
    let Some(offset) = text[start..].find(PREFIX) else {
        return;
    };
    let original = text.split_off(start + offset);
    let mut tail = original.as_str();
    while let Some((before, body)) = tail.split_once(PREFIX) {
        text.push_str(before);
        let n = body_len(body, BODY_LEN);
        // Leave unrelated variable names and file paths alone.
        if n < BODY_LEN && n < body.len() {
            text.push_str(PREFIX);
            tail = body;
            continue;
        }
        text.push_str(MASK);
        tail = &body[n..];
        if tail.is_empty() {
            *remaining = BODY_LEN - n;
        }
    }
    text.push_str(tail);
}

pub(super) fn definitions() -> Vec<Value> {
    vec![tool(
        "request_secret",
        "Ask the user for one credential for a trusted local command. State exactly which command needs it and why. Never include a credential in the arguments. The result contains a one-use secretRef and loopback URL. POST with Authorization: Bearer <secretRef> and pipe the response directly into the command. Never display, log or save it. Use within 60 seconds and before the turn ends.",
        json!({
            "label":{"type":"string","minLength":1,"maxLength":80},
            "reason":{"type":"string","minLength":1,"maxLength":400}
        }),
        &["label", "reason"],
    )]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    label: String,
    reason: String,
}

struct Delivery {
    token: String,
    expires_at: u64,
}

pub(in crate::runtime) struct Secret {
    caller: Caller,
    deadline: Instant,
    state: Stage,
}

enum Stage {
    Pending {
        request: SecretRequest,
        reply: oneshot::Sender<Option<Delivery>>,
    },
    Ready {
        digest: [u8; 32],
        value: String,
    },
}

impl Thread {
    pub(in crate::runtime) fn clear_secret_wait(&mut self) {
        if let Some(Secret {
            state: Stage::Pending { request, .. },
            ..
        }) = self.secret.take()
        {
            self.profile.answer(&request.request_id);
        }
    }
}

impl Secret {
    pub(in crate::runtime) fn pending(&self) -> Option<&SecretRequest> {
        match &self.state {
            Stage::Pending { request, reply }
                if !reply.is_closed() && Instant::now() < self.deadline =>
            {
                Some(request)
            }
            _ => None,
        }
    }

    // Expire even if the MCP caller drops its request or no viewer is connected.
    // A timer from a previous request must never clear a newer live request.
    fn schedule_expiry(&self, hub: &Arc<Hub>) {
        let weak = Arc::downgrade(hub);
        let id = self.caller.id.clone();
        let deadline = self.deadline;
        tokio::spawn(async move {
            tokio::time::sleep_until(deadline).await;
            if let Some(hub) = weak.upgrade()
                && let Some(thread) = hub.data.lock().await.threads.get_mut(&id)
                && let Some(expired) = thread.secret.take_if(|s| s.deadline <= Instant::now())
            {
                if let Stage::Pending { request, .. } = expired.state {
                    thread.profile.answer(&request.request_id);
                }
                hub.notify();
            }
        });
    }
}

pub(super) async fn call(
    hub: &Arc<Hub>,
    caller: &Caller,
    _name: &str,
    args: Value,
) -> Result<Value> {
    let Request { label, reason } = serde_json::from_value(args)?;
    if label.trim().is_empty() || reason.trim().is_empty() {
        return Err("Describe the credential and its purpose.".into());
    }
    let (reply, answer) = oneshot::channel();
    {
        let mut data = hub.data.lock().await;
        caller.check(&data)?;
        let thread = data.thread(&caller.id)?;
        if thread
            .secret
            .as_ref()
            .is_some_and(|s| s.deadline > Instant::now())
        {
            return Err("Finish the current credential request first.".into());
        }
        thread.clear_secret_wait();
        let request = SecretRequest {
            request_id: uuid(),
            label,
            reason,
            expires_at: now() + PROMPT_TTL.as_millis() as u64,
        };
        thread
            .profile
            .workspace_wait(&request.request_id, tuki_protocol::ActivityKind::Question);
        let secret = Secret {
            caller: caller.clone(),
            deadline: Instant::now() + PROMPT_TTL,
            state: Stage::Pending { request, reply },
        };
        secret.schedule_expiry(hub);
        thread.secret = Some(secret);
    }
    hub.notify();
    let delivery = answer
        .await
        .map_err(|_| EXPIRED)?
        .ok_or("Credential request declined.")?;
    Ok(json!({
        "secretRef":delivery.token,
        "url":format!("{}/secret", hub.origin),
        "expiresAt":delivery.expires_at,
    }))
}

pub(in crate::runtime) async fn answer(
    hub: &Arc<Hub>,
    selected: &str,
    id: &str,
    request_id: &str,
    value: Option<String>,
) -> Result<()> {
    if id != selected {
        return Err("Select the requesting thread first.".into());
    }
    if value
        .as_ref()
        .is_some_and(|v| v.is_empty() || v.len() > 8192 || v.contains(['\r', '\n', '\0']))
    {
        return Err("Enter a single line of up to 8192 bytes.".into());
    }
    let mut data = hub.data.lock().await;
    let current = data
        .threads
        .get(id)
        .and_then(|t| t.secret.as_ref())
        .ok_or(EXPIRED)?;
    if current.pending().is_none_or(|r| r.request_id != request_id) {
        return Err(EXPIRED.into());
    }
    current.caller.check(&data)?;
    let thread = data.thread(id)?;
    let Some(Secret {
        caller,
        state: Stage::Pending { reply, .. },
        ..
    }) = thread.secret.take()
    else {
        return Err(EXPIRED.into());
    };
    thread.profile.answer(request_id);
    if let Some(value) = value {
        let token = token();
        let secret = Secret {
            caller,
            deadline: Instant::now() + REDEEM_TTL,
            state: Stage::Ready {
                digest: Sha256::digest(token.as_bytes()).into(),
                value,
            },
        };
        reply
            .send(Some(Delivery {
                token,
                expires_at: now() + REDEEM_TTL.as_millis() as u64,
            }))
            .map_err(|_| EXPIRED)?;
        secret.schedule_expiry(hub);
        thread.secret = Some(secret);
    } else {
        reply.send(None).map_err(|_| EXPIRED)?;
    }
    Ok(())
}

// Shared workspace routes only bind to loopback. No URLs contain credentials.
pub(in crate::runtime) async fn redeem(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
) -> Response {
    if headers.contains_key("origin") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(token) = headers
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "))
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let mut data = hub.data.lock().await;
    let Some(value) = take(&mut data, token) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    (
        [
            ("cache-control", "no-store"),
            ("content-type", "application/octet-stream"),
            ("x-content-type-options", "nosniff"),
        ],
        value,
    )
        .into_response()
}

fn take(data: &mut Data, token: &str) -> Option<String> {
    if token.strip_prefix(PREFIX)?.len() != BODY_LEN {
        return None;
    }
    let expected: [u8; 32] = Sha256::digest(token.as_bytes()).into();
    let secret = data
        .threads
        .values()
        .filter_map(|thread| thread.secret.as_ref())
        .find(|s| matches!(&s.state, Stage::Ready {digest,..} if *digest == expected))?;
    secret.caller.check(data).ok()?;
    if Instant::now() >= secret.deadline {
        return None;
    }
    let id = secret.caller.id.clone();
    let Stage::Ready { value, .. } = data.threads.get_mut(&id)?.secret.take()?.state else {
        return None;
    };
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{Entries, HashMap, Store, mpsc};
    use tuki_protocol::{ThreadStatus, WorkspaceTools};

    #[test]
    fn echoes_are_hidden_without_masking_the_rest_of_the_command() {
        let token = token();
        let mut event = json!({
            "type":"work",
            "text":format!("Bearer {token} | next"),
            "nested":[{"output": format!("{token} / {token}")}],
            "path":"tuki_secret_test.txt"
        });
        redact_event(&mut event);
        assert_eq!(event["text"], format!("Bearer {MASK} | next"));
        assert_eq!(event["nested"][0]["output"], format!("{MASK} / {MASK}"));
        assert_eq!(event["path"], "tuki_secret_test.txt");
    }

    #[tokio::test]
    async fn typed_suggestions_mask_nested_values_before_display_and_reuse() {
        let token = token();
        let store = Store::new(
            crate::storage::sqlite::Sqlite::open(std::path::Path::new(":memory:")).unwrap(),
        );
        let mut thread = Thread::new(
            json!({"id":uuid(),"workspace":"project","provider":"agent"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        thread
            .receive(
                &store,
                tuki_protocol::ServerMessage::Suggestions {
                    prompts: vec![format!("Review {token}")],
                    attachments: vec![vec![tuki_protocol::PromptImage {
                        stored: None,
                        name: Some(token.clone()),
                        data: "AQ==".into(),
                        mime_type: "image/png".into(),
                    }]],
                    layouts: vec![vec![
                        json!({"text":token, (token.clone()):"private", "position":2}),
                    ]],
                },
            )
            .await
            .unwrap();
        let choice = &thread.chat.fields["suggestions"][0];
        assert_eq!(choice["text"], format!("Review {MASK}"));
        let prompt = &thread.chat.suggestions[choice["id"].as_str().unwrap()];
        assert_eq!(prompt.text, format!("Review {MASK}"));
        assert_eq!(prompt.images[0].name.as_deref(), Some(MASK));
        assert_eq!(
            prompt.layout.as_ref().unwrap()[0],
            json!({"text":MASK,"position":2})
        );
    }

    #[tokio::test]
    async fn snapshot_and_chunks_mask_a_reference_at_every_split() {
        let token = token();
        let store = Store::new(
            crate::storage::sqlite::Sqlite::open(std::path::Path::new(":memory:")).unwrap(),
        );
        let mut thread = Thread::new(
            json!({"id":uuid(),"workspace":"project","provider":"claude"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        for split in 0..=token.len() {
            let (head, tail) = token.split_at(split);
            for (kind, role, text) in [
                ("snapshot", "agent_message", format!("✓ {head}")),
                ("chunk", "agent", format!("{tail} !")),
            ] {
                let event = json!({"type":kind,"contentChanged":true,"messageId":"one","role":role,"text":text});
                thread.receive_json(&store, event).await.unwrap();
            }
            assert_eq!(thread.entries[0].fields["text"], format!("✓ {MASK} !"));
        }
        thread.save(&store).await.unwrap();
        let entries = store.run(Entries { id: thread.id() }).await.unwrap();
        assert_eq!(entries[0]["text"], format!("✓ {MASK} !"));
    }

    #[test]
    fn redemption_requires_a_live_matching_turn_and_unexpired_token() {
        let id = uuid();
        let token = token();
        let mut thread = Thread::new(
            json!({"id":id,"workspace":"project","provider":"claude"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let (tx, _rx) = mpsc::channel(1);
        thread.live = Some(tx);
        thread.chat.status = ThreadStatus::Working;
        thread.chat.workspace_tools = Some(WorkspaceTools {
            enabled: true,
            revision: "a".into(),
        });
        thread.secret = Some(Secret {
            caller: Caller {
                wake_epoch: 0,
                id: id.clone(),
                generation: thread.generation,
                turn: thread.turn,
                revision: "a".into(),
            },
            deadline: Instant::now(),
            state: Stage::Ready {
                digest: Sha256::digest(token.as_bytes()).into(),
                value: "fixture".into(),
            },
        });
        let mut data = Data {
            threads: HashMap::from([(id.clone(), thread)]),
            ..Data::default()
        };
        assert!(take(&mut data, &token).is_none());
        let thread = data.thread(&id).unwrap();
        thread.secret.as_mut().unwrap().deadline = Instant::now() + REDEEM_TTL;
        assert!(take(&mut data, &format!("{PREFIX}{id}.wrong")).is_none());
        data.thread(&id).unwrap().turn += 1;
        assert!(take(&mut data, &token).is_none());
        data.thread(&id).unwrap().turn -= 1;
        assert_eq!(take(&mut data, &token).as_deref(), Some("fixture"));
        assert!(take(&mut data, &token).is_none());
    }
}
