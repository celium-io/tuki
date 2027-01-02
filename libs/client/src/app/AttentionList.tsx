import { PullStatus } from "./PullStatus";
import { ReplyRow } from "./ReplyRow";
import { ScheduleRuns } from "./ScheduleRuns";
import { runLabel, type ScheduleRow } from "../model/automationHistory";
import { useStore } from "zustand";
import { MailCheck, LoaderCircle, PenLine, ShieldQuestion, Workflow } from "lucide-react";
import { AgentIcon } from "../agents/AgentIcon";
import { useChats, useChatActions } from "../chat/store";
import { useSwitcher } from "../host/HostSwitcher";
import {
  waitingWorkflows,
  linkedAttention,
  needsAttention,
  isWaiting,
  type AttentionItem,
  type WorkflowGate,
} from "../model/attention";
import { hasDraft, threadUpdated, type Thread } from "../model/model";
import { useProjectLabel } from "../preferences/store";
import "./attention-list.css";
import { type Host, useHost } from "../host/host";
import { RelativeTime } from "./RelativeTime";

export function openWorkflowApproval(host: Host, gate: WorkflowGate) {
  const state = host.chats.getState();
  if (!state.disconnected && isWaiting(state.workflows, gate))
    host.chats.setState({ openWorkflow: gate });
}

export function useAttentionCount(enabled: boolean, selected?: string) {
  const host = useHost();
  const switcher = useSwitcher();
  const home = switcher?.home ?? host;
  const other = useStore(home.chats, (s) => {
    if (!enabled || s.disconnected) return 0;
    let count = linkedAttention(s.hosts, host.id, switcher?.hidden);
    if (host.id) for (const t of Object.values(s.threads)) if (needsAttention(t)) count++;
    return count;
  });
  const connected = useStore(
    home.chats,
    (s) => !host.id || (!s.disconnected && s.hosts?.linked.get(host.id)?.status === "connected"),
  );
  const local = useChats((s) => {
    if (!enabled || !connected || s.disconnected) return 0;
    let count = (s.pendingBoards?.length ?? 0) + waitingWorkflows(s.workflows).length;
    for (const id in s.threads) if (id !== selected && needsAttention(s.threads[id]!)) count++;
    return count;
  });
  return local + other;
}

export function ThreadList({
  label,
  empty,
  items,
  onOpen,
}: {
  label: string;
  empty: string;
  items: (AttentionItem | ScheduleRow)[];
  onOpen?: (id: string) => void;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const project = useProjectLabel("distinct");
  const selected = useChats((s) => s.selected);
  const threadButton = (t: Thread, run = false) => (
    <ReplyRow key={t.id} thread={t}>
      <button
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
          {t.rowPreview && <small dir="auto">{t.rowPreview}</small>}
          {run && <small>{runLabel(t)}</small>}
          <small>
            <bdi>{project(t.workspace)}</bdi>
            {t.sideChat && " · Side chat"}
            {!t.waiting && !t.busy && hasDraft(t) && " · Draft"}
            {!t.waiting && t.unread && " · Unread"}
          </small>
        </span>
        <PullStatus thread={t} />
        {!t.waiting && !run && <RelativeTime timestamp={threadUpdated(t)} />}
      </button>
    </ReplyRow>
  );
  return (
    <section className="attention-list" aria-label={label}>
      {!items.length && <p role="status">{empty}</p>}
      {items.map((t) =>
        "board" in t ? (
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
    </section>
  );
}

export function MarkAllRead() {
  const { markAllRead } = useChatActions();
  const disconnected = useChats((s) => s.disconnected);
  const unread = useChats((s) =>
    Object.values(s.threads).some((t) => t.unread && !t.archived && !t.transient),
  );
  if (!unread) return null;
  return (
    <button
      className="icon"
      aria-label="Mark all as read"
      title="Mark all as read on this host"
      disabled={disconnected}
      onClick={() => void markAllRead()}
    >
      <MailCheck />
    </button>
  );
}
