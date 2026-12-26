//! The containing subagent entry scopes message IDs to one child session.
use super::{
    Value, array, json,
    metadata::apply_metadata,
    transcript::{append_text, redact_replacement},
};

pub(super) fn apply(
    child: &mut Value,
    update: &mut Value,
    masks: &mut std::collections::HashMap<usize, usize>,
) {
    let messages = array(&mut child["messages"]);
    let identified = update["type"] == "childMessage";
    let existing = if identified {
        messages.iter().rposition(|message| {
            message["messageId"] == update["messageId"] && message["role"] == update["role"]
        })
    } else {
        // Legacy chunks and activity have no ID. Keep contiguous runs in order
        // without letting them become part of a replaceable ACP message.
        messages
            .len()
            .checked_sub(1)
            .filter(|&i| messages[i]["messageId"].is_null())
    };
    let index = existing.unwrap_or_else(|| {
        let mut message = json!({"text":"","attachments":[]});
        if identified {
            message["messageId"] = update["messageId"].take();
            message["role"] = update["role"].take();
        }
        messages.push(message);
        messages.len() - 1
    });
    let message = &mut messages[index];
    // Slots are append-only. Only an unfinished credential needs a counter.
    let mut remaining = masks.remove(&index).unwrap_or_default();
    if !identified || update["append"] == true {
        append_text(&mut message["text"], &update["text"], &mut remaining);
        let attachments = array(&mut message["attachments"]);
        for file in array(&mut update["attachments"]).drain(..) {
            if identified || !attachments.contains(&file) {
                attachments.push(file);
            }
        }
    } else if update["contentChanged"] == true {
        remaining = redact_replacement(update);
        message["text"] = update["text"].take();
        message["attachments"] = update["attachments"].take();
    }
    if remaining > 0 {
        masks.insert(index, remaining);
    }
    apply_metadata(message, update);
}

#[cfg(test)]
mod tests {
    use super::super::*;

    fn chunk(session: &str, role: &str, text: &str) -> Value {
        json!({"type":"childMessage","sessionId":session,"messageId":"shared","role":role,
            "append":true,"contentChanged":true,"text":text,"attachments":[]})
    }

    #[test]
    fn child_masks_follow_each_message_through_interleaved_chunks_and_snapshots() {
        let mut thread = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent"}),
            vec![],
            Value::Null,
        )
        .unwrap();
        let mut push = |mut event: Value| {
            agent_tools::secrets::redact_event(&mut event);
            thread.content(event, false);
        };
        push(json!({"type":"subagent","sessionId":"worker","cancellable":false}));
        let token = "tuki_secret_01234567-89ab-cdef-0123-456789abcdef";
        let agent = |text: &str| chunk("worker", "agent", text);
        let second = |text: &str| {
            let mut message = agent(text);
            message["messageId"] = json!("second");
            message
        };
        push(agent(&token[..8]));
        let mut snapshot = second(&token[..20]);
        snapshot["append"] = json!(false);
        push(snapshot.clone());
        push(agent(&token[8..16]));
        let mut patch = agent("");
        patch["append"] = json!(false);
        patch["contentChanged"] = json!(false);
        patch["metadata"] = json!({"set":{"revision":1}});
        push(patch);
        push(chunk("worker", "user", "face"));
        push(second(&format!("{}!", &token[20..])));
        push(agent(&format!("{}.", &token[16..])));
        let messages = &thread.entries[0].fields["messages"];
        assert_eq!(messages[0]["text"], "[credential hidden].");
        assert_eq!(messages[0]["metadata"]["revision"], 1);
        assert_eq!(messages[1]["text"], "[credential hidden]!");
        assert_eq!(messages[2]["text"], "face");
        assert!(thread.entries[0].child_masks.is_empty());

