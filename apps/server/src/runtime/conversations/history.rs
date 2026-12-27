//! Changes that affect more than one conversation.
use crate::runtime::{
    ArchiveThreads, Data, Remove, Result, Store, Thread, Viewer, json, now, string, uuid,
};

// Largest millisecond timestamp that a JavaScript Date can display.
pub(in crate::runtime) const MAX_WAKE_TIME: u64 = 8_640_000_000_000_000;

pub(in crate::runtime) enum Change {
    Archive(bool),
    Delete,
}

impl super::Entry {
    fn fork_excerpt(&self) -> Option<String> {
        if self.is_delegation_notice() {
            let question = self.fields["wakeId"].as_str().map_or_else(
                || self.fields["delegationNotice"] == "question",
                |id| id.starts_with("question:"),
            );
            if question {
                return Some("A delegated task needs input".into());
            }
            return Some(
                match self.fields["wakeChildren"].as_array().map_or(0, Vec::len) {
                    0 => "Delegated work finished".into(),
                    1 => "1 delegated task finished".into(),
                    n => format!("{n} delegated tasks finished"),
                },
            );
        }
        let (_, text) = self.visible_message()?;
        let text = text.trim();
        if text.is_empty() {
            return None;
        }
        let mut chars = text.chars();
        let mut label: String = chars.by_ref().take(120).collect();
        if chars.next().is_some() {
            if let Some(end) = label.rfind(char::is_whitespace) {
                label.truncate(end);
            }
            label.push('…');
        }
        Some(label)
    }
}

impl Thread {
    pub(in crate::runtime) fn needs_attention(&self, phone: bool) -> bool {
        self.meta.fields["quotaPause"]["scheduled"] == false
            || !self.chat.permissions.is_empty()
            || (!phone
                && (self.github_approval.is_some()
                    || self.message_approval.is_some()
                    || self.secret.as_ref().is_some_and(|s| s.pending().is_some())))
            || self.chat.fields["workState"]["state"] == "requires_action"
    }

    pub(in crate::runtime) fn clear_organization(&mut self) {
        if let Some(fields) = self.meta.fields.as_object_mut() {
            fields.remove("organization");
        }
    }

    pub(in crate::runtime) async fn organize(
        &mut self,
        store: &Store,
        state: tuki_protocol::ThreadOrganization,
    ) -> Result<()> {
        use tuki_protocol::ThreadOrganization::*;
        if self.composer.is_some()
            || self.meta.fields["archived"] == true
            || self.meta.fields["sideChat"] == true
        {
            return Err("Choose a saved, active thread.".into());
        }
        let previous = self.meta.fields.clone();
        match state {
            Active => self.clear_organization(),
            _ if self.needs_attention(false) => {
                return Err("Answer the pending request first.".into());
            }
            Settled if self.busy_including_scheduled_work() => {
                return Err("Wait for this thread to finish.".into());
            }
            Snoozed { until } if until <= now() || until > MAX_WAKE_TIME => {
                return Err("Choose a future wake time.".into());
            }
            _ => self.meta.fields["organization"] = json!(state),
        }
        if let Err(error) = self.save(store).await {
            self.meta.fields = previous;
            return Err(error);
        }
        self.organization_revision = uuid();
        Ok(())
    }

    pub(in crate::runtime) async fn set_flag(
        &mut self,
        store: &Store,
        field: &str,
        enabled: bool,
    ) -> Result<()> {
        let previous = self.meta.fields.clone();
        self.meta.fields[field] = json!(enabled);
        if let Err(error) = self.save(store).await {
            self.meta.fields = previous;
            return Err(error);
        }
        self.organization_revision = uuid();
        Ok(())
    }
}

impl Data {
    fn family(&self, id: &str) -> Result<Vec<String>> {
        let root = &self.threads.get(id).ok_or("Unknown thread")?.meta.workspace;
        self.threads
            .values()
            .filter(|t| {
                t.meta.id == id
                    || (t.meta.fields["sideChat"] == true && t.meta.fields["parentId"] == id)
            })
            .map(|t| {
                if &t.meta.workspace != root {
                    return Err("Side chat belongs to another project.".into());
                }
                if t.busy_including_scheduled_work() {
                    return Err(
                        "Stop this turn and any running side chats before archiving or deleting."
                            .into(),
                    );
                }
                Ok(t.id())
            })
            .collect()
    }

