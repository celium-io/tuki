use crate::runtime::{
    Arc, Composer, Hub, Imported, MarkImported, Result, Usage, Viewer, ViewerRole, agent_tools,
    json, merge, phones, preferences, project_actions, projects, schedules, terminal, tracked,
    unifier, uuid, workflows, workspace, worktrees,
};
use tuki_protocol::{ProjectList, WorkspaceCommand as Cmd, WorkspaceReply as Reply};

impl Viewer {
    fn require_owner(&self) -> Result<()> {
        if !matches!(self.role, ViewerRole::Owner) {
            return Err("This operation requires the profile owner.".into());
        }
        Ok(())
    }
}

impl Hub {
    // A connected viewer needs its scratch root to reopen No Project. The CLI
    // lists registered projects without selecting a conversation.
    pub(super) async fn project_list(&self, selected: Option<&str>) -> ProjectList {
        let d = self.data.lock().await;
        let (mut projects, folders) = d.visible_projects(|id| Some(id) == selected);
        if selected.is_none() {
            let scratch: std::collections::HashSet<_> = folders
                .into_iter()
                .filter(|f| f.kind == tuki_protocol::ProjectFolderKind::Scratch)
                .map(|f| &f.root)
                .collect();
            projects.retain(|path| !scratch.contains(path));
        }
        let root = if crate::paths::get().workspace.is_some()
            && self
                .app
                .workspace
                .to_str()
                .is_some_and(|p| d.folder(p).is_some())
        {
            self.app.workspace.to_str()
        } else {
            selected
                .and_then(|id| d.threads.get(id))
                .map(|t| t.meta.workspace.as_str())
        };
        ProjectList {
            root: root.map(str::to_owned),
            projects: projects.into_iter().cloned().collect(),
        }
    }

