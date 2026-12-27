import { LoaderCircle, ShieldQuestion } from "lucide-react";
import { AgentIcon } from "../agents/AgentIcon";
import type { Thread } from "../chat/history";
import { useChats, useChatActions } from "../chat/store";
import { threadUpdated } from "../model/model";
import { useProjectLabel } from "../preferences/store";
import "./attention-list.css";
import { useHost } from "../host/host";
import { RelativeTime } from "./RelativeTime";

export function waitingThreads(threads: Record<string, Thread>) {
  return Object.values(threads)
    .filter((t) => t.waiting && !t.archived && !t.transient)
    .sort((a, b) => b.updated - a.updated);
}

/** Threads from any project, each with the project it belongs to. */
export function ThreadList({
  label,
  empty,
  items,
  onOpen,
}: {
  label: string;
  empty: string;
  items: Thread[];
  onOpen?: (id: string) => void;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const project = useProjectLabel("distinct");
  const selected = useChats((s) => s.selected);
  return (
    <section className="attention-list" aria-label={label}>
      {!items.length && <p role="status">{empty}</p>}
      {items.map((t) => (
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
            <small>
              <bdi>{project(t.workspace)}</bdi>
              {t.sideChat && " · Side chat"}
              {!t.waiting && t.unread && " · Unread"}
            </small>
          </span>
          {!t.waiting && <RelativeTime timestamp={threadUpdated(t)} />}
        </button>
      ))}
    </section>
  );
}

export function AttentionList(props: { items: Thread[]; onOpen?: (id: string) => void }) {
  return <ThreadList label="Needs attention" empty="No threads need attention." {...props} />;
}
