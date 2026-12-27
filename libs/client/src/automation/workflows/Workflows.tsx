import type { WorkflowGate } from "../../model/attention";
import { useState, useEffect, useRef } from "react";
import { ArrowUpRight, Copy, Play, Plus, Workflow as WorkflowIcon } from "lucide-react";
import type {
  WorkflowDefinition,
  WorkflowRun,
  WorkflowStep,
  WorkflowTarget,
  WorkflowTrigger,
  WorkspaceCommand,
} from "@tuki/protocol";
import { useChats, useChatActions } from "../../chat/store";
import { WorkflowEditor } from "./WorkflowEditor";
import { useDefaultProject, useProjectLabel } from "../../preferences/store";
import { timingDescription } from "../timing/TimingFields";
import "../automation.css";
import "./workflows.css";
import { useProviderName } from "../../agents/agents";
import { useHost } from "../../host/host";

const example: WorkflowDefinition = {
  name: "Review changes",
  trigger: { type: "manual" },
  steps: [
    {
      id: "review",
      run: {
        type: "agents",
        agents: [
          {
            provider: "claude",
            prompt: "Review the diff for bugs. Report findings without editing.",
          },
          { provider: "codex", prompt: "Review test coverage. Report gaps without editing." },
        ],
      },
    },
    {
      id: "decision",
      run: { type: "approval", question: "Send both reviews to Claude for a summary?" },
    },
    {
      id: "summary",
      run: {
        type: "agents",
        agents: [
          { provider: "claude", prompt: "Summarize the findings by priority.", inputs: ["review"] },
        ],
      },
    },
  ],
};

function triggerLabel(trigger: WorkflowTrigger) {
  switch (trigger.type) {
    case "manual":
      return "Manual";
    case "schedule":
      return timingDescription(trigger.timing);
    case "webhook":
      return "Signed webhook";
    case "github":
      return trigger.repo + (trigger.event === "issueOpened" ? " · Issue opened" : " · PR opened");
  }
}

function RunSteps({
  run,
  steps,
  onClose,
}: {
  run: WorkflowRun;
  steps: WorkflowStep[];
  onClose: () => void;
}) {
  const { selectThread } = useChatActions();
  const providerName = useProviderName();
  const threads = useChats((s) => s.threads);
  return (
    <ol className="workflow-steps">
      {run.steps.map((step) => {
        const action = steps.find((s) => s.id === step.id)?.run;
        return (
          <li key={step.id}>
            <div>
              <strong>{step.id}</strong> <small>{step.status}</small>
              {action?.type === "projectAction" && (
                <small>
                  Project action · <code>{action.actionId}</code>
                </small>
              )}
              {step.exitCode != null && <small>Exit code {step.exitCode}</small>}
            </div>
            {step.message && <p dir="auto">{step.message}</p>}
            {step.tasks.map((task, index) => {
              const child = threads[task.threadId];
              const provider =
                action?.type === "agents" ? action.agents[index]?.provider : undefined;
              return (
                <button
                  key={task.taskId}
                  disabled={!child || child.archived}
                  onClick={() => {
                    onClose();
                    void selectThread(task.threadId);
                  }}
                >
                  {index + 1}.{" "}
                  {child && provider ? providerName(provider) : "Conversation unavailable"} ·{" "}
                  {task.status === "running" && child?.waiting ? "Needs attention" : task.status}
                  {child && <ArrowUpRight />}
                </button>
              );
            })}
          </li>
        );
      })}
    </ol>
  );
}

