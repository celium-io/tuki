//! A saved workflow keeps its project, delivery receipts and history across edits.
use crate::runtime::{
    Arc, Data, DeleteWorkflow, Duration, HashMap, HeaderMap, Hub, LabFeature, Path, PathBuf,
    Result, SaveWorkflow, State, StatusCode, Store, Thread, Value, WorkflowDelivery, agent_tools,
    delegation, github, json, now, project_actions, schedules, uuid,
};
use std::collections::HashSet;
use tuki_protocol::{
    Timing, Workflow, WorkflowAction, WorkflowCheckpoint, WorkflowCondition, WorkflowDefinition,
    WorkflowRun, WorkflowStatus::*, WorkflowTarget, WorkflowTask, WorkflowTrigger,
};

mod action;
mod hooks;
mod run;
pub(in crate::runtime) use action::ActionRun;
pub(in crate::runtime) use hooks::webhook;

const RESTARTED: &str =
    "Tuki restarted while this step was running. Check what it changed before you run it again.";

pub(in crate::runtime) enum Change {
    Run,
    Enable(bool),
    Answer {
        run_id: String,
        step_id: String,
        approve: bool,
    },
    Cancel(String),
    Delete(Option<u32>),
}

pub(in crate::runtime) fn active(flow: &Workflow) -> bool {
    flow.runs
        .first()
        .is_some_and(|r| matches!(r.status, Running | Waiting))
}

/// When an unfinished run joined the line for a free place.
pub(in crate::runtime) fn queued(flow: &Workflow) -> Option<u64> {
    let run = flow.runs.first().filter(|run| run.status == Running)?;
    run.queued_at
}

/// Turn off an automatic trigger and keep the reason until someone decides what
/// happens next. A one-time trigger is already off while its own run works. Any
/// other trigger that is off was turned off by a person, so nothing paused it.
fn pause(flow: &mut Workflow, reason: &str) {
    let once = matches!(
        flow.definition.trigger,
        WorkflowTrigger::Schedule {
            timing: Timing::Once { .. }
        }
    );
    let automatic =
        flow.enabled || once && flow.runs.first().is_some_and(|r| r.source != run::MANUAL);
    flow.enabled = false;
    flow.next_run_at = None;
    if automatic {
        flow.paused = Some(reason.to_owned());
    }
}

pub(in crate::runtime) fn uses_agent(flow: &Workflow, provider: &str) -> bool {
    flow.definition.steps.iter().any(|step| {
        matches!(&step.run,
        WorkflowAction::Agents { agents } if agents.iter().any(|a| crate::runtime::agents::installations::runs(&a.provider, provider)))
    })
}

fn validate(data: &Data, root: &str, definition: &WorkflowDefinition) -> Result<()> {
    data.require_lab(LabFeature::Workflows)?;
    data.check_project(root)?;
    if definition.name.trim().is_empty()
        || definition.name.chars().count() > 120
        || definition.name.chars().any(char::is_control)
        || !(1..=16).contains(&definition.steps.len())
        || serde_json::to_vec(definition)?.len() > 32_000
    {
        return Err("Use a name up to 120 characters and 1 to 16 steps within 32 KB.".into());
    }
    let original = json!(definition);
    let mut filtered = original.clone();
    agent_tools::secrets::redact(&mut filtered);
    if filtered != original {
        return Err("Remove credential references from the template.".into());
    }
    let mut ids = HashSet::new();
    let mut sources = HashSet::new();
    for step in &definition.steps {
        if !(1..=48).contains(&step.id.len())
            || !step
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            || !ids.insert(&step.id)
        {
            return Err(
                "Use unique step IDs with up to 48 letters, digits, underscores or hyphens.".into(),
            );
        }
        match &step.run {
            WorkflowAction::ProjectAction { action_id } => {
                if !project_actions::valid_id(action_id) {
                    return Err("Choose a project action ID of up to 64 letters, digits, underscores or hyphens.".into());
                }
            }
            WorkflowAction::Approval { question } => {
                if question.trim().is_empty() || question.len() > 1000 {
                    return Err("Supply an approval question up to 1000 bytes.".into());
                }
            }
            WorkflowAction::Agents { agents } => {
                if !(1..=8).contains(&agents.len()) {
                    return Err("Choose 1 to 8 parallel agents.".into());
                }
                for agent in agents {
                    agent_tools::validate_provider(data, &agent.provider)?;
                    if agent
                        .model
                        .as_ref()
                        .is_some_and(|model| model.trim().is_empty() || model.len() > 512)
                    {
                        return Err("Choose a model ID up to 512 bytes.".into());
                    }
                    if agent.prompt.trim().is_empty() || agent.prompt.len() > 16_000 {
                        return Err("Supply a prompt up to 16 KB.".into());
                    }
                    if let Some(inputs) = &agent.inputs
                        && (inputs.len() > 16 || inputs.iter().any(|i| !sources.contains(i)))
                    {
                        return Err("Inputs must refer to earlier agent steps.".into());
                    }
                }
                sources.insert(&step.id);
            }
        }
    }
    Ok(())
}