    pub(in crate::runtime) fn needs_replacement(&self, id: &str) -> bool {
        !self.visible_threads().any(|t| t.meta.id != id)
    }

    // Keep the last visible conversation until the replacement is durable.
    pub(in crate::runtime) async fn change_history(
        &mut self,
        store: &Store,
        viewer: Option<&mut Viewer>,
        id: &str,
        change: Change,
        scratch: Option<tuki_protocol::ProjectFolder>,
    ) -> Result<()> {
        let t = self.thread(id)?;
        if let Change::Archive(archived) = change
            && t.meta.fields["archived"].as_bool().unwrap_or(false) == archived
        {
            return Ok(());
        }
        let workspace = t.meta.workspace.clone();
        let parent = t.meta.fields["parentId"].as_str().map(str::to_owned);
        let ids = self.family(id)?;
        if matches!(change, Change::Delete) {
            let impact = self.thread_impact(id)?;
            if impact.remote_tasks > 0 {
                return Err("Wait for remote work to finish before deleting this thread.".into());
            }
            if impact.unfinished > 0 {
                return Err(
                    "Complete or cancel unfinished tasks before deleting this thread.".into(),
                );
            }
        }
        let next = if self.needs_replacement(id) && !matches!(change, Change::Archive(false)) {
            let folder = scratch.ok_or("Missing scratch folder.")?;
            self.check_removal(&folder.root)?;
            let thread = self.compose_thread(folder.root.clone(), None, json!({}))?;
            Some((folder, thread))
        } else {
            None
        };
        let replacement = next
            .as_ref()
            .map(|(folder, thread)| (folder.clone(), json!(thread.meta)));
        match change {
            Change::Archive(archived) => {
                store
                    .run(ArchiveThreads {
                        ids: ids.clone(),
                        archived,
                        replacement,
                    })
                    .await?;
                for key in &ids {
                    let t = self.thread(key)?;
                    t.disconnect();
                    t.meta.fields["archived"] = json!(archived);
                    if archived && t.meta.fields["quotaPause"].is_object() {
                        t.clear_interruption();
                    }
                    t.organization_revision = uuid();
                }
            }
            Change::Delete => {
                store
                    .run(Remove {
                        ids: ids.clone(),
                        parent: parent.clone(),
                        replacement,
                    })
                    .await?;
                for key in &ids {
                    self.threads.remove(key);
                }
                for other in self.threads.values_mut() {
                    if other.meta.fields["parentId"]
                        .as_str()
                        .is_some_and(|p| ids.iter().any(|key| key == p))
                    {
                        other.meta.fields["parentId"] = json!(parent);
                        if let Some(origin) = other.meta.fields["forkOrigin"].as_object_mut() {
                            origin.remove("excerpt");
                        }
                    }
                }
            }
        }
        self.resource_revision = uuid();
        if let Some((folder, thread)) = next {
            self.publish_folder(folder, Some(thread));
        }
        if let Some(viewer) = viewer
            && !matches!(change, Change::Archive(false))
            && ids.contains(&viewer.selected)
        {
            viewer.selected = self
                .after_removal(&workspace)
                .ok_or("Missing conversation.")?;
        }
        Ok(())
    }

    pub(in crate::runtime) fn after_removal(&self, workspace: &str) -> Option<String> {
        let project = self.primary_folder(workspace);
        self.visible_threads()
            .max_by_key(|t| {
                (
                    t.meta.workspace == workspace,
                    project.is_some() && self.primary_folder(&t.meta.workspace) == project,
                    t.meta.fields["updated"].as_u64(),
                    &t.meta.id,
                )
            })
            .map(Thread::id)
    }

    pub(in crate::runtime) fn append_answer(
        &mut self,
        parent_id: &str,
        child_id: &str,
    ) -> Result<()> {
        let child = self.thread(child_id)?;
        if child.meta.fields["parentId"] != parent_id {
            return Err("Unknown parent".into());
        }
        if child.busy() {
            return Err("Wait for the answer to finish.".into());
        }
        let answer = child
            .entries
            .iter()
            .rev()
            .find(|e| e.fields["type"] == "agent")
            .ok_or("No answer")?;
        let text = format!(
            "From {}\n{}",
            string(&child.meta.fields["title"])?,
            string(&answer.fields["text"])?
        );
        let parent = self.thread(parent_id)?;
        parent.discard_layout();
        let draft = &mut parent.meta.draft;
        if !draft.is_empty() {
            draft.push_str("\n\n");
        }
        draft.push_str(&text);
        Ok(())
    }

