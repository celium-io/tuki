import {
  automationHistory,
  automationIndex,
  type History,
  type HistoryRow,
} from "../model/automationHistory";
import type { WorkflowGate } from "../model/attention";
import { AttentionList, openWorkflowApproval, useInbox } from "./AttentionList";
import { threadUpdated } from "../model/model";
import { useAgents, useProviderName } from "../agents/agents";
import { AgentIcon } from "../agents/AgentIcon";
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  CalendarClock,
  CheckCircle,
  ChartNoAxesCombined,
  ChevronDown,
  Ellipsis,
  Folder,
  FolderOpen,
  GitFork,
  FolderPlus,
  Inbox,
  LoaderCircle,
  Link2,
  Network,
  LogOut,
  PanelRightOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings2,
  ShieldQuestion,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { basename, type Thread } from "../chat/history";
import { usePreferences } from "../preferences/store";
import { useEnabledFeatures, type WorkspaceView } from "../preferences/lab";
import { useChats, useChatActions } from "../chat/store";
import logo from "../marks/tuki.svg";
import { IconButton } from "./IconButton";
import { ProjectResources } from "../projects/ProjectResources";
import type { Page } from "./Navigation";
import type { Selection } from "./ThreadDialog";
import { useHost } from "../host/host";
import { RelativeTime } from "./RelativeTime";
import { LinkedProjects, LocalHostLabel } from "../host/LinkedProjects";

interface SidebarProps {
  view?: WorkspaceView;
  onActivity?: (id: string) => void;
  onChat?: () => void;
  onOpenProject: () => void;
  onNewProject?: () => void;
  onClose?: () => void;
  onPage: (page: Page | WorkspaceView) => void;
  onSearch: () => void;
  onEdit: (selection: Selection) => void;
  onOpenBeside?: (id: string) => void;
}

