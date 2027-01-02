//! One owner review authorizes one new run. The agent never supplies a destination.
use super::{
    Arc, Caller, Data, Duration, Hub, Instant, Result, Task, Thread, Value, json, uuid,
    validate_task, worktrees,
};
use tokio::sync::oneshot;
use tuki_protocol::{ActivityKind, ProjectTaskRequest, ProjectTaskReview};

const EXPIRED: &str = "This project task request expired or was already answered.";
const CHANGED: &str = "The project or agent changed. Review a new task request.";

pub(in crate::runtime) struct PendingProjectTask {
    pub(in crate::runtime) request: ProjectTaskRequest,
    deadline: Instant,
    revision: Value,
    review: Option<Destination>,
    answer: Option<oneshot::Sender<Option<Destination>>>,
}

pub(super) struct Destination {
    pub(super) review: ProjectTaskReview,
    pub(super) project: String,
    source: String,
    folders: String,
    provider: Value,
    pub(super) identity: worktrees::RepositoryIdentity,
}

impl Destination {
    pub(super) fn check(&self, d: &Data, owner: &str, provider: &str) -> Result<()> {
        if d.resource_revision != self.folders
            || d.threads[owner].meta.workspace != self.source
            || d.provider_revision(provider) != self.provider
            || d.project_by_id(&self.project)
                .is_none_or(|f| f.root != self.review.root)
        {
            return Err(CHANGED.into());
        }
        d.check(&self.source)?;
        d.check(&self.review.root)
    }
}

impl Thread {
    pub(in crate::runtime) fn clear_project_task(&mut self) {
        if let Some(pending) = self.project_task.take() {
            self.profile.answer(&pending.request.request_id);
        }
    }

    fn pending_project_task(&mut self, id: &str) -> Result<&mut PendingProjectTask> {
        self.project_task
            .as_mut()
            .filter(|p| {
                p.request.request_id == id
                    && p.deadline > Instant::now()
                    && p.answer.as_ref().is_some_and(|a| !a.is_closed())
            })
            .ok_or_else(|| EXPIRED.into())
    }

    pub(in crate::runtime) fn answer_project_task(
        &mut self,
        id: &str,
        review: Option<&str>,
    ) -> Result<()> {
        let pending = self.pending_project_task(id)?;
        let target = if let Some(key) = review {
            if pending
                .review
                .as_ref()
                .is_none_or(|r| r.review.review_id != key)
            {
                return Err(CHANGED.into());
            }
            pending.review.take()
        } else {
            None
        };
        pending
            .answer
            .take()
            .ok_or(EXPIRED)?
            .send(target)
            .map_err(|_| EXPIRED.into())
    }
}

impl Hub {
    pub(in crate::runtime) async fn review_project_task(
        &self,
        owner: &str,
        id: &str,
        project: &str,
    ) -> Result<ProjectTaskReview> {
        let (source, root, folders, provider) = {
            let mut d = self.data.lock().await;
            let t = d.thread(owner)?;
            let source = t.meta.workspace.clone();
            let provider = t.pending_project_task(id)?.revision.clone();
            let root = d.project_by_id(project).ok_or(CHANGED)?.root.clone();
            if d.worktree_project(&source)? == project || d.is_scratch(&root) {
                return Err("Choose another open project.".into());
            }
            d.check(&root)?;
            (source, root, d.resource_revision.clone(), provider)
        };
        let (identity, base) = worktrees::RepositoryIdentity::review(&root).await?;
        let review = ProjectTaskReview {
            review_id: uuid(),
            repository: identity.repository(),
            root,
            base,
            branch: format!("tuki/task-{}", &uuid()[..12]),
        };
        let destination = Destination {
            review: review.clone(),
            source,
            folders,
            provider,
            project: project.into(),
            identity,
        };
        let mut d = self.data.lock().await;
        let agent = d
            .thread(owner)?
            .pending_project_task(id)?
            .request
            .provider
            .clone();
        destination.check(&d, owner, &agent)?;
        d.thread(owner)?.pending_project_task(id)?.review = Some(destination);
        Ok(review)
    }

