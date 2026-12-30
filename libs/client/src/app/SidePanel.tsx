import { recoverable } from "../host/recovery";
import { revealTab } from "../revealTab";
import { AgentIcon } from "../agents/AgentIcon";
import {
  Suspense,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { z } from "zod";
import {
  ChartGantt,
  FileDown,
  FolderOpen,
  Globe,
  GitCompareArrows,
  Info,
  PanelLeft,
  SquareTerminal,
  ArrowUpLeft,
  CheckCircle2,
  CircleAlert,
  CornerUpLeft,
  GitBranch,
  LoaderCircle,
  MessagesSquare,
  PanelRightClose,
  Play,
  Plus,
  ShieldQuestion,
  X,
} from "lucide-react";
import { ReplyLost } from "../platform/platform";
import { ariaKeys, menuKeys } from "../platform/keys";
import { ShortcutLabel } from "../ShortcutLabel";
import { IconButton } from "./IconButton";
import { preserveNewFocus } from "./focusPrompt";
import { TaskDependencies, taskLabels } from "./TaskDependencies";
import { Activity } from "../chat/Timeline";
import { useAgents } from "../agents/agents";
import { inCurrentSession, type Entry, type Thread } from "../chat/history";
import { primaryRoot, useFolder } from "../chat/state";
import { usePreferences, useProjectLabel } from "../preferences/store";
import { Github } from "../workspace/Github";
import { busy, useChats, type Conversation, useChatActions } from "../chat/store";
import "./side-panel.css";
import { hostKey, useHost, type Host } from "../host/host";
import { hasWork } from "../model/model";
import type { SideChatNotice } from "../model/state";
import { hasBoardRecord } from "../whiteboard/sketches";

const tools = {
  details: "Thread details",
  timeline: "Timeline",
  files: "Files",
  changes: "Changes",
  browser: "Browser",
  terminal: "Terminal",
};
const shortcuts: Partial<Record<Side, string>> = {
  files: "Ctrl+Shift+E",
  changes: "Ctrl+Shift+G",
  browser: "Ctrl+Shift+B",
  terminal: "Ctrl+`",
};
function isTool(id: string): id is Side {
  return Object.hasOwn(tools, id);
}
function canOpenTool({ platform: { capabilities } }: Host, id: Side) {
  if (id === "terminal") return !!capabilities.terminal;
  if (id === "browser") return !!capabilities.manageHost;
  return true;
}
const layoutSchema = z.object({
  tabs: z.array(z.string()).transform((tabs) => [...new Set(tabs)]),
  active: z.string().optional(),
});
type Layout = z.infer<typeof layoutSchema>;
const empty: Layout = { tabs: [] };

// A cold launch must never start a terminal or subscribe to a side chat.
function desktopLayouts(layouts: Record<string, Layout>, selected?: string) {
  const saved = Object.entries(layouts).flatMap(([id, layout]) => {
    const tabs = layout.tabs.filter((tab) =>
      ["files", "changes", "browser", "details"].includes(tab),
    );
    const active = layout.active && tabs.includes(layout.active) ? layout.active : undefined;
    return tabs.length ? [[id, { tabs, active }] as const] : [];
  });
  // Updating an old conversation doesn't change its insertion order.
  const current = saved.findIndex(([id]) => id === selected);
  if (current >= 0) saved.push(...saved.splice(current, 1));
  return Object.fromEntries(saved.slice(-100));
}

function restoreLayouts(storageKey: string, desktop: boolean): Record<string, Layout> {
  try {
    const schema = z.record(z.string(), layoutSchema.catch(empty));
    const session = sessionStorage.getItem(storageKey);
    if (session) {
      const layouts = schema.parse(JSON.parse(session));
      // Reload loses the original shell. Require an explicit click to start another.
      for (const layout of Object.values(layouts))
        if (layout.active === "terminal") layout.active = undefined;
      return layouts;
    }
    const raw = desktop && localStorage.getItem(storageKey);
    return raw ? desktopLayouts(schema.parse(JSON.parse(raw))) : {};
  } catch {
    // The window can still open if its saved tabs are unreadable or storage is blocked.
    return {};
  }
}

function withoutTimelines(layouts: Record<string, Layout>) {
  let next = layouts;
  for (const [id, { tabs, active }] of Object.entries(layouts)) {
    if (active !== "timeline" && !tabs.includes("timeline")) continue;
    if (next === layouts) next = { ...layouts };
    next[id] = {
      tabs: tabs.filter((tab) => tab !== "timeline"),
      active: active === "timeline" ? undefined : active,
    };
  }
  return next;
}

function updateNotice(host: Host, parent: string, changes: SideChatNotice) {
  const notices = new Map(host.chats.getState().sideChatNotices);
  const next = { ...notices.get(parent), ...changes };
  if (next.pending || next.created || next.error || next.unconfirmed) notices.set(parent, next);
  else notices.delete(parent);
  host.chats.setState({ sideChatNotices: notices });
}

function untilInteraction() {
  const intent = new AbortController();
  const cancel = () => intent.abort();
  for (const event of ["keydown", "pointerdown", "input", "compositionstart"])
    document.addEventListener(event, cancel, { capture: true, signal: intent.signal });
  return intent;
}

export function useSidePanel(selected: string, startInChat = false) {
  const host = useHost();
  const { discardUnusedSideChat, newSideChat, watchThread, onNavigate } = useChatActions();
  const threads = useChats((s) => s.threads);
  const scratch = useFolder(threads[selected]?.workspace)?.kind === "scratch";
  const profiler = usePreferences((s) => s.labThreadProfiler);
  const storageKey = hostKey(host, "panelTabs");
  const desktop = host.platform.panelStorage === "local";
  const [savedLayouts, setLayouts] = useState(() => {
    const restored = restoreLayouts(storageKey, desktop);
    // A linked alert can mount a compact workspace with tabs saved at full
    // width. Keep its tabs but do not cover the destination conversation.
    if (startInChat && Object.hasOwn(restored, selected)) restored[selected]!.active = undefined;
    return restored;
  });
  // Forget the tab in every thread so turning the profiler back on never reopens it.
  const layouts = useMemo(
    () => (profiler ? savedLayouts : withoutTimelines(savedLayouts)),
    [profiler, savedLayouts],
  );
  if (layouts !== savedLayouts) setLayouts(layouts);
  const layout = layouts[selected] ?? empty;
  const visible = (id: string) =>
    (isTool(id) && canOpenTool(host, id) && !(scratch && id === "changes")) ||
    (id !== selected &&
      Object.hasOwn(threads, id) &&
      !threads[id]?.archived &&
      threads[id]?.workspace === threads[selected]?.workspace);
  const tabs = layout.tabs.filter(visible);
  const active = layout.active && tabs.includes(layout.active) ? layout.active : undefined;
  const sidebarButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<string | null>(null);
  // In compact layouts the opener is hidden until the panel has actually closed.
  useLayoutEffect(() => {
    if (!active && returnFocus.current === selected) sidebarButton.current?.focus();
    returnFocus.current = null;
  }, [active, selected]);
  const watching = active && !isTool(active) ? active : null;
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (watching !== previous.current) {
      previous.current = watching;
      void watchThread(watching);
    }
  }, [watching, watchThread]);
  // A host switch unmounts the panel but keeps its viewer connected.
  useEffect(() => {
    return () => {
      if (previous.current) {
        previous.current = null;
        void watchThread(null);
      }
    };
  }, [watchThread]);
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(layouts));
      if (desktop)
        localStorage.setItem(storageKey, JSON.stringify(desktopLayouts(layouts, selected)));
    } catch {
      // A full or disabled session store only prevents restoring the layout on reload.
    }
  }, [layouts, storageKey, desktop, selected]);
  // Creation, the live summary and the watched editor can arrive separately.
  // A newer interaction cancels only the automatic navigation and focus.
  const creating = useRef<{ request: symbol; intent: AbortController } | null>(null);
  const focusing = useRef<{ id: string; intent: AbortController } | null>(null);
  const cancel = useCallback(() => {
    creating.current?.intent.abort();
    focusing.current?.intent.abort();
  }, []);
  useLayoutEffect(() => {
    const stop = onNavigate(cancel);
    return () => {
      stop();
      cancel();
    };
  }, [selected, onNavigate, cancel]);
  const focusSidePrompt = useCallback((input: HTMLTextAreaElement | null) => {
    const target = focusing.current;
    if (!input || !target || target.id !== input.dataset.thread) return;
    focusing.current = null;
    if (!target.intent.signal.aborted && !document.activeElement?.matches(".panel-tab"))
      input.focus();
    target.intent.abort();
  }, []);
  const open = useCallback(
    (id?: string, threadId = selected) => {
      cancel();
      if (id && !isTool(id)) {
        focusing.current = { id, intent: untilInteraction() };
        if (host.chats.getState().sideChatNotices?.get(threadId)?.created === id)
          updateNotice(host, threadId, { created: undefined });
      }
      setLayouts((all) => {
        const current = all[threadId] ?? empty;
        const tabs = id && !current.tabs.includes(id) ? [...current.tabs, id] : current.tabs;
        return { ...all, [threadId]: { tabs, active: id } };
      });
    },
    [host, selected, cancel],
  );
  const notice = useChats((s) => s.sideChatNotices?.get(selected));
  const created = notice?.created;
  const child = created ? threads[created] : undefined;
  const ready =
    child?.sideChat &&
    child.parentId === selected &&
    !child.archived &&
    child.workspace === threads[selected]?.workspace;
  useLayoutEffect(() => {
    const pending = creating.current;
    if (ready && created && pending && !pending.intent.signal.aborted) open(created);
  }, [ready, created, open]);
  const handoffPosition = threads[selected]?.handoffPosition;
  const create = useCallback(
    async (draft = "", command: string | null = null) => {
      cancel();
      const request = Symbol();
      creating.current = { request, intent: untilInteraction() };
      updateNotice(host, selected, { pending: request, created: undefined, error: undefined });
      try {
        const id = await newSideChat(selected, handoffPosition, draft, command);
        if (host.chats.getState().sideChatNotices?.get(selected)?.pending === request)
          updateNotice(host, selected, { pending: undefined, created: id });
      } catch (e) {
        if (creating.current?.request === request) creating.current.intent.abort();
        const state = host.chats.getState();
        if (host.lifetime.signal.aborted) return;
        const current = state.sideChatNotices?.get(selected)?.pending === request;
        if (e instanceof ReplyLost)
          updateNotice(
            host,
            selected,
            current ? { pending: undefined, unconfirmed: true } : { unconfirmed: true },
          );
        else if (current) updateNotice(host, selected, { pending: undefined, error: String(e) });
      }
    },
    [host, selected, handoffPosition, newSideChat, cancel],
  );
  function dismiss() {
    returnFocus.current = selected;
    open();
  }
  function close(id: string) {
    const next = tabs.filter((tab) => tab !== id);
    if (!next.length) returnFocus.current = selected;
    const target = active === id ? next[Math.min(tabs.indexOf(id), next.length - 1)] : active;
    setLayouts((all) => ({
      ...all,
      [selected]: { tabs: next, active: target },
    }));
    const thread = threads[id];
    if (thread?.sideChat && !hasWork(thread) && !hasBoardRecord(host, id))
      void discardUnusedSideChat(id);
    return target;
  }
  const saved = Object.values(threads)
    .filter((t) => t.sideChat && t.parentId === selected && !t.archived)
    .sort((a, b) => b.updated - a.updated);
  const labels = panelLabels(saved, tabs, threads);
  return {
    sidebarButton,
    dismiss,
    labelFor: (id: string) => (isTool(id) ? tools[id] : labels.get(id)!),
    tabs,
    active,
    watching,
    open,
    close,
    create,
    focusSidePrompt,
    notice,
    created: ready ? created : undefined,
    saved,
    threads,
    selected,
    scratch,
    profiler,
  };
}