const ThreadItem = memo(function ThreadItem({
  thread: t,
  label,
  depth,
  onEdit,
  onOpenBeside,
  onClose,
}: {
  thread: Thread;
  label?: string;
  depth: number;
  onEdit: SidebarProps["onEdit"];
  onOpenBeside?: SidebarProps["onOpenBeside"];
  onClose?: SidebarProps["onClose"];
}) {
  const host = useHost();
  const { selectThread, setArchived, setOrganization, setPinned, subthread } = useChatActions();
  const providerName = useProviderName();
  const active = useChats((s) => s.selected === t.id);
  const identified = useAgents(
    (s) => !!t.sessionId || s.all.some((agent) => agent.id === t.provider),
  );
  const sameProject = useChats((s) => s.threads[s.selected]?.workspace === t.workspace);
  const canOpen = !active && !t.archived && sameProject && onOpenBeside;
  const waiting = t.waiting;
  const working = t.busy;
  const Icon = waiting ? ShieldQuestion : working ? LoaderCircle : t.pinned ? Pin : null;
  return (
    <div
      className="thread-line"
      data-active={active}
      style={{ marginLeft: Math.min(depth, 5) * 10 }}
    >
      <button
        className="thread-name"
        aria-current={active ? "page" : undefined}
        title={identified ? providerName(t.provider) + " · " + t.title : t.title}
        onClick={(event) => {
          onClose?.();
          if (canOpen && (event.ctrlKey || event.metaKey)) onOpenBeside(t.id);
          else void selectThread(t.id);
        }}
      >
        {Icon ? (
          <Icon className={waiting ? "needs-review" : working ? "spin" : ""} />
        ) : (
          <AgentIcon provider={identified ? t.provider : undefined} />
        )}
        {t.forkOrigin && <GitFork aria-label="Fork" role="img" />}
        <span dir="auto">{label ? label + " · " + providerName(t.provider) : t.title}</span>
        {t.unread && <i aria-label="Unread" />}
        {t.organization?.type === "snoozed" ? (
          <time
            title={"Wakes " + new Date(t.organization.until).toLocaleString()}
            dateTime={new Date(t.organization.until).toISOString()}
          >
            {new Date(t.organization.until).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        ) : (
          !t.scheduleId && !t.workflowRunId && <RelativeTime timestamp={threadUpdated(t)} />
        )}
      </button>
      <Menu.Root modal={false}>
        <Menu.Trigger className="icon thread-more" aria-label={"Actions for " + t.title}>
          <Ellipsis />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content className="popup" sideOffset={6} align="start">
            {canOpen && (
              <Menu.Item onSelect={() => onOpenBeside(t.id)}>
                <PanelRightOpen />
                Open in right panel
              </Menu.Item>
            )}
            {(active || host.platform.capabilities.manageHost) && (
              <Menu.Item onSelect={() => subthread(t)}>
                <Plus />
                New subthread
              </Menu.Item>
            )}
            <Menu.Item onSelect={() => onEdit({ type: "rename", thread: t })}>
              <Pencil />
              Rename
            </Menu.Item>
            <Menu.Item onSelect={() => void setPinned(t.id, !t.pinned)}>
              {t.pinned ? <PinOff /> : <Pin />}
              {t.pinned ? "Unpin" : "Pin"}
            </Menu.Item>
            {!t.archived && (
              <>
                {t.organization && (
                  <Menu.Item onSelect={() => void setOrganization(t, { type: "active" })}>
                    <Inbox />
                    {t.organization.type === "settled" ? "Reopen" : "Wake now"}
                  </Menu.Item>
                )}
                {t.organization?.type !== "settled" && (
                  <Menu.Item
                    disabled={working || waiting}
                    onSelect={() => void setOrganization(t, { type: "settled" })}
                  >
                    <CheckCircle />
                    Settle
                  </Menu.Item>
                )}
                {[1, 24].map((hours) => (
                  <Menu.Item
                    key={hours}
                    disabled={waiting}
                    onSelect={() =>
                      void setOrganization(t, {
                        type: "snoozed",
                        until: Date.now() + hours * 3600000,
                      })
                    }
                  >
                    <CalendarClock />
                    Snooze for {hours === 1 ? "1 hour" : "24 hours"}
                  </Menu.Item>
                ))}
              </>
            )}
            <Menu.Item
              disabled={working}
              onSelect={() => {
                if (t.archived || !host.platform.capabilities.manageHost)
                  void setArchived(t.id, !t.archived);
                else onEdit({ type: "archive", thread: t });
              }}
            >
              {t.archived ? <ArchiveRestore /> : <Archive />}
              {t.archived ? "Restore" : "Archive"}
            </Menu.Item>
            {host.platform.capabilities.manageHost && (
              <>
                <Menu.Separator />
                <Menu.Item
                  disabled={working}
                  className="danger"
                  onSelect={() => onEdit({ type: "delete", thread: t })}
                >
                  <Trash2 />
                  Delete
                </Menu.Item>
              </>
            )}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
});

// Keep the closing content only until its transition ends. Reduced motion
// and an interrupted close both settle without a duration timer.
function DisclosureBody({ open, children }: { open: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const transitions = ref.current?.getAnimations() ?? [];
    if (!transitions.length) {
      setMounted(false);
      return;
    }
    let active = true;
    void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      if (active) setMounted(false);
    });
    return () => {
      active = false;
    };
  }, [open]);
  return (
    <div ref={ref} className="disclosure-body" inert={!open}>
      <div>{(open || mounted) && children}</div>
    </div>
  );
}

function nestedThreads(items: Thread[]) {
  const children = new Map<string, Thread[]>();
  const visible = new Set(items.map((t) => t.id));
  for (const t of items) {
    const key = t.parentId && visible.has(t.parentId) ? t.parentId : "";
    const group = children.get(key) ?? [];
    group.push(t);
    children.set(key, group);
  }
  const result: { thread: Thread; depth: number }[] = [];
  function visit(key: string, depth: number) {
    for (const thread of children.get(key) ?? []) {
      result.push({ thread, depth });
      visit(thread.id, depth + 1);
    }
  }
  visit("", 0);
  return result;
}

