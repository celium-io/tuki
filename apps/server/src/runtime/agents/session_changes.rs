//! Provider session lists are shared across viewers, but each thread has its
//! own adapter process. Only a matching outcome can release a pending write.
use crate::runtime::{Composer, Data, Result, Thread, Value, json};

use tuki_protocol::{ClientMessage as Msg, ServerMessage as Event};

impl Thread {
    pub(in crate::runtime) fn delete_session(&mut self, session_id: String) -> Result<()> {
        self.send(Msg::DeleteSession {
            session_id: session_id.clone(),
        })?;
        self.chat.pending_session_changes.insert(session_id);
        Ok(())
    }
    pub(in crate::runtime) fn archive_session(
        &mut self,
        session_id: String,
        archived: bool,
    ) -> Result<()> {
        self.send(Msg::ArchiveSession {
            session_id: session_id.clone(),
            archived,
        })?;
        self.chat.pending_session_changes.insert(session_id);
        Ok(())
    }
}

impl Data {
    pub(in crate::runtime) fn session_event(&mut self, id: &str, event: &Event) -> Result<bool> {
        let source = self.thread(id)?;
        let provider = source.meta.provider.clone();
        let closing = matches!(source.composer, Some(Composer::Closing));
        let pending = &mut source.chat.pending_session_changes;
        let consumed = match event {
            Event::Deleted {
                session_id: session,
            }
            | Event::Archived {
                session_id: session,
                ..
            } => {
                if pending.remove(session) {
                    *self.session_revisions.entry(provider.clone()).or_default() += 1;
                    let archived = match event {
                        Event::Archived { archived, .. } => Some(*archived),
                        _ => None,
                    };
                    for t in self
                        .threads
                        .values_mut()
                        .filter(|t| t.meta.provider == provider)
                    {
                        // Only the issuing adapter processes refreshes in order with this write.
                        if t.meta.id != id {
                            t.chat.pending_listing = None;
                        }
                        t.apply_session_change(session, archived);
                    }
                }
                true
            }
            Event::Notice {
                failed_session_change: Some(failure),
                ..
            } => {
                if pending.remove(&failure.session_id) && failure.uncertain {
                    self.invalidate_session_pages(&provider, &[&failure.session_id]);
                }
                false
            }
            Event::Error { .. } => {
                self.interrupt_session_changes(id);
                return Ok(closing);
            }
            _ => false,
        };
        if closing && self.threads[id].chat.pending_session_changes.is_empty() {
            self.discard_composer(id);
        }
        Ok(closing || consumed)
    }

    pub(in crate::runtime) fn interrupt_session_changes(&mut self, id: &str) {
        let Some(source) = self.threads.get_mut(id) else {
            return;
        };
        let pending = std::mem::take(&mut source.chat.pending_session_changes);
        let closing = matches!(source.composer, Some(Composer::Closing));
        if !pending.is_empty() {
            let provider = source.meta.provider.clone();
            self.invalidate_session_pages(
                &provider,
                &pending.iter().map(String::as_str).collect::<Vec<_>>(),
            );
        }
        if closing {
            self.discard_composer(id);
        }
    }

    // The agent may have committed the operation before the connection failed.
    // Require a fresh list instead of guessing which state to publish.
    fn invalidate_session_pages(&mut self, provider: &str, sessions: &[&str]) {
        *self
            .session_revisions
            .entry(provider.to_owned())
            .or_default() += 1;
        for t in self
            .threads
            .values_mut()
            .filter(|t| t.meta.provider == provider)
        {
            if t.chat.pending_listing.is_some()
                || sessions.iter().any(|s| t.listed_session(s).is_some())
            {
                t.close_listing();
            }
        }
    }
}

