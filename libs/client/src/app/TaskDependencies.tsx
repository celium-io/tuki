import { blockerChoices, pendingBlockers, taskDisplayText, taskNames } from "../model/projectTasks";
import { useHost } from "../host/host";
import * as Dialog from "@radix-ui/react-dialog";
import { CheckCircle2, CircleDashed, Network, Plus, RefreshCw, Unlink, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ProjectTask, TaskGraph, WorkEdit, WorkOwner, WorkStatus } from "@tuki/protocol";
import { useChats } from "../chat/state";
import { useProjectLabel } from "../preferences/store";
import "./task-dependencies.css";

export const taskLabels = {
  starting: "Starting",
  running: "Running",
  waiting: "Needs attention",
  stopping: "Stopping",
  completed: "Completed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
  failed: "Failed",
  unavailable: "Unavailable",
};

export function taskState(task: Pick<ProjectTask, "stage" | "status">) {
  switch (task.stage) {
    case "pending":
      return "Pending";
    case "review":
      return "Needs review";
    case "waiting":
      return "Waiting";
    default:
      return taskLabels[task.status];
  }
}
type Scope = { threadId: string; root: string };

export function TaskDependencies(scope: Scope) {
  return (
    <Dialog.Root>
      <Dialog.Trigger className="text-action">
        <Network aria-hidden="true" /> Dependencies
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <GraphDialog {...scope} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function useTaskGraph({ threadId, root }: Scope) {
  const host = useHost();
  const signal = useChats((s) => s.taskGraphRevision);
  const offline = useChats((s) => s.disconnected);
  const [graph, setGraph] = useState<TaskGraph | null>();
  const [sampledAt, setSampledAt] = useState(Date.now);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (offline || saving) return;
    let current = true;
    void host.platform.remote.request({ type: "taskGraph", threadId, root }).then(
      (result) => {
        if (current) {
          setGraph(result);
          setSampledAt(Date.now());
        }
      },
      () => {
        if (current) setGraph(null);
      },
    );
    return () => {
      current = false;
    };
  }, [host, threadId, root, signal, offline, refresh, saving]);

  async function edit(
    ownerId: string,
    edit: WorkEdit,
    { expectedOwner, form }: { expectedOwner?: WorkOwner; form?: HTMLFormElement } = {},
  ) {
    if (!graph || saving || offline) return false;
    setSaving(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "editWork",
        threadId,
        root,
        ownerId,
        expectedOwner,
        revision: graph.revision,
        edit,
      });
      return true;
    } catch (error) {
      // Following a link can replace the form while its save is pending.
      if (form && !form.isConnected) return false;
      setError(
        error instanceof Error
          ? error.message
          : "Couldn’t confirm the task change. Check the refreshed tasks.",
      );
      return false;
    } finally {
      setSaving(false);
    }
  }
  const names = useMemo(() => taskNames(graph), [graph]);
  return { graph, names, sampledAt, offline, saving, setSaving, error, setError, setRefresh, edit };
}

export const stages: { value: WorkStatus; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "running", label: "Running" },
  { value: "waiting", label: "Waiting" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];

function GraphDialog(scope: Scope) {
  const state = useTaskGraph(scope);
  return (
    <Dialog.Content className="dialog task-graph" onKeyDown={(event) => event.stopPropagation()}>
      <DependencyGraph {...scope} state={state} />
    </Dialog.Content>
  );
}

// A remote edit can also mount a picker control. Keep focus if the user has moved on.
function focusReplacement(control: HTMLElement | null) {
  if (document.activeElement === document.body) control?.focus();
}

