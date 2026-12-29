//! Loopback ingress. Only the signed event identity reaches the workflow, never arbitrary payload text.
use super::{
    Arc, HashMap, HeaderMap, Hub, LabFeature, Path, PathBuf, Result, State, StatusCode, Value,
    WorkflowDelivery, WorkflowTrigger, github, run,
};
use aws_lc_rs::hmac;
use axum::body::Bytes;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tuki_protocol::WorkflowEvent;

const UNAVAILABLE: &str = "Cannot access the system credential store. Unlock it or configure TUKI_WORKFLOW_KEYS_FILE for a file-managed workflow.";

async fn credential<T: Send + 'static>(
    id: &str,
    slot: &str,
    action: impl FnOnce(keyring::Entry) -> keyring::Result<T> + Send + 'static,
) -> Result<T> {
    let profile = crate::paths::get().data.as_ref().ok_or(UNAVAILABLE)?;
    let scope = Sha256::digest(profile.as_os_str().as_encoded_bytes());
    let name = format!("{}/{id}/{slot}", BASE64_STANDARD.encode(scope));
    tokio::task::spawn_blocking(move || {
        let entry = keyring::Entry::new("Tuki workflow", &name)?;
        action(entry)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(|_| UNAVAILABLE.into())
}

pub(super) async fn forget_key(id: &str, slot: &str) {
    if credential(id, slot, |entry| entry.delete_credential())
        .await
        .is_err()
    {
        tracing::warn!("Could not remove an inactive workflow key from the credential store.");
    }
}

impl Hub {
    pub(in crate::runtime) async fn generate_workflow_key(
        &self,
        target: tuki_protocol::WorkflowTarget,
        rotate: bool,
    ) -> Result<Value> {
        let mut flow = self.data.lock().await.workflow(&target)?;
        if !matches!(
            flow.definition.trigger,
            WorkflowTrigger::Webhook {} | WorkflowTrigger::Github { .. }
        ) || flow.signing_key_id.is_some() != rotate
        {
            return Err("Review the current webhook setup.".into());
        }
        if !rotate && std::env::var_os("TUKI_WORKFLOW_KEYS_FILE").is_some() {
            return Err(
                "This host manages keys in TUKI_WORKFLOW_KEYS_FILE. Update the key there.".into(),
            );
        }
        // Write a fresh entry first. Only a committed pointer makes it authoritative.
        let slot = super::uuid();
        let secret = credential(&flow.id, &slot, |entry| {
            let secret = format!("{}{}", super::uuid(), super::uuid());
            entry.set_password(&secret)?;
            Ok(secret)
        })
        .await?;
        let old = flow.signing_key_id.replace(slot.clone());
        let saved = {
            let mut data = self.data.lock().await;
            match data.workflow(&target) {
                Ok(_) => self.checkpoint(&mut data, flow, None, &[]).await,
                Err(error) => Err(error),
            }
        };
        if let Err(error) = saved {
            forget_key(&target.id, &slot).await;
            return Err(error);
        }
        if let Some(old) = old {
            forget_key(&target.id, &old).await;
        }
        Ok(Value::String(secret))
    }
}

pub(super) async fn key(id: &str, slot: Option<&str>) -> Result<hmac::Key> {
    if let Some(slot) = slot {
        return credential(id, slot, |entry| {
            Ok(hmac::Key::new(
                hmac::HMAC_SHA256,
                entry.get_password()?.as_bytes(),
            ))
        })
        .await;
    }
    const INVALID: &str = "Configure a unique secret of at least 32 bytes for this workflow in TUKI_WORKFLOW_KEYS_FILE.";
    let path = std::env::var_os("TUKI_WORKFLOW_KEYS_FILE")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or(INVALID)?;
    let bytes = tokio::fs::read(path).await.map_err(|_| INVALID)?;
    let keys: HashMap<String, String> = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let secret = keys
        .get(id)
        .filter(|s| s.trim().len() >= 32)
        .ok_or(INVALID)?;
    if keys.values().filter(|other| *other == secret).count() != 1 {
        return Err(INVALID.into());
    }
    Ok(hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()))
}

fn signature(headers: &HeaderMap) -> Option<[u8; 32]> {
    let hex = headers
        .get("x-hub-signature-256")?
        .to_str()
        .ok()?
        .strip_prefix("sha256=")?;
    if hex.len() != 64 || !hex.is_ascii() {
        return None;
    }
    let mut bytes = [0; 32];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(bytes)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delivery {
    id: String,
}

fn event(trigger: &WorkflowTrigger, headers: &HeaderMap, bytes: &[u8]) -> Option<(String, String)> {
    let (source, identity) = match trigger {
        WorkflowTrigger::Webhook {} => {
            let delivery: Delivery = serde_json::from_slice(bytes).ok()?;
            if delivery.id.trim().is_empty() || delivery.id.len() > 128 {
                return None;
            }
            ("Webhook".into(), delivery.id)
        }
        WorkflowTrigger::Github { repo, event } => {
            let body: Value = serde_json::from_slice(bytes).ok()?;
            let (kind, field, label) = match event {
                WorkflowEvent::IssueOpened => ("issues", "issue", "issue"),
                WorkflowEvent::PullRequestOpened => ("pull_request", "pull_request", "PR"),
            };
            if headers.get("x-github-event")? != kind
                || body["action"] != "opened"
                || body["repository"]["full_name"] != *repo
                || body["issue"]["pull_request"].is_object()
            {
                return None;
            }
            let number = body[field]["number"].as_u64().filter(|n| *n > 0)?;
            // Delivery headers aren't signed. An opened item has a stable identity even on redelivery.
            (
                format!("GitHub {label} #{number}"),
                format!("{repo}/{kind}/{number}"),
            )
        }
        _ => return None,
    };
    let digest = Sha256::digest(identity.as_bytes());
    Some((source, BASE64_STANDARD.encode(digest)))
}

pub(in crate::runtime) async fn webhook(
    State(hub): State<Arc<Hub>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> StatusCode {
    let slot = {
        let data = hub.data.lock().await;
        if !data.lab_enabled(LabFeature::Workflows) {
            return StatusCode::NOT_FOUND;
        }
        data.workflows
            .get(&id)
            .and_then(|flow| flow.signing_key_id.clone())
    };
    let Some(signature) = signature(&headers) else {
        return StatusCode::UNAUTHORIZED;
    };
    let Ok(key) = key(&id, slot.as_deref()).await else {
        return StatusCode::UNAUTHORIZED;
    };
    if hmac::verify(&key, &bytes, &signature).is_err() {
        return StatusCode::UNAUTHORIZED;
    }
    let (root, definition) = {
        let data = hub.data.lock().await;
        let Some(flow) = data.workflows.get(&id).filter(|w| w.enabled) else {
            return StatusCode::NOT_FOUND;
        };
        (flow.root.clone(), flow.definition.clone())
    };
    let trigger = &definition.trigger;
    let Some((source, digest)) = event(trigger, &headers, &bytes) else {
        return StatusCode::UNPROCESSABLE_ENTITY;
    };
    if let WorkflowTrigger::Github { repo, .. } = trigger
        && github::origin(&root).await.as_ref().ok() != Some(repo)
    {
        return StatusCode::CONFLICT;
    }
    let mut data = hub.data.lock().await;
    let Some(mut flow) = data
        .workflows
        .get(&id)
        .filter(|w| w.enabled && w.root == root)
        .cloned()
    else {
        return StatusCode::NOT_FOUND;
    };
    if flow.signing_key_id != slot {
        return StatusCode::UNAUTHORIZED;
    }
    if !data.lab_enabled(LabFeature::Workflows)
        || super::json!(definition) != super::json!(flow.definition)
    {
        return StatusCode::CONFLICT;
    }
    match hub
        .store
        .run(WorkflowDelivery {
            id,
            digest: digest.clone(),
        })
        .await
    {
        Ok(Value::Bool(true)) => return StatusCode::OK,
        Ok(Value::Bool(false)) => {}
        _ => return StatusCode::INTERNAL_SERVER_ERROR,
    }
    if flow.pending_deliveries.len() >= 100 {
        flow.refused_deliveries = Some(
            flow.refused_deliveries
                .unwrap_or_default()
                .saturating_add(1),
        );
        return match hub.checkpoint(&mut data, flow, None, &[]).await {
            Ok(_) => StatusCode::TOO_MANY_REQUESTS,
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
    }
    if super::active(&flow) || !flow.pending_deliveries.is_empty() {
        flow.pending_deliveries
            .push(tuki_protocol::PendingDelivery {
                source,
                received_at: super::now(),
            });
    } else if run::begin(&data, &mut flow, source).is_err() {
        return StatusCode::CONFLICT;
    }
    match hub.checkpoint(&mut data, flow, Some(digest), &[]).await {
        Ok(_) => StatusCode::ACCEPTED,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}