impl Data {
    pub(in crate::runtime) async fn recover_workflows(&mut self, store: &Store) -> Result<()> {
        for flow in self.workflows.values_mut() {
            // A committed group might already have acted. Its delegated prompts expire
            // with the server. Never infer success, run a failure handler or resend it.
            if let Some(run) = flow.runs.first_mut()
                && run.status == Running
                && let Some(step) = run.steps.last_mut()
                && step.status == Running
            {
                step.status = Interrupted;
                step.message = Some(RESTARTED.into());
                run.status = Interrupted;
                for task in &mut step.tasks {
                    if task.status == Running {
                        task.status = Interrupted;
                    }
                }
                pause(flow, RESTARTED);
                flow.revision = uuid();
                store
                    .run(SaveWorkflow {
                        workflow: json!(flow),
                        delivery: None,
                        children: vec![],
                    })
                    .await?;
            }
        }
        Ok(())
    }

    fn workflow(&self, target: &WorkflowTarget) -> Result<Workflow> {
        self.require_lab(LabFeature::Workflows)?;
        let flow = self
            .workflows
            .get(&target.id)
            .filter(|f| f.root == target.root)
            .ok_or("Unknown workflow in this project.")?;
        if flow.revision != target.revision {
            return Err("This workflow changed. Review the current state.".into());
        }
        self.check(&target.root)?;
        Ok(flow.clone())
    }
}

impl Hub {
    async fn checkpoint(
        &self,
        data: &mut Data,
        mut flow: Workflow,
        delivery: Option<String>,
        children: &[Thread],
    ) -> Result<Workflow> {
        flow.revision = uuid();
        self.store
            .run(SaveWorkflow {
                workflow: json!(flow),
                delivery,
                children: children
                    .iter()
                    .map(|t| {
                        (
                            json!(t.meta),
                            t.saved_queue(),
                            t.entries.iter().map(|e| json!(e)).collect(),
                        )
                    })
                    .collect(),
            })
            .await?;
        data.workflows.insert(flow.id.clone(), flow.clone());
        self.notify();
        Ok(flow)
    }

    pub(in crate::runtime) async fn save_workflow(
        &self,
        root: String,
        definition: WorkflowDefinition,
        target: Option<WorkflowTarget>,
    ) -> Result<Workflow> {
        {
            let data = self.data.lock().await;
            validate(&data, &root, &definition)?;
        }
        match &definition.trigger {
            WorkflowTrigger::Schedule { timing } => {
                schedules::next(timing, now())?;
            }
            WorkflowTrigger::Github { repo, .. } if github::origin(&root).await? != *repo => {
                return Err("Review the GitHub origin for this project.".into());
            }
            _ => {}
        }
        let mut data = self.data.lock().await;
        validate(&data, &root, &definition)?;
        if let Some(target) = target {
            let mut flow = data.workflow(&target)?;
            if active(&flow) {
                return Err("Finish or cancel the active run before editing this workflow.".into());
            }
            if !flow.pending_deliveries.is_empty() {
                return Err(
                    "Resume the trigger and finish queued deliveries before editing.".into(),
                );
            }
            // Freeze display labels once, without duplicating prompts in every run.
            for step in flow.runs.iter_mut().flat_map(|run| &mut run.steps) {
                let Some(spec) = flow.definition.steps.iter().find(|s| s.id == step.id) else {
                    continue;
                };
                step.labels.get_or_insert_with(|| {
                    let (action_id, providers) = match &spec.run {
                        WorkflowAction::ProjectAction { action_id } => {
                            (Some(action_id.clone()), vec![])
                        }
                        WorkflowAction::Agents { agents } => {
                            (None, agents.iter().map(|a| a.provider.clone()).collect())
                        }
                        WorkflowAction::Approval { .. } => (None, vec![]),
                    };
                    tuki_protocol::WorkflowLabels {
                        action_id,
                        providers,
                    }
                });
            }
            flow.definition = definition;
            flow.enabled = false;
            flow.next_run_at = None;
            flow.paused = None;
            return self.checkpoint(&mut data, flow, None, &[]).await;
        }
        if data.saved_workflows().count() >= 64 {
            return Err("Remove an old workflow before adding another.".into());
        }
        let flow = Workflow {
            id: uuid(),
            revision: String::new(),
            root,
            definition,
            enabled: false,
            next_run_at: None,
            paused: None,
            signing_key_id: None,
            pending_deliveries: vec![],
            refused_deliveries: None,
            runs: vec![],
        };
        self.checkpoint(&mut data, flow, None, &[]).await
    }

