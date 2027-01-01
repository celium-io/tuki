//! Queue controls affect this session's future turns only. Uploaded files
//! remain private to the live grant until committed to a delegated prompt.
use super::{Caller, Hub, Result, Thread, Value, json, secrets, string, tool};
use crate::runtime::conversations::Attachment;
use serde::Deserialize;
use tuki_protocol::PromptImage;

pub(super) fn definitions() -> Vec<Value> {
    let id = json!({"type":"string","minLength":1,"maxLength":128});
    vec![
        tool(
            "tuki_queue",
            "List this thread's queued messages, edit text, cancel, move before another ID (omit beforeId for last), or promote to run next. Never interrupts the active turn. For changes supply id and any revision returned by list. For move and promote also supply the exact order returned by list.",
            json!({
                "action":{"enum":["list","edit","cancel","move","promote"]},
                "id":id,"revision":id,"order":{"type":"array","items":id,"uniqueItems":true},
                "beforeId":id,"text":{"type":"string","maxLength":32000}
            }),
            &["action"],
        ),
        tool(
            "tuki_attachment_prepare_upload",
            "Stage one non-hidden project file by relative path, up to 2 MiB. Supports PNG, JPEG, GIF, WebP, MP3, WAV, WebM, OGG, M4A, TXT, Markdown, JSON and PDF. The returned ID expires when workspace tools are revoked or this session closes.",
            json!({"path":{"type":"string","minLength":1,"maxLength":1024}}),
            &["path"],
        ),
        tool(
            "tuki_attachment_discard",
            "Discard one unused attachment ID staged in this session.",
            json!({"id":id}),
            &["id"],
        ),
    ]
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    List {},
    Edit {
        id: String,
        revision: Option<String>,
        text: String,
    },
    Cancel {
        id: String,
        revision: Option<String>,
    },
    Move {
        id: String,
        revision: Option<String>,
        order: Vec<String>,
        before_id: Option<String>,
    },
    Promote {
        id: String,
        revision: Option<String>,
        order: Vec<String>,
    },
}

fn list(thread: &Thread) -> Value {
    let queue: Vec<_> = thread
        .outbox
        .queue
        .iter()
        .map(|item| {
            let mut entry = json!({
                "id": item.id,
                "text": item.prompt.text,
                "attachmentCount": item.prompt.images.len(),
            });
            if let Some(revision) = &item.revision {
                entry["revision"] = json!(revision);
            }
            entry
        })
        .collect();
    let order: Vec<_> = thread.outbox.queue.iter().map(|item| &item.id).collect();
    let mut result = json!({"queue":queue,"order":order,"paused":thread.chat.paused});
    secrets::redact(&mut result);
    result
}

async fn prepare(hub: &Hub, caller: &Caller, path: &str) -> Result<Value> {
    let root = {
        let d = hub.data.lock().await;
        caller.check_launch(&d)?;
        d.threads[&caller.id].meta.workspace.clone()
    };
    let (name, data) = crate::uploads::upload(std::path::Path::new(&root), path).await?;
    let ext = name
        .rsplit_once('.')
        .ok_or("Unsupported attachment type.")?
        .1
        .to_ascii_lowercase();
    let mime_type = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg".into(),
        "png" | "gif" | "webp" => format!("image/{ext}"),
        "mp3" => "audio/mpeg".into(),
        "m4a" => "audio/mp4".into(),
        "wav" | "webm" | "ogg" => format!("audio/{ext}"),
        "txt" => "text/plain".into(),
        "md" => "text/markdown".into(),
        "json" | "pdf" => format!("application/{ext}"),
        _ => return Err("Unsupported attachment type.".into()),
    };
    let mut d = hub.data.lock().await;
    caller.check_launch(&d)?;
    let thread = d.thread(&caller.id)?;
    if thread.meta.workspace != root {
        return Err("The project changed while reading the file.".into());
    }
    let file = Attachment::from(PromptImage {
        stored: None,
        mime_type,
        data,
        name: Some(name),
    });
    Thread::check_attachments(&thread.uploads, std::slice::from_ref(&file.image))?;
    let response = json!({"id":file.id,"mimeType":file.image.mime_type});
    thread.uploads.push(file);
    Ok(response)
}

pub(super) async fn call(hub: &Hub, caller: &Caller, name: &str, args: Value) -> Result<Value> {
    if name == "tuki_attachment_prepare_upload" {
        return prepare(hub, caller, &string(&args["path"])?).await;
    }
    let mut d = hub.data.lock().await;
    caller.live_thread(&d)?;
    if name == "tuki_attachment_discard" {
        let thread = d.thread(&caller.id)?;
        let index = thread
            .uploads
            .iter()
            .position(|a| a.id == args["id"])
            .ok_or("Unknown or expired upload.")?;
        return Ok(json!({"discarded":thread.uploads.remove(index).id}));
    }
    let action: Action = serde_json::from_value(args)?;
    if !matches!(action, Action::List {}) {
        caller.check_launch(&d)?;
    }
    let thread = d.thread(&caller.id)?;
    match action {
        Action::List {} => return Ok(list(thread)),
        Action::Edit { id, revision, text } => {
            thread.edit_queued(&id, revision.as_deref(), text, None, None)?
        }
        Action::Cancel { id, revision } => thread.remove_queued(&id, revision.as_deref())?,
        Action::Move {
            id,
            revision,
            order,
            before_id,
        } => thread.move_queued(&id, revision.as_deref(), &order, before_id.as_deref())?,
        Action::Promote {
            id,
            revision,
            order,
        } => thread.move_queued(
            &id,
            revision.as_deref(),
            &order,
            order.first().map(String::as_str),
        )?,
    }
    thread.save(&hub.store).await?;
    hub.notify();
    Ok(list(thread))
}
