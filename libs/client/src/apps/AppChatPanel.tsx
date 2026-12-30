import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, SlidersHorizontal, X } from "lucide-react";
import type {
  AppChatAction,
  AppSummary,
  AppExchange,
  AppPending,
  AppPolicy,
  AppReviewChange,
  AppValue,
  AppView,
} from "@tuki/protocol";
import { useHost } from "../host/host";
import { usePage, useWrite } from "./requests";
import { formatAmount } from "./values";
import { recordLabel, rowNumber, type Picked } from "./recordLabel";

type Props = {
  openLatest?: (app: AppSummary) => void;
  app: string;
  published: number;
  views: AppView[];
  view: string;
  picked: Picked[];
  pick: (rows: Picked[], reason?: "invalidate") => void;
  rejected: boolean;
  rejectSelection: () => void;
  close: () => void;
  text: string;
  draft: (value: string, expected?: string) => void;
};
const modes = {
  readOnly: "Read Only",
  askFirst: "Ask First",
  agentDecides: "Agent Decides",
  fullAuto: "Full Auto",
  custom: "Custom",
};
const rules = {
  deny: "Never",
  ask: "Ask First",
  agentDecides: "Agent Decides",
  automatic: "Automatic",
};
const actions = { create: "Create", edit: "Edit", toggle: "Change flags", delete: "Move to bin" };
const explanations = {
  readOnly: "The agent can read this app but cannot make changes.",
  askFirst: "Review each proposed batch before it is saved.",
  agentDecides: "The agent can save changes immediately or pause for your review.",
  fullAuto: "Changes within scope are saved without approval. Deleted records go to the bin.",
  custom: "Choose which actions need your approval.",
};
function Permissions({
  initial,
  save,
  cancel,
  busy,
}: {
  initial: AppPolicy;
  save: (p: AppPolicy) => void;
  cancel: () => void;
  busy: boolean;
}) {
  const [policy, set] = useState(initial);
  return (
    <fieldset className="apps-policy" disabled={busy}>
      <legend>Agent permissions</legend>
      <label>
        Access
        <select
          aria-label="Access"
          value={policy.mode}
          onChange={(e) => {
            const mode = e.currentTarget.value as AppPolicy["mode"];
            set(
              mode === "custom"
                ? initial.mode === "custom"
                  ? initial
                  : { mode, create: "ask", edit: "ask", toggle: "ask", delete: "ask" }
                : { mode },
            );
          }}
        >
          {Object.entries(modes).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p>{explanations[policy.mode]}</p>
      {policy.mode === "custom" &&
        (Object.keys(actions) as (keyof typeof actions)[]).map((action) => (
          <label key={action}>
            {actions[action]}
            <select
              value={policy[action]}
              onChange={(e) => set({ ...policy, [action]: e.currentTarget.value })}
            >
              {Object.entries(rules).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ))}
      <div className="apps-buttons">
        <button className="soft-btn" onClick={cancel}>
          Cancel
        </button>
        <button className="primary-btn" onClick={() => save(policy)}>
          Save permissions
        </button>
      </div>
    </fieldset>
  );
}

function Exchange({ turn }: { turn: AppExchange }) {
  const { result } = turn;
  return (
    <div className="apps-exchange">
      <div className="apps-question" dir="auto">
        {turn.question}
      </div>
      <small>
        {turn.agent} · {turn.model} ·{" "}
        {turn.scope === "selected" ? turn.selected + " selected" : "Whole app"}
      </small>
      <div dir="auto">{turn.answer}</div>
      {result.type === "saved" && (
        <strong>{result.count === 1 ? "1 change saved" : result.count + " changes saved"}</strong>
      )}
      {result.type === "declined" && <strong>Declined · No changes saved</strong>}
    </div>
  );
}

function Change({ change, views }: { change: AppReviewChange; views: AppView[] }) {
  const { before, after } = change;
  const view = views.find((v) => v.id === change.view);
  const name = view && recordLabel(view, before ?? after);
  const kind = after.trashed ? "Move to bin" : before ? "Update" : "Create";
  return (
    <article>
      <strong>
        {kind} · <bdi>{name || change.view}</bdi>
      </strong>
      <small title={before?.id}>
        <bdi>{change.view}</bdi>
        {before && " · " + rowNumber(before.id) + " · Revision " + before.revision}
      </small>
      {view?.fields.map(({ id, label, kind }) => {
        const previous = before && Object.hasOwn(before.fields, id) ? before.fields[id] : undefined,
          next = Object.hasOwn(after.fields, id) ? after.fields[id] : undefined;
        if (!after.trashed && JSON.stringify(previous) === JSON.stringify(next)) return null;
        const show = (value?: AppValue) =>
          value === undefined
            ? "Not set"
            : kind.type === "money" && typeof value === "number"
              ? kind.currency + " " + formatAmount(value)
              : typeof value === "boolean"
                ? value
                  ? "Yes"
                  : "No"
                : Array.isArray(value)
                  ? value.join(", ")
                  : value === ""
                    ? "(empty)"
                    : value;
        return (
          <div key={id}>
            <small>{label}</small>
            {before && <bdi>{show(previous)}</bdi>}
            {before && !after.trashed && " → "}
            {!after.trashed && <bdi>{show(next)}</bdi>}
          </div>
        );
      })}
    </article>
  );
}

export function AppChatPanel({
  openLatest,
  app,
  published,
  views,
  view,
  picked,
  pick,
  rejected,
  rejectSelection,
  close,
  text,
  draft,
}: Props) {
  const host = useHost();
  const write = useWrite();
  const [pages, page] = useState<string[]>([]);
  const [expanded, expand] = useState<Picked[]>();
  const [settings, configure] = useState<number>();
  const [provider, choose] = useState("");
  const [model, select] = useState("");
  const review = useRef<HTMLElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const target = { app, published, view };
  const stale = rejected || picked.some((item) => item.stale || item.published !== published);

  const { data, notice } = usePage(
    {
      type: "chat",
      target,
      action: { type: "read", before: pages.at(-1) ?? null },
    },
    openLatest,
  );
  const pending = data?.pending;
  const reviewed = useRef<Extract<AppPending, { type: "review" }> | undefined>(undefined);
  useLayoutEffect(() => {
    // A saved review can invalidate a selection while its page is out of view.
    const previous = reviewed.current;
    const result =
      previous && data?.history.find((turn) => turn.id === previous.exchange.id)?.result;
    if (pending?.type === "review") reviewed.current = pending;
    else if (result || data?.error) reviewed.current = undefined;
    const affected = result?.type === "saved" ? previous?.changes : undefined;
    // A rejected batch doesn't name the changed row. Only a single pick is unambiguous.
    const single = rejected && picked.length === 1;
    if (!single && !affected) return;
    const collection = (id: string) => views.find((v) => v.id === id)?.collection;
    const next = picked.map((item) => {
      if (item.stale || item.published !== published) return item;
      const changed = affected?.some(
        ({ before, view }) =>
          before?.id === item.id &&
          before.revision === item.revision &&
          collection(view) === collection(item.view),
      );
      return single || changed ? { ...item, stale: true } : item;
    });
    if (next.some((item, i) => item !== picked[i])) pick(next, "invalidate");
  }, [pending, data, rejected, picked, pick, published, views]);
  const last = data?.history.at(-1)?.id;
  const latest = pages.length === 0;
  const whole = !picked.length || expanded === picked;
  const agent = provider || Object.keys(data?.agents ?? {})[0] || "";
  const models = data?.agents[agent] ?? [];
  const current = models.includes(model) ? model : (models[0] ?? "");
  const busy = write.busy || !!notice;
  useLayoutEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: "nearest" });
  }, []);
  useLayoutEffect(() => {
    const block = transcript.current;
    const proposal = review.current;
    if (block && proposal && pending?.type === "review") {
      const reveal = () =>
        proposal.scrollIntoView({
          block: proposal.offsetHeight > block.clientHeight ? "start" : "nearest",
        });
      reveal();
      const observer = new ResizeObserver(reveal);
      observer.observe(block);
      return () => observer.disconnect();
    }
    if (block) block.scrollTop = latest ? block.scrollHeight : 0;
  }, [last, latest, pending?.type, settings]);
  function run(action: AppChatAction, done?: () => void) {
    void write.run(async () => {
      try {
        await host.platform.remote.request({
          type: "apps",
          action: {
            type: "chat",
            target: action.type === "send" ? { ...target, view: picked[0]?.view ?? view } : target,
            action,
          },
        });
      } catch (reason) {
        if (action.type === "send" && String(reason).includes("Selection changed.")) {
          rejectSelection();
          return;
        }
        throw reason;
      }
      done?.();
    });
  }
  return (
    <aside
      className="apps-chat"
      aria-label="App chat"
      ref={panel}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (settings !== undefined) configure(undefined);
          else close();
        }
      }}
    >
      <div className="apps-chat-head">
        <h3>App chat</h3>
        {data && (
          <button
            className="text-action"
            aria-label={"Agent permissions, " + modes[data.settings.policy.mode]}
            aria-expanded={settings !== undefined}
            onClick={() => configure(settings === undefined ? data.settings.revision : undefined)}
          >
            <SlidersHorizontal />
            {modes[data.settings.policy.mode]}
          </button>
        )}
        <button className="soft-btn" aria-label="Close app chat" onClick={close}>
          <X />
        </button>
      </div>
      {notice}
      {write.error && <p role="alert">{write.error}</p>}
      {data &&
        (settings !== undefined ? (
          settings !== data.settings.revision ? (
            <p role="alert">
              Permissions changed in another window.{" "}
              <button className="soft-btn" onClick={() => configure(undefined)}>
                Close
              </button>
            </p>
          ) : (
            <Permissions
              initial={data.settings.policy}
              busy={busy}
              cancel={() => configure(undefined)}
              save={(policy) =>
                run({ type: "configure", policy, revision: settings }, () => configure(undefined))
              }
            />
          )
        ) : (
          <>
            <div
              className="apps-transcript"
              role="region"
              aria-label="App conversation"
              tabIndex={0}
              ref={transcript}
            >
              {!agent && (
                <div className="apps-intro">
                  <h3>App chat is unavailable</h3>
                  <p>
                    No verified agent is available for app chat yet. You can still review history
                    and permissions.
                  </p>
                </div>
              )}
              {data.older && (
                <button
                  className="text-action"
                  onClick={() => page([...pages, data.history[0]!.id])}
                >
                  Earlier messages
                </button>
              )}
              {agent && !data.history.length && !pending && (
                <div className="apps-intro">
                  <h3>Ask about this app</h3>
                  <p>
                    The agent can read the whole app. Select records to limit changes to those
                    records. Without a selection, changes can apply across the app.
                  </p>
                </div>
              )}
              {data.history.map((turn) => (
                <Exchange key={turn.id} turn={turn} />
              ))}
              {!latest && (
                <button className="text-action" onClick={() => page(pages.slice(0, -1))}>
                  Newer messages
                </button>
              )}
              <div aria-live="polite">
                {data.error && <p role="alert">{data.error}</p>}
                {data.failedQuestion && <div className="apps-question">{data.failedQuestion}</div>}
                {pending?.type === "working" && (
                  <>
                    <div className="apps-question">{pending.question}</div>
                    <div className="apps-bar">
                      Thinking…
                      <button
                        disabled={busy}
                        className="soft-btn"
                        onClick={() => run({ type: "stop", id: pending.id })}
                      >
                        Stop
                      </button>
                    </div>
                  </>
                )}
                {pending?.type === "saving" && "Saving…"}
              </div>
              {pending?.type === "review" && (
                <>
                  <Exchange turn={pending.exchange} />
                  <section ref={review} className="apps-proposal">
                    <h3>Review changes</h3>
                    <div>
                      {pending.exchange.scope === "selected"
                        ? "Changes limited to " +
                          pending.exchange.selected +
                          " selected " +
                          (pending.exchange.selected === 1 ? "record" : "records")
                        : "Changes allowed across the whole app"}
                    </div>
                    <small>
                      Nothing saved yet · Expires at{" "}
                      {new Date(pending.expires).toLocaleTimeString()}
                    </small>
                    {pending.changes.map((change, i) => (
                      <Change key={i} change={change} views={views} />
                    ))}
                    <div className="apps-buttons">
                      <button
                        disabled={busy}
                        className="soft-btn"
                        onClick={() => run({ type: "resolve", id: pending.id, approve: false })}
                      >
                        Decline
                      </button>
                      <button
                        disabled={busy}
                        className="primary-btn"
                        onClick={() => run({ type: "resolve", id: pending.id, approve: true })}
                      >
                        Approve changes
                      </button>
                    </div>
                  </section>
                </>
              )}
            </div>
            {(agent || picked.length > 0) && (
              <form
                className="apps-chat-form"
                data-review={pending?.type === "review" && !text}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (busy || stale || !!pending || !text.trim() || !current) return;
                  run(
                    {
                      type: "send",
                      agent,
                      model: current,
                      text,
                      revision: data.settings.revision,
                      selection: picked.map(({ id, revision }) => ({ id, revision })),
                      scope: whole ? "wholeApp" : "selected",
                    },
                    () => {
                      draft("", text);
                      expand(undefined);
                      page([]);
                    },
                  );
                }}
              >
                <strong>Next message</strong>
                {stale && (
                  <p role="alert">
                    Selection changed. Reselect changed records in the list or remove them here.
                    Removing the last allows changes across the app.
                  </p>
                )}
                {picked.length > 0 && (
                  <div className="apps-chips">
                    {picked.map((row) => {
                      const changed = row.stale || row.published !== published;
                      const label =
                        (changed ? "Outdated · " : "") +
                        (row.published === published && row.label ? row.label + " · " : "") +
                        row.view +
                        " · " +
                        rowNumber(row.id) +
                        " · Revision " +
                        row.revision;
                      return (
                        <button
                          type="button"
                          className="soft-btn"
                          aria-label={"Remove " + label}
                          title={row.id}
                          key={row.id}
                          onClick={() => pick(picked.filter((item) => item.id !== row.id))}
                        >
                          <bdi>{label}</bdi>
                          <X />
                        </button>
                      );
                    })}
                  </div>
                )}
                {agent &&
                  (picked.length > 0 ? (
                    <label className="apps-expand">
                      <input
                        type="checkbox"
                        disabled={stale}
                        checked={whole && !stale}
                        onChange={(event) =>
                          expand(event.currentTarget.checked ? picked : undefined)
                        }
                      />
                      Allow changes across the app for this message
                    </label>
                  ) : (
                    <small>Whole app · No records selected</small>
                  ))}
                {agent && (
                  <>
                    <textarea
                      aria-label="Message app agent"
                      placeholder="Ask about this app…"
                      rows={2}
                      value={text}
                      onChange={(e) => {
                        expand(undefined);
                        draft(e.currentTarget.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          e.currentTarget.form?.requestSubmit();
                        }
                      }}
                    />
                    <div className="apps-chat-head">
                      <select
                        aria-label="App agent"
                        value={agent}
                        onChange={(e) => {
                          choose(e.currentTarget.value);
                          select("");
                        }}
                      >
                        {Object.keys(data.agents).map((a) => (
                          <option key={a}>{a}</option>
                        ))}
                      </select>
                      <select
                        aria-label="App model"
                        value={current}
                        onChange={(e) => select(e.currentTarget.value)}
                      >
                        {models.map((m) => (
                          <option key={m}>{m}</option>
                        ))}
                      </select>
                      <button
                        className="primary-btn"
                        aria-label="Send app message"
                        disabled={busy || stale || !!pending || !text.trim() || !current}
                      >
                        <ArrowUp />
                      </button>
                    </div>
                  </>
                )}
              </form>
            )}
          </>
        ))}
    </aside>
  );
}