    pub(in crate::runtime) async fn fork_thread(
        &mut self,
        store: &Store,
        id: &str,
        cursor: Option<String>,
    ) -> Result<String> {
        let t = self.thread(id)?;
        if t.meta.fields["canFork"] != true
            || t.busy()
            || cursor
                .as_deref()
                .is_some_and(|id| !t.checkpoint(id).is_some_and(|(c, _)| c["fork"] == true))
        {
            return Err("Cannot fork this session".into());
        }
        // Keep the original identity even when deleting a parent reparents its
        // children. Never put entries, attachments or live grants in the fork.
        let boundary = cursor
            .as_deref()
            .and_then(|key| t.checkpoint(key))
            .map(|(point, position)| (position, point["before"] == true));
        let excerpt = t.entries[t.session_start()..]
            .iter()
            .rev()
            .filter(|entry| {
                boundary.is_none_or(|(pos, before)| {
                    entry.position < pos || (!before && entry.position == pos)
                })
            })
            .find_map(super::Entry::fork_excerpt);
        let root = t.meta.workspace.clone();
        let provider = t.meta.provider.clone();
        let extra = json!({
            "setup": t.meta.fields["setup"],
            "title": format!("Fork of {}", string(&t.meta.fields["title"])?),
            "parentId": id,
            "forkOrigin": {"threadId":id, "checkpoint":cursor.is_some(), "excerpt":excerpt},
            "pendingSession": {
                "type": if cursor.is_some() { "forkAt" } else { "fork" },
                "sessionId": t.meta.fields["sessionId"],
                "cursorId": cursor
            }
        });
        let fork = self.new_thread(root, Some(provider), extra)?;
        self.thread(id)?.save_fork(store, &fork).await?;
        let fork_id = fork.id();
        self.threads.insert(fork_id.clone(), fork);
        Ok(fork_id)
    }
}

#[cfg(test)]
use crate::runtime::{Threads, Value};
#[test]
fn fork_excerpts_label_live_and_restored_delegation_notices() -> Result<()> {
    for (mut fields, expected) in [
        (
            json!({"wakeId":"question:request"}),
            "A delegated task needs input",
        ),
        (
            json!({"delegationNotice":"question"}),
            "A delegated task needs input",
        ),
        (
            json!({"wakeId":"remote:run","wakeChildren":["a"]}),
            "1 delegated task finished",
        ),
        (
            json!({"wakeId":"group","wakeChildren":["a","b"]}),
            "2 delegated tasks finished",
        ),
        (
            json!({"delegationNotice":"completion"}),
            "Delegated work finished",
        ),
        (json!({}), "A normal message"),
    ] {
        fields["type"] = json!("user");
        fields["position"] = json!(1);
        fields["text"] = json!("A normal message");
        let entry: super::Entry = serde_json::from_value(fields)?;
        assert_eq!(entry.fork_excerpt().as_deref(), Some(expected));
    }
    Ok(())
}

#[tokio::test]
async fn archive_and_restore_reject_a_side_chat_in_another_project() -> Result<()> {
    for archived in [false, true] {
        let store = Store::new(crate::storage::sqlite::Sqlite::open(std::path::Path::new(
            ":memory:",
        ))?);
        let mut data = Data::default();
        for meta in [
            json!({"id":"owner","workspace":"first","provider":"agent"}),
            json!({"id":"parent","workspace":"first","provider":"agent","archived":archived}),
            json!({"id":"child","workspace":"second","provider":"agent","archived":archived,"sideChat":true,"parentId":"parent"}),
        ] {
            let mut thread = Thread::new(meta, vec![], Value::Null)?;
            thread.save(&store).await?;
            data.threads.insert(thread.id(), thread);
        }
        let before = store.run(Threads).await?;
        let result = data
            .change_history(&store, None, "parent", Change::Archive(!archived), None)
            .await;
        assert_eq!(
            result.unwrap_err().to_string(),
            "Side chat belongs to another project."
        );
        assert_eq!(store.run(Threads).await?, before);
        for id in ["parent", "child"] {
            assert_eq!(data.threads[id].meta.fields["archived"], archived);
        }
    }
    Ok(())
}