function RunHistory({
  history,
  gates,
  selected,
  render,
}: {
  history: History;
  gates: ReadonlyMap<string, WorkflowGate>;
  selected: string;
  render: (row: HistoryRow) => ReactNode;
}) {
  const host = useHost();
  const { runs, title } = history;
  const active = runs.some((run) => run.rows.some((row) => row.thread.id === selected));
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (active) setExpanded(true);
  }, [active, selected]);
  const pending = runs.find((run) => run.status === "waiting");
  const approval = pending && gates.get(pending.id);
  const waiting = runs.some((run) => run.rows.some((row) => row.thread.waiting));
  const busy = runs.some(
    (run) => run.status === "running" || run.rows.some((row) => row.thread.busy),
  );
  const unread = runs.some((run) => run.rows.some((row) => row.thread.unread));
  return (
    <div className="automation-history">
      <button
        className="thread-name"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronDown className={expanded ? "" : "fold"} />
        <span dir="auto">{title}</span>
        {unread && <i aria-label="Unread" />}
        <small>
          {runs.length} {runs.length === 1 ? "run" : "runs"}
        </small>
        {(approval || waiting || busy) && (
          <strong className={approval || waiting ? "needs-review" : undefined}>
            {approval ? "Needs approval" : waiting ? "Needs attention" : "Running"}
          </strong>
        )}
      </button>
      <DisclosureBody open={expanded}>
        {expanded &&
          runs.map((run) => (
            <div className="automation-run" key={run.id}>
              <time>{new Date(run.started).toLocaleString()}</time>
              {approval?.runId === run.id ? (
                <button
                  className="text-action"
                  onClick={() => openWorkflowApproval(host, approval)}
                >
                  Review approval
                </button>
              ) : (
                !run.rows.length && <small>{run.status}</small>
              )}
              {run.rows.map(render)}
            </div>
          ))}
      </DisclosureBody>
    </div>
  );
}

