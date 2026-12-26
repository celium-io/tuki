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

pub(super) async fn key(id: &str) -> Result<hmac::Key> {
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
    if !hub.data.lock().await.lab_enabled(LabFeature::Workflows) {
        return StatusCode::NOT_FOUND;
    }
    let Some(signature) = signature(&headers) else {
        return StatusCode::UNAUTHORIZED;
    };
    let Ok(key) = key(&id).await else {
        return StatusCode::UNAUTHORIZED;
    };
    if hmac::verify(&key, &bytes, &signature).is_err() {
        return StatusCode::UNAUTHORIZED;
    }
    let (root, revision, trigger) = {
        let data = hub.data.lock().await;
        let Some(flow) = data.workflows.get(&id).filter(|w| w.enabled) else {
            return StatusCode::NOT_FOUND;
        };
        (
            flow.root.clone(),
            flow.revision.clone(),
            flow.definition.trigger.clone(),
        )
    };
    let Some((source, digest)) = event(&trigger, &headers, &bytes) else {
        return StatusCode::UNPROCESSABLE_ENTITY;
    };
    if let WorkflowTrigger::Github { repo, .. } = &trigger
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
    if flow.revision != revision || run::begin(&data, &mut flow, source).is_err() {
        return StatusCode::CONFLICT;
    }
    match hub.checkpoint(&mut data, flow, Some(digest), &[]).await {
        Ok(_) => StatusCode::ACCEPTED,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}
