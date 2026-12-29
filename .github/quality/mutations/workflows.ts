import { shared, type MutationSuite } from "../mutation-case.ts";

const workflowsSpec = "apps/server/tests/integration/workflows/workflows.test.ts";
const workflowActionsSpec = "apps/server/tests/integration/workflows/workflow-actions.test.ts";
const capacitySpec = "apps/server/tests/integration/workflows/capacity.test.ts";
const schedulesSpec = "apps/server/tests/integration/workflows/schedules.test.ts";

export const workflows: MutationSuite = {
  name: "workflows",
  client: [
    {
      spec: workflowsSpec,
      file: shared.preferences,
      from: "flows.push(paused);",
      to: "flows.push(flow.clone());",
      pattern: "^Workflows stays available for a pending decision",
      messages: ["Turning off Workflows must pause its triggers"],
    },
    {
      spec: workflowsSpec,
      file: "runtime/automation/workflows/hooks.rs",
      from: "flow.pending_deliveries.len() >= 100",
      to: "flow.pending_deliveries.len() > 100",
      pattern: "^signed deliveries stop at 100 pending events",
      messages: ["The full webhook queue must refuse new IDs"],
    },
    {
      spec: workflowsSpec,
      file: "runtime/automation/workflows/run.rs",
      from: 'tracing::warn!(%error, "Could not save stopped workflow task");',
      to: "break;",
      pattern: "^cancellation still stops both agents if saving the first child fails$",
      messages: ["Immediate stop writes for both children"],
    },
    {
      spec: schedulesSpec,
      file: "runtime/automation/schedules.rs",
      from: "due.truncate(CONCURRENT.saturating_sub(self.working_automation()));",
      to: "let _ = (CONCURRENT, self.working_automation());",
      pattern: "^missed tasks start four at a time",
      messages: ["Only four scheduled tasks may work at once"],
    },
    {
      spec: schedulesSpec,
      file: "runtime/automation/schedules.rs",
      from: '|| schedule && t.meta.fields["scheduleStatus"] == "running"',
      to: "|| schedule",
      pattern: "^missed tasks start four at a time",
      messages: ["Follow-up messages must not delay scheduled tasks"],
    },
    {
      spec: capacitySpec,
      file: "runtime/automation/workflows/run.rs",
      from: "if agents > 0 && !data.has_room(id, queued.unwrap_or(since), agents) {",
      to: "if false && !data.has_room(id, queued.unwrap_or(since), agents) {",
      pattern: "^scheduled tasks and workflow agents share four places in due order$",
      messages: ["A step must wait until all its agents fit"],
    },
    {
      spec: capacitySpec,
      file: "runtime/automation/workflows/run.rs",
      from: "if !between_steps(run) || run.source == MANUAL {",
      to: "if run.status != Running || run.source == MANUAL {",
      pattern: "^a run joins the line only between steps$",
      messages: ["A working step must not join the line"],
    },
    {
      spec: capacitySpec,
      file: "runtime/automation/workflows/run.rs",
      from: ".filter(|_| validate(&data, &f.root, &f.definition).is_ok())?",
      to: "?",
      pattern: "^overdue work waits for a missing agent without blocking the line$",
      messages: ["Waiting for an agent must not fill the log"],
    },
    {
      spec: capacitySpec,
      file: "runtime/automation/schedules.rs",
      from: "due.retain(|(at, _)| *at <= first);",
      to: "let _ = first;",
      pattern: "^scheduled tasks and workflow agents share four places in due order$",
      messages: ["A later task must not pass a waiting step"],
    },
    {
      spec: capacitySpec,
      file: "runtime/automation/schedules.rs",
      from: "|| workflow && t.running_workflow()",
      to: "|| false && workflow && t.running_workflow()",
      pattern: "^scheduled tasks and workflow agents share four places in due order$",
      messages: ["Workflow agents must hold places too"],
    },
    {
      spec: workflowActionsSpec,
      file: shared.actions,
      from: "&& grant.scope == grant_scope(&files.scope, own, action)?",
      to: "&& grant_scope(&files.scope, own, action).is_ok()",
      pattern: "^an unattended action survives a restart and a commit",
      messages: ["An unattended approval covers only the reviewed command"],
    },
    {
      spec: workflowActionsSpec,
      file: shared.actions,
      from: ".is_some_and(|(_, token)| !grants.contains(token))",
      to: ".is_some_and(|(_, token)| grants.first() != Some(token))",
      pattern: "^a waiting run follows its approval when someone widens or ends it$",
      messages: ["Allowing more must not cancel a waiting run"],
    },
    {
      spec: workflowsSpec,
      file: "runtime/automation/workflows.rs",
      from: "flow.definition = definition;\n            flow.enabled = false;",
      to: "flow.definition = definition;",
      pattern: "^editing a workflow rejects stale viewers",
      messages: ["Editing must pause automatic triggers"],
    },
    {
      spec: workflowsSpec,
      file: "runtime/automation/workflows/run.rs",
      from: "model: agent.model.clone(),",
      to: "model: None,",
      pattern: "^editing a workflow rejects stale viewers",
      messages: ["The workflow agent must use the chosen model"],
    },
  ],
};