export const Sidebar = memo(function Sidebar({
  view,
  onChat,
  onNewProject,
  onOpenProject,
  onActivity,
  onClose,
  onPage,
  onSearch,
  onEdit,
  onOpenBeside,
}: SidebarProps) {
  const host = useHost();
  const { newScratch, newThread } = useChatActions();
  const selectedThread = useChats((s) => s.selected);
  const [resources, setResources] = useState<string>();
  const projects = useChats((s) => s.projects);
  const features = useEnabledFeatures();
  const titles = usePreferences((s) => s.projectTitles);
  const icons = usePreferences((s) => s.projectIcons);
  const threads = useChats((s) => s.threads);
  const folders = useChats((s) => s.projectFolders);
  const workflows = useChats((s) => s.workflows);
  const schedules = useChats((s) => s.schedules);
  const index = useMemo(() => automationIndex(schedules, workflows), [schedules, workflows]);
  function renderRow({ thread, depth, label }: HistoryRow) {
    return (
      <ThreadItem
        key={thread.id}
        depth={depth}
        label={label}
        thread={thread}
        onClose={onChat}
        onEdit={onEdit}
        onOpenBeside={onOpenBeside}
      />
    );
  }
  const [folded, setFolded] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string>();
  const [inbox, setInbox] = useState(false);
  const requests = useInbox(threads, workflows);
  const { items: waiting, workflowCount } = requests;
  const gates = new Map<string, WorkflowGate>();
  for (const item of waiting) if ("gate" in item) gates.set(item.gate.runId, item.gate);
  const list = Object.values(threads)
    .filter((t) => !t.transient && !t.sideChat)
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || threadUpdated(b) - threadUpdated(a));
  const groups = new Map<string, { root?: string; title: string; items: Thread[] }>();
  groups.set("", { title: "No Project", items: [] });
  const owners = new Map<string, string>();
  for (const folder of folders ?? []) {
    owners.set(folder.root, folder.id ?? "");
    if (folder.id && folder.primary)
      groups.set(folder.id, {
        root: folder.root,
        title: titles[folder.root] ?? folder.name,
        items: [],
      });
  }
  if (!folders)
    for (const root of projects)
      groups.set(root, { root, title: titles[root] ?? basename(root), items: [] });
  for (const item of list)
    groups.get(owners.get(item.workspace) ?? item.workspace)?.items.push(item);
  const projectFlows = new Map<string, typeof workflows>();
  if (features.some((feature) => feature.id === "workflows")) {
    for (const flow of workflows) {
      const id = owners.get(flow.root) ?? flow.root;
      const flows = projectFlows.get(id) ?? [];
      flows.push(flow);
      projectFlows.set(id, flows);
    }
  }
  const emptyArchive = !list.some((t) => t.archived);
  const section = (t: Thread) =>
    t.archived ? "archived" : t.waiting ? "active" : (t.organization?.type ?? "active");
  const sections = [
    ["snoozed", "Snoozed", CalendarClock],
    ["settled", "Settled", CheckCircle],
    ["archived", "Archived", Archive],
  ] as const;
  function startScratch() {
    setFolded(folded.filter((id) => id !== ""));
    newScratch();
  }
  function projectList(group: string, label: string) {
    const grouped = group !== "active";
    return (
      <nav className="project-list" aria-label={label}>
        {!grouped && <LocalHostLabel />}
        {Array.from(groups, ([id, { root, title, items }]) => {
          const rows = items.filter((t) => section(t) === group);
          if (grouped && !rows.length) return null;
          const key = grouped ? group + ":" + id : id;
          const closed = folded.includes(key);
          const active =
            items.find((t) => t.id === selectedThread && !t.archived) ??
            items.find((t) => !t.archived) ??
            items[0];
          return (
            <section key={key}>
              <div className="project">
                <button
                  title={root ?? "Each new thread gets its own folder"}
                  aria-expanded={!closed}
                  onClick={() =>
                    setFolded(closed ? folded.filter((r) => r !== key) : [...folded, key])
                  }
                >
                  <ChevronDown className={closed ? "fold" : ""} />
                  {!root ? (
                    <Inbox />
                  ) : icons[root] ? (
                    <b aria-hidden="true">{icons[root]}</b>
                  ) : closed ? (
                    <Folder />
                  ) : (
                    <FolderOpen />
                  )}
                  <span dir="auto">{title}</span>
                </button>
                {!grouped && root && folders && active && onActivity && (
                  <IconButton
                    icon={Network}
                    title={"Project activity in " + title}
                    run={() => onActivity(active.id)}
                  />
                )}
                {!grouped && root && folders && host.platform.capabilities.manageHost && (
                  <IconButton
                    title={"Linked resources in " + title}
                    icon={Link2}
                    run={() => setResources(id)}
                  />
                )}
                {!grouped && (
                  <IconButton
                    icon={Plus}
                    title={"New thread in " + title}
                    run={() => {
                      setFolded(folded.filter((r) => r !== id));
                      if (root) newThread(root);
                      else newScratch();
                    }}
                  />
                )}
              </div>
              <DisclosureBody open={!closed}>
                {automationHistory(
                  nestedThreads(rows),
                  index,
                  grouped ? undefined : projectFlows.get(id),
                ).map((item) =>
                  "runs" in item ? (
                    <RunHistory
                      key={item.key}
                      history={item}
                      gates={gates}
                      selected={selectedThread}
                      render={renderRow}
                    />
                  ) : (
                    renderRow(item)
                  ),
                )}
              </DisclosureBody>
            </section>
          );
        })}
        {!grouped && <LinkedProjects />}
        {group === "archived" && !list.some((t) => t.archived) && (
          <p className="empty-hint">No archived threads</p>
        )}
      </nav>
    );
  }
  return (
    <aside
      className="sidebar"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.repeat ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        if (inbox) setInbox(false);
        else if (expanded) setExpanded(undefined);
        else onClose?.();
      }}
    >
      {resources && groups.has(resources) && (
        <ProjectResources
          key={resources}
          projectId={resources}
          title={groups.get(resources)!.title}
          close={() => setResources(undefined)}
        />
      )}
      <div className="brand">
        <img src={logo} alt="" />
        tuki
        {onClose && <IconButton icon={X} title="Close sidebar" run={onClose} />}
      </div>
      <div className="shortcuts">
        <button data-tooltip="Start a new thread in No Project" onClick={startScratch}>
          <SquarePen />
          New thread<kbd>Ctrl N</kbd>
        </button>
        {features.map(({ id, title, icon: Icon }) => (
          <button
            key={id}
            data-tooltip={
              id === "home"
                ? "Open Home"
                : id === "contexts"
                  ? view === id
                    ? "Close contexts"
                    : "Open contexts"
                  : "Manage " + title.toLowerCase()
            }
            aria-current={view === id ? "page" : undefined}
            onClick={() => onPage(id)}
          >
            <Icon />
            {title}
            {id === "workflows" && workflowCount > 0 && (
              <b className="workflow-count">{workflowCount}</b>
            )}
          </button>
        ))}
        <button data-tooltip="Search threads and commands" onClick={onSearch}>
          <Search />
          Search<kbd>Ctrl K</kbd>
        </button>
      </div>
      <div className="projects-head">
        <span>Projects</span>
        <button
          className="text-action inbox-toggle"
          aria-pressed={inbox}
          data-tooltip="Show requests that need attention"
          onClick={() => setInbox(!inbox)}
        >
          Inbox{waiting.length > 0 && <b>{waiting.length}</b>}
        </button>
        {onNewProject && <IconButton icon={FolderPlus} title="New project" run={onNewProject} />}
        {host.platform.capabilities.manageHost && (
          <IconButton icon={FolderOpen} title="Open project" run={onOpenProject} />
        )}
      </div>
      {inbox ? <AttentionList {...requests} onOpen={onChat} /> : projectList("active", "Projects")}
      {!inbox && (
        <div className="archive-section">
          {emptyArchive && expanded === "archived" && projectList("archived", "Archived")}
          {sections.map(([group, label, Icon]) => {
            const count = list.filter((t) => section(t) === group).length;
            if (!count) return null;
            return (
              <div key={group}>
                <button
                  className="archive-toggle"
                  aria-expanded={expanded === group}
                  onClick={() => setExpanded(expanded === group ? undefined : group)}
                >
                  <Icon />
                  {label}
                  <span aria-hidden="true">{count}</span>
                  <ChevronDown />
                </button>
                <DisclosureBody open={expanded === group}>
                  {projectList(group, label)}
                </DisclosureBody>
              </div>
            );
          })}
        </div>
      )}
      <div className="sidebar-foot">
        {host.platform.capabilities.manageHost && (
          <button
            className="text-action settings-link"
            data-tooltip="Open settings"
            onClick={() => onPage("settings")}
          >
            <Settings2 />
            Settings
          </button>
        )}
        {emptyArchive && !inbox && (
          <button
            className="icon archive-empty"
            aria-label="Archived"
            title="Archived"
            aria-expanded={expanded === "archived"}
            onClick={() => setExpanded(expanded === "archived" ? undefined : "archived")}
          >
            <Archive />
          </button>
        )}
        {host.platform.pairedHost && <DisconnectWorkspace {...host.platform.pairedHost} />}
        {host.platform.capabilities.manageHost && (
          <IconButton
            icon={ChartNoAxesCombined}
            title="Usage"
            tooltip="View usage"
            run={() => onPage("usage")}
          />
        )}
      </div>
    </aside>
  );
});

function DisconnectWorkspace({ origin, forget }: { origin: string; forget: () => Promise<void> }) {
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState(false);
  return (
    <Dialog.Root onOpenChange={() => setError(false)}>
      <span className="workspace-host" title={origin}>
        {new URL(origin).host}
      </span>
      <Dialog.Trigger
        className="icon"
        title="Disconnect this device"
        aria-label="Disconnect this device"
      >
        <LogOut />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog" onKeyDown={(e) => e.stopPropagation()}>
          <Dialog.Title>Disconnect this device?</Dialog.Title>
          <Dialog.Description>
            You’ll need a new pairing link to reconnect to {origin}.
          </Dialog.Description>
          {error && <p role="alert">Unable to disconnect. Revoke this device on the host.</p>}
          <div className="row">
            <Dialog.Close className="soft-btn" disabled={leaving}>
              Cancel
            </Dialog.Close>
            <button
              className="primary-btn"
              disabled={leaving}
              onClick={() => {
                setLeaving(true);
                void forget().catch(() => {
                  setLeaving(false);
                  setError(true);
                });
              }}
            >
              Disconnect
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
