use super::{Arc, Data, Hub, Prompt, QueuedPrompt, Result, agent_tools, array, json, now, uuid};
use crate::runtime::{Viewer, worktrees::NewWorktree};
use tuki_protocol::SuggestionLaunch;

impl Data {
    fn check_suggestion(&self, source: &str, request: &SuggestionLaunch) -> Result<usize> {
        let thread = self
            .threads
            .get(source)
            .ok_or("The original thread was removed.")?;
        if thread.has_unsaved_entries()
            || thread.busy()
            || thread.meta.fields["archived"] == true
            || thread.meta.fields["sideChat"] == true
        {
            return Err("Review the reply in an idle, active main thread.".into());
        }
        let index = thread
            .entries
            .binary_search_by_key(&request.position, |e| e.position)
            .map_err(|_| "The reply was removed.")?;
        let row = &thread.entries[index].fields;
        if row["suggestionsChanged"] == true
            || row["type"] != "agent"
            || row["time"] != request.time
            || row["text"] != request.reply
        {
            return Err("The reply changed. Review the suggestions again.".into());
        }
        if row["startedSuggestions"]
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item["line"] == request.line))
        {
            return Err("A thread was already created for this suggestion.".into());
        }
        self.check(&request.root)?;
        if self.worktree_project(&request.root)? != request.project_id {
            return Err("The project changed. Choose it again.".into());
        }
        agent_tools::validate_provider(self, &request.provider)?;
        if self.provider_revision(&request.provider) != json!(request.revision) {
            return Err("The agent changed. Choose it again.".into());
        }
        Ok(index)
    }
}

impl Hub {
    pub(in crate::runtime) async fn launch_suggestion(
        self: &Arc<Self>,
        viewer: &mut Viewer,
        request: SuggestionLaunch,
    ) -> Result<String> {
        let source = &viewer.selected;
        let marker = request
            .reply
            .lines()
            .nth(request.line.saturating_sub(1) as usize)
            .and_then(|line| line.split_whitespace().next())
            .and_then(|token| token.strip_suffix(['.', ')']));
        if request.line == 0
            || !marker.is_some_and(|n| {
                !n.is_empty() && n.len() <= 9 && n.bytes().all(|b| b.is_ascii_digit())
            })
            || request.prompt.trim().is_empty()
            || request.prompt.len() > 128_000
            || request
                .model
                .as_ref()
                .is_some_and(|m| m.trim().is_empty() || m.len() > 512)
        {
            return Err("Review the numbered item, prompt and model.".into());
        }
        self.data.lock().await.check_suggestion(source, &request)?;
        self.require_folder(&request.root).await?;
        let root = request.root.clone();
        let checkout = if request.isolated {
            let slug = request
                .prompt
                .lines()
                .next()
                .unwrap_or_default()
                .chars()
                .take(48)
                .collect::<String>()
                .split(|c: char| !c.is_ascii_alphanumeric())
                .filter(|word| !word.is_empty())
                .take(6)
                .collect::<Vec<_>>()
                .join("-")
                .to_ascii_lowercase();
            let branch = format!(
                "{}-{}",
                if slug.is_empty() { "suggestion" } else { &slug },
                &uuid()[..8]
            );
            let tree =
                NewWorktree::from_current(&root, request.project_id.clone(), &branch).await?;
            self.data.lock().await.check_suggestion(source, &request)?;
            tree.add().await?;
            Some(tree)
        } else {
            None
        };
        let result = self
            .commit_suggestion(viewer, request, checkout.as_ref())
            .await;
        if let Some(tree) = checkout {
            return tree.finish(result).await;
        }
        result
    }

    async fn commit_suggestion(
        self: &Arc<Self>,
        viewer: &mut Viewer,
        request: SuggestionLaunch,
        checkout: Option<&NewWorktree<'_>>,
    ) -> Result<String> {
        let source = &viewer.selected;
        let mut d = self.data.lock().await;
        viewer.check_connected()?;
        let index = d.check_suggestion(source, &request)?;
        let mut thread = d.new_thread(
            request.root,
            Some(request.provider),
            json!({
                "title":request.prompt.trim().lines().next().unwrap_or_default().chars().take(80).collect::<String>(), "unread": true
            }),
        )?;
        if let Some(tree) = checkout {
            d.check_removal(&tree.path)?;
            if d.folder(&tree.path).is_some() {
                return Err("The checkout changed.".into());
            }
            thread.meta.workspace.clone_from(&tree.path);
        }
        let id = thread.id();
        thread.outbox_mut().queue.push_back(QueuedPrompt {
            queued_at: Some(now()),
            next_model: request.model.map(|model| tuki_protocol::NextModel {
                model,
                effort: None,
            }),
            revision: None,
            id: uuid(),
            prompt: Prompt {
                text: request.prompt,
                ..Default::default()
            },
        });
        // The receipt lives on the original reply, even if the new thread is deleted.
        // Commit it with the queue and checkout before starting any agent.
        let parent = d.thread(source)?;
        let row = &mut parent.entries[index];
        array(&mut row.fields["startedSuggestions"])
            .push(json!({"line":request.line,"threadId":id}));
        if let Err(error) = thread
            .save_with_link(
                &self.store,
                Some(row),
                checkout.map(|c| c.project_id.as_str()),
            )
            .await
        {
            let receipts = array(&mut row.fields["startedSuggestions"]);
            receipts.pop();
            if receipts.is_empty()
                && let Some(fields) = row.fields.as_object_mut()
            {
                fields.remove("startedSuggestions");
            }
            return Err(error);
        }
        parent.transcript_revision += 1;
        row.revision = parent.transcript_revision;
        if let Some(tree) = checkout {
            d.managed_worktrees.insert(tree.path.clone());
            d.register_worktree(&tree.path, &tree.project_id, Some(&tree.branch));
            d.projects.push(tree.path.clone());
        }
        d.threads.insert(id.clone(), thread);
        // The transaction succeeded. Connection errors now belong to the new thread.
        if viewer.role.phone().is_none() {
            d.apply_new_chat_access(&id)?;
        }
        let created = d.thread(&id)?;
        if let Err(error) = created.connect(self) {
            created.disconnect();
            created.notice(&error.to_string());
            if created.save(&self.store).await.is_err() {
                created.report_failed_save();
            }
        }
        self.notify();
        Ok(id)
    }
}
