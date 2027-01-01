import { ScheduleRuns } from "./ScheduleRuns";
import { runLabel, type ScheduleRow } from "../model/automationHistory";
import { useMemo } from "react";
import { useStore } from "zustand";
import type { Workflow as WorkflowRecord } from "@tuki/protocol";
import { Eye, LoaderCircle, PenLine, ShieldQuestion, Workflow } from "lucide-react";
import { AgentIcon } from "../agents/AgentIcon";
import { useChats, useChatActions } from "../chat/store";
import { useSwitcher } from "../host/HostSwitcher";
import { inboxItems, isWaiting, type InboxItem, type WorkflowGate } from "../model/attention";
import { hasDraft, threadUpdated, type Thread } from "../model/model";
import { projectLabels } from "../model/projects";
import { useProjectLabel } from "../preferences/store";
import "./attention-list.css";
import { type Host, useHost } from "../host/host";
import { RelativeTime } from "./RelativeTime";

export function openWorkflowApproval(host: Host, gate: WorkflowGate) {
  const state = host.chats.getState();
  if (!state.disconnected && isWaiting(state.workflows, gate))
    host.chats.setState({ openWorkflow: gate });
}

export function useInbox(
  threads: Record<string, Thread> | undefined,
  workflows?: WorkflowRecord[],
) {
  const host = useHost();
  const switcher = useSwitcher();
  const home = switcher?.home ?? host;
  const disconnected = useChats((s) => s.disconnected);
  const original = useStore(home.chats, (s) => (threads && host.id ? s.threads : undefined));
  const directory = useStore(home.chats, (s) => (threads && !s.disconnected ? s.hosts : undefined));
  const boards = useChats((s) => s.pendingBoards);
  const hidden = switcher?.hidden;
  return useMemo(
    () =>
      inboxItems(threads, workflows, {
        boards,
        active: host.id,
        disconnected,
        directory,
        hidden,
        original,
      }),
    [threads, workflows, boards, host.id, disconnected, directory, hidden, original],
  );
}

function ComputerRequest({
  item,
  project,
}: {
  item: Extract<InboxItem, { computer: string }>;
  project?: string;
}) {
  const switcher = useSwitcher();
  const { computer, control, name, id, title, sideChat } = item;
  const readOnly = !!computer && !control;
  const body = (
    <>
      {readOnly ? (
        <Eye aria-hidden="true" />
      ) : (
        <ShieldQuestion className="needs-review" aria-hidden="true" />
      )}
      <span>
        <strong dir="auto" title={title}>
          {title || "New thread"}
        </strong>
        <small>
          {readOnly && "View only · "}
          <bdi>{name}</bdi>
          {project && (
            <>
              {" "}
              · <bdi>{project}</bdi>
            </>
          )}
          {sideChat && " · Side chat"}
        </small>
      </span>
    </>
  );
  if (readOnly) return <div className="inbox-read-only">{body}</div>;
  return (
    <button
      onClick={() => {
        if (!switcher || switcher.hidden.has(computer)) return;
        const state = switcher.home.chats.getState();
        if (state.disconnected) return;
        const link = state.hosts?.linked.get(computer);
        if (computer && (link?.status !== "connected" || link.control !== control)) return;
        const current = computer ? link?.threads.get(id) : state.threads[id];
        if (!current?.waiting || current.archived) return;
        switcher.open(computer, id);
      }}
    >
      {body}
    </button>
  );
}