export function DependencyGraph({
  threadId,
  root,
  taskId,
  state,
  onClose,
}: Scope & { state: ReturnType<typeof useTaskGraph>; taskId?: string; onClose?: () => void }) {
  const host = useHost();
  const label = useProjectLabel();
  const threads = useChats((s) => s.threads);
  const { graph, offline, saving, setSaving, error, setError, setRefresh } = state;
  const [editing, setEditing] = useState("");
  const [choice, setChoice] = useState<{ id: string; task: string; blocker: string } | "stale">();
  async function change(task: ProjectTask, blockerId: string, blocked: boolean) {
    if (!graph || saving || offline) return;
    setSaving(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "setTaskBlocker",
        threadId,
        root,
        revision: graph.revision,
        taskId: task.taskId,
        blockerId,
        blocked,
      });
      setEditing("");
      setChoice(undefined);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Couldn’t confirm the change. Check the refreshed links.",
      );
    } finally {
      // Also read back after an interrupted write. Never repeat the change automatically.
      setSaving(false);
    }
  }

  const tasks = graph?.tasks.filter((t) => t.source !== "turn") ?? [];
  const byId = new Map(tasks.map((task) => [task.taskId, task]));
  const { reference, label: taskLabel, duplicate, title } = state.names;
  const parent = (task: ProjectTask) =>
    taskDisplayText(threads[task.parentId]?.title ?? "") || "Parent thread";
  const name = (task: ProjectTask) =>
    title(task.taskId) + " · " + parent(task) + " · " + reference(task.taskId);
  const identity = (task: ProjectTask) =>
    JSON.stringify([task.parentId, threads[task.parentId]?.title, task.title]);
  const target = byId.get(editing);
  const options =
    target &&
    target.blockers.length < 64 &&
    !threads[target.parentId]?.archived &&
    target.status !== "unavailable"
      ? blockerChoices(tasks, target).filter((t) => !threads[t.parentId]?.archived)
      : [];
  const selected =
    choice && choice !== "stale" ? options.find((t) => t.taskId === choice.id) : undefined;
  // A newer graph revision can still describe the same two tasks. Never carry
  // a choice through a rename or an interval where the link was invalid.
  if (
    choice &&
    choice !== "stale" &&
    (!target ||
      !selected ||
      choice.task !== identity(target) ||
      choice.blocker !== identity(selected))
  ) {
    setChoice("stale");
  }
  const disabled = offline || saving;
  const content = (
    <>
      <div className="row">
        <Network aria-hidden="true" />
        {onClose ? (
          <strong>Task dependencies</strong>
        ) : (
          <Dialog.Title>Task dependencies</Dialog.Title>
        )}
        <span className="spacer" />
        <button
          className="icon"
          aria-label="Refresh dependencies"
          disabled={disabled}
          onClick={() => {
            setError("");
            setRefresh((n) => n + 1);
          }}
        >
          <RefreshCw />
        </button>
        {onClose ? (
          <button
            className="icon"
            aria-label="Close dependencies"
            disabled={saving}
            onClick={onClose}
          >
            <X />
          </button>
        ) : (
          <Dialog.Close className="icon" aria-label="Close dependencies">
            <X />
          </Dialog.Close>
        )}
      </div>
      {!onClose && (
        <Dialog.Description>
          <bdi>{label(root)}</bdi> · Links track blockers. They never pause or start tasks.
        </Dialog.Description>
      )}
      {offline ? (
        <p role="alert">Reconnect to check dependencies.</p>
      ) : graph === null ? (
        <p role="alert">Couldn’t load task dependencies. Refresh to try again.</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : !graph ? (
        <p role="status">Loading tasks…</p>
      ) : (
        !tasks.length && <p>No linkable tasks in this project.</p>
      )}
      <ul aria-label="Project tasks" aria-busy={saving}>
        {tasks.map((task) => {
          const id = task.taskId;
          const archived = threads[task.parentId]?.archived;
          if (taskId && taskId !== id) return null;
          const pending = pendingBlockers(task, byId, graph?.archivedBlockers);
          return (
            <li key={id}>
              <div className="row">
                <div className="task-info">
                  <small>
                    {reference(id)} · <bdi>{parent(task)}</bdi>
                  </small>
                  <strong dir="auto">{title(id)}</strong>
                  <small>
                    {taskState(task)}{" "}
                    {task.blockers.length &&
                    (task.status === "completed" ||
                      task.status === "cancelled") ? null : pending ? (
                      <span className="task-blocked"> · Blocked by {pending}</span>
                    ) : task.blockers.length ? (
                      <span className="task-clear"> · Blockers cleared</span>
                    ) : (
                      " · No blockers"
                    )}
                  </small>
                </div>
                {!archived && editing !== id && task.status !== "unavailable" && (
                  <button
                    className="soft-btn"
                    aria-label={"Add blocker for " + name(task)}
                    ref={onClose && focusReplacement}
                    disabled={disabled || task.blockers.length >= 64}
                    onClick={() => {
                      setChoice(undefined);
                      setEditing(id);
                    }}
                  >
                    <Plus aria-hidden="true" /> Blocker
                  </button>
                )}
              </div>
              {task.blockers.map((b) => {
                const linked = byId.get(b);
                const blocker = linked ?? graph?.archivedBlockers?.[b];
                const blockerName = linked ? name(linked) : taskLabel(b);
                return (
                  <div className="row task-edge" key={b}>
                    {blocker?.status === "completed" ? (
                      <CheckCircle2 className="task-clear" aria-hidden="true" />
                    ) : (
                      <CircleDashed aria-hidden="true" />
                    )}
                    <div className="task-info">
                      <bdi>{blockerName}</bdi>
                      <small>{blocker ? taskState(blocker) : taskLabels.unavailable}</small>
                    </div>
                    <button
                      className="icon"
                      title="Remove blocker"
                      aria-label={"Remove blocker " + blockerName + " from " + name(task)}
                      disabled={disabled || archived}
                      onClick={() => void change(task, b, false)}
                    >
                      <Unlink />
                    </button>
                  </div>
                );
              })}
              {editing === id && selected && (
                <p role="status">
                  <bdi>{name(selected)}</bdi>
                </p>
              )}
              {editing === id && choice === "stale" && (
                <p role="alert">Tasks changed. Choose a blocker again.</p>
              )}
              {!archived && editing === id && (
                <div className="row task-picker">
                  {options.length ? (
                    <>
                      <select
                        ref={onClose && focusReplacement}
                        aria-label="Blocked by"
                        disabled={disabled}
                        value={selected?.taskId ?? ""}
                        onChange={(event) => {
                          const blocker = byId.get(event.target.value);
                          setChoice(
                            blocker
                              ? {
                                  id: blocker.taskId,
                                  task: identity(task),
                                  blocker: identity(blocker),
                                }
                              : undefined,
                          );
                        }}
                      >
                        <option value="">Choose a task…</option>
                        {options.map((t) => (
                          <option key={t.taskId} value={t.taskId}>
                            {duplicate(t.taskId)
                              ? taskLabel(t.taskId) + " · " + parent(t)
                              : name(t)}
                          </option>
                        ))}
                      </select>
                      <button
                        className="primary-btn"
                        disabled={disabled || !selected}
                        onClick={() => selected && void change(task, selected.taskId, true)}
                      >
                        Add
                      </button>
                    </>
                  ) : (
                    <small>No other tasks available.</small>
                  )}
                  <button
                    ref={onClose && !options.length ? focusReplacement : undefined}
                    className="text-action"
                    disabled={saving}
                    onClick={() => {
                      setEditing("");
                      setChoice(undefined);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
  return onClose ? <div className="task-graph">{content}</div> : content;
}
