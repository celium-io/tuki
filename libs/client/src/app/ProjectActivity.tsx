import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CircleCheck,
  CircleDashed,
  PauseCircle,
  GitFork,
  ChartNoAxesGantt,
  GitPullRequest,
  MessageSquare,
  Network,
  Plus,
  X,
} from "lucide-react";
import { openWebLink } from "../WebLink";
import type { ProjectTask } from "@tuki/protocol";
import { pendingBlockers, projectTasks, taskDisplayText } from "../model/projectTasks";
import { useChats, primaryRoot } from "../chat/state";
import { ThreadDestination, useDestination } from "../chat/ThreadDestination";
import { useChatActions } from "../chat/store";
import { useHost } from "../host/host";
import { useDiscard } from "../host/editorDrafts";
import { editSource, useTaskTitleDraft } from "../host/UnsavedEdits";
import { useProjectLabel } from "../preferences/store";
import { DependencyGraph, stages, taskState, useTaskGraph } from "./TaskDependencies";
import { ProjectResourcesPanel, ThreadReading, useReadings } from "./ProjectReadings";
import { ManagedJobs } from "../projects/ManagedJobs";
import { preserveNewFocus } from "./focusPrompt";
import "./project-activity.css";

type Scope = { threadId: string; root: string };

function taskTitleError(title: string) {
  // Match Rust's str::trim and chars().count() without changing the editable text.
  const trimmed = title.match(/\P{White_Space}(?:.*\P{White_Space})?/su)?.[0] ?? "";
  if (!trimmed) return "Enter a task title.";
  if (/\p{Cc}/u.test(trimmed)) return "Remove control characters from the title.";
  const over = [...trimmed].length - 160;
  return over > 0 ? `${over} character${over === 1 ? "" : "s"} over the 160-character limit.` : "";
}

const duration = (ms: number) =>
  ms < 60000
    ? Math.floor(ms / 1000) + "s"
    : ms < 3600000
      ? Math.floor(ms / 60000) + "m"
      : Math.floor(ms / 3600000) + "h " + Math.floor((ms % 3600000) / 60000) + "m";
const source = {
  turn: "Current turn",
  manual: "Manual task",
  agent: "Agent task",
  plan: "Agent plan",
  delegation: "Delegated run",
};
const live = (t: ProjectTask) =>
  !t.finished &&
  ["starting", "running", "waiting", "stopping"].includes(t.status) &&
  t.stage !== "pending" &&
  t.stage !== "review";
function elapsed(t: ProjectTask, now: number) {
  const end = t.finished ?? (live(t) ? now : undefined);
  return end && t.time ? Math.max(0, end - t.time) : undefined;
}