/** Use each computer’s own folders and display names, even for matching paths. */
export function ThreadList({
  label,
  empty,
  items,
  currentName,
  offline,
  onOpen,
}: {
  label: string;
  empty: string;
  items: (InboxItem | ScheduleRow)[];
  currentName?: string;
  offline?: string[];
  onOpen?: (id: string) => void;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const project = useProjectLabel("distinct");
  const home = useSwitcher()?.home ?? host;
  const phone = host.platform.phone;
  const directory = useStore(home.chats, (s) => (phone ? s.hosts : undefined));
  const folders = useStore(home.chats, (s) => (phone && host.id ? s.projectFolders : undefined));
  const titles = useStore(home.preferences, (s) =>
    phone && host.id ? s.projectTitles : undefined,
  );
  const otherProjects = useMemo(() => {
    const labels = new Map<string, ReturnType<typeof projectLabels>>();
    if (!directory) return labels;
    for (const item of items) {
      if (!("computer" in item) || labels.has(item.computer)) continue;
      const projects = item.computer ? directory.linked.get(item.computer)?.projects : folders;
      if (projects)
        labels.set(
          item.computer,
          projectLabels(projects, item.computer ? {} : (titles ?? {}), "compact"),
        );
    }
    return labels;
  }, [directory, folders, titles, items]);
  const selected = useChats((s) => s.selected);
  const threadButton = (t: Thread, run = false) => (
    <button
      key={t.id}
      aria-current={t.id === selected}
      onClick={() => {
        // Another viewer can answer the request while the pointer is down.
        const current = host.chats.getState().threads[t.id];
        if (!current || (t.waiting && !current.waiting)) return;
        onOpen?.(t.id);
        // A previous command can already have changed the server's selection.
        // Even the row still marked current must supersede that command.
        void selectThread(t.id);
      }}
    >
      {t.waiting ? (
        <ShieldQuestion className="needs-review" />
      ) : t.busy ? (
        <LoaderCircle className="spin" />
      ) : (
        <AgentIcon provider={t.provider} />
      )}
      <span>
        <strong dir="auto" title={t.title}>
          {t.title}
        </strong>
        {run && <small>{runLabel(t)}</small>}
        <small>
          {currentName && (
            <>
              <bdi>{currentName}</bdi> ·{" "}
            </>
          )}
          <bdi>{project(t.workspace)}</bdi>
          {t.sideChat && " · Side chat"}
          {!t.waiting && !t.busy && hasDraft(t) && " · Draft"}
          {!t.waiting && t.unread && " · Unread"}
        </small>
      </span>
      {!t.waiting && !run && <RelativeTime timestamp={threadUpdated(t)} />}
    </button>
  );
  return (
    <section className="attention-list" aria-label={label}>
      {!items.length && !offline?.length && <p role="status">{empty}</p>}
      {items.map((t) =>
        "computer" in t ? (
          <ComputerRequest
            key={JSON.stringify([t.computer, t.id])}
            item={t}
            project={otherProjects.get(t.computer)?.(t.workspace)}
          />
        ) : "board" in t ? (
          <button
            key={t.board}
            onClick={() => {
              const state = host.chats.getState();
              // Another window can answer the request while the pointer is down.
              if (!state.pendingBoards?.some((request) => request.id === t.board)) return;
              onOpen?.(t.threadId);
              void selectThread(t.threadId, () => host.chats.setState({ openBoard: t.threadId }));
            }}
          >
            <PenLine className="needs-review" />
            <span>
              <strong dir="auto" title={t.title}>
                {t.title || "Untitled"}
              </strong>
              <small>
                Whiteboard request · <bdi>{t.host}</bdi>
              </small>
            </span>
          </button>
        ) : "gate" in t ? (
          <button key={JSON.stringify(t.gate)} onClick={() => openWorkflowApproval(host, t.gate)}>
            <Workflow className="needs-review" />
            <span>
              <strong dir="auto" title={t.title}>
                {t.title}
              </strong>
              <small>
                {currentName && (
                  <>
                    <bdi>{currentName}</bdi> ·{" "}
                  </>
                )}
                {t.paused ? t.review : "Workflow approval"} · <bdi>{project(t.workspace)}</bdi>
              </small>
              {t.paused && (
                <small className="pause-reason" dir="auto">
                  {t.paused}
                </small>
              )}
            </span>
          </button>
        ) : "scheduleRuns" in t && t.scheduleRuns && t.scheduleRuns.length > 1 ? (
          <ScheduleRuns
            key={t.id}
            title={t.title}
            runs={t.scheduleRuns}
            project={project(t.workspace)}
            renderRun={(thread) => threadButton(thread, true)}
          />
        ) : (
          threadButton(t)
        ),
      )}
      {offline?.length ? <p role="status">Offline · {offline.join(", ")}</p> : null}
    </section>
  );
}

export function InboxReads() {
  const { markAllRead } = useChatActions();
  const disconnected = useChats((s) => s.disconnected);
  const unread = useChats((s) =>
    Object.values(s.threads).some((t) => t.unread && !t.archived && !t.transient),
  );
  if (!unread) return null;
  return (
    <button
      className="text-action"
      title="Mark all as read on this host"
      disabled={disconnected}
      onClick={() => void markAllRead()}
    >
      Mark all as read
    </button>
  );
}

export function AttentionList(props: {
  items: InboxItem[];
  currentName?: string;
  offline?: string[];
  onOpen?: (id: string) => void;
}) {
  return <ThreadList label="Needs attention" empty="Nothing needs your attention." {...props} />;
}
