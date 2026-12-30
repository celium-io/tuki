use crate::runtime::{Composer, Data, Hub, Result, Viewer, projects};
use serde_json::json;
use std::sync::Arc;

impl Hub {
    pub(in crate::runtime) async fn open_scratch(
        self: &Arc<Self>,
        v: &mut Viewer,
        provider: Option<String>,
        draft: String,
    ) -> Result<()> {
        let folder = projects::scratch_folder().await?;
        let mut d = self.data.lock().await;
        v.check_connected()?;
        if draft.is_empty() {
            let mut t = d.compose_thread(folder.root.clone(), provider, json!({}))?;
            t.composer = Some(Composer::Owned(Arc::downgrade(&v.connection)));
            d.check_removal(&folder.root)?;
            t.pending_folder = Some(folder.clone());
            v.selected = t.id();
            d.publish_folder(folder, Some(t));
        } else {
            v.selected = d
                .register_conversation(&self.store, folder, provider, draft)
                .await?;
        }
        self.prepare_selection(&mut d, v, true)
    }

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
        let draft = parent.continuation_draft(false);
        self.open_thread(&mut d, v, root, Some(provider), draft, Some(parent_id))
            .await?;
        Ok(())
    }

    // The caller holds the same lock from task validation through the durable insert.
    // Keep the link on the child so a retry never has to compare or replace draft text.
    pub(in crate::runtime) async fn draft_task(
        self: &Arc<Self>,
        d: &mut Data,
        graph: &tuki_protocol::TaskGraph,
        owner_id: &str,
        task_id: &str,
    ) -> Result<String> {
        use tuki_protocol::WorkStatus::{Cancelled, Completed};
        let task = graph
            .tasks
            .iter()
            .find(|task| {
                task.task_id == task_id
                    && task.parent_id == owner_id
                    && task.source == Some(tuki_protocol::TaskSource::Manual)
            })
            .ok_or("Choose a manual task in this project.")?;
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
        self.prepare_selection(d, v, parent_id.is_none())
    }

    fn prepare_selection(
        self: &Arc<Self>,
        d: &mut Data,
        v: &Viewer,
        top_level: bool,
    ) -> Result<()> {
        if top_level && v.role.phone().is_none() {
            d.apply_new_chat_access(&v.selected)?;
        }
        if self.available_provider(d, &d.threads[&v.selected].meta.provider) {
            d.thread(&v.selected)?.prepare_new(self)?;
        }
        Ok(())
    }
}