type Panel = ReturnType<typeof useSidePanel>;

export function SideChatFeedback({ panel }: { panel: Panel }) {
  const host = useHost();
  const disconnected = useChats((s) => s.disconnected);
  const { selected, created, notice } = panel;
  if (disconnected || !notice) return null;
  return (
    <>
      {notice.unconfirmed && (
        <div className="error-strip" role="alert">
          Couldn’t confirm the side chat. Check Side chats before sending again.
          <IconButton
            title="Dismiss connection notice"
            icon={X}
            run={() => updateNotice(host, selected, { unconfirmed: false })}
          />
        </div>
      )}
      {notice.error && (
        <div className="error-strip" role="alert">
          {notice.error}
          <IconButton
            title="Dismiss side chat notice"
            icon={X}
            run={() => updateNotice(host, selected, { error: undefined })}
          />
        </div>
      )}
      {created && (
        <div className="error-strip" role="status">
          <button className="soft-btn" onClick={() => panel.open(created)}>
            Open side chat
          </button>
          <bdi className="created-side-title">{panel.labelFor(created)}</bdi>
          <IconButton
            title="Dismiss side chat notice"
            icon={X}
            run={() => updateNotice(host, selected, { created: undefined })}
          />
        </div>
      )}
    </>
  );
}

function title(t: Thread) {
  return t.sideChat && t.title === "New thread" ? "Side chat" : t.title;
}

