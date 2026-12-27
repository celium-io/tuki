import type { Workflow } from "@tuki/protocol";
import type { Thread } from "./model";

export interface WorkflowGate {
  workflowId: string;
  runId: string;
  stepId: string;
}

function waitingGate(workflow: Workflow): WorkflowGate | undefined {
  const run = workflow.runs[0];
  const step = run?.steps.at(-1);
  if (run?.status === "waiting" && step?.status === "waiting")
    return { workflowId: workflow.id, runId: run.id, stepId: step.id };
}

export function waitingWorkflows(workflows: Workflow[]) {
  return workflows.flatMap((workflow) => {
    const gate = waitingGate(workflow);
    return gate
      ? [
          {
            gate,
            workspace: workflow.root,
            title: workflow.definition.name,
            updated: workflow.runs[0]!.startedAt,
          },
        ]
      : [];
  });
}

export function isWaiting(workflows: Workflow[], gate: WorkflowGate) {
  const workflow = workflows.find((w) => w.id === gate.workflowId);
  const current = workflow && waitingGate(workflow);
  return current?.runId === gate.runId && current.stepId === gate.stepId;
}

export type AttentionItem = Thread | ReturnType<typeof waitingWorkflows>[number];

export function attentionItems(threads: Record<string, Thread>, workflows: Workflow[] = []) {
  const approvals = waitingWorkflows(workflows);
  const items: AttentionItem[] = Object.values(threads).filter(
    (t) => t.waiting && !t.archived && !t.transient,
  );
  items.push(...approvals);
  items.sort((a, b) => b.updated - a.updated);
  return { items, workflowCount: approvals.length };
}