impl Thread {
    fn apply_session_change(&mut self, session_id: &str, archived: Option<bool>) {
        if archived.is_none() && self.chat.fields["details"]["sessionId"] == session_id {
            self.chat.fields["details"] = Value::Null;
        }
        if let Some(list) = self
            .chat
            .fields
            .pointer_mut("/listing/sessions")
            .and_then(Value::as_array_mut)
        {
            list.retain_mut(|row| {
                if row["sessionId"] != session_id {
                    return true;
                }
                if let Some(archived) = archived {
                    row["archived"] = json!(archived);
                    return true;
                }
                false
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listings() -> Data {
        let mut data = Data::default();
        for (id, provider) in [("issuer", "first"), ("peer", "first"), ("other", "second")] {
            let mut t = Thread::new(
                json!({"id":id,"workspace":"example","provider":provider}),
                vec![],
                Value::Null,
            )
            .unwrap();
            t.chat.fields["listing"] = json!({"sessions":[{"sessionId":"saved"}]});
            data.threads.insert(id.into(), t);
        }
        data.thread("issuer")
            .unwrap()
            .chat
            .pending_session_changes
            .insert("saved".into());
        data
    }

    #[test]
    fn closing_a_composer_waits_for_every_change_and_invalidates_uncertain_pages() {
        for last in [
            json!({"type":"error","message":"Disconnected"}),
            json!({"type":"notice","message":"Rejected","failedSessionChange":{"sessionId":"saved","uncertain":true}}),
        ] {
            let mut data = listings();
            let source = data.thread("issuer").unwrap();
            source.composer = Some(Composer::Owned(std::sync::Weak::new()));
            source.chat.pending_session_changes.insert("second".into());
            data.discard_composer("issuer");
            let denied = json!({"type":"notice","message":"Rejected","failedSessionChange":{"sessionId":"second","uncertain":false}});
            assert!(
                data.session_event("issuer", &serde_json::from_value(denied).unwrap())
                    .unwrap()
            );
            assert!(
                data.threads["issuer"]
                    .chat
                    .pending_session_changes
                    .contains("saved")
            );
            assert!(data.threads["peer"].listed_session("saved").is_some());
            assert!(
                data.session_event("issuer", &serde_json::from_value(last).unwrap())
                    .unwrap()
            );
            assert!(!data.threads.contains_key("issuer"));
            assert!(data.threads["peer"].chat.fields["listing"].is_null());
            assert!(data.threads["other"].listed_session("saved").is_some());
        }
    }

    #[test]
    fn a_lost_change_revokes_the_page_only_for_its_own_provider() {
        for event in [
            json!({"type":"error","message":"Disconnected"}),
            json!({"type":"notice","message":"Rejected","failedSessionChange":{"sessionId":"saved","uncertain":true}}),
        ] {
            let mut data = listings();
            assert!(
                !data
                    .session_event("issuer", &serde_json::from_value(event).unwrap())
                    .unwrap()
            );
            assert!(
                data.threads["issuer"]
                    .chat
                    .pending_session_changes
                    .is_empty()
            );
            assert_eq!(data.session_revisions["first"], 1);
            assert!(!data.session_revisions.contains_key("second"));
            for id in ["issuer", "peer"] {
                assert!(data.threads[id].chat.fields["listing"].is_null());
            }
            assert!(data.threads["other"].listed_session("saved").is_some());
        }
    }

    #[test]
    fn a_late_page_cannot_restore_a_deleted_session_on_an_independent_connection() {
        let mut data = listings();
        for t in data.threads.values_mut() {
            t.chat.pending_listing = Some("refresh".into());
        }
        for event in [
            json!({"type":"notice","message":"Other activity"}),
            json!({"type":"notice","message":"Rejected","failedSessionChange":{"sessionId":"different","uncertain":true}}),
        ] {
            assert!(
                !data
                    .session_event("issuer", &serde_json::from_value(event).unwrap())
                    .unwrap()
            );
            assert!(
                data.threads["issuer"]
                    .chat
                    .pending_session_changes
                    .contains("saved")
            );
        }
        let deleted = json!({"type":"deleted","sessionId":"saved"});
        assert!(
            data.session_event("issuer", &serde_json::from_value(deleted).unwrap())
                .unwrap()
        );
        assert_eq!(data.session_revisions["first"], 1);
        assert!(data.threads["peer"].chat.pending_listing.is_none());
        assert!(data.threads["peer"].listed_session("saved").is_none());
        for id in ["issuer", "other"] {
            assert_eq!(
                data.threads[id].chat.pending_listing.as_deref(),
                Some("refresh")
            );
        }
        assert!(data.threads["other"].listed_session("saved").is_some());
    }
}