export function Workflows({
  focus,
  onClose,
  request,
}: {
  onClose: () => void;
  focus?: WorkflowGate;
  request?: (command: WorkspaceCommand) => Promise<void>;
}) {
  const host = useHost();
  const workflows = useChats((s) => s.workflows);
  const selected = useDefaultProject();
  const projectLabel = useProjectLabel();
  const [editor, setEditor] = useState<{ root: string; definition: WorkflowDefinition }>();
  const activeGate = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) activeGate.current?.focus();
  }, [focus]);
  const [deleting, setDeleting] = useState<WorkflowTarget>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [editorError, setEditorError] = useState("");
  function edit(definition: WorkflowDefinition, root: string) {
    setEditorError("");
    setDeleting(undefined);
    setEditor({ root, definition });
  }
  async function submit(command: WorkspaceCommand) {
    if (pending) return;
    const report = command.type === "createWorkflow" ? setEditorError : setError;
    report("");
    setPending(true);
    try {
      await (request ?? host.platform.remote.request)(command);
      if (command.type === "createWorkflow") setEditor(undefined);
      setDeleting(undefined);
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="schedules workflows">
      <div className="schedule-header">
        <p>
          Run agents in parallel, start trusted project actions and pause for approval between
          steps.
        </p>
        {!editor && (
          <button
            className="schedule-primary"
            disabled={pending || !selected}
            onClick={() => selected && edit(example, selected)}
          >
            <Plus /> New workflow
          </button>
        )}
      </div>
      {editor && (
        <WorkflowEditor
          initial={editor}
          pending={pending}
          error={editorError}
          clearError={() => setEditorError("")}
          cancel={() => {
            setEditor(undefined);
            setEditorError("");
          }}
          save={(root, definition) => void submit({ type: "createWorkflow", root, definition })}
        />
      )}
      {(!editor || focus) && (
        <section aria-label="Saved workflows">
          {!workflows.length && (
            <div className="schedule-empty">
              <WorkflowIcon />
              <strong>No workflows yet</strong>
              <p>Start with a parallel code review or paste a JSON template.</p>
            </div>
          )}
          {workflows.map(({ id, root, revision, definition, enabled, nextRunAt, runs }) => {
            const target = { id, root, revision };
            const { trigger, steps } = definition;
            const run = runs[0];
            // Keep an unfinished template mounted while reviewing an incoming request.
            if (
              editor &&
              (id !== focus?.workflowId ||
                run?.id !== focus.runId ||
                run.status !== "waiting" ||
                run.steps.at(-1)?.id !== focus.stepId)
            )
              return null;
            const active = run?.status === "running" || run?.status === "waiting";
            const step = run?.steps.at(-1);
            const gate = steps.find((s) => s.id === step?.id)?.run;
            const automatic = trigger.type !== "manual";
            const expired =
              !enabled &&
              trigger.type === "schedule" &&
              trigger.timing.type === "once" &&
              trigger.timing.at <= Date.now();
            return (
              <article className="schedule-row" key={id}>
                <div className="schedule-summary">
                  <strong dir="auto">{definition.name}</strong>
                  <small>
                    <bdi title={root}>{projectLabel(root)}</bdi> ·{" "}
                    <span>{triggerLabel(trigger)}</span>
                    {automatic && (
                      <>
                        {" · "}
                        <span>{enabled ? "Enabled" : expired ? "Expired" : "Paused"}</span>
                      </>
                    )}
                  </small>
                  {nextRunAt && <small>Next run · {new Date(nextRunAt).toLocaleString()}</small>}
                  <details>
                    <summary>View template ({steps.length} steps)</summary>
                    <p>{root}</p>
                    <pre>{JSON.stringify(definition, null, 2)}</pre>
                  </details>
                  {(trigger.type === "github" || trigger.type === "webhook") && (
                    <details>
                      <summary>Webhook setup</summary>
                      <p>
                        POST to <code>/hooks/workflows/{id}</code> on the Tuki server. Set a unique
                        signing key for this ID in the host’s <code>TUKI_WORKFLOW_KEYS_FILE</code>{" "}
                        before enabling.
                      </p>
                    </details>
                  )}
                </div>
                <div className="schedule-state">
                  {run ? (
                    <>
                      <strong className="schedule-next">
                        {run.status === "waiting" ? "Needs approval" : run.status}
                      </strong>
                      <small>
                        {run.source} · {new Date(run.startedAt).toLocaleString()}
                      </small>
                    </>
                  ) : (
                    "No runs yet"
                  )}
                </div>
                {run && (
                  <div className="workflow-history">
                    <RunSteps run={run} steps={steps} onClose={onClose} />
                    {run.status === "interrupted" && (
                      <p>
                        Check the conversations and project before starting another run. The
                        interrupted step will not retry.
                      </p>
                    )}
                    {run.status === "waiting" && step && gate?.type === "approval" && (
                      <div
                        key={JSON.stringify([run.id, step.id])}
                        className="schedule-buttons workflow-gate"
                        tabIndex={-1}
                        ref={
                          focus?.workflowId === id &&
                          focus.runId === run.id &&
                          focus.stepId === step.id
                            ? activeGate
                            : undefined
                        }
                      >
                        <span dir="auto">{gate.question}</span>
                        {[true, false].map((approve) => (
                          <button
                            key={String(approve)}
                            className={approve ? "schedule-primary" : undefined}
                            disabled={pending}
                            onClick={() =>
                              submit({
                                type: "answerWorkflow",
                                target,
                                runId: run.id,
                                stepId: step.id,
                                approve,
                              })
                            }
                          >
                            {approve ? "Approve" : "Reject"}
                          </button>
                        ))}
                      </div>
                    )}
                    {runs.length > 1 && (
                      <details>
                        <summary>Earlier runs ({runs.length - 1})</summary>
                        {runs.slice(1).map((earlier) => (
                          <div key={earlier.id}>
                            <small>
                              {new Date(earlier.startedAt).toLocaleString()} · {earlier.source} ·{" "}
                              {earlier.status}
                            </small>
                            <RunSteps run={earlier} steps={steps} onClose={onClose} />
                          </div>
                        ))}
                      </details>
                    )}
                  </div>
                )}
                {!editor && (
                  <div className="schedule-buttons">
                    {deleting?.id === id &&
                    deleting.root === root &&
                    deleting.revision === revision ? (
                      <>
                        <span>
                          Delete this template and its run history? Conversations stay in chat.
                        </span>
                        <button disabled={pending} onClick={() => setDeleting(undefined)}>
                          Cancel
                        </button>
                        <button
                          disabled={pending || active}
                          onClick={() => submit({ type: "deleteWorkflow", target: deleting })}
                        >
                          Confirm deletion
                        </button>
                      </>
                    ) : (
                      <>
                        {active ? (
                          <button
                            disabled={pending}
                            onClick={() =>
                              submit({ type: "cancelWorkflow", target, runId: run.id })
                            }
                          >
                            Cancel run
                          </button>
                        ) : (
                          <button
                            disabled={pending}
                            onClick={() => submit({ type: "runWorkflow", target })}
                          >
                            <Play />
                            Run now
                          </button>
                        )}
                        {automatic && !expired && (
                          <button
                            disabled={pending}
                            onClick={() =>
                              submit({ type: "setWorkflowEnabled", target, enabled: !enabled })
                            }
                          >
                            {enabled ? "Pause trigger" : "Enable trigger"}
                          </button>
                        )}
                        <button disabled={pending} onClick={() => edit(definition, root)}>
                          <Copy />
                          Use as template
                        </button>
                        <button disabled={pending || active} onClick={() => setDeleting(target)}>
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