        // A replacement must discard any unfinished mask for the old content.
        thread.content(snapshot.clone(), false);
        assert_eq!(thread.entries[0].child_masks.len(), 1);
        assert!(
            !serde_json::to_value(&thread.entries[0])
                .unwrap()
                .to_string()
                .contains("child_masks")
        );
        snapshot["text"] = json!("New ");
        thread.content(snapshot, false);
        thread.content(second("abc"), false);
        assert_eq!(thread.entries[0].fields["messages"][1]["text"], "New abc");
        assert!(thread.entries[0].child_masks.is_empty());
    }

    #[tokio::test]
    async fn child_messages_survive_replay_save_and_replacement_without_crossing_owners() {
        let store = Store::new(
            crate::storage::sqlite::Sqlite::open(std::path::Path::new(":memory:")).unwrap(),
        );
        let mut thread = Thread::new(
            json!({"id":"thread","workspace":"project","provider":"agent","pendingSession":{"type":"import"}}),
            vec![],
            Value::Null,
        ).unwrap();
        let mut second = chunk("one", "agent", "Second message");
        second["messageId"] = json!("second");
        let mut image = chunk("one", "agent", "");
        image["attachments"] = json!([{"mimeType":"image/png","data":"AQ=="}]);
        let mut metadata = chunk("one", "agent", "");
        metadata["append"] = json!(false);
        metadata["contentChanged"] = json!(false);
        metadata["metadata"] = json!({"set":{"old":true,"revision":{"first":1}}});
        for event in [
            chunk("unknown", "agent", "must not create a new entry"),
            json!({"type":"subagent","sessionId":"one","cancellable":false}),
            json!({"type":"subagent","sessionId":"two","cancellable":false}),
            chunk("one", "agent", "From"),
            chunk("two", "agent", "Separate"),
            chunk("one", "user", "Request"),
            json!({"type":"childText","sessionId":"one","text":"Activity"}),
            chunk("one", "thought", "Thinking"),
            second,
            image,
            metadata.clone(),
            json!({"type":"session","sessionId":"root","canFork":false,"canTitle":false,"canList":false,"resumed":false}),
            chunk("one", "agent", " history"),
        ] {
            thread.receive_json(&store, event).await.unwrap();
        }
        metadata["metadata"] = json!({"set":{"old":null,"revision":{"second":2}}});
        thread.receive_json(&store, metadata.clone()).await.unwrap();
        thread.save(&store).await.unwrap();
        let meta = store.run(Threads).await.unwrap()[0].clone();
        let entries = store.run(Entries { id: thread.id() }).await.unwrap();
        let mut reopened =
            Thread::new(meta, entries.as_array().unwrap().clone(), Value::Null).unwrap();
        assert_eq!(reopened.entries.len(), 2);
        let messages = &reopened.entries[0].fields["messages"];
        assert_eq!(messages.as_array().unwrap().len(), 5);
        assert_eq!(messages[0]["text"], "From history");
        assert_eq!(messages[0]["attachments"][0]["data"], "AQ==");
        assert_eq!(messages[0]["metadata"], json!({"revision":{"second":2}}));
        assert_eq!(messages[1]["text"], "Request");
        assert_eq!(messages[2]["text"], "Activity");
        assert_eq!(messages[3]["text"], "Thinking");
        assert_eq!(messages[4]["text"], "Second message");
        assert_eq!(
            reopened.entries[1].fields["messages"][0]["text"],
            "Separate"
        );
        assert!(reopened.chat.fields["liveChildren"].is_null());

        let mut replace = chunk("one", "agent", "Final");
        replace["append"] = json!(false);
        replace["attachments"] = json!([{"mimeType":"audio/wav","data":"Ag=="}]);
        reopened.content(replace.clone(), false);
        let updated = &reopened.entries[0].fields["messages"][0];
        assert_eq!(updated["text"], "Final");
        assert_eq!(updated["metadata"], json!({"revision":{"second":2}}));
        assert_eq!(updated["attachments"], replace["attachments"]);
        replace["text"] = json!("");
        replace["attachments"] = json!([]);
        replace["metadata"] = json!("clear");
        reopened.content(replace, false);
        let cleared = &reopened.entries[0].fields["messages"][0];
        assert_eq!(cleared["text"], "");
        assert_eq!(cleared["attachments"], json!([]));
        assert!(cleared["metadata"].is_null());
        assert_eq!(reopened.entries[0].fields["messages"][1]["text"], "Request");
        assert_eq!(
            reopened.entries[0].fields["messages"][4]["text"],
            "Second message"
        );
        assert_eq!(
            reopened.entries[1].fields["messages"][0]["text"],
            "Separate"
        );
    }
}
