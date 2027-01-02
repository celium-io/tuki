import { previewFor, useModelPreviews } from "../../chat/modelPreviews";
import { useState } from "react";
import { editorDrafts, useDiscard } from "../../host/editorDrafts";
import { ArrowUpRight, CalendarClock, Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import type { ScheduledTask, ScheduleSpec, WorkspaceCommand } from "@tuki/protocol";
import { useAgents, useMissingAgents, useProviderName } from "../../agents/agents";
import {
  dateInput,
  dateLabel,
  defaultTiming,
  timingDescription,
  TimingFields,
} from "../timing/TimingFields";
import { useDueRefresh } from "../timing/useDueRefresh";
import type { Thread } from "../../model/model";
import { useChats, useChatActions } from "../../chat/store";
import {
  useDefaultProject,
  useProjectChoices,
  useProjectLabel,
  useProjectProvider,
} from "../../preferences/store";
import "../automation.css";
import { useHost } from "../../host/host";

type TaskDraft = { task?: ScheduledTask; initial: ScheduleSpec; spec: ScheduleSpec };
const useTaskDraft = editorDrafts<TaskDraft>();
type EditorProps = {
  start?: { thread: Thread; once: boolean };
  task?: ScheduledTask;
  root: string;
  pending: boolean;
  cancel: () => void;
  save: (command: WorkspaceCommand) => void;
};

function Editor({ task, root, pending, cancel, save, start }: EditorProps) {
  const preferredProvider = useProjectProvider();
  const projectLabel = useProjectLabel();
  const projects = useProjectChoices();
  const agents = useAgents((s) => s.all);
  const [saved, write] = useTaskDraft("editor");
  const [initial] = useState<ScheduleSpec>(
    () =>
      saved?.initial ??
      task?.spec ?? {
        root,
        name: start?.once ? "Reminder" : "",
        prompt: "",
        threadId: start?.thread.id,
        provider: start?.thread.provider ?? preferredProvider(root),
        timing: defaultTiming(start?.once ? "once" : "weekly"),
      },
  );
  const spec = saved?.spec ?? initial;
  const target = useChats((s) => s.threads[spec.threadId ?? s.selected]);
  const hasMessages = useChats(
    (s) =>
      !!target?.hasLocalTurn ||
      !!(target && s.chats[target.id]?.entries.some((e) => e.type === "user")),
  );
  const canContinue =
    target &&
    !target.archived &&
    !target.sideChat &&
    !target.scheduleId &&
    !target.workflowRunId &&
    target.workspace === spec.root &&
    hasMessages;
  function set(next: ScheduleSpec) {
    write(
      JSON.stringify(next) === JSON.stringify(initial) ? undefined : { task, initial, spec: next },
    );
  }
  const current = useChats((s) => task && s.schedules.find((item) => item.id === task.id));
  const [review, setReview] = useState<ScheduledTask>();
  const [base, setBase] = useState(task);
  const guard = useDiscard(!!saved, true);
  const dismiss = () => guard.confirm(cancel);
  const enabled = agents.filter((a) => a.enabled);
  const agent = enabled.find((a) => a.id === spec.provider);
  const live = useChats((s) => {
    const thread = s.threads[s.selected];
    return thread?.workspace === spec.root && thread.provider === spec.provider
      ? s.chats[s.selected]?.options
      : undefined;
  });
  const previews = useModelPreviews((s) =>
    s.data?.workspace === spec.root ? s.data.providers : undefined,
  );
  const models =
    (
      live?.find((o) => o.id === "model") ??
      previewFor(previews, agent).find((o) => o.id === "model")
    )?.choices ?? [];
  const available = projects.includes(spec.root);
  const valid =
    available &&
    (!spec.threadId || (canContinue && target.provider === spec.provider)) &&
    spec.prompt.trim() &&
    spec.name.trim() &&
    agent &&
    (spec.timing.type !== "weekly" || spec.timing.days.length > 0);
  return (
    <form
      className="schedule-form"
      inert={pending}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !pending)
          save(
            task
              ? {
                  type: "updateSchedule",
                  id: task.id,
                  revision: base?.editRevision ?? base?.revision ?? task.revision,
                  spec,
                }
              : { type: "createSchedule", spec },
          );
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          e.preventDefault();
          if (!pending) dismiss();
        }
      }}
    >
      {guard.dialog}
      <h2>{task ? "Edit task" : "New scheduled task"}</h2>
      <label>
        Task name
        <input
          autoFocus
          required
          dir="auto"
          maxLength={120}
          value={spec.name}
          placeholder="Review overnight changes"
          onChange={(e) => set({ ...spec, name: e.target.value })}
        />
      </label>
      <label>
        Conversation
        <select
          disabled={!!task}
          value={spec.threadId ?? ""}
          onChange={(e) =>
            set({
              ...spec,
              threadId: e.target.value || undefined,
              provider: e.target.value && target ? target.provider : spec.provider,
              model: undefined,
            })
          }
        >
          <option value="">New thread each run</option>
          {(canContinue || spec.threadId) && (
            <option value={spec.threadId ?? target?.id}>
              Continue this thread · {target?.title ?? "Unavailable"}
            </option>
          )}
        </select>
      </label>
      <div className="schedule-pair">
        <label>
          Project
          <select
            disabled={!!task || !!spec.threadId}
            value={spec.root}
            onChange={(e) =>
              set({
                ...spec,
                root: e.target.value,
                model: undefined,
                provider: preferredProvider(e.target.value),
              })
            }
          >
            {!available && (
              <option disabled value={spec.root}>
                {spec.root} (unavailable)
              </option>
            )}
            {projects.map((p) => (
              <option key={p} value={p}>
                {projectLabel(p)} — {p}
              </option>
            ))}
          </select>
        </label>
        <label>
          Agent
          <select
            value={spec.provider}
            disabled={!!spec.threadId}
            onChange={(e) => set({ ...spec, provider: e.target.value, model: undefined })}
          >
            {!enabled.some((a) => a.id === spec.provider) && (
              <option disabled value={spec.provider}>
                Choose an enabled agent
              </option>
            )}
            {enabled.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!spec.threadId && (
        <label>
          Model
          <select
            value={spec.model ?? ""}
            onChange={(e) => set({ ...spec, model: e.target.value || undefined })}
          >
            <option value="">Agent default</option>
            {spec.model && !models.some((m) => m.id === spec.model) && (
              <option value={spec.model}>{spec.model} (saved)</option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Prompt
        <textarea
          dir="auto"
          required
          rows={4}
          value={spec.prompt}
          placeholder="What should the agent do on each run?"
          onChange={(e) => set({ ...spec, prompt: e.target.value })}
        />
      </label>
      <TimingFields
        value={spec.timing}
        onChange={(timing) =>
          set({
            ...spec,
            timing,
            ...(timing.type === "once"
              ? { maxRuns: undefined, endAt: undefined, stopWhenDone: undefined }
              : {}),
          })
        }
      />
      {spec.timing.type !== "once" && (
        <details open={!!initial.maxRuns || !!initial.endAt || !!initial.stopWhenDone}>
          <summary>When to stop</summary>
          <div className="schedule-pair">
            <label>
              After this many runs
              <input
                type="number"
                min={1}
                max={4294967295}
                placeholder="No limit"
                value={spec.maxRuns ?? ""}
                onChange={(e) =>
                  set({ ...spec, maxRuns: e.target.value ? Number(e.target.value) : undefined })
                }
              />
            </label>
            <label>
              End date and time
              <input
                type="datetime-local"
                value={spec.endAt ? dateInput(spec.endAt) : ""}
                onChange={(e) =>
                  set({
                    ...spec,
                    endAt: e.target.value ? new Date(e.target.value).getTime() : undefined,
                  })
                }
              />
            </label>
          </div>
          <label>
            <input
              type="checkbox"
              checked={!!spec.stopWhenDone}
              onChange={(e) => set({ ...spec, stopWhenDone: e.target.checked || undefined })}
            />
            Stop when the agent reports the task is done
          </label>
        </details>
      )}
      <p>
        {spec.threadId
          ? "Runs wait for your messages and use the thread’s current model and permissions. Your draft stays in place."
          : "Each run starts a new thread with the agent’s usual permissions."}{" "}
        Runs may use account credits.
        {task && !task.enabled ? " This task stays paused until you resume it." : ""}
      </p>
      {current &&
        base &&
        (current.editRevision ?? current.revision) !== (base.editRevision ?? base.revision) && (
          <section>
            <button type="button" className="soft-btn" onClick={() => setReview(current)}>
              Review current version
            </button>
            {review && (
              <>
                <h3>{review.spec.name}</h3>
                <p>{review.spec.prompt}</p>
                <p>
                  {review.spec.provider} {review.spec.model} &middot;{" "}
                  {timingDescription(review.spec.timing)} &middot;{" "}
                  {review.enabled ? "Enabled" : "Paused"}
                </p>
                {review.spec.timing.type !== "once" && (
                  <p>
                    {review.spec.maxRuns ? "Run limit: " + review.spec.maxRuns : "No run limit"}
                    {" · "}
                    {review.spec.endAt
                      ? "Ends " + new Date(review.spec.endAt).toLocaleString()
                      : "No end date"}
                    {" · "}
                    {review.spec.stopWhenDone
                      ? "Stop on agent completion"
                      : "Keep running after agent completion"}
                  </p>
                )}
                <button
                  type="button"
                  className="soft-btn"
                  disabled={
                    (review.editRevision ?? review.revision) !==
                    (current.editRevision ?? current.revision)
                  }
                  onClick={() => {
                    // Keep newer limits when this editor only changed other fields.
                    if (spec.timing.type !== "once") {
                      set({
                        ...spec,
                        maxRuns:
                          spec.maxRuns === base.spec.maxRuns ? review.spec.maxRuns : spec.maxRuns,
                        endAt: spec.endAt === base.spec.endAt ? review.spec.endAt : spec.endAt,
                        stopWhenDone:
                          spec.stopWhenDone === base.spec.stopWhenDone
                            ? review.spec.stopWhenDone
                            : spec.stopWhenDone,
                      });
                    }
                    setBase(review);
                    setReview(undefined);
                  }}
                >
                  Use my edits for the next save
                </button>
              </>
            )}
          </section>
        )}
      <div className="schedule-buttons">
        <button type="button" className="soft-btn" onClick={dismiss} disabled={pending}>
          Cancel
        </button>
        <button className="schedule-primary" disabled={!valid || pending}>
          {task ? "Save changes" : "Create task"}
        </button>
      </div>
    </form>
  );
}

export function Schedules({
  onClose,
  start,
  request,
}: {
  start?: EditorProps["start"];
  onClose: () => void;
  request?: (command: WorkspaceCommand) => Promise<void>;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const providerName = useProviderName();
  const tasks = useChats((s) => s.schedules);
  const threads = useChats((s) => s.threads);
  const [saved, write] = useTaskDraft("editor");
  const [edit, setEdit] = useState<Pick<EditorProps, "root" | "task" | "start"> | undefined>(() =>
    saved
      ? { task: saved.task, root: saved.initial.root }
      : start && { root: start.thread.workspace, start },
  );
  const [resumingDraft] = useState(!!saved && !!start);
  const [deleting, setDeleting] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const root = useDefaultProject();
  const projectLabel = useProjectLabel();
  const priorRuns = new Map<string, Thread[]>();
  for (const thread of Object.values(threads)) {
    if (!thread.scheduleId) continue;
    const runs = priorRuns.get(thread.scheduleId) ?? [];
    runs.push(thread);
    priorRuns.set(thread.scheduleId, runs);
  }
  function openRun(id: string) {
    onClose();
    void selectThread(id);
  }
  function clear() {
    write(undefined, saved);
    setError("");
    setDeleting(undefined);
    setEdit(undefined);
  }
  async function submit(command: WorkspaceCommand) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await (request ?? host.platform.remote.request)(command);
      clear();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  }
  const missingAgents = useMissingAgents();
  useDueRefresh(tasks.map((task) => task.nextRunAt));
  const now = Date.now();
  const sorted = tasks.toSorted(
    (a, b) =>
      (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) ||
      a.spec.name.localeCompare(b.spec.name),
  );
  return (
    <div className="schedules">
      <div className="schedule-header">
        <p>
          Tasks run while the Tuki server is online. Up to four work at once, including workflow
          agents. The rest wait in the order they are due. Missed runs are combined into one.
        </p>
        {!edit && (
          <button
            className="schedule-primary"
            disabled={!root || pending}
            onClick={() => {
              clear();
              if (root) setEdit({ root });
            }}
          >
            <Plus />
            New task
          </button>
        )}
      </div>
      {resumingDraft && saved && edit && !edit.start && (
        <p role="status">
          You have an unfinished task. Save or discard it before starting a new one from the thread
          menu.
        </p>
      )}
      {edit ? (
        <Editor
          key={edit.task?.id ?? "new"}
          root={edit.root}
          start={edit.start}
          task={edit.task}
          pending={pending}
          cancel={clear}
          save={submit}
        />
      ) : (
        <>
          <section aria-label="Task list" className="schedule-list">
            {!tasks.length && (
              <div className="schedule-empty">
                <CalendarClock />
                <strong>No scheduled tasks yet</strong>
                <p>Choose a project, a prompt and when to run it.</p>
              </div>
            )}
            {sorted.map((task) => {
              const { id, revision, enabled, spec } = task;
              const last = task.lastThreadId ? threads[task.lastThreadId] : undefined;
              const earlier = priorRuns.get(id)?.filter((run) => run.id !== last?.id);
              const target = spec.threadId ? threads[spec.threadId] : last;
              const active = !!(target?.busy || target?.waiting);
              const blocked =
                (spec.maxRuns !== undefined && (task.runCount ?? 0) >= spec.maxRuns) ||
                (spec.endAt !== undefined && spec.endAt <= now) ||
                (!!spec.threadId && (!target || target.archived));
              const missing = missingAgents([spec.provider]);
              const finished =
                spec.timing.type === "once" &&
                !enabled &&
                !!task.lastRunAt &&
                spec.timing.at <= Date.now();
              return (
                <article key={id} className="schedule-row">
                  <div className="schedule-summary">
                    <strong dir="auto">{spec.name}</strong>
                    <small>
                      <bdi title={spec.root}>{projectLabel(spec.root)}</bdi> ·{" "}
                      <span>
                        {providerName(spec.provider)}
                        {spec.model && " · " + spec.model}
                      </span>
                    </small>
                    {task.createdBy && (
                      <small>
                        Created by <bdi>{providerName(task.createdBy.provider)}</bdi> in{" "}
                        {threads[task.createdBy.threadId] ? (
                          <button
                            className="text-action"
                            onClick={() => openRun(task.createdBy!.threadId)}
                          >
                            <bdi>{threads[task.createdBy.threadId]?.title || "Untitled"}</bdi>
                          </button>
                        ) : (
                          "an unavailable thread"
                        )}
                      </small>
                    )}
                    <p dir="auto">{spec.prompt}</p>
                    {spec.threadId && (
                      <small>
                        Continue in {threads[spec.threadId]?.title ?? "unavailable thread"}
                      </small>
                    )}
                    {spec.maxRuns && (
                      <small>
                        {task.runCount ?? 0} of {spec.maxRuns} runs
                      </small>
                    )}
                    {task.pauseReason && <small>{task.pauseReason}</small>}
                    <small>{timingDescription(spec.timing)}</small>
                  </div>
                  <div className="schedule-state">
                    <span className={enabled ? "schedule-next" : undefined}>
                      {task.nextRunAt
                        ? active || task.nextRunAt > now
                          ? "Next · " + dateLabel(task.nextRunAt)
                          : (missing ? "Waiting for " + missing : "Waiting to start") +
                            " · due " +
                            dateLabel(task.nextRunAt)
                        : finished
                          ? "Finished"
                          : "Paused"}
                    </span>
                    {last && (
                      <button onClick={() => openRun(last.id)}>
                        {last.waiting
                          ? "Needs approval"
                          : last.busy
                            ? "Running"
                            : "Last run · " + (last.scheduleStatus ?? "finished")}{" "}
                        · {dateLabel(last.scheduleStartedAt ?? task.lastRunAt ?? last.updated)}{" "}
                        <ArrowUpRight />
                      </button>
                    )}
                    {earlier && earlier.length > 0 && (
                      <details>
                        <summary>Earlier runs ({earlier.length})</summary>
                        {earlier
                          .sort(
                            (a, b) =>
                              (b.scheduleStartedAt ?? b.updated) -
                              (a.scheduleStartedAt ?? a.updated),
                          )
                          .map((run) => (
                            <button key={run.id} onClick={() => openRun(run.id)}>
                              {dateLabel(run.scheduleStartedAt ?? run.updated)} ·{" "}
                              {run.scheduleStatus}
                              <ArrowUpRight />
                            </button>
                          ))}
                      </details>
                    )}
                  </div>
                  {deleting === revision ? (
                    <div className="schedule-buttons">
                      <span>Delete this schedule? Run history stays in chat.</span>
                      <button disabled={pending} onClick={clear}>
                        Cancel
                      </button>
                      <button
                        disabled={pending}
                        className="soft-btn"
                        onClick={() => submit({ type: "deleteSchedule", id, revision })}
                      >
                        Confirm deletion
                      </button>
                    </div>
                  ) : (
                    <div className="schedule-buttons">
                      <button
                        className="soft-btn"
                        disabled={pending || active || blocked}
                        onClick={() => submit({ type: "runSchedule", id, revision })}
                      >
                        <Play />
                        Run now
                      </button>
                      {!finished && (
                        <button
                          disabled={pending || (!enabled && blocked)}
                          onClick={() =>
                            submit({ type: "setScheduleEnabled", id, revision, enabled: !enabled })
                          }
                        >
                          {enabled ? <Pause /> : <Play />}
                          {enabled ? "Pause" : "Resume"}
                        </button>
                      )}
                      <button
                        disabled={pending}
                        onClick={() => {
                          clear();
                          setEdit({ task, root: task.spec.root });
                        }}
                      >
                        <Pencil />
                        Edit
                      </button>
                      <button disabled={pending} onClick={() => setDeleting(revision)}>
                        <Trash2 />
                        Delete
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </section>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