    pub(in crate::runtime) async fn request_project_task(
        self: &Arc<Self>,
        caller: &Caller,
        title: String,
        task: String,
        provider: Option<String>,
        model: Option<String>,
    ) -> Result<Value> {
        validate_task(&title, &task, model.as_deref())?;
        let id = uuid();
        let deadline = Instant::now() + Duration::from_secs(120);
        let (tx, rx) = oneshot::channel();
        {
            let mut d = self.data.lock().await;
            caller.check_launch(&d)?;
            let parent = &d.threads[&caller.id];
            d.worktree_project(&parent.meta.workspace)?;
            let provider = provider.unwrap_or_else(|| parent.meta.provider.clone());
            if !self.available_provider(&d, &provider) {
                return Err("Choose an enabled agent.".into());
            }
            if parent.project_task.is_some() {
                return Err("Finish the pending project task first.".into());
            }
            let revision = d.provider_revision(&provider);
            let parent = d.thread(&caller.id)?;
            parent.profile.workspace_wait(&id, ActivityKind::Approval);
            parent.project_task = Some(PendingProjectTask {
                request: ProjectTaskRequest {
                    request_id: id.clone(),
                    title,
                    task,
                    provider,
                    model,
                },
                revision,
                deadline,
                answer: Some(tx),
                review: None,
            });
        }
        self.notify();
        let hub = self.clone();
        let caller = caller.clone();
        // Finish registration or rollback even if the tool connection closes.
        tokio::spawn(async move {
            let result = async {
                let target = tokio::time::timeout_at(deadline, rx)
                    .await
                    .map_err(|_| EXPIRED)?
                    .map_err(|_| EXPIRED)?
                    .ok_or("Project task declined.")?;
                hub.launch_project_task(&caller, &id, target).await
            }
            .await;
            let mut d = hub.data.lock().await;
            if let Some(parent) = d.threads.get_mut(&caller.id)
                && parent
                    .project_task
                    .as_ref()
                    .is_some_and(|p| p.request.request_id == id)
            {
                parent.clear_project_task();
            }
            hub.notify();
            result
        })
        .await?
    }

    async fn launch_project_task(
        self: &Arc<Self>,
        caller: &Caller,
        id: &str,
        target: Destination,
    ) -> Result<Value> {
        let owner = &caller.id;
        let authorize = |d: &Data| {
            caller.check_write(d)?;
            if d.threads[owner]
                .project_task
                .as_ref()
                .is_none_or(|p| p.request.request_id != id)
            {
                return Err(EXPIRED.into());
            }
            Ok(())
        };
        // Keep the project registered through rollback even if the original
        // session disconnects and its approval is cleared during checkout.
        let reservation = Arc::new(target.project.clone());
        let (child, task) = {
            let mut d = self.data.lock().await;
            authorize(&d)?;
            d.check_capacity(owner, 1)?;
            d.project_launches.retain(|p| p.strong_count() > 0);
            d.project_launches.push(Arc::downgrade(&reservation));
            let pending = d.thread(owner)?.project_task.as_ref().ok_or(EXPIRED)?;
            let request = &pending.request;
            let provider = request.provider.clone();
            let meta = json!({"title":request.title, "customTitle":true, "parentId":owner, "delegatedProjectId":target.project});
            let task = Task {
                message: request.task.clone(),
                model: request.model.clone(),
                contract: None,
                group_id: None,
            };
            target.check(&d, owner, &provider)?;
            (
                d.new_thread(target.review.root.clone(), Some(provider), meta)?,
                task,
            )
        };
        let git = (target.review.branch.clone(), "HEAD".into());
        let receipt = self
            .launch_child(owner, child, task, Some(git), Some(&target), authorize)
            .await
            .map_err(
                |_| "The approved task could not start. Review the project and agent on the host.",
            )?;
        let key = receipt["taskId"].as_str().ok_or(EXPIRED)?.to_owned();
        let mut d = self.data.lock().await;
        authorize(&d)?;
        let watch = d.thread(owner)?.track_results([key.clone()]);
        self.watch_tasks(caller.clone(), vec![key.clone()], watch, None);
        d.task_reply(owner, &key)
    }
}
