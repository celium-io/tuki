//! Resolve ACP patch instructions before saving a thread or exposing its state.
use serde_json::{Value, json};

pub(super) fn apply_metadata(target: &mut Value, message: &Value) {
    let patch = &message["metadata"];
    if patch == "clear" {
        if let Some(fields) = target.as_object_mut() {
            fields.remove("metadata");
        }
    } else if let Some(fields) = patch["set"].as_object() {
        let metadata = &mut target["metadata"];
        if !metadata.is_object() {
            *metadata = json!({});
        }
        let current = metadata.as_object_mut().expect("metadata object");
        for (key, value) in fields {
            if value.is_null() {
                current.remove(key);
            } else {
                current.insert(key.clone(), value.clone());
            }
        }
    }
}

/// Detach the wire patch so a later full-row merge cannot overwrite its result.
pub(super) fn merge_patch(target: &mut Value, message: &mut Value) {
    apply_metadata(target, message);
    message
        .as_object_mut()
        .expect("wire message")
        .remove("metadata");
}

pub(super) fn resolve_new(message: &mut Value) {
    if let Some(patch) = message.as_object_mut().and_then(|m| m.remove("metadata")) {
        apply_metadata(message, &json!({"metadata":patch}));
    }
}

#[cfg(test)]
mod tests {
    use super::super::*;

    #[tokio::test]
    async fn transcript_patches_survive_import_and_reopen_without_restoring_controls() {
        let store = Store::new(
            crate::storage::sqlite::Sqlite::open(std::path::Path::new(":memory:")).unwrap(),
        );
        let mut t = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent","pendingSession":{"type":"import"}}),
            vec![],
            Value::Null,
        ).unwrap();
        for event in [
            json!({"type":"sessionInfo","timeChanged":false,"metadata":{"set":{"session":"root"}},"titleChanged":true,"title":"From replay"}),
            json!({"type":"snapshot","contentChanged":true,"role":"agent_message","messageId":"m","text":"Hello","images":[],"metadata":{"set":{"keep":1,"remove":2,"nested":{"old":true}}}}),
            json!({"type":"chunk","role":"thought","messageId":"m","text":"separate"}),
            json!({"type":"chunk","role":"agent","messageId":"m","text":"!","images":[{"mimeType":"image/png","data":"AQ=="}]}),
            json!({"type":"snapshot","role":"agent_message","messageId":"m","contentChanged":false,"text":"","images":[],"metadata":{"set":{"remove":null,"nested":{"new":null}}}}),
            json!({"type":"usage","used":3,"size":10,"cost":{"amount":4,"currency":"USD"},"metadata":{"set":{"local":1}}}),
            json!({"type":"work","title":"Run","text":"","status":"running","attachments":[],"owner":"root","id":"item","kind":"tool","cancellable":true,"metadata":{"set":{"a":1}}}),
            json!({"type":"work","title":"Run","text":"","status":"running","attachments":[],"owner":"root","id":"item","kind":"tool","cancellable":false,"metadata":{"set":{"b":2}}}),
            json!({"type":"session","sessionId":"root","canFork":false,"canTitle":false,"canList":false,"resumed":false}),
            json!({"type":"usage","cleared":["used","cost"],"clearCumulative":true}),
            json!({"type":"cursor","cursorId":"c","anchor":"m","before":false,"fork":false,"rewind":false,"metadata":{"set":{"key":"old"}}}),
            json!({"type":"cursor","cursorId":"c","anchor":"m","before":false,"fork":false,"rewind":false,"metadata":"clear"}),
            json!({"type":"extension","name":"_example/info","owner":"root","fields":{"type":"permission","action":"approve"}}),
        ] {
            t.receive_json(&store, event).await.unwrap();
        }
        assert_eq!(t.chat.fields["cursors"][0]["metadata"], Value::Null);
        assert!(t.chat.permissions.is_empty());
        assert!(t.chat.fields["liveWork"].as_array().unwrap().is_empty());
        t.save(&store).await.unwrap();
        let meta = store.run(Threads).await.unwrap()[0].clone();
        let entries = store.run(Entries { id: t.id() }).await.unwrap();
        let mut reopened =
            Thread::new(meta, entries.as_array().unwrap().clone(), Value::Null).unwrap();
        assert_eq!(reopened.meta.fields["metadata"]["session"], "root");
        assert_eq!(reopened.meta.fields["title"], "From replay");
        assert_eq!(
            reopened.meta.fields["usage"],
            json!({"size":10,"metadata":{"local":1}})
        );
        assert_eq!(reopened.entries.len(), 4);
        let agent = &reopened.entries[0].fields;
        assert_eq!(agent["text"], "Hello!");
        assert_eq!(agent["images"][0]["data"], "AQ==");
        assert_eq!(agent["metadata"], json!({"keep":1,"nested":{"new":null}}));
        assert_eq!(reopened.entries[1].fields["text"], "separate");
        assert_eq!(reopened.entries[2].fields["metadata"], json!({"a":1,"b":2}));
        assert_eq!(reopened.entries[3].fields["fields"]["action"], "approve");
        assert!(reopened.chat.fields["cursors"].is_null());
        assert!(reopened.chat.permissions.is_empty());
        reopened.content(json!({"type":"snapshot","role":"agent_message","messageId":"m","text":"","images":[],"contentChanged":true,"metadata":"clear"}), false);
        let agent = &reopened.entries[0].fields;
        assert_eq!(agent["text"], "");
        assert_eq!(agent["images"], json!([]));
        assert!(agent.get("metadata").is_none());
        assert_eq!(store.run(Usage { start: 0 }).await.unwrap(), json!([]));
    }
}