// Measure the rendered rows, including wrapped titles. Narrow panes use named links.
function Arrows({ items }: { items: ProjectTask[] }) {
  const ref = useRef<SVGSVGElement>(null);
  const [paths, setPaths] = useState<{ key: string; d: string; cross: boolean }[]>([]);
  useLayoutEffect(() => {
    const parent = ref.current!.parentElement!;
    const nodes = new Map(
      Array.from(
        parent.querySelectorAll<HTMLElement>("[data-run]"),
        (el) => [el.dataset.run!, el] as const,
      ),
    );
    function measure() {
      if (!ref.current?.getClientRects().length) return;
      const origin = parent.getBoundingClientRect();
      const lines = [];
      for (const item of items) {
        const target = nodes.get(item.taskId);
        if (!target) continue;
        const b = target.getBoundingClientRect();
        for (const id of item.blockers) {
          const from = nodes.get(id);
          if (!from) continue;
          const a = from.getBoundingClientRect();
          const cross = a.left !== b.left;
          const y = a.top - origin.top + a.height / 2,
            z = b.top - origin.top + b.height / 2;
          let d: string;
          if (cross) {
            const dir = a.left < b.left ? 1 : -1;
            const x = (dir > 0 ? a.right : a.left) - origin.left,
              end = (dir > 0 ? b.left : b.right) - origin.left;
            const mid = x + dir * 24;
            const far = Math.abs(x - end) > a.width;
            const route = far ? " V7 H" + (end - dir * 24) : "";
            d = `M${x} ${y} H${mid}${route} V${z} H${end} m${-dir * 6} -4 l${dir * 6} 4 ${-dir * 6} 4`;
          } else {
            const dir = a.top < b.top ? 1 : -1;
            const start = (dir > 0 ? a.bottom : a.top) - origin.top,
              end = (dir > 0 ? b.top : b.bottom) - origin.top;
            const x = a.left - origin.left + a.width / 2;
            d =
              Math.abs(end - start) < 40
                ? `M${x} ${start} V${end} m-4 ${-dir * 6} l4 ${dir * 6} 4 ${-dir * 6}`
                : `M${a.left - origin.left} ${y}h-8 V${z}h8 m-5 -4 l5 4 -5 4`;
          }
          lines.push({ key: JSON.stringify([id, item.taskId]), cross, d });
        }
      }
      setPaths(lines);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    for (const node of nodes.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [items]);
  return (
    <svg className="pa-arrows" ref={ref} aria-hidden="true">
      {paths.map((p) => (
        <path key={p.key} className={p.cross ? "cross" : ""} d={p.d} />
      ))}
    </svg>
  );
}

export function ProjectActivity({ threadId, root, onChat }: Scope & { onChat: () => void }) {
  const host = useHost();
  const { revealThread, setArchived } = useChatActions();
  const threads = useChats((s) => s.threads);
  const folders = useChats((s) => s.projectFolders);
  const label = useProjectLabel();
  const state = useTaskGraph({ threadId, root });
  const { graph, sampledAt, offline, saving, error, edit, setRefresh } = state;
  const [more, setMore] = useState(false);
  const [mode, setMode] = useState<"rename" | "delete" | "links">();
  const [revision, setRevision] = useState("");
  const origin = useRef<HTMLButtonElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const view = useRef<HTMLButtonElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const focusBoard = useCallback(() => {
    (add.current?.disabled ? view.current : add.current)?.focus();
  }, []);
  // A later graph refresh can remove the button after the dialog has returned focus.
  const trackButton = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        if (document.activeElement === button) focusBoard();
      };
    },
    [focusBoard],
  );
  function select(id: string, button?: HTMLButtonElement) {
    if (button) origin.current = button;
    setSelected(id);
    setMode(undefined);
    state.setError("");
  }

  const [timeline, setTimeline] = useState(false);
  const [trace, setTrace] = useState("");
  const [selected, setSelected] = useState("");
  const [creating, setCreating] = useState(false);
  const [now, setNow] = useState(Date.now);
  const samples = useReadings(threadId, root, !!offline || !!threads[threadId]?.archived);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  const waitedFor = (task: ProjectTask) =>
    Math.min(
      elapsed(task, now) ?? 0,
      (task.waitedMs ?? 0) +
        (live(task) && task.status === "waiting" && !offline ? Math.max(0, now - sampledAt) : 0),
    );
  const current = primaryRoot(folders, root);
  const eligible = Object.values(threads).filter(
    (t) =>
      !t.archived && !t.transient && !t.sideChat && primaryRoot(folders, t.workspace) === current,
  );
  const destination = useDestination(eligible);
  const owner = destination.selected;
  const tasks = graph?.tasks ?? [];
  const { byId, focus, impact, items } = useMemo(
    () => projectTasks(graph?.tasks ?? [], trace),
    [graph, trace],
  );
  const { label: taskLabel } = state.names;
  const runs = new Map<string, number>();
  for (const item of tasks) {
    if (item.parentId !== item.childId) runs.set(item.childId, (runs.get(item.childId) ?? 0) + 1);
  }
  const groups = new Map<string, ProjectTask[]>();
  for (const t of items) {
    const lane = groups.get(t.parentId) ?? [];
    lane.push(t);
    groups.set(t.parentId, lane);
  }
  const readings = samples.at(-1)?.value.threads;
  const delegated = new Set(
    items.filter((t) => live(t) && t.childId !== t.parentId).map((t) => t.childId),
  );
  if (!focus) {
    for (const t of eligible) {
      if (
        !groups.has(t.id) &&
        ((readings?.[t.id] && !delegated.has(t.id)) ||
          t.githubLinks?.some((l) => l.kind === "pull" || l.kind === "run"))
      )
        groups.set(t.id, []);
    }
  }
  const prs = (id: string) =>
    threads[id]?.githubLinks?.filter((l) => l.kind === "pull" || l.kind === "run") ?? [];
  const recent = focus
    ? []
    : eligible
        .filter(
          (t) =>
            t.hasLocalTurn &&
            !t.busy &&
            !t.waiting &&
            !runs.has(t.id) &&
            !t.scheduleId &&
            !t.workflowRunId &&
            !groups.has(t.id),
        )
        .sort((a, b) => b.updated - a.updated);
  const count = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s");
  const task = byId.get(selected);
  const previous = useRef({ selected, mode });
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = { selected, mode };
    const dialog = detail.current;
    if (!dialog || (!task && !creating)) return;
    const active = document.activeElement;
    if (active !== document.body && active !== dialog && !active?.matches(":disabled")) return;
    // An update can remove the focused action or disable it while the request is in flight.
    if (saving) {
      dialog.focus({ preventScroll: true });
      return;
    }
    const action =
      from.selected === selected && from.mode && !mode
        ? dialog.querySelector<HTMLButtonElement>(`[data-action="${from.mode}"]`)
        : null;
    (action && !action.disabled ? action : close.current)?.focus();
  });
  const archived = task && threads[task.parentId]?.archived;
  const ownerThread = task && threads[task.childId];
  const linked =
    task?.source === "manual"
      ? Object.values(threads).find(
          (t) => t.manualTaskId === task.taskId && t.parentId === task.parentId,
        )
      : undefined;
  const project = folders?.find((folder) => folder.root === root)?.id ?? current;
  const [draft, writeDraft] = useTaskTitleDraft(
    JSON.stringify(task ? [project, task.childId, task.taskId] : [project]),
  );
  const guard = useDiscard(!!draft, true);
  const title = draft?.text ?? task?.title ?? "";
  function setTitle(text: string) {
    if (text === (task?.title ?? "")) return writeDraft(undefined);
    const source =
      draft?.source ??
      (task
        ? editSource(host, task.childId, task.title)
        : editSource(host, null, undefined, label(current)));
    writeDraft({ source, text });
  }
  const stale =
    mode === "delete"
      ? revision !== graph?.revision
      : mode === "rename" && draft && draft.source.detail !== task?.title;
  const titleHint = useId();
  const titleError = taskTitleError(title);
  const titleField = (
    <div>
      <label>
        Task title
        <input
          autoFocus={mode === "rename"}
          placeholder="Up to 160 characters"
          required
          disabled={saving}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-invalid={!!title && !!titleError}
          aria-describedby={titleHint}
        />
      </label>
      <div id={titleHint} role="status">
        {title && titleError}
      </div>
    </div>
  );
  const start = items.reduce((a, t) => (t.time ? Math.min(a, t.time) : a), now);
  const end = items.reduce((a, t) => Math.max(a, t.time + (elapsed(t, now) ?? 0)), start + 1000);
  const disabled = !graph || offline || saving;
  const canCreate = !!owner && !disabled && !titleError;
  const canSave = !disabled && !stale && (mode !== "rename" || (!!draft && !titleError));
  const name = (id: string) => taskDisplayText(threads[id]?.title ?? "") || "Untitled thread";
  async function restore(id: string, taskButton?: HTMLButtonElement) {
    state.setSaving(true);
    state.setError("");
    try {
      await setArchived(id, false, (error) => {
        if (taskButton && !taskButton.isConnected) return;
        state.setError(
          error instanceof Error ? error.message : "Could not restore the conversation.",
        );
      });
    } finally {
      state.setSaving(false);
    }
  }
  async function createDraft(button: HTMLButtonElement) {
    if (!graph || !task || disabled) return;
    state.setSaving(true);
    state.setError("");
    try {
      const id = await host.platform.remote.request({
        type: "draftTask",
        threadId,
        root,
        ownerId: task.parentId,
        taskId: task.taskId,
        revision: graph.revision,
      });
      // The button is keyed by task so following a blocker detaches the original.
      if (button.isConnected) open(id);
    } catch (error) {
      if (!button.isConnected) return;
      state.setError(
        error instanceof Error
          ? error.message
          : "Could not confirm the draft. Check the task again.",
      );
    } finally {
      state.setSaving(false);
    }
  }
  function open(id: string) {
    onChat();
    revealThread(id);
  }
  return (
    <div className="project-activity" role="region" aria-label="Project activity">
      <div className="pa-toolbar">
        <strong>{label(current)}</strong>
        <div className="pa-switch">
          {["Timeline", "Dependencies"].map((v, i) => (
            <button
              key={v}
              ref={timeline === (i === 0) ? view : undefined}
              aria-pressed={timeline === (i === 0)}
              onClick={() => setTimeline(i === 0)}
            >
              {i ? <Network /> : <ChartNoAxesGantt />}
              {v}
            </button>
          ))}
        </div>
        <button
          ref={add}
          className="soft-btn"
          disabled={disabled || !eligible.length}
          onClick={(event) => {
            // A resumed title may have been entered for a different thread.
            if (draft) destination.select();
            else destination.start(threadId);
            select("", event.currentTarget);
            setCreating(true);
          }}
        >
          <Plus />
          Task
        </button>
      </div>
      {offline ? (
        <p role="alert">Reconnect to refresh project activity.</p>
      ) : graph === null ? (
        <button onClick={() => setRefresh((n) => n + 1)}>Couldn’t load activity. Retry</button>
      ) : !graph ? (
        <p role="status">Loading project activity…</p>
      ) : null}
      {error && !creating && !task && <p role="alert">{error}</p>}
      {impact && (
        <div className="pa-impact">
          <GitFork aria-hidden="true" />
          <div>
            <button
              key={impact[0]}
              ref={trackButton}
              onClick={(event) => select(impact[0], event.currentTarget)}
            >
              <strong>
                {name(byId.get(impact[0])!.parentId)} · {taskLabel(impact[0])}
              </strong>
            </button>
            <small>
              {elapsed(byId.get(impact[0])!, now) !== undefined &&
                duration(elapsed(byId.get(impact[0])!, now)!) + " elapsed · "}
              Blocking {impact[1].length} {impact[1].length === 1 ? "task" : "tasks"} in{" "}
              {Array.from(new Set(impact[1].map((t) => name(t.parentId)))).join(", ")}
            </small>
          </div>
          <button className="soft-btn" onClick={() => setTrace(focus ? "" : impact[0])}>
            {focus ? "All tasks" : "Trace impact"}
            <ArrowRight />
          </button>
        </div>
      )}
      <div className="pa-summary">
        {count(groups.size + recent.length, "thread")} · {count(items.length, "task")} ·{" "}
        {count(
          Array.from(groups.keys())
            .flatMap(prs)
            .filter((l) => l.kind === "pull").length,
          "PR",
        )}
      </div>
      {graph && !groups.size && !recent.length && (
        <p>No activity yet. Add a task or start work in a thread.</p>
      )}
      <div className="pa-scroll">
        <div className={timeline ? "pa-lines" : "pa-lanes"}>
          {!timeline && !!items.length && <Arrows items={items} />}
          {Array.from(groups, ([id, list]) => (
            <section key={id} aria-label={name(id)}>
              <div className="pa-owner">
                <button disabled={!threads[id]} onClick={() => open(id)}>
                  <MessageSquare />
                  <strong dir="auto">{name(id)}</strong>
                </button>
                {threads[id]?.archived && (
                  <button
                    disabled={disabled}
                    className="text-action"
                    onClick={() => void restore(id)}
                  >
                    Restore
                  </button>
                )}
                {prs(id).map((l) => (
                  <button
                    className="pa-pr"
                    title={l.title}
                    key={l.revision}
                    disabled={!host.platform.capabilities.openLinks}
                    onClick={() =>
                      openWebLink(
                        host,
                        "https://github.com/" +
                          l.repo +
                          (l.kind === "pull" ? "/pull/" : "/actions/runs/") +
                          l.id,
                        undefined,
                        onChat,
                      )
                    }
                  >
                    <GitPullRequest />
                    {l.kind === "pull" ? "#" : "Run "}
                    {l.id} {l.status}
                  </button>
                ))}
              </div>
              <div className="pa-stack">
                {list.map((t) => {
                  const time = elapsed(t, now);
                  const waited = waitedFor(t);
                  const blocked = pendingBlockers(t, byId, graph?.archivedBlockers);
                  const state = taskState(t);
                  const Icon =
                    t.status === "completed"
                      ? CircleCheck
                      : blocked || t.status === "waiting"
                        ? PauseCircle
                        : CircleDashed;
                  const links = t.blockers.map(taskLabel).join(", ");
                  return (
                    <button
                      key={t.taskId}
                      ref={trackButton}
                      data-run={t.taskId}
                      data-status={t.stage ?? t.status}
                      data-impact={impact?.[0] === t.taskId}
                      data-blocked={!!blocked}
                      className="pa-node"
                      onClick={(event) => select(t.taskId, event.currentTarget)}
                      title={
                        source[t.source ?? "delegation"] + (links ? " · Depends on " + links : "")
                      }
                    >
                      <strong dir="auto">
                        {taskLabel(t.taskId)}
                        {t.childId !== t.parentId &&
                          (runs.get(t.childId) ?? 0) > 1 &&
                          " · " + new Date(t.time).toLocaleString()}
                      </strong>
                      <span className="pa-state">
                        <Icon aria-hidden="true" />
                        {state}
                        {blocked ? " · " + blocked + " blocker" + (blocked === 1 ? "" : "s") : ""}
                      </span>
                      {time !== undefined && <small>{duration(time)}</small>}
                      {links && <span className="pa-links">Depends on {links}</span>}
                      {timeline && (
                        <span className="pa-track">
                          {time !== undefined && (
                            <span
                              style={{
                                left: ((t.time - start) * 100) / (end - start) + "%",
                                width: (time * 100) / (end - start) + "%",
                              }}
                            >
                              <i style={{ width: (waited * 100) / Math.max(1, time) + "%" }} />
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <ThreadReading
                reading={readings?.[id]}
                childrenByTask={list.flatMap((t) => {
                  const reading = readings?.[t.childId];
                  return reading && !groups.has(t.childId) && live(t)
                    ? [{ id: t.taskId, title: taskLabel(t.taskId), reading }]
                    : [];
                })}
              />
            </section>
          ))}
        </div>
      </div>
      {items.length > 0 && (
        <small className="pa-key">
          {timeline
            ? new Date(start).toLocaleString() +
              " – " +
              new Date(end).toLocaleString() +
              " · Stripes show measured waits. "
            : "Arrows point to dependent tasks. "}
          Links never start or pause work.
        </small>
      )}
      <ManagedJobs />
      {graph && recent.length > 0 && (
        <section className="pa-recent" aria-label="Recently finished">
          <h2>Recently finished</h2>
          {recent.slice(0, more ? undefined : 5).map((t) => (
            <button key={t.id} onClick={() => open(t.id)}>
              <MessageSquare />
              <span dir="auto">{name(t.id)}</span>
              <small>{new Date(t.updated).toLocaleString()}</small>
            </button>
          ))}
          {recent.length > 5 && (
            <button className="text-action" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? "Show less" : "Show more"}
            </button>
          )}
        </section>
      )}
      <ProjectResourcesPanel samples={samples} />
      <Dialog.Root
        open={creating || !!task}
        onOpenChange={(v) => {
          if (!v && !saving) {
            setCreating(false);
            select("");
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="shade" />
          <Dialog.Content
            ref={detail}
            className="dialog pa-detail"
            onKeyDown={(e) => e.stopPropagation()}
            onCloseAutoFocus={(event) => {
              preserveNewFocus(event);
              if (event.defaultPrevented) return;
              event.preventDefault();
              const button = origin.current;
              origin.current = null;
              if (button?.isConnected && !button.disabled) button.focus();
              else focusBoard();
            }}
          >
            <div className="row">
              <Dialog.Title>{creating ? "Add task" : task && taskLabel(task.taskId)}</Dialog.Title>
              <span className="spacer" />
              <Dialog.Close ref={close} disabled={saving} className="icon" aria-label="Close task">
                <X />
              </Dialog.Close>
            </div>
            <Dialog.Description>
              {creating
                ? "Choose the thread responsible for this work."
                : task && name(task.parentId) + " · " + source[task.source ?? "delegation"]}
            </Dialog.Description>
            {error && mode !== "links" && <p role="alert">{error}</p>}
            {creating ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!canCreate) return;
                  if (
                    await edit(
                      owner.id,
                      { action: "create", title },
                      {
                        form: e.currentTarget,
                        expectedOwner: {
                          title: owner.title,
                          provider: owner.provider,
                          handoffPosition: owner.handoffPosition,
                        },
                      },
                    )
                  ) {
                    setCreating(false);
                    writeDraft(undefined, draft);
                  }
                }}
              >
                <label>
                  Thread
                  <ThreadDestination label="Thread" destination={destination} disabled={saving} />
                </label>
                {titleField}
                <button className="primary-btn" disabled={!canCreate}>
                  Create task
                </button>
              </form>
            ) : (
              task && (
                <>
                  <p>
                    {taskState(task)}
                    {task.time > 0 && " · " + new Date(task.time).toLocaleString()}
                    {elapsed(task, now) !== undefined
                      ? " · " + duration(elapsed(task, now)!) + " elapsed"
                      : ""}
                    {waitedFor(task) ? " · " + duration(waitedFor(task)) + " waiting" : ""}
                  </p>
                  {task.source === "manual" && !archived && (
                    <p>
                      You update the status here. Sending a message or receiving a reply leaves it
                      unchanged.
                    </p>
                  )}
                  {task.stage === "review" && (
                    <p>
                      The turn ended without a final task update. Check the result in the thread.
                    </p>
                  )}
                  {archived ? (
                    <button
                      key={task.taskId}
                      className="soft-btn"
                      disabled={disabled}
                      onClick={(event) => void restore(task.parentId, event.currentTarget)}
                    >
                      Restore thread
                    </button>
                  ) : (
                    (task.source === "manual" ||
                      task.source === "agent" ||
                      (task.source === "plan" && !threads[task.childId]?.busy)) && (
                      <div className="pa-controls">
                        {stages
                          .filter(
                            (s) =>
                              task.source === "manual" ||
                              s.value === "completed" ||
                              s.value === "cancelled",
                          )
                          .map((s) => (
                            <button
                              className="soft-btn"
                              key={s.value}
                              aria-pressed={task.stage === s.value}
                              disabled={disabled || s.value === task.stage}
                              onClick={() =>
                                void edit(task.childId, {
                                  action: "update",
                                  taskId: task.taskId,
                                  status: s.value,
                                })
                              }
                            >
                              {s.label}
                            </button>
                          ))}
                      </div>
                    )
                  )}
                  {!archived &&
                    task.source === "manual" &&
                    (mode === "delete" || mode === "rename" ? (
                      <form
                        key={task.taskId}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!canSave) return;
                          const form = e.currentTarget;
                          if (
                            await edit(
                              task.childId,
                              mode === "delete"
                                ? { action: "delete", taskId: task.taskId }
                                : { action: "rename", taskId: task.taskId, title },
                              { form },
                            )
                          ) {
                            if (mode === "rename") writeDraft(undefined, draft);
                            if (form.isConnected) select(mode === "delete" ? "" : selected);
                          }
                        }}
                      >
                        {mode === "rename" ? (
                          titleField
                        ) : (
                          <p>Delete this task? Its thread will stay.</p>
                        )}
                        {stale && mode === "rename" && draft && (
                          <>
                            <p role="alert">
                              The saved title changed. Compare your edit with the title above.
                            </p>
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() =>
                                writeDraft(
                                  { ...draft, source: { ...draft.source, detail: task.title } },
                                  draft,
                                )
                              }
                            >
                              Keep my title
                            </button>
                          </>
                        )}
                        {stale && mode === "delete" && (
                          <p role="alert">Tasks changed. Cancel and review the latest task.</p>
                        )}
                        <div className="pa-controls">
                          <button
                            autoFocus={mode === "delete"}
                            type="button"
                            disabled={saving}
                            onClick={() =>
                              guard.confirm(
                                () => {
                                  if (mode === "rename") writeDraft(undefined, draft);
                                  select(selected);
                                },
                                mode === "rename" && !!draft,
                              )
                            }
                          >
                            {mode === "rename" && draft ? "Discard edit" : "Cancel"}
                          </button>
                          <button className="primary-btn" disabled={!canSave}>
                            {mode === "delete" ? "Delete task" : "Save title"}
                          </button>
                        </div>
                      </form>
                    ) : (
                      !mode && (
                        <div className="pa-controls">
                          {(linked ||
                            (task.stage !== "completed" && task.stage !== "cancelled")) && (
                            <button
                              key={task.taskId}
                              className="primary-btn"
                              disabled={disabled || !ownerThread}
                              onClick={(event) => {
                                if (!linked) void createDraft(event.currentTarget);
                                else if (linked.archived)
                                  void restore(linked.id, event.currentTarget);
                                else open(linked.id);
                              }}
                            >
                              {linked
                                ? linked.archived
                                  ? "Restore conversation"
                                  : "Continue"
                                : "Create draft"}
                            </button>
                          )}
                          <button
                            data-action="rename"
                            disabled={disabled}
                            onClick={() => setMode("rename")}
                          >
                            Rename
                          </button>
                          <button
                            data-action="delete"
                            disabled={disabled}
                            onClick={() => {
                              setRevision(graph!.revision);
                              setMode("delete");
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      )
                    ))}
                  {task.blockers.map((b) => (
                    <button key={b} disabled={!byId.has(b)} onClick={() => select(b)}>
                      Depends on {taskLabel(b)}
                    </button>
                  ))}
                  {tasks
                    .filter((t) => t.blockers.includes(task.taskId))
                    .map((t) => (
                      <button key={t.taskId} onClick={() => select(t.taskId)}>
                        Prerequisite for {name(t.parentId)} · {taskLabel(t.taskId)}
                      </button>
                    ))}
                  {!archived &&
                    task.source !== "turn" &&
                    (mode === "links" ? (
                      <DependencyGraph
                        key={task.taskId}
                        threadId={threadId}
                        root={root}
                        taskId={task.taskId}
                        state={state}
                        onClose={() => select(selected)}
                      />
                    ) : (
                      !mode && (
                        <button
                          data-action="links"
                          className="text-action"
                          disabled={disabled}
                          onClick={() => setMode("links")}
                        >
                          <Network />
                          Edit blockers
                        </button>
                      )
                    ))}
                  <button
                    className="text-action"
                    disabled={!threads[task.childId]}
                    onClick={() => open(task.childId)}
                  >
                    {task.source === "manual" ? "Open parent thread" : "Open thread"}
                    <ArrowRight />
                  </button>
                </>
              )
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {guard.dialog}
    </div>
  );
}
