import { expired, isQueued, isWaiting, type WorkflowGate } from "../../model/attention";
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
import { WorkflowEditor, useWorkflowDraft } from "./WorkflowEditor";
import { useDefaultProject, useProjectLabel, useProjectProvider } from "../../preferences/store";
import { timingDescription } from "../timing/TimingFields";
import { useDueRefresh } from "../timing/useDueRefresh";
import "../automation.css";
import "./workflows.css";
import { starter } from "./starter";

import { useAgents, useMissingAgents, useProviderName } from "../../agents/agents";
import { useHost } from "../../host/host";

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
        const action = step.labels ? undefined : steps.find((s) => s.id === step.id)?.run;
        const actionId =
          step.labels?.actionId ?? (action?.type === "projectAction" ? action.actionId : undefined);
        return (
          <li key={step.id}>
            <div>
              <strong>{step.id}</strong> <small>{step.status}</small>
              {actionId && (
                <small>
                  Project action · <code>{actionId}</code>
                </small>
              )}
              {step.exitCode != null && <small>Exit code {step.exitCode}</small>}
            </div>
            {step.message && <p dir="auto">{step.message}</p>}
            {step.tasks.map((task, index) => {
              const child = threads[task.threadId];
              const provider =
                step.labels?.providers[index] ??
                (action?.type === "agents" ? action.agents[index]?.provider : undefined);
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

function WebhookSetup({ target, managed }: { target: WorkflowTarget; managed: boolean }) {
  const host = useHost();
  const origin = host.platform.webhookOrigin;
  const disconnected = useChats((s) => s.disconnected);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const [secret, setSecret] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const path = "/hooks/workflows/" + target.id;
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setSecret("");
    setAddress("");
    setMessage("");
    setConfirm(false);
    if (origin && open && !disconnected) {
      void origin()
        .then((value) => {
          if (generation.current === current) setAddress(value + path);
        })
        .catch(() => {
          if (generation.current === current) setMessage("Reconnect to see the local address.");
        });
    }
    return () => {
      generation.current++;
    };
  }, [open, origin, path, disconnected]);
  async function generate() {
    const current = generation.current;
    setPending(true);
    setMessage("");
    try {
      const key = await host.platform.remote.request<string>({
        type: "generateWorkflowKey",
        target,
        rotate: managed,
      });
      if (generation.current === current) setSecret(key);
    } catch (error) {
      if (generation.current === current)
        setMessage(error instanceof Error ? error.message : "Could not save a signing key.");
    } finally {
      setPending(false);
      setConfirm(false);
    }
  }
  return (
    <details className="webhook-setup" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Webhook setup</summary>
      <p>
        Forward only this path through a trusted relay. The local port can change after a restart.
      </p>
      <code dir="ltr">POST {address || path}</code>
      {address && (
        <button
          className="soft-btn"
          onClick={() =>
            void navigator.clipboard.writeText(address).then(
              () => setMessage("Endpoint copied."),
              () => setMessage("Select the address to copy it."),
            )
          }
        >
          Copy endpoint
        </button>
      )}
      {secret ? (
        <div>
          <p>Save this signing key now. You won’t see it again.</p>
          <code dir="ltr">{secret}</code>
          <button className="soft-btn" onClick={() => setSecret("")}>
            Done
          </button>
        </div>
      ) : (
        origin &&
        !disconnected &&
        (confirm ? (
          <div>
            <p>The old key will stop working immediately. Update your sender after rotation.</p>
            <button className="soft-btn" disabled={pending} onClick={() => void generate()}>
              Confirm rotation
            </button>
            <button className="soft-btn" disabled={pending} onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button
            className="soft-btn"
            disabled={pending}
            onClick={() => (managed ? setConfirm(true) : void generate())}
          >
            {managed ? "Rotate key" : "Generate signing key"}
          </button>
        ))
      )}
      {!managed && (
        <p>
          For file-based setup, add a unique signing key for this workflow ID to the host’s{" "}
          <code>TUKI_WORKFLOW_KEYS_FILE</code> before enabling the trigger.
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </details>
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
  const agents = useAgents((s) => s.all);
  const preferred = useProjectProvider();
  const example = starter(
    agents.filter((a) => a.enabled).map((a) => a.id),
    preferred(selected ?? ""),
  );
  const projectLabel = useProjectLabel();
  const missingAgents = useMissingAgents();
  useDueRefresh(workflows.map((workflow) => workflow.nextRunAt));
  const [saved, write] = useWorkflowDraft("editor");
  const [editor, setEditor] = useState(saved?.initial);
  const activeGate = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) activeGate.current?.focus();
  }, [focus]);
  const [deleting, setDeleting] = useState<WorkflowTarget>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [editorError, setEditorError] = useState("");
  function edit(definition: WorkflowDefinition, root: string, target?: WorkflowTarget) {
    setEditorError("");
    setDeleting(undefined);
    setEditor({ root, definition, target });
  }
  async function submit(command: WorkspaceCommand) {
    if (pending) return;
    const saving = command.type === "createWorkflow" || command.type === "editWorkflow";
    const report = saving ? setEditorError : setError;
    report("");
    setPending(true);
    try {
      await (request ?? host.platform.remote.request)(command);
      if (saving) {
        write(undefined, saved);
        setEditor(undefined);
      }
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
            write(undefined);
            setEditor(undefined);
            setEditorError("");
          }}
          save={(root, definition) =>
            void submit(
              editor.target
                ? { type: "editWorkflow", target: editor.target, definition }
                : { type: "createWorkflow", root, definition },
            )
          }
        />
      )}
      {(!editor || focus) && (
        <section aria-label="Saved workflows">
          {!workflows.length && (
            <div className="schedule-empty">
              <WorkflowIcon />
              <strong>No workflows yet</strong>
              <p>
                {example.steps.length
                  ? "Start with a parallel code review or paste a JSON template."
                  : "Add a project action or approval, or paste a JSON template."}
              </p>
            </div>
          )}
          {workflows.map((workflow) => {
            const { id, root, revision, definition, enabled, nextRunAt, paused, runs } = workflow;
            const target = { id, root, revision };
            const queued = workflow.pendingDeliveries?.length ?? 0;
            const { trigger, steps } = definition;
            const run = runs[0];
            // Keep an unfinished template mounted while reviewing an incoming request.
            if (editor && !(focus && isWaiting([workflow], focus))) return null;
            const active = run?.status === "running" || run?.status === "waiting";
            const step = run?.steps.at(-1);
            const gate = steps.find((s) => s.id === step?.id)?.run;
            const automatic = trigger.type !== "manual";
            const past = expired(workflow);
            const overdue = !active && nextRunAt != null && nextRunAt <= Date.now();
            const missing = missingAgents(
              steps.flatMap(({ run }) =>
                run.type === "agents" ? run.agents.map((agent) => agent.provider) : [],
              ),
            );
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
                        <span>{enabled ? "Enabled" : past ? "Expired" : "Paused"}</span>
                      </>
                    )}
                  </small>
                  {!!workflow.pendingDeliveries?.length && (
                    <small>
                      {workflow.pendingDeliveries.length} of 100 webhook deliveries queued
                      {!enabled && ". Enable the trigger to resume."}
                    </small>
                  )}
                  {!!workflow.refusedDeliveries && (
                    <small role="status">
                      Deliveries refused while full: {workflow.refusedDeliveries}. Redeliver these
                      events when space is available.
                    </small>
                  )}
                  {nextRunAt && (
                    <small>
                      {!overdue
                        ? "Next run · "
                        : (missing ? "Waiting for " + missing : "Waiting to start") + " · due "}
                      {new Date(nextRunAt).toLocaleString()}
                    </small>
                  )}
                  <details>
                    <summary>
                      View template ({steps.length} {steps.length === 1 ? "step" : "steps"})
                    </summary>
                    <p>{root}</p>
                    <pre>{JSON.stringify(definition, null, 2)}</pre>
                  </details>
                  {automatic && steps.some((step) => step.run.type === "projectAction") && (
                    <small>
                      To keep this running after a restart or a commit, open Project actions and
                      choose Allow unattended runs for each action it uses.
                    </small>
                  )}
                  {(trigger.type === "github" || trigger.type === "webhook") && (
                    <WebhookSetup target={target} managed={!!workflow.signingKeyId} />
                  )}
                </div>
                <div className="schedule-state">
                  {run ? (
                    <>
                      <strong
                        className={"schedule-next" + (isQueued(run) ? " workflow-queued" : "")}
                      >
                        {run.status === "waiting"
                          ? "Needs approval"
                          : isQueued(run)
                            ? "Waiting for a free place"
                            : run.status}
                      </strong>
                      <small>
                        {run.source} · {new Date(run.startedAt).toLocaleString()}
                      </small>
                    </>
                  ) : (
                    "No runs yet"
                  )}
                </div>
                {paused && !active && (
                  <div
                    className="schedule-buttons workflow-gate"
                    role="group"
                    aria-label={"Paused: " + definition.name}
                    tabIndex={-1}
                    ref={
                      focus?.workflowId === id && focus.runId === run?.id ? activeGate : undefined
                    }
                  >
                    <span dir="auto">
                      <strong>{past ? "This run stopped." : "Tuki paused this trigger."}</strong>{" "}
                      {paused}
                    </span>
                    {!past && (
                      <button
                        className="schedule-primary"
                        disabled={pending}
                        onClick={() =>
                          submit({ type: "setWorkflowEnabled", target, enabled: true })
                        }
                      >
                        Resume trigger
                      </button>
                    )}
                    <button
                      disabled={pending}
                      onClick={() => submit({ type: "setWorkflowEnabled", target, enabled: false })}
                    >
                      {past ? "Dismiss" : "Keep paused"}
                    </button>
                  </div>
                )}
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
                          {queued > 0 && ` This also discards all ${queued} queued deliveries.`}
                        </span>
                        <button disabled={pending} onClick={() => setDeleting(undefined)}>
                          Cancel
                        </button>
                        <button
                          disabled={pending || active}
                          onClick={() =>
                            submit({
                              type: "deleteWorkflow",
                              target: deleting,
                              ...(queued ? { discardPending: queued } : {}),
                            })
                          }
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
                            disabled={pending || queued > 0}
                            onClick={() => submit({ type: "runWorkflow", target })}
                          >
                            <Play />
                            Run now
                          </button>
                        )}
                        {automatic && !past && !(paused && !active) && (
                          <button
                            disabled={pending}
                            onClick={() =>
                              submit({ type: "setWorkflowEnabled", target, enabled: !enabled })
                            }
                          >
                            {enabled ? "Pause trigger" : "Enable trigger"}
                          </button>
                        )}
                        <button
                          disabled={pending || active || queued > 0}
                          title={
                            queued
                              ? "Finish queued deliveries before editing"
                              : active
                                ? "Finish or cancel this run before editing"
                                : undefined
                          }
                          onClick={() => edit(definition, root, target)}
                        >
                          Edit
                        </button>
                        <button disabled={pending} onClick={() => edit(definition, root)}>
                          <Copy />
                          Use as template
                        </button>
                        <button
                          disabled={pending || active || (queued > 0 && enabled)}
                          title={
                            queued && enabled
                              ? "Pause the trigger before discarding deliveries"
                              : undefined
                          }
                          onClick={() => setDeleting(target)}
                        >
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
