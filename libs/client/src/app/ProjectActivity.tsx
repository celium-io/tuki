import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { projectTasks } from "../model/projectTasks";
import { useChats, primaryRoot } from "../chat/state";
import { useChatActions } from "../chat/store";
import { useHost } from "../host/host";
import { useProjectLabel } from "../preferences/store";
import { TaskDependencies, stages, taskState, useTaskGraph } from "./TaskDependencies";
import { ProjectResourcesPanel, ThreadReading, useReadings } from "./ProjectReadings";
import { ManagedJobs } from "../projects/ManagedJobs";
import "./project-activity.css";

type Scope = { threadId: string; root: string };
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
  const { graph, sampledAt, offline, saving, error, edit, setRefresh } = useTaskGraph({
    threadId,
    root,
  });
  const [timeline, setTimeline] = useState(false);
  const [trace, setTrace] = useState("");
  const [selected, setSelected] = useState("");
  const [creating, setCreating] = useState(false);
  const [owner, setOwner] = useState(threadId);
  const [title, setTitle] = useState("");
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
  const tasks = graph?.tasks ?? [];
  const { byId, downstream, focus, impact, items } = useMemo(
    () => projectTasks(graph?.tasks ?? [], trace),
    [graph, trace],
  );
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
  const task = byId.get(selected);
  const start = items.reduce((a, t) => (t.time ? Math.min(a, t.time) : a), now);
  const end = items.reduce((a, t) => Math.max(a, t.time + (elapsed(t, now) ?? 0)), start + 1000);
  const disabled = !graph || offline || saving;
  const name = (id: string) => threads[id]?.title || "Untitled thread";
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
              aria-pressed={timeline === (i === 0)}
              onClick={() => setTimeline(i === 0)}
            >
              {i ? <Network /> : <ChartNoAxesGantt />}
              {v}
            </button>
          ))}
        </div>
        <button
          className="soft-btn"
          disabled={disabled || !eligible.length}
          onClick={() => {
            setOwner(eligible.some((t) => t.id === threadId) ? threadId : eligible[0]!.id);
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
            <button onClick={() => setSelected(impact[0])}>
              <strong>
                {name(byId.get(impact[0])!.parentId)} · {byId.get(impact[0])!.title}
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
        {groups.size} threads · {items.length} tasks ·{" "}
        {
          Array.from(groups.keys())
            .flatMap(prs)
            .filter((l) => l.kind === "pull").length
        }{" "}
        PRs
      </div>
      {graph && !groups.size && <p>No activity yet. Add a task or start work in a thread.</p>}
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
                    onClick={() => void setArchived(id, false)}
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
                  const blocked = t.blockers.filter((b) => byId.get(b)?.status !== "completed");
                  const state = taskState(t);
                  const Icon =
                    t.status === "completed"
                      ? CircleCheck
                      : blocked.length || t.status === "waiting"
                        ? PauseCircle
                        : CircleDashed;
                  const links = t.blockers
                    .map((b) => byId.get(b)?.title ?? "Unavailable task")
                    .join(", ");
                  return (
                    <button
                      key={t.taskId}
                      data-run={t.taskId}
                      data-status={t.stage ?? t.status}
                      data-impact={impact?.[0] === t.taskId}
                      data-blocked={!!blocked.length}
                      className="pa-node"
                      onClick={() => setSelected(t.taskId)}
                      title={
                        source[t.source ?? "delegation"] + (links ? " · Depends on " + links : "")
                      }
                    >
                      <strong dir="auto">
                        {t.title}
                        {t.childId !== t.parentId &&
                          (runs.get(t.childId) ?? 0) > 1 &&
                          " · " + new Date(t.time).toLocaleString()}
                      </strong>
                      <span className="pa-state">
                        <Icon aria-hidden="true" />
                        {state}
                        {blocked.length
                          ? " · " + blocked.length + " blocker" + (blocked.length === 1 ? "" : "s")
                          : ""}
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
                    ? [{ id: t.taskId, title: t.title, reading }]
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
      <ProjectResourcesPanel samples={samples} />
      <Dialog.Root
        open={creating || !!task}
        onOpenChange={(v) => {
          if (!v && !saving) {
            setCreating(false);
            setSelected("");
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="shade" />
          <Dialog.Content className="dialog pa-detail" onKeyDown={(e) => e.stopPropagation()}>
            <div className="row">
              <Dialog.Title>{creating ? "Add task" : task?.title}</Dialog.Title>
              <span className="spacer" />
              <Dialog.Close disabled={saving} className="icon" aria-label="Close task">
                <X />
              </Dialog.Close>
            </div>
            <Dialog.Description>
              {creating
                ? "Choose the thread responsible for this work."
                : task && name(task.parentId) + " · " + source[task.source ?? "delegation"]}
            </Dialog.Description>
            {error && <p role="alert">{error}</p>}
            {creating ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await edit(owner, { action: "create", title })) {
                    setCreating(false);
                    setTitle("");
                  }
                }}
              >
                <label>
                  Thread
                  <select
                    disabled={saving}
                    value={owner}
                    onChange={(e) => setOwner(e.target.value)}
                  >
                    {eligible.map((t) => (
                      <option key={t.id} value={t.id}>
                        {name(t.id)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Task title
                  <input
                    maxLength={160}
                    required
                    disabled={saving}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <button
                  className="primary-btn"
                  disabled={disabled || !title.trim() || !eligible.some((t) => t.id === owner)}
                >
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
                  {task.stage === "review" && (
                    <p>
                      The turn ended without a final task update. Check the result in the thread.
                    </p>
                  )}
                  {threads[task.parentId]?.archived ? (
                    <button
                      className="soft-btn"
                      disabled={disabled}
                      onClick={() => void setArchived(task.parentId, false)}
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
                  {task.blockers.map((b) => (
                    <button key={b} disabled={!byId.has(b)} onClick={() => setSelected(b)}>
                      Depends on {byId.get(b)?.title ?? "Unavailable task"}
                    </button>
                  ))}
                  {downstream.get(task.taskId)?.map((t) => (
                    <button key={t.taskId} onClick={() => setSelected(t.taskId)}>
                      Blocks {name(t.parentId)} · {t.title}
                    </button>
                  ))}
                  {!threads[task.parentId]?.archived && task.source !== "turn" && (
                    <TaskDependencies threadId={threadId} root={root} taskId={task.taskId} />
                  )}
                  <button
                    className="text-action"
                    disabled={!threads[task.childId]}
                    onClick={() => open(task.childId)}
                  >
                    Open thread
                    <ArrowRight />
                  </button>
                </>
              )
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