const panelActions = new Set([...Object.values(tools), "New side chat", "Project actions"]);

function panelLabels(saved: Thread[], tabs: string[], threads: Record<string, Thread>) {
  const labels = new Map<string, string>();
  if (!saved.length && tabs.every(isTool)) return labels;
  const groups = new Map<string, string[]>();
  for (const id of new Set([...saved.map((chat) => chat.id), ...tabs])) {
    if (isTool(id)) continue;
    const name = title(threads[id]!);
    labels.set(id, name);
    const group = groups.get(name);
    if (group) group.push(id);
    else groups.set(name, [id]);
  }
  for (const [name, ids] of groups) {
    if (ids.length === 1 && !panelActions.has(name)) continue;
    // Keep the distinguishing part visible when the title is truncated.
    let length = 4;
    while (new Set(ids.map((id) => id.slice(0, length))).size < ids.length) length++;
    for (const id of ids) {
      let label = "#" + id.slice(0, length) + " " + name;
      while (groups.has(label)) label = "#" + label;
      labels.set(id, label);
    }
  }
  return labels;
}

function ChatIcon({ thread }: { thread: Thread }) {
  if (thread.waiting)
    return <ShieldQuestion className="needs-review" aria-label="Needs attention" />;
  if (thread.busy) return <LoaderCircle className="spin" aria-label="Working" />;
  return <AgentIcon provider={thread.provider} />;
}

