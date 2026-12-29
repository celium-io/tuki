use crate::runtime::{Composer, Data, Hub, Result, Viewer};
use serde_json::json;
use std::sync::Arc;

impl Hub {
    pub(in crate::runtime) async fn continue_thread(
        self: &Arc<Self>,
        v: &mut Viewer,
        parent_id: String,
        provider: String,
        handoff_position: Option<i64>,
    ) -> Result<()> {
        self.require_thread_folder(&parent_id).await?;
        let mut d = self.data.lock().await;
        v.check_connected()?;
        if v.selected != parent_id {
            return Err("Select the parent thread first.".into());
        }
        let parent = d.thread(&parent_id)?;
        if parent.handoff_position() != handoff_position {
            return Err("The agent changed. Review this thread and try again.".into());
        }
        if parent.meta.fields["archived"] == true || parent.meta.fields["sideChat"] == true {
            return Err("Select an active main thread first.".into());
        }
        let root = parent.meta.workspace.clone();
        let draft = format!(
            "Continue from this conversation in the same project.\n\n{}\n\nNext task: ",
            parent.continuation_context()
        );
        self.open_thread(&mut d, v, root, Some(provider), draft, Some(parent_id))
            .await?;
        Ok(())
    }

    // The caller holds the same lock from task validation through the durable insert.
    // Keep the link on the child so a retry never has to compare or replace draft text.
    pub(in crate::runtime) async fn draft_task(
        self: &Arc<Self>,
        d: &mut Data,
        task: &tuki_protocol::ProjectTask,
    ) -> Result<String> {
        use tuki_protocol::WorkStatus::{Cancelled, Completed};
        let parent = &d.threads[&task.parent_id];
        if parent.meta.fields["archived"] == true {
            return Err("Restore the task's thread first.".into());
        }
        if let Some(child) = d.threads.values().find(|t| {
            t.meta.fields["manualTaskId"] == task.task_id
                && t.meta.fields["parentId"] == task.parent_id
        }) {
            if child.meta.fields["archived"] == true {
                return Err("Restore the linked conversation first.".into());
            }
            return Ok(child.id());
        }
        if matches!(task.stage, Some(Completed | Cancelled)) {
            return Err("Reopen the task before creating a draft.".into());
        }
        let root = parent.meta.workspace.clone();
        let provider = parent.meta.provider.clone();
        let id = d
            .create(
                &self.store,
                root,
                Some(provider),
                json!({"draft":task.title, "parentId":task.parent_id, "manualTaskId":task.task_id}),
            )
            .await?;
        if self.available_provider(d, &d.threads[&id].meta.provider) {
            d.thread(&id)?.prepare_new(self)?;
        }
        Ok(id)
    }

    pub(in crate::runtime) async fn open_thread(
        self: &Arc<Self>,
        d: &mut Data,
        v: &mut Viewer,
        root: String,
        provider: Option<String>,
        draft: String,
        parent_id: Option<String>,
    ) -> Result<()> {
        if d.is_scratch(&root)
            && !parent_id.as_deref().is_some_and(|parent| {
                d.threads
                    .get(parent)
                    .is_some_and(|t| t.meta.workspace == root)
            })
        {
            return Err("Start a new No Project conversation in its own folder.".into());
        }
        if draft.is_empty() && parent_id.is_none() {
            let mut t = d.new_thread(root, provider, json!({}))?;
            t.composer = Some(Composer::Owned(Arc::downgrade(&v.connection)));
            v.selected = t.id();
            d.threads.insert(t.id(), t);
        } else {
            if let Some(parent) = &parent_id {
                d.thread(parent)?
                    .retain_composer(&self.store, &v.connection)
                    .await?;
            }
            v.selected = d
                .create(
                    &self.store,
                    root,
                    provider,
                    json!({"draft":draft,"parentId":parent_id}),
                )
                .await?;
        }
        if parent_id.is_none() && v.role.phone().is_none() {
            d.apply_new_chat_access(&v.selected)?;
        }
        if self.available_provider(d, &d.threads[&v.selected].meta.provider) {
            d.thread(&v.selected)?.prepare_new(self)?;
        }
        Ok(())
    }
}