    pub(in crate::runtime) async fn command(
        self: &Arc<Self>,
        v: &mut Viewer,
        command: Cmd,
    ) -> Result<Reply> {
        let store = &self.store;
        if let Some(grant) = v.role.phone() {
            grant.authorize(v, &command)?;
        }
        // Viewer-local operations and independent I/O never hold the shared state lock.
        match command {
            Cmd::Phones {
                action: tuki_protocol::PhoneAction::Forget,
            } => {
                let grant = v
                    .role
                    .phone()
                    .ok_or("Only a phone can disconnect itself.")?;
                return self
                    .phone_registry()?
                    .forget(grant)
                    .await
                    .map(|()| Reply::Empty);
            }
            Cmd::Phones { action } => {
                v.require_owner()?;
                if let Some(registry) = &self.phones {
                    return registry.manage(action).await.map(Reply::Phones);
                }
                return phones::manage_saved(action).await.map(Reply::Phones);
            }
            Cmd::Apps { action } => {
                v.check_connected()?;
                return self
                    .personal_apps(action)
                    .await
                    .map(|value| Reply::Apps(Box::new(value)));
            }
            Cmd::Board { thread_id, action } => {
                if v.selected != thread_id && v.watching.as_deref() != Some(&thread_id) {
                    return Err("Selected conversation changed.".into());
                }
                if !matches!(
                    action,
                    tuki_protocol::BoardAction::Read { .. }
                        | tuki_protocol::BoardAction::Save { .. }
                ) {
                    v.require_owner()?;
                }
                let mut device = v.role.phone().cloned();
                let requests = matches!(v.role, ViewerRole::Owner);
                let hub = self.clone();
                // The owner of a joined board can take seconds to answer.
                v.board = Some(Box::pin(async move {
                    let mut view = tokio::select! {
                        biased;
                        _=phones::revoked(&mut device)=>return Err("Device access ended.".into()),
                        result=hub.board(&thread_id,action,None)=>result?,
                    };
                    if !requests {
                        view.requests.clear();
                    }
                    Ok(Reply::Board(Box::new(view)))
                }));
                return Ok(Reply::Empty);
            }
            Cmd::RemoteChoices { thread_id, host } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                if v.remote.is_some() {
                    return Err("A remote request is in progress.".into());
                }
                let hub = self.clone();
                v.remote = Some(Box::pin(async move {
                    Ok(Reply::RemoteChoices(
                        hub.remote_choices(&thread_id, &host).await?,
                    ))
                }));
                return Ok(Reply::Empty);
            }
            Cmd::RunRemote { thread_id, run } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                if v.remote.is_some() {
                    return Err("A remote request is in progress.".into());
                }
                let hub = self.clone();
                let connection = v.connection.clone();
                v.remote = Some(Box::pin(async move {
                    hub.run_remote(
                        &thread_id,
                        run,
                        super::hosts::RemoteOrigin::Viewer(&connection),
                    )
                    .await
                    .map(Reply::RunRemote)
                }));
                return Ok(Reply::Empty);
            }
            Cmd::RemoteResult {
                thread_id,
                host,
                task_id,
            } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                if v.remote.is_some() {
                    return Err("A remote request is in progress.".into());
                }
                let hub = self.clone();
                v.remote = Some(Box::pin(async move {
                    hub.remote_result(&thread_id, &host, &task_id)
                        .await
                        .map(Reply::RemoteResult)
                }));
                return Ok(Reply::Empty);
            }
            Cmd::Hosts { action } => {
                v.require_owner()?;
                return Ok(Reply::Hosts(self.manage_hosts(action).await?));
            }
            Cmd::RegisterPush { platform, token } => {
                let grant = v.role.phone().ok_or("Pair a phone first.")?;
                return self
                    .phone_registry()?
                    .register(grant, platform, token)
                    .await
                    .map(|()| Reply::Empty);
            }
            Cmd::HostResources { thread_id, root } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                let roots = {
                    let data = self.data.lock().await;
                    v.process_roots(&data, &thread_id, &root)?
                };
                let mut readings = super::resources::read(roots.clone()).await?;
                v.check_connected()?;
                // Re-check after sampling. Never charge a closed process to a new session.
                let current = {
                    let data = self.data.lock().await;
                    v.process_roots(&data, &thread_id, &root)?
                };
                for (pid, owner) in roots {
                    if current.get(&pid) != Some(&owner) {
                        readings.threads.remove(&owner);
                    }
                }
                return Ok(Reply::HostResources(readings));
            }
            Cmd::ThreadImpact { thread_id, settle } => {
                if settle == Some(true) {
                    let (_, impact) = self
                        .settlement(&thread_id, v.role.phone().is_some())
                        .await?;
                    v.check_connected()?;
                    return Ok(Reply::ThreadImpact(impact));
                }
                let (root, checkout, boards) = {
                    let data = self.data.lock().await;
                    let root = &data
                        .threads
                        .get(&thread_id)
                        .ok_or("Unknown thread")?
                        .meta
                        .workspace;
                    // Side chats are archived and deleted with their thread.
                    let mut boards = data.side_chats(&thread_id);
                    boards.push(thread_id.clone());
                    (root.clone(), data.is_worktree(root), boards)
                };
                let status = if checkout || worktrees::checkout_branch(&root, false).await.is_some()
                {
                    Some(tuki_protocol::RetainedCheckout {
                        dirty: worktrees::has_local_files(&root).await.ok(),
                    })
                } else {
                    None
                };
                let mut readers = None;
                for id in boards {
                    // A damaged board is deleted too, and must not block that.
                    if let Some(count) = self.board_readers(&id).await.unwrap_or(Some(0)) {
                        *readers.get_or_insert(0) += count;
                    }
                }
                v.check_connected()?;
                let data = self.data.lock().await;
                let mut impact = data.thread_impact(&thread_id)?;
                if root != data.threads[&thread_id].meta.workspace {
                    return Err("Thread moved. Review it again.".into());
                }
                impact.checkout = status;
                impact.board_readers = readers;
                return Ok(Reply::ThreadImpact(impact));
            }
            Cmd::TaskGraph { thread_id, root } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                let graph = self.data.lock().await.task_graph(&thread_id, &root)?;
                return Ok(Reply::TaskGraph(graph));
            }
            Cmd::DraftTask {
                thread_id,
                root,
                owner_id,
                task_id,
                revision,
            } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                self.require_thread_folder(&owner_id).await?;
                let mut data = self.data.lock().await;
                v.check_connected()?;
                let graph = data.task_graph(&thread_id, &root)?;
                if graph.revision != revision {
                    return Err("Tasks changed. Refresh the project tasks and try again.".into());
                }
                let task = graph
                    .tasks
                    .iter()
                    .find(|task| {
                        task.task_id == task_id
                            && task.parent_id == owner_id
                            && task.source == Some(tuki_protocol::TaskSource::Manual)
                    })
                    .ok_or("Choose a manual task in this project.")?;
                let id = self.draft_task(&mut data, task).await?;
                self.notify();
                return Ok(Reply::DraftTask(id));
            }
            Cmd::EditWork {
                thread_id,
                root,
                owner_id,
                expected_owner,
                revision,
                mut edit,
            } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                let mut data = self.data.lock().await;
                v.check_connected()?;
                let graph = data.task_graph(&thread_id, &root)?;
                if graph.revision != revision
                    || !data.threads.get(&owner_id).is_some_and(|t| {
                        data.folder(&t.meta.workspace).and_then(|f| f.id.as_ref())
                            == data.folder(&root).and_then(|f| f.id.as_ref())
                    })
                {
                    return Err("Tasks changed. Refresh the project tasks and try again.".into());
                }
                if let Some(expected) = expected_owner {
                    let owner = data.thread(&owner_id)?;
                    if owner.meta.fields["title"] != expected.title
                        || owner.meta.provider != expected.provider
                        || owner.handoff_position() != expected.handoff_position
                    {
                        return Err("The destination changed. Choose the thread again.".into());
                    }
                }
                if let tuki_protocol::WorkEdit::Delete { task_id } = &edit
                    && data.used_as_blocker(task_id)
                {
                    return Err("Remove this task as a blocker before deleting it.".into());
                }
                if let tuki_protocol::WorkEdit::Create { title }
                | tuki_protocol::WorkEdit::Rename { title, .. } = &mut edit
                {
                    agent_tools::secrets::redact_text(title, 0, &mut 0);
                }
                data.thread(&owner_id)?
                    .edit_work(store, edit, false)
                    .await?;
                self.notify();
                return Ok(Reply::Empty);
            }
            Cmd::SetTaskBlocker {
                thread_id,
                root,
                task_id,
                blocker_id,
                blocked,
                revision,
            } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                let mut data = self.data.lock().await;
                v.check_connected()?;
                let graph = data.task_graph(&thread_id, &root)?;
                if graph.revision != revision {
                    return Err("Tasks changed. Refresh the project tasks and try again.".into());
                }
                data.set_task_blocker(store, &graph, &task_id, blocker_id, blocked)
                    .await?;
                self.notify();
                return Ok(Reply::Empty);
            }
            Cmd::SearchMessages {
                thread_id,
                root,
                query,
            } => {
                if v.selected != thread_id {
                    return Err("Selected conversation changed.".into());
                }
                let matches = self.search_messages(&thread_id, &root, &query).await?;
                return Ok(Reply::SearchMessages(matches));
            }
            Cmd::LoadProfile {
                thread_id,
                before_turn,
                turn,
                limit,
            } => {
                return self
                    .load_profile(v, thread_id, before_turn, turn, limit)
                    .await
                    .map(|value| Reply::LoadProfile(Box::new(value)));
            }
            Cmd::LoadHistory {
                thread_id,
                before,
                all,
            } => {
                if v.selected != thread_id && v.watching.as_deref() != Some(&thread_id) {
                    return Err("Select this conversation first.".into());
                }
                v.previous.load_history(&thread_id, before as usize, all)?;
            }
            Cmd::ReviewContexts => {
                return self
                    .unify(unifier::Request::Review)
                    .await
                    .map(|result| Reply::ContextSync(Box::new(result)));
            }
            Cmd::PreviewImport { revision, id } => {
                return self
                    .unify(unifier::Request::Preview { revision, id })
                    .await
                    .map(|result| Reply::ContextSync(Box::new(result)));
            }
            Cmd::SyncContexts {
                revision,
                items,
                agents,
                automatic,
            } => {
                return self
                    .unify(unifier::Request::Sync {
                        revision,
                        items,
                        agents,
                        automatic,
                    })
                    .await
                    .map(|result| Reply::ContextSync(Box::new(result)));
            }
            Cmd::DisableContextSync { revision } => {
                return self
                    .unify(unifier::Request::Stop { revision })
                    .await
                    .map(|result| Reply::ContextSync(Box::new(result)));
            }
            Cmd::NewScratch { provider, draft } => {
                let folder = projects::scratch_folder().await?;
                let mut d = self.data.lock().await;
                v.check_connected()?;
                if draft.is_empty() {
                    let mut t = d.compose_thread(folder.root.clone(), provider, json!({}))?;
                    t.composer = Some(Composer::Owned(Arc::downgrade(&v.connection)));
                    d.check_removal(&folder.root)?;
                    t.pending_folder = Some(folder.clone());
                    d.publish_folder(folder, None);
                    v.selected = t.id();
                    d.threads.insert(t.id(), t);
                } else {
                    v.selected = d
                        .register_conversation(store, folder, provider, draft)
                        .await?;
                }
                if v.role.phone().is_none() {
                    d.apply_new_chat_access(&v.selected)?;
                }
                if self.available_provider(&d, &d.threads[&v.selected].meta.provider) {
                    d.thread(&v.selected)?.prepare_new(self)?;
                }
                self.notify();
                return Ok(Reply::NewScratch(v.selected.clone()));
            }
            Cmd::CreateProject { name, git } => {
                let folder = projects::managed_folder(&name, git).await?;
                let mut d = self.data.lock().await;
                v.selected = d.open_folder(store, folder, None).await?;
                d.apply_new_chat_access(&v.selected)?;
            }
            Cmd::PromoteScratch { thread_id, name } => {
                self.promote_scratch(&v.selected, &v.connection, &thread_id, &name)
                    .await?;
            }
            Cmd::LinkFolder {
                thread_id,
                project_id,
                root,
            } => {
                self.link_folder(&v.selected, &thread_id, &project_id, root)
                    .await?;
            }
            Cmd::ProjectResources { project_id, offset } => {
                return self
                    .view_resources(&project_id, offset.unwrap_or_default() as usize, None)
                    .await?
                    .ok_or_else(|| "Missing project resources.".into())
                    .map(Reply::ProjectResources);
            }
            Cmd::DismissResource {
                project_id,
                revision,
            } => {
                return self
                    .view_resources(&project_id, 0, Some(revision))
                    .await
                    .map(|_| Reply::Empty);
            }
            Cmd::ProjectContext {
                thread_id,
                project_id,
            } => {
                return self
                    .project_context(&v.selected, &thread_id, &project_id, None)
                    .await
                    .map(Reply::ProjectContext);
            }
            Cmd::SaveProjectContext {
                thread_id,
                project_id,
                edit,
            } => {
                return self
                    .project_context(&v.selected, &thread_id, &project_id, Some(edit))
                    .await
                    .map(Reply::SaveProjectContext);
            }
            Cmd::ProjectActions {
                thread_id,
                root,
                tracked_id,
                checkout,
                operation,
            } => {
                let selected = v.selected.clone();
                let source = worktrees::Source {
                    selected: &selected,
                    id: &thread_id,
                    root: &root,
                    tracked_id: tracked_id.as_deref(),
                };
                return self
                    .project_actions(
                        v,
                        project_actions::Owner {
                            source,
                            checkout: checkout.as_ref(),
                        },
                        operation,
                    )
                    .await
                    .map(Reply::ProjectActions);
            }
            Cmd::TrackRepository {
                thread_id,
                root,
                path,
            } => {
                return self
                    .membership(
                        &v.selected,
                        &thread_id,
                        &root,
                        tracked::Membership::Track(path),
                    )
                    .await
                    .map(Reply::TrackRepository);
            }
            Cmd::UntrackRepository {
                thread_id,
                root,
                id,
            } => {
                return self
                    .membership(
                        &v.selected,
                        &thread_id,
                        &root,
                        tracked::Membership::Untrack(id),
                    )
                    .await
                    .map(Reply::UntrackRepository);
            }
            Cmd::Contexts {
                thread_id,
                provider,
            } => {
                return self
                    .contexts(&v.selected, &thread_id, &provider, None)
                    .await
                    .map(Reply::Contexts);
            }
            Cmd::ReadContext {
                thread_id,
                provider,
                id,
            } => {
                return self
                    .contexts(&v.selected, &thread_id, &provider, Some(id))
                    .await
                    .map(Reply::ReadContext);
            }
            Cmd::Github {
                tracked_id,
                thread_id,
                repo,
                action,
            } => {
                if v.selected != thread_id {
                    return Err("Select this conversation first.".into());
                }
                if matches!(action, tuki_protocol::GithubAction::Trends { .. }) {
                    let hub = self.clone();
                    v.comparison = Some(Box::pin(async move {
                        hub.github(&thread_id, &repo, action, None, tracked_id.as_deref())
                            .await
                            .map(|value| Reply::Github(Box::new(value)))
                    }));
                    return Ok(Reply::Empty);
                }
                return self
                    .github(&thread_id, &repo, action, None, tracked_id.as_deref())
                    .await
                    .map(|value| Reply::Github(Box::new(value)));
            }
            Cmd::DraftIssue { draft } => {
                self.draft_issue(v, draft).await?;
                self.notify();
                return Ok(Reply::DraftIssue(v.selected.clone()));
            }
            Cmd::AnswerAgentMessage {
                thread_id,
                request_id,
                approve,
            } => {
                if thread_id != v.selected {
                    return Err("Select the requesting thread first.".into());
                }
                let mut d = self.data.lock().await;
                v.check_connected()?;
                d.thread(&thread_id)?
                    .answer_agent_message(&request_id, approve)?;
            }
            Cmd::AnswerGithub {
                thread_id,
                request_id,
                approve,
            } => {
                self.answer_github(&v.selected, &thread_id, &request_id, approve)
                    .await?;
            }
            Cmd::SetWorkspaceTools {
                thread_id,
                revision,
                enabled,
            } => {
                if thread_id != v.selected {
                    return Err("Select this conversation first.".into());
                }
                self.data
                    .lock()
                    .await
                    .thread(&thread_id)?
                    .set_workspace_tools(&revision, enabled)?;
            }
            Cmd::AnswerSecret {
                thread_id,
                request_id,
                value,
            } => {
                agent_tools::secrets::answer(
                    self,
                    &v.selected,
                    &thread_id,
                    &request_id,
                    Some(value),
                )
                .await?;
            }
            Cmd::DeclineSecret {
                thread_id,
                request_id,
            } => {
                agent_tools::secrets::answer(self, &v.selected, &thread_id, &request_id, None)
                    .await?;
            }
            Cmd::GenerateWorkflowKey { target, rotate } => {
                v.require_owner()?;
                return self
                    .generate_workflow_key(target, rotate)
                    .await
                    .map(Reply::GenerateWorkflowKey);
            }
            Cmd::CreateWorkflow { root, definition } => {
                return self
                    .save_workflow(root, definition, None)
                    .await
                    .map(|flow| Reply::CreateWorkflow(Box::new(flow)));
            }
            Cmd::EditWorkflow { target, definition } => {
                return self
                    .save_workflow(target.root.clone(), definition, Some(target))
                    .await
                    .map(|flow| Reply::EditWorkflow(Box::new(flow)));
            }
            Cmd::RunWorkflow { target } => {
                return self
                    .workflow(target, workflows::Change::Run)
                    .await?
                    .ok_or_else(|| "Missing workflow.".into())
                    .map(|flow| Reply::RunWorkflow(Box::new(flow)));
            }
            Cmd::SetWorkflowEnabled { target, enabled } => {
                return self
                    .workflow(target, workflows::Change::Enable(enabled))
                    .await?
                    .ok_or_else(|| "Missing workflow.".into())
                    .map(|flow| Reply::SetWorkflowEnabled(Box::new(flow)));
            }
            Cmd::AnswerWorkflow {
                target,
                run_id,
                step_id,
                approve,
            } => {
                return self
                    .workflow(
                        target,
                        workflows::Change::Answer {
                            run_id,
                            step_id,
                            approve,
                        },
                    )
                    .await?
                    .ok_or_else(|| "Missing workflow.".into())
                    .map(|flow| Reply::AnswerWorkflow(Box::new(flow)));
            }
            Cmd::CancelWorkflow { target, run_id } => {
                return self
                    .workflow(target, workflows::Change::Cancel(run_id))
                    .await?
                    .ok_or_else(|| "Missing workflow.".into())
                    .map(|flow| Reply::CancelWorkflow(Box::new(flow)));
            }
            Cmd::DeleteWorkflow {
                target,
                discard_pending,
            } => {
                return self
                    .workflow(target, workflows::Change::Delete(discard_pending))
                    .await
                    .map(|_| Reply::Empty);
            }
            Cmd::AcknowledgeSchedule { id, revision } => {
                return self
                    .schedule(None, schedules::Change::Acknowledge(id, revision))
                    .await?
                    .ok_or_else(|| "Missing scheduled task.".into())
                    .map(|task| Reply::AcknowledgeSchedule(Box::new(task)));
            }
            Cmd::CreateSchedule { spec } => {
                return self
                    .schedule(None, schedules::Change::Create(spec))
                    .await?
                    .ok_or_else(|| "Missing scheduled task.".into())
                    .map(|task| Reply::CreateSchedule(Box::new(task)));
            }
            Cmd::UpdateSchedule { id, revision, spec } => {
                return self
                    .schedule(None, schedules::Change::Update(id, revision, spec))
                    .await?
                    .ok_or_else(|| "Missing scheduled task.".into())
                    .map(|task| Reply::UpdateSchedule(Box::new(task)));
            }
            Cmd::SetScheduleEnabled {
                id,
                revision,
                enabled,
            } => {
                return self
                    .schedule(None, schedules::Change::Enable(id, revision, enabled))
                    .await?
                    .ok_or_else(|| "Missing scheduled task.".into())
                    .map(|task| Reply::SetScheduleEnabled(Box::new(task)));
            }
            Cmd::RunSchedule { id, revision } => {
                return self
                    .schedule(None, schedules::Change::Run(id, revision))
                    .await?
                    .ok_or_else(|| "Missing scheduled task.".into())
                    .map(|task| Reply::RunSchedule(Box::new(task)));
            }
            Cmd::DeleteSchedule { id, revision } => {
                return self
                    .schedule(None, schedules::Change::Delete(id, revision))
                    .await
                    .map(|_| Reply::Empty);
            }
            Cmd::Terminal { command } => {
                let mut owner = None;
                if let tuki_protocol::TerminalCommand::Open { root, login, .. } = &command {
                    self.require_folder(root).await?;
                    let d = self.data.lock().await;
                    d.check(root)?;
                    if d.threads
                        .get(&v.selected)
                        .is_some_and(|t| t.meta.workspace == *root)
                    {
                        owner = Some(v.selected.clone());
                    }
                    if v.role.phone().is_some() && d.project_owner(&v.selected)? != root.as_str() {
                        return Err("Select the terminal's project first.".into());
                    }
                    if let Some(login) = login.as_deref().and_then(|key| v.logins.get_mut(key)) {
                        if d.provider_revision(&login.provider) != login.revision {
                            return Err("Sign-in expired".into());
                        }
                        drop(d);
                        // A folder or link can change while the sign-in dialog is open.
                        login.check_profile(self).await?;
                        let d = self.data.lock().await;
                        d.check(root)?;
                        if d.provider_revision(&login.provider) != login.revision {
                            return Err("Sign-in expired".into());
                        }
                    }
                }
                v.check_connected()?;
                return v.terminal(self, command, owner).await.map(Reply::Terminal);
            }
            Cmd::PreloadModels {
                thread_id,
                provider,
            } => {
                if v.selected != thread_id {
                    return Err("Select this thread first.".into());
                }
                self.preload_models(&thread_id, provider).await?;
                return Ok(Reply::Empty);
            }
            Cmd::SessionOptions {
                thread_id,
                target,
                handoff_position,
                directories,
            } => {
                if v.selected != thread_id {
                    return Err("Select this thread first.".into());
                }
                return self
                    .session_options(&thread_id, &target, handoff_position, directories)
                    .await
                    .map(Reply::SessionOptions);
            }
            Cmd::Account { input, operation } => {
                return terminal::account(self, v, &input, operation)
                    .await
                    .map(Reply::Account);
            }
            Cmd::Usage { start } => return store.run(Usage { start }).await.map(Reply::Usage),
            Cmd::Browser => {
                return Ok(Reply::Browser(format!(
                    "{}/browser?token={}",
                    self.origin.replacen("http", "ws", 1),
                    self.token
                )));
            }
            Cmd::Visual { html } => {
                // A 2 MiB visual plus the client's inline link handler.
                if html.len() > crate::browser::MAX_HTML + 1024 {
                    return Err("Preview too large".into());
                }
                let id = uuid();
                self.visuals.lock().await.insert(id.clone(), html);
                v.visuals.push(id.clone());
                return Ok(Reply::Visual(format!("/visual/{id}")));
            }
            Cmd::ReleaseVisual { url } => {
                let id = url.trim_start_matches("/visual/");
                if v.visuals.iter().any(|key| key == id) {
                    self.visuals.lock().await.remove(id);
                    v.visuals.retain(|key| key != id);
                }
                return Ok(Reply::Empty);
            }
            Cmd::Release { id } => {
                v.logins.retain(|_, l| l.account != id);
                if let Some(pending) = v.account.take_if(|p| p.input["id"] == id) {
                    pending.session.close().await;
                }
                return Ok(Reply::Empty);
            }
            Cmd::Worktrees {
                thread_id,
                root,
                tracked_id,
            } => {
                return self
                    .list_worktrees(worktrees::Source {
                        selected: &v.selected,
                        id: &thread_id,
                        root: &root,
                        tracked_id: tracked_id.as_deref(),
                    })
                    .await
                    .map(Reply::Worktrees);
            }
            Cmd::CreateWorktree {
                thread_id,
                root,
                tracked_id,
                branch,
                base,
                mode,
            } => {
                let source = worktrees::Source {
                    selected: &v.selected,
                    id: &thread_id,
                    root: &root,
                    tracked_id: tracked_id.as_deref(),
                };
                v.selected = self.create_worktree(source, &branch, base, mode).await?;
                self.notify();
                return Ok(Reply::CreateWorktree(v.selected.clone()));
            }
            Cmd::OpenWorktree {
                thread_id,
                root,
                tracked_id,
                target,
            } => {
                let source = worktrees::Source {
                    selected: &v.selected,
                    id: &thread_id,
                    root: &root,
                    tracked_id: tracked_id.as_deref(),
                };
                v.selected = self.open_worktree(source, target).await?;
            }
            Cmd::RemoveWorktree {
                thread_id,
                root,
                tracked_id,
                target,
            } => {
                let source = worktrees::Source {
                    selected: &v.selected,
                    id: &thread_id,
                    root: &root,
                    tracked_id: tracked_id.as_deref(),
                };
                self.remove_worktree(source, target).await?;
            }
            Cmd::CodeCheckpoints {
                thread_id,
                root,
                action,
            } => {
                return workspace::checkpoints::command(self, v, &thread_id, root, action)
                    .await
                    .map(Reply::CodeCheckpoints);
            }
            Cmd::CancelGit { .. } => return Err("This Git operation is no longer running.".into()),
            Cmd::File { root, action } => {
                return workspace::file_action(self, v, &root, action)
                    .await
                    .map(Reply::File);
            }
            Cmd::SaveDocument {
                root,
                path,
                expected,
                text,
            } => {
                workspace::save_document(self, v, root, path, expected, text).await?;
                return Ok(Reply::Empty);
            }
            Cmd::Query {
                root,
                query,
                target,
            } => {
                if query.is_diff() {
                    self.data.lock().await.check_project(&root)?;
                }
                self.validate_target(&v.selected, &root, target.as_ref())
                    .await?;
                return Ok(Reply::Query(Box::new(
                    workspace::query(self, v, &root, query).await?,
                )));
            }
            Cmd::Git {
                root,
                action,
                target,
            } => {
                self.data.lock().await.check_project(&root)?;
                self.validate_target(&v.selected, &root, target.as_ref())
                    .await?;
                return workspace::apply_git(self, v, &root, action, target.as_ref())
                    .await
                    .map(Reply::Git);
            }
            Cmd::Repository {
                root,
                action,
                target,
            } => {
                self.data.lock().await.check_project(&root)?;
                self.validate_target(&v.selected, &root, target.as_ref())
                    .await?;
                return workspace::repository(self, &root, action, target.as_ref())
                    .await
                    .map(Reply::Repository);
            }
            Cmd::ReviewIdleAgents => {
                v.require_owner()?;
                let (review, reply) = self.data.lock().await.review_idle_agents();
                v.idle_review = Some(review);
                return Ok(Reply::ReviewIdleAgents(reply));
            }
            Cmd::DisconnectIdleAgents { revision } => {
                v.require_owner()?;
                self.data
                    .lock()
                    .await
                    .disconnect_idle_agents(v.idle_review.take(), &revision)?;
            }
            Cmd::Imported { source } => {
                v.require_owner()?;
                return Ok(Reply::Imported(serde_json::from_value(
                    store.run(Imported { source }).await?,
                )?));
            }
            Cmd::MarkImported { source } => {
                v.require_owner()?;
                return store
                    .run(MarkImported { source })
                    .await
                    .map(|_| Reply::Empty);
            }
            Cmd::RemoveProject {
                project_id,
                revision,
            } => {
                self.remove_project(&project_id, &revision, Arc::downgrade(&v.connection))
                    .await?;
            }
            Cmd::AddRoot { root, provider } => {
                let saved = self.data.lock().await.removed.contains_key(&root);
                let (mut d, root) = if saved {
                    if !crate::runtime::available(&root).await {
                        return Err("The project folder is unavailable.".into());
                    }
                    (self.data.lock().await, root)
                } else {
                    let real = projects::external_path(&root).await?;
                    self.resolve_external_root(root, real).await?
                };
                let reopen = d.removed.contains_key(&root);
                if reopen {
                    d.reopen_project(store, &root).await?;
                    self.refresh_worktree_branches(&d, Some(&root));
                    if let Some(id) = d.latest(Some(&root)) {
                        v.selected = id;
                        self.notify();
                        return Ok(Reply::Empty);
                    }
                }
                v.selected = d
                    .open_folder(
                        store,
                        crate::project::external_folder(root.clone()),
                        provider,
                    )
                    .await?;
                if !reopen {
                    self.refresh_worktree_branches(&d, Some(&root));
                }
                d.apply_new_chat_access(&v.selected)?;
            }
            Cmd::Ping => return Ok(Reply::Empty),
            Cmd::Projects => {
                return Ok(Reply::Projects(self.project_list(Some(&v.selected)).await));
            }
            Cmd::Agents => return Ok(Reply::Agents(self.data.lock().await.installed())),
            Cmd::Preferences { changes } => {
                // Let a project edit already writing files finish before opt-out.
                let _writes = if changes.lab_contexts == Some(false) {
                    Some(self.context_writes.lock().await)
                } else {
                    None
                };
                let mut d = self.data.lock().await;
                v.check_connected()?;
                let next = d.patched_preferences(changes)?;
                d.save_preferences(store, next).await?;
            }
            Cmd::ReviewAgentSetting { id, undo } => {
                let mut d = self.data.lock().await;
                v.check_connected()?;
                let prefs = d.review_agent_setting(&id, undo)?;
                d.save_preferences(store, prefs).await?;
            }
            Cmd::ResetPreferences => {
                let _writes = self.context_writes.lock().await;
                let mut d = self.data.lock().await;
                let mut next = d.preferences.clone();
                merge(&mut next, &preferences::defaults());
                d.save_preferences(store, next).await?;
            }
            Cmd::SetProjectDisplay {
                project_id,
                title,
                icon,
            } => {
                let mut d = self.data.lock().await;
                let project = d
                    .project_by_id(&project_id)
                    .ok_or("Project is no longer registered.")?;
                let next = d.patched_project_preferences(&project.root, title, icon, None)?;
                d.save_preferences(store, next).await?;
            }
            Cmd::PinPhrase { content } => {
                self.data.lock().await.pin_phrase(store, content).await?;
            }
            Cmd::EditPhrase {
                id,
                revision,
                content,
            } => {
                let mut d = self.data.lock().await;
                d.edit_phrase(store, &id, &revision, content).await?;
            }
            Cmd::UnpinPhrase { id, revision } => {
                let mut d = self.data.lock().await;
                d.unpin_phrase(store, &id, &revision).await?;
            }
            Cmd::SetProjectProvider { root, provider } => {
                self.data
                    .lock()
                    .await
                    .change_project_provider(store, root, Some(provider))
                    .await?;
            }
            Cmd::ClearProjectProvider { root } => {
                self.data
                    .lock()
                    .await
                    .change_project_provider(store, root, None)
                    .await?;
            }
            Cmd::NewSideChat {
                parent_id,
                handoff_position,
                draft,
                command,
            } => {
                let id = self
                    .new_side_chat(v, &parent_id, handoff_position, draft, command)
                    .await?;
                self.notify();
                return Ok(Reply::NewSideChat(id));
            }
            Cmd::VisibleThreads { main, side } => {
                let mut d = self.data.lock().await;
                v.check_connected()?;
                let connection = Arc::downgrade(&v.connection);
                d.visible
                    .retain(|(other, _)| other.strong_count() > 0 && !other.ptr_eq(&connection));
                let mut visible = Vec::new();
                // A delayed report must never mark another selection as read.
                for id in main
                    .filter(|id| id == &v.selected)
                    .into_iter()
                    .chain(side.filter(|id| Some(id) == v.watching.as_ref()))
                {
                    let Some(t) = d.threads.get_mut(&id) else {
                        continue;
                    };
                    if t.meta.fields["unread"] == true {
                        t.set_flag(store, "unread", false).await?;
                        self.notify();
                    }
                    visible.push(id);
                }
                if !visible.is_empty() {
                    d.visible.push((connection, visible));
                }
                return Ok(Reply::Empty);
            }
            Cmd::WatchThread { thread_id } => {
                if let Some(id) = &thread_id {
                    let mut d = self.data.lock().await;
                    v.check_connected()?;
                    let t = d.thread(id)?;
                    if t.composer.is_some() {
                        return Err("This draft belongs to another viewer.".into());
                    }
                    if t.meta.fields["archived"] == true || id == &v.selected {
                        return Err(
                            "Cannot open this thread beside itself or while archived.".into()
                        );
                    }
                    if t.meta.fields["unread"] == true {
                        t.set_flag(store, "unread", false).await?;
                    }
                }
                v.watching = thread_id;
            }
            Cmd::CloseSideChat { thread_id } => {
                self.close_unused_side_chat(v, &thread_id).await?;
            }
            Cmd::LaunchSuggestion {
                thread_id,
                suggestion,
            } => {
                if v.selected != thread_id {
                    return Err("Select the original conversation first.".into());
                }
                return Ok(Reply::LaunchSuggestion(
                    self.launch_suggestion(v, suggestion).await?,
                ));
            }
            Cmd::NewThread {
                root,
                provider,
                draft,
                parent_id,
            } => {
                self.require_folder(&root).await?;
                let mut d = self.data.lock().await;
                v.check_connected()?;
                self.open_thread(&mut d, v, root, provider, draft, parent_id)
                    .await?;
                self.notify();
                return Ok(Reply::NewThread(v.selected.clone()));
            }
            Cmd::ContinueThread {
                parent_id,
                provider,
                handoff_position,
            } => {
                self.continue_thread(v, parent_id, provider, handoff_position)
                    .await?;
            }
            Cmd::Enable {
                id,
                revision,
                enabled,
            } => {
                return self
                    .enable_agent(id, revision, enabled)
                    .await
                    .map(Reply::Enable);
            }
            Cmd::SaveAgent {
                id,
                agent,
                revision,
            } => {
                v.require_owner()?;
                return self
                    .install_agent(id, revision, agent)
                    .await
                    .map(Reply::SaveAgent);
            }
            Cmd::UninstallAgent { id, revision } => {
                v.require_owner()?;
                return self
                    .uninstall_agent(id, revision)
                    .await
                    .map(Reply::UninstallAgent);
            }
            Cmd::CleanAgentFiles => {
                v.require_owner()?;
                return self.clean_agent_files().await.map(Reply::CleanAgentFiles);
            }
            Cmd::AgentAccounts => {
                return Ok(Reply::AgentAccounts(
                    self.data.lock().await.account_status(),
                ));
            }
            Cmd::AddAgentAccount {
                agent,
                name,
                folder,
                preview,
            } => {
                v.require_owner()?;
                return self
                    .add_agent_account(agent, name, folder, preview == Some(true))
                    .await
                    .map(Reply::AddAgentAccount);
            }
            Cmd::RenameAgentAccount { id, revision, name } => {
                v.require_owner()?;
                return self
                    .rename_agent_account(id, revision, name)
                    .await
                    .map(|_| Reply::Empty);
            }
            Cmd::RemoveAgentAccount {
                id,
                revision,
                delete_folder,
            } => {
                v.require_owner()?;
                return self
                    .remove_agent_account(id, revision, delete_folder)
                    .await
                    .map(|_| Reply::Empty);
            }
            Cmd::ImportPreferences { value } => {
                v.require_owner()?;
                self.import_preferences(value).await?;
            }
            Cmd::ImportThread { data } => {
                v.require_owner()?;
                self.import_thread(data).await?;
            }
            Cmd::Thread {
                thread_id,
                handoff_position,
                action,
            } => {
                self.thread_command(v, thread_id, handoff_position, action)
                    .await?
            }
        }
        self.notify();
        Ok(Reply::Empty)
    }
}
