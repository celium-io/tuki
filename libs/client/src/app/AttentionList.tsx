import { LoaderCircle, ShieldQuestion, Workflow } from "lucide-react";
import { AgentIcon } from "../agents/AgentIcon";
import { useChats, useChatActions } from "../chat/store";
import { isWaiting, type AttentionItem, type WorkflowGate } from "../model/attention";
import { hasDraft, threadUpdated } from "../model/model";
import { useProjectLabel } from "../preferences/store";
import "./attention-list.css";
import { type Host, useHost } from "../host/host";
import { RelativeTime } from "./RelativeTime";

export function openWorkflowApproval(host: Host, gate: WorkflowGate) {
  const state = host.chats.getState();
  if (!state.disconnected && isWaiting(state.workflows, gate))
    host.chats.setState({ openWorkflow: gate });
}

/** Work across projects, with the project shown on every row. */
export function ThreadList({
  label,
  empty,
  items,
  onOpen,
}: {
  label: string;
  empty: string;
  items: AttentionItem[];
  onOpen?: (id: string) => void;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const project = useProjectLabel();
  const selected = useChats((s) => s.selected);
  return (
    <section className="attention-list" aria-label={label}>
      {!items.length && <p role="status">{empty}</p>}
      {items.map((t) =>
        "gate" in t ? (
          <button key={JSON.stringify(t.gate)} onClick={() => openWorkflowApproval(host, t.gate)}>
            <Workflow className="needs-review" />
            <span>
              <strong dir="auto" title={t.title}>
                {t.title}
              </strong>
              <small>
                Workflow approval · <bdi>{project(t.workspace)}</bdi>
              </small>
            </span>
          </button>
        ) : (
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
                {!t.waiting && !t.busy && hasDraft(t) && " · Draft"}
                {!t.waiting && t.unread && " · Unread"}
              </small>
            </span>
            {!t.waiting && <RelativeTime timestamp={threadUpdated(t)} />}
          </button>
        ),
      )}
    </section>
  );
}

export function AttentionList(props: { items: AttentionItem[]; onOpen?: (id: string) => void }) {
  return <ThreadList label="Needs attention" empty="Nothing needs your attention." {...props} />;
}