const subagentHistoryLimit = 32;

function recentSubagents(thread: Thread, chat: Conversation | undefined) {
  type Subagent = Extract<Entry, { type: "subagent" }>;
  const live: Subagent[] = [];
  const history: Subagent[] = [];
  const pending = new Set(chat?.liveChildren);
  const entries = chat?.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== "subagent") continue;
    if (inCurrentSession(thread, entry) && pending.delete(entry.sessionId)) live.push(entry);
    else if (history.length < subagentHistoryLimit) history.push(entry);
    if (!pending.size && history.length === subagentHistoryLimit) break;
  }
  return { live, history };
}

const Markdown = recoverable(() => import("react-markdown"));
const ResultPreview = memo(function ResultPreview({ text }: { text: string }) {
  // The server may cut a link destination or an inline delimiter at the preview limit.
  const preview = text.endsWith("…")
    ? text.replace(/!?\[([^\]\n]*)\]\([^)\n]*…$/u, "$1…").replace(/\*\*|\x60+/gu, "")
    : text;
  return (
    <Suspense fallback={null}>
      <Markdown allowedElements={[]} unwrapDisallowed skipHtml>
        {preview}
      </Markdown>
    </Suspense>
  );
});

export function ThreadDetails({ panel }: { panel: Panel }) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const { threads, selected, saved, scratch, create, open } = panel;
  const thread = threads[selected]!;
  const chat = useChats((s) => s.chats[selected]);
  const agent = useAgents((s) => s.all.find((a) => a.enabled && a.id === thread.provider));
  const project = useProjectLabel();
  const main = useChats((s) => primaryRoot(s.projectFolders, thread.workspace));
  const model = chat?.options.find((option) => option.id === "model");
  const modelName =
    model?.choices.find((choice) => choice.id === model.value)?.name ?? model?.value;
  const parent = thread.parentId && threads[thread.parentId];
  const tasks = chat?.delegatedTasks ?? [];
  const groups = new Map<string, typeof tasks>();
  for (const task of tasks) {
    const id = task.groupId ?? task.taskId;
    const batch = groups.get(id);
    if (batch) batch.push(task);
    else groups.set(id, [task]);
  }
  const linked = new Set(tasks.map((task) => task.childId));
  const { live, history } = recentSubagents(thread, chat);
  const children = Object.values(threads)
    .filter(
      (other) =>
        other.parentId === selected && !other.sideChat && !other.archived && !linked.has(other.id),
    )
    .sort((a, b) => b.updated - a.updated);
  const links = thread.githubLinks ?? [];
  const canCreate = !thread.archived && !thread.sideChat;
  const canLinkTasks = !scratch && canCreate && host.platform.capabilities.manageHost;
  const status = thread.archived
    ? "Archived"
    : thread.waiting
      ? "Needs attention"
      : thread.busy
        ? "Working"
        : chat?.status === "ready"
          ? "Ready"
          : "Idle";
  return (
    <section className="thread-details" aria-label="Thread details">
      <h2 dir="auto">{title(thread)}</h2>
      <dl>
        <dt>Project</dt>
        <dd dir="auto" title={thread.workspace}>
          {project(thread.worktreeBranch ? main : thread.workspace)}
        </dd>
        {thread.worktreeBranch && (
          <>
            <dt>Worktree</dt>
            <dd dir="auto">{thread.worktreeBranch}</dd>
            <dt>Checkout</dt>
            <dd dir="auto" title={thread.workspace}>
              {thread.workspace}
            </dd>
          </>
        )}
        <dt>Status</dt>
        <dd>{status}</dd>
        {agent && (
          <>
            <dt>Agent</dt>
            <dd>
              <AgentIcon provider={agent.id} /> {agent.name}
            </dd>
            {modelName && (
              <>
                <dt>Model</dt>
                <dd>{modelName}</dd>
              </>
            )}
          </>
        )}
      </dl>
      {panel.profiler && <Activity key={selected} threadId={selected} open={open} />}
      {(tasks.length > 0 || canLinkTasks) && (
        <section aria-label="Delegated tasks">
          <div className="row">
            <h3>Delegated tasks</h3>
            {canLinkTasks && (
              <TaskDependencies
                key={JSON.stringify([selected, thread.workspace])}
                threadId={selected}
                root={thread.workspace}
              />
            )}
          </div>
          {Array.from(groups, ([id, batch], index) => (
            <div className="task-launch" key={id}>
              {(groups.size > 1 || batch.length > 1) && (
                <p>
                  Launch {index + 1} · {batch.length} {batch.length === 1 ? "task" : "tasks"}
                </p>
              )}
              {batch.map(({ taskId, childId, title, status, model, preview }) => {
                const child = threads[childId];
                const Icon =
                  status === "waiting"
                    ? ShieldQuestion
                    : status === "completed"
                      ? CheckCircle2
                      : status === "failed" || status === "interrupted"
                        ? CircleAlert
                        : GitBranch;
                return (
                  <button
                    key={taskId}
                    className="detail-link task-link"
                    data-state={status}
                    disabled={!child || !!child.archived || status === "unavailable"}
                    onClick={() => void selectThread(childId)}
                  >
                    <Icon aria-hidden="true" />
                    <span>
                      <bdi>{title}</bdi>
                      <small>
                        {taskLabels[status]}
                        {model && (
                          <>
                            {" "}
                            · <bdi>{model}</bdi>
                          </>
                        )}
                      </small>
                      {preview && (
                        <small dir="auto">
                          {status === "completed" ? <ResultPreview text={preview} /> : preview}
                        </small>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </section>
      )}
      {(live.length > 0 || history.length > 0) && (
        <section aria-label="Provider subagents">
          <h3>Provider subagents</h3>
          {live.map((entry) => (
            <p key={entry.position}>
              <bdi>{entry.title ?? entry.sessionId}</bdi> · {entry.state || "Active"}
            </p>
          ))}
          {history.map((entry) => (
            <p key={entry.position}>
              <bdi>{entry.title ?? entry.sessionId}</bdi> · History
            </p>
          ))}
        </section>
      )}
      {!scratch && host.platform.capabilities.manageHost && (
        <section>
          <div className="row">
            <h3>Linked resources</h3>
            <Github threadId={selected} disabled={!!thread.archived} />
          </div>
          {links.length === 0 && <p>No linked pull requests or issues.</p>}
          {links.map((link) => (
            <Github
              key={JSON.stringify([link.trackedId, link.repo, link.kind, link.id])}
              threadId={selected}
              disabled={!!thread.archived}
              link={link}
              trackedId={link.trackedId}
            />
          ))}
        </section>
      )}
      {(canCreate || saved.length > 0) && (
        <section>
          <div className="row">
            <h3>Side chats</h3>
            {canCreate && (
              <IconButton icon={Plus} title="New side chat" run={() => void create()} />
            )}
          </div>
          {saved.length === 0 && <p>No side chats yet.</p>}
          {saved.map((side) => (
            <button key={side.id} className="detail-link" onClick={() => open(side.id)}>
              <ChatIcon thread={side} />
              <span dir="auto">{panel.labelFor(side.id)}</span>
            </button>
          ))}
        </section>
      )}
      {(parent || children.length > 0) && (
        <section>
          <h3>Related threads</h3>
          {parent && (
            <button className="detail-link" onClick={() => void selectThread(parent.id)}>
              <CornerUpLeft />
              <span>
                <bdi>{title(parent)}</bdi>
                <small>Parent thread</small>
              </span>
            </button>
          )}
          {children.map((child) => (
            <button
              key={child.id}
              className="detail-link"
              onClick={() => void selectThread(child.id)}
            >
              <GitBranch />
              <span>
                <bdi>{title(child)}</bdi>
                <small>Subthread</small>
              </span>
            </button>
          ))}
        </section>
      )}
    </section>
  );
}

export function SideMenu({
  panel,
  mode = "chats",
  onActions,
}: {
  panel: Panel;
  mode?: "chats" | "add" | "tools";
  onActions?: () => void;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const { threads, selected, saved, create, open } = panel;
  const parent = threads[selected]!;
  const label = mode === "tools" ? "Tools" : mode === "add" ? "Add tab" : "Side chats";
  const attention = saved.some((t) => t.waiting || t.unread);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className={mode === "tools" ? "text-action tools-menu side-trigger" : "icon side-trigger"}
        aria-label={label}
        title={label}
        data-attention={attention}
      >
        {mode === "tools" ? label : mode === "add" ? <Plus /> : <MessagesSquare />}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="popup side-menu"
          sideOffset={6}
          align="end"
          onCloseAutoFocus={preserveNewFocus}
        >
          <Menu.Item
            aria-keyshortcuts={ariaKeys("Ctrl+Shift+N")}
            disabled={!!parent.archived || !!parent.sideChat}
            onSelect={() => void create()}
          >
            <MessagesSquare />
            New side chat<ShortcutLabel>{menuKeys("Ctrl+Shift+N")}</ShortcutLabel>
          </Menu.Item>
          {onActions && (
            <Menu.Item onSelect={onActions}>
              <Play />
              Project actions
            </Menu.Item>
          )}
          {mode !== "chats" &&
            (Object.keys(tools) as Side[]).map((id) => {
              if (!canOpenTool(host, id)) return null;
              if (panel.scratch && id === "changes") return null;
              if (!panel.profiler && id === "timeline") return null;
              const Icon = toolIcons[id];
              const keys = shortcuts[id];
              return (
                <Menu.Item
                  key={id}
                  aria-keyshortcuts={keys && ariaKeys(keys)}
                  onSelect={() => open(id)}
                >
                  <Icon />
                  {tools[id]}
                  {keys && <ShortcutLabel>{menuKeys(keys)}</ShortcutLabel>}
                </Menu.Item>
              );
            })}
          {saved.length > 0 && (
            <>
              <Menu.Separator />
              <Menu.Label>Side chats</Menu.Label>
              {saved.map((t) => (
                <Menu.Item
                  key={t.id}
                  title={panel.labelFor(t.id)}
                  textValue={title(t) + " " + t.id}
                  onClick={(event) => {
                    if (event.ctrlKey || event.metaKey) void selectThread(t.id);
                    else open(t.id);
                  }}
                >
                  <ChatIcon thread={t} />
                  <span dir="auto">{panel.labelFor(t.id)}</span>
                </Menu.Item>
              ))}
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function PanelTabs({ panel }: { panel: Panel }) {
  const { tabs, active, threads, close, open, labelFor } = panel;
  const strip = useRef<HTMLDivElement>(null);
  function focusTab(index: number) {
    strip.current?.querySelectorAll<HTMLElement>('[role="tab"]')[index]?.focus();
  }
  function closeTab(id: string) {
    const target = close(id);
    if (target) focusTab(tabs.indexOf(target));
  }
  useLayoutEffect(() => {
    if (active === "details" || active === "timeline")
      strip.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.focus({ preventScroll: true });
  }, [active]);
  // Two conversations can select the same tool at different positions.
  const tabOrder = JSON.stringify(tabs);
  useLayoutEffect(() => {
    const container = strip.current;
    const tab = container?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!tab || !container) return;
    return revealTab(container, tab, ".panel-tab");
  }, [active, tabOrder]);
  return (
    <div className="panel-head row">
      <div className="panel-tabs" ref={strip}>
        <div role="tablist" aria-label="Right panel">
          {tabs.map((id, index) => {
            const label = labelFor(id);
            const Icon = isTool(id) ? toolIcons[id] : null;
            return (
              <button
                key={id}
                className="panel-tab"
                style={{ gridColumn: index + 1 }}
                role="tab"
                title={label}
                aria-selected={id === active}
                tabIndex={id === active ? 0 : -1}
                onClick={() => open(id)}
                onKeyDown={(e) => {
                  if (e.key === "Delete") {
                    e.preventDefault();
                    closeTab(id);
                    return;
                  }
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();
                  const next =
                    (index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                  focusTab(next);
                  open(tabs[next]);
                }}
              >
                {Icon ? <Icon /> : <ChatIcon thread={threads[id]!} />}
                <span dir="auto">{label}</span>
              </button>
            );
          })}
        </div>
        {tabs.map((id, index) => (
          <div key={id} className="panel-tab-close" style={{ gridColumn: index + 1 }}>
            <IconButton
              icon={X}
              title={"Close " + labelFor(id) + " tab"}
              run={() => closeTab(id)}
            />
          </div>
        ))}
      </div>
      <SideMenu panel={panel} mode="add" />
      <IconButton icon={PanelRightClose} title="Close panel" run={panel.dismiss} />
    </div>
  );
}

export function SideChatActions({ thread, parent }: { thread: Thread; parent: Thread }) {
  const { returnToParent, selectThread } = useChatActions();
  const chat = useChats((s) => s.chats[thread.id]);
  return (
    <div className="side-actions row">
      {thread.parentId === parent.id && (
        <button
          className="text-action"
          title="Append the last answer to the main draft"
          disabled={!chat || busy(chat) || !thread.answerRevision}
          onClick={() => void returnToParent(parent, thread)}
        >
          <CornerUpLeft />
          Add to chat
        </button>
      )}
      <div className="spacer" />
      <button className="text-action" onClick={() => void selectThread(thread.id)}>
        <ArrowUpLeft />
        Open in main view
      </button>
    </div>
  );
}

export type Side = "details" | "timeline" | "files" | "changes" | "browser" | "terminal";
export const toolIcons = {
  details: Info,
  timeline: ChartGantt,
  files: FolderOpen,
  changes: GitCompareArrows,
  browser: Globe,
  terminal: SquareTerminal,
  sidebar: PanelLeft,
  export: FileDown,
};