    pub(in crate::runtime) async fn workflow(
        self: &Arc<Self>,
        target: WorkflowTarget,
        change: Change,
    ) -> Result<Option<Workflow>> {
        if matches!(change, Change::Enable(true)) {
            let flow = self.data.lock().await.workflow(&target)?;
            match &flow.definition.trigger {
                WorkflowTrigger::Manual {} => {
                    return Err("Manual workflows have no automatic trigger.".into());
                }
                WorkflowTrigger::Github { repo, .. } => {
                    if github::origin(&flow.root).await? != *repo {
                        return Err("The GitHub origin changed.".into());
                    }
                    hooks::key(&flow.id, flow.signing_key_id.as_deref()).await?;
                }
                WorkflowTrigger::Webhook {} => {
                    hooks::key(&flow.id, flow.signing_key_id.as_deref()).await?;
                }
                WorkflowTrigger::Schedule { .. } => {}
            }
        }
        let mut data = self.data.lock().await;
        let mut flow = data.workflow(&target)?;
        match change {
            Change::Delete(discard_pending) => {
                if active(&flow) {
                    return Err("Cancel the active run before deleting this workflow.".into());
                }
                if discard_pending.unwrap_or_default() as usize != flow.pending_deliveries.len()
                    || (flow.enabled && !flow.pending_deliveries.is_empty())
                {
                    return Err(
                        "Pause the trigger and confirm how many queued deliveries to discard."
                            .into(),
                    );
                }
                self.store
                    .run(DeleteWorkflow {
                        id: flow.id.clone(),
                    })
                    .await?;
                data.workflows.remove(&flow.id);
                self.notify();
                drop(data);
                if let Some(slot) = flow.signing_key_id {
                    hooks::forget_key(&flow.id, &slot).await;
                }
                return Ok(None);
            }
            Change::Enable(enabled) => {
                // Keeping a paused trigger off is a decision too. It clears the reason.
                if enabled == flow.enabled && flow.paused.is_none() {
                    return Ok(Some(flow));
                }
                flow.paused = None;
                flow.enabled = enabled;
                flow.next_run_at = None;
                if enabled {
                    validate(&data, &flow.root, &flow.definition)?;
                    if let WorkflowTrigger::Schedule { timing } = &flow.definition.trigger {
                        flow.next_run_at = Some(schedules::next(timing, now())?);
                    }
                }
            }
            Change::Run => {
                if !flow.pending_deliveries.is_empty() {
                    return Err("Finish queued deliveries before starting a manual run.".into());
                }
                run::begin(&data, &mut flow, run::MANUAL.into())?;
                // A one-time trigger whose moment has passed cannot be resumed.
                if let WorkflowTrigger::Schedule { timing } = &flow.definition.trigger
                    && !flow.enabled
                    && schedules::next(timing, now()).is_err()
                {
                    flow.paused = None;
                }
            }
            Change::Answer {
                run_id,
                step_id,
                approve,
            } => {
                let run = flow
                    .runs
                    .first_mut()
                    .filter(|r| r.id == run_id && r.status == Waiting)
                    .ok_or("This gate is no longer waiting.")?;
                let step = run
                    .steps
                    .last_mut()
                    .filter(|s| s.id == step_id && s.status == Waiting)
                    .ok_or("This gate is no longer waiting.")?;
                step.status = if approve { Succeeded } else { Rejected };
                run.status = if approve { Running } else { Rejected };
            }
            Change::Cancel(run_id) => {
                return self
                    .cancel_workflow(&mut data, flow, &run_id)
                    .await
                    .map(Some);
            }
        }
        self.checkpoint(&mut data, flow, None, &[]).await.map(Some)
    }
}
