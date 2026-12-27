//! Commands are referenced by ID. A workflow has no terminal input, command
//! text, trust grant or preview. Only the process outcome enters its history.
use super::{
    Arc, Data, Duration, Failed, Hub, Interrupted, Result, Running, Succeeded, Workflow,
    WorkflowAction, WorkflowTrigger, github, pause, project_actions::Blocked,
};

pub(in crate::runtime) struct ActionRun {
    pub(in crate::runtime) flow: String,
    run: String,
    step: String,
    action: String,
    root: String,
    repo: Option<String>,
}

impl ActionRun {
    pub(super) fn from_step(flow: &Workflow) -> Option<Self> {
        let run = flow.runs.first().filter(|r| r.status == Running)?;
        let step = run
            .steps
            .last()
            .filter(|s| s.status == Running && s.tasks.is_empty())?;
        let spec = flow.definition.steps.get(run.steps.len() - 1)?;
        if spec.id != step.id {
            return None;
        }
        let WorkflowAction::ProjectAction { action_id } = &spec.run else {
            return None;
        };
        let repo = match &flow.definition.trigger {
            WorkflowTrigger::Github { repo, .. } => Some(repo.clone()),
            _ => None,
        };
        Some(Self {
            flow: flow.id.clone(),
            run: run.id.clone(),
            step: step.id.clone(),
            action: action_id.clone(),
            root: flow.root.clone(),
            repo,
        })
    }

    pub(in crate::runtime) async fn check_origin(&self) -> Result<()> {
        if let Some(repo) = &self.repo
            && github::origin(&self.root).await? != *repo
        {
            return Err(Blocked(super::run::ORIGIN.into()).into());
        }
        Ok(())
    }

    pub(in crate::runtime) fn current(&self, data: &Data, root: &str, action: &str) -> bool {
        let Some(flow) = data.workflows.get(&self.flow) else {
            return false;
        };
        let Some(run) = flow.runs.first() else {
            return false;
        };
        // Definitions are immutable. A new template or a new run has a new ID.
        self.root == root
            && flow.root == root
            && self.action == action
            && run.id == self.run
            && run.status == Running
            && run
                .steps
                .last()
                .is_some_and(|s| s.id == self.step && s.status == Running)
    }

    // Called once, immediately after committing this step's running checkpoint.
    // Timer ticks leave it alone. A restart interrupts it without replay.
    pub(super) fn launch(self, hub: Arc<Hub>) {
        tokio::spawn(async move {
            let mut changed = hub.changed.subscribe();
            let mut shutdown = hub.app.shutdown.clone();
            let outcome = match hub
                .run_project_action(&self.root, &self.action, &self)
                .await
            {
                Err(error) => Err(error.downcast::<Blocked>().map_or_else(
                    |_| "Tuki could not start this command. Check the project folder and the action in Project actions.".to_owned(),
                    |reason| reason.0,
                )),
                Ok((mut process, _)) => {
                    let mut reading = true;
                    loop {
                        tokio::select! {
                            _ = async { let _ = shutdown.wait_for(|stop| *stop).await; } => return,
                            _ = changed.changed() => {
                                if !self.current(&*hub.data.lock().await, &self.root, &self.action) {
                                    // Dropping the terminal stops its process.
                                    return;
                                }
                            }
                            chunk = process.output.recv(), if reading => reading = chunk.is_some(),
                            code = &mut process.exit => break match code {
                                Ok(code) if code >= 0 => Ok(code),
                                _ => Err("Tuki lost the exit status. Check what ran before trying again.".to_owned()),
                            }
                        }
                    }
                }
            };
            // If storage is temporarily unavailable, retry only the result write.
            loop {
                let mut data = hub.data.lock().await;
                if !self.current(&data, &self.root, &self.action) || *shutdown.borrow() {
                    return;
                }
                let mut flow = data.workflows[&self.flow].clone();
                let run = &mut flow.runs[0];
                let step = run.steps.last_mut().expect("checked current step");
                match &outcome {
                    Ok(code) => {
                        let code = *code;
                        step.exit_code = Some(code);
                        step.status = if code == 0 { Succeeded } else { Failed };
                    }
                    Err(message) => {
                        step.message = Some(message.clone());
                        step.status = Interrupted;
                        run.status = Interrupted;
                        pause(&mut flow, message);
                    }
                }
                if hub.checkpoint(&mut data, flow, None, &[]).await.is_ok() {
                    return;
                }
                drop(data);
                tracing::warn!("Could not save workflow action outcome. Retrying the checkpoint.");
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
    }
}
