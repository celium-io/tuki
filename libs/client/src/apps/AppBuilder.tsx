import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  History,
  MessageCircle,
  Plus,
  Redo2,
  SlidersHorizontal,
  Undo2,
  X,
} from "lucide-react";
import type {
  AppBuilderAction,
  AppBuilderFocus,
  AppBuilderMessage,
  AppDesign,
  AppField,
  AppReceipt,
  AppRevision,
  AppScreen,
  AppViewSpec,
} from "@tuki/protocol";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import { useAppAgent, type Recipient } from "./AppAgent";
import { useHost } from "../host/host";
import { useChats } from "../chat/state";
import { field, kind, types } from "./NewApp";
import { sampleLayout, type PreviewTools } from "./Records";
import { layoutSelect, ViewInspector } from "./VisualDesigner";
import { usePage, useWrite } from "./requests";
import {
  changes,
  designKey,
  describeAction,
  fieldName,
  fieldsFor,
  moved,
  reviseView,
  visualView,
  sizes,
  sizeName,
  screenView,
  orderedFields,
  setScreen,
  reconcileScreens,
} from "./design";

type Props = {
  initial: AppReceipt | null;
  library: () => void;
  setup: () => void;
  open: (screen: AppReceipt & { draft: boolean }) => void;
};
export const useDesignDraft = editorDrafts<{
  revision: number | null;
  design: AppDesign;
  base: AppDesign | null;
  layout?: { view: string; screen: AppScreen };
}>();
export const useBuilderPrompt = editorDrafts<{
  recipient: Recipient;
  text: string;
  focus?: AppBuilderFocus & { revision: number | null };
}>();
type DesignWrite = Extract<AppBuilderAction, { type: "save" | "recover" | "restore" | "discard" }>;
type Conversation = {
  revision: number | null;
  recipient: Recipient;
  messages: AppBuilderMessage[];
};
// A conversation belongs to one viewer, even when the panel closes. Never
// include the transcript in the app definition, backups or another viewer's chat.
export const useConversation = editorDrafts<Conversation>({ warnOnClose: false });
function builder<A extends AppBuilderAction>(action: A) {
  return { type: "builder" as const, action };
}

export function AppBuilder({ initial, library, open, setup }: Props) {
  const host = useHost();
  const [receipt, setReceipt] = useState(initial);
  const target = receipt ? { app: receipt.id, revision: receipt.revision } : null;
  const key = target?.app ?? "new";
  const [local, saveLocal, readLocal] = useDesignDraft(key);
  const [prompt, saveMessage, readMessage, moveMessage] = useBuilderPrompt(key);
  const message = prompt?.text;
  const [saved, remember, , moveConversation] = useConversation(key);
  const revision = target?.revision ?? null;
  const session = saved?.revision === revision ? saved : undefined;
  const thread = session?.messages ?? [];
  const [recipient, choose] = useState(session?.recipient);
  function forget() {
    remember(undefined, saved);
    choose(undefined);
  }
  const resume = local ? local.layout : prompt?.focus;
  const [panel, show] = useState<"edit" | "visual" | "chat" | "history" | "none">(
    local?.layout ? "visual" : local || (initial && !message) ? "edit" : "chat",
  );
  const [picked, pick] = useState(prompt?.focus?.field ?? "");
  const [size, resize] = useState<AppScreen | undefined>(resume?.screen);
  const [before, compare] = useState(false);
  type Step = {
    design: AppDesign | null;
    comparison: AppDesign | null;
    view: string;
    field: string;
    size?: AppScreen;
  };
  const [past, setPast] = useState<Step[]>([]);
  const [future, setFuture] = useState<Step[]>([]);
  const inspector = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  function clearHistory() {
    setPast([]);
    setFuture([]);
    compare(false);
  }
  const [viewId, select] = useState(resume?.view ?? prompt?.focus?.view ?? "");
  const [working, setWorking] = useState("");
  const preview = useChats((s) =>
    working && s.builderPreview?.id === working ? s.builderPreview.definition : undefined,
  );
  const [hint, setHint] = useState("");
  const write = useWrite();
  const { data, notice } = usePage(builder({ type: "open", target }), (app) => {
    write.clear();
    forget();
    setHint("");
    setReceipt(app);
    clearHistory();
    resize(undefined);
    pick("");
    select("");
    show("edit");
  });
  const { agent, model, available, valid, multiple, controls } = useAppAgent(
    data?.agents,
    prompt?.recipient ?? recipient,
    (recipient) => {
      choose(recipient);
      if (prompt) saveMessage({ ...prompt, recipient });
    },
  );
  const guard = useDiscard(!!local, true);
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = transcript.current;
    if (list && (thread.length || working)) list.scrollTop = list.scrollHeight;
  }, [thread, panel, available, working, preview]);
  const active = useRef("");
  const remote = host.platform.remote;
  useEffect(
    () => () => {
      const id = active.current;
      active.current = "";
      if (id)
        void remote
          .request({ type: "apps", action: builder({ type: "stop", id }) })
          .catch(() => {});
    },
    [remote],
  );
  const base = data?.draft ?? data?.current ?? null;
  const stale = !!local && local.revision !== revision;
  const design = stale ? base : (preview ?? local?.design ?? base);
  const dirty = !!local;
  const localBusy = write.busy || stale || !data;
  const busy = localBusy || !!notice;
  const view = design?.views.find((v) => v.id === viewId) ?? design?.views[0];
  const rendered =
    view && design ? screenView({ ...view, fields: fieldsFor(design, view) }, size) : undefined;
  const visible = rendered?.fields ?? [];
  // Browsing a different view must not silently retarget an unsent request.
  const focus = prompt?.focus;
  const fieldId = panel === "chat" && prompt ? focus?.field : picked;
  const candidate = visible.find((f) => f.id === fieldId);
  const invalidFocus =
    !!prompt &&
    (focus?.screen !== size ||
      (!!focus &&
        (focus.revision !== revision || focus.view !== view?.id || (!!focus.field && !candidate))));
  const selected = panel === "chat" && invalidFocus ? undefined : candidate;
  function selection(field: string) {
    return (field || size) && view
      ? { view: view.id, field: field || undefined, screen: size, revision }
      : undefined;
  }
  function selectForChat(field: string) {
    pick(field);
    if (prompt) saveMessage({ ...prompt, focus: selection(field) });
  }
  // A new app has no saved baseline. Keep the design from before the last
  // proposal across manual edits, undo, redo and reopening this panel.
  const comparison = base ?? local?.base ?? null;
  const previous = comparison?.views.find((v) => v.id === view?.id);
  const original =
    comparison && previous && dirty && panel === "chat"
      ? screenView({ ...previous, fields: fieldsFor(comparison, previous) }, size)
      : undefined;
  const snapshot: Step = { design, comparison, view: view?.id ?? "", field: picked, size };
  function apply(next: AppDesign | null, step = snapshot) {
    setHint("");
    compare(false);
    saveLocal(
      !next || designKey(next) === designKey(base)
        ? undefined
        : {
            revision,
            design: next,
            base: step.comparison,
            layout: step.size ? { view: step.view, screen: step.size } : undefined,
          },
    );
  }
  function edit(next: AppDesign, id?: string, original = comparison) {
    if (localBusy) return;
    setPast([...past.slice(-49), snapshot]);
    setFuture([]);
    apply(
      { ...next, views: next.views.map((v) => reconcileScreens(next, v)) },
      {
        ...snapshot,
        comparison: original,
      },
    );
    if (id) {
      select(id);
      pick("");
    }
  }
  function travel(undo: boolean) {
    const step = (undo ? past : future).at(-1);
    if (!step || localBusy) return;
    setPast(undo ? past.slice(0, -1) : [...past, snapshot]);
    setFuture(undo ? [...future, snapshot] : future.slice(0, -1));
    apply(step.design, step);
    resize(step.size);
    select(step.view);
    pick(step.field);
    if (!step.design) show("chat");
    else if (step.size && (panel === "edit" || panel === "history")) show("visual");
    else if (panel === "history") show("edit");
  }
  function arrange(id: string) {
    pick(id);
    show("visual");
    compare(false);
    requestAnimationFrame(() => inspector.current?.focus());
  }
  function customize(screen?: AppScreen) {
    resize(screen);
    arrange("");
  }
  const tools: PreviewTools | undefined =
    design && view && !localBusy && !before
      ? {
          selected: selected?.id,
          changed: original
            ? new Set(
                visible
                  .filter(
                    (field, i) =>
                      original.layout !== rendered?.layout ||
                      designKey(original.fields[i] ?? null) !== designKey(field) ||
                      (field.kind.type === "image" &&
                        original.appearance?.imageSize !== rendered?.appearance?.imageSize),
                  )
                  .map((f) => f.id),
              )
            : undefined,
          pick: panel === "chat" ? selectForChat : arrange,
          move(from, to) {
            if (size) {
              const ids = orderedFields({ ...view, fields: fieldsFor(design, view) }, size).map(
                (f) => f.id,
              );
              const order = moved(ids, ids.indexOf(from), ids.indexOf(to));
              edit({
                ...design,
                views: design.views.map((v) =>
                  v === view ? setScreen(v, size, { ...v[size], order }) : v,
                ),
              });
              arrange(from);
              return;
            }
            const visual = visualView(design, view);
            const fields = moved(
              visual.fields,
              visual.fields.indexOf(from),
              visual.fields.indexOf(to),
            );
            edit({
              ...design,
              views: design.views.map((v) => (v === view ? { ...visual, fields } : v)),
            });
            arrange(from);
          },
        }
      : undefined;
  const incomplete =
    !!local &&
    (!local.design.name.trim() ||
      local.design.views.some((v) => v.appearance?.sections.some((s) => !s.title.trim())) ||
      local.design.collections.some((c) =>
        c.fields.some(
          (f) =>
            !f.label.trim() || (f.kind.type === "money" && !/^[A-Z]{3}$/.test(f.kind.currency)),
        ),
      ));
  const canAsk = valid && !busy && !before && !incomplete && !invalidFocus && !!message?.trim();
  function ask() {
    if (!canAsk || !message) return;
    const id = crypto.randomUUID();
    active.current = id;
    setWorking(id);
    setHint("");
    void write.run(async () => {
      try {
        const history: AppBuilderMessage[] = [];
        for (const item of thread.slice(-10).reverse()) {
          if (new TextEncoder().encode(JSON.stringify([item, ...history])).length > 10000) break;
          history.unshift(item);
        }
        const reply = await remote.request({
          type: "apps",
          action: builder({
            type: "suggest",
            agent,
            model,
            target,
            definition: local?.design,
            id,
            text: message,
            history,
            ...((selected || size) && view
              ? { focus: { view: view.id, field: selected?.id, screen: size } }
              : {}),
          }),
        });
        if (active.current !== id || readLocal() !== local) return;
        const context =
          (size ? sizeName[size] + " · " + (selected ? "" : view!.id + " — ") : "") +
          (selected && view ? view.id + " · " + fieldName(selected, visible) + " — " : "");
        remember(
          {
            revision,
            recipient: { agent, model },
            messages: [...thread.slice(-49), { question: context + message, answer: reply.answer }],
          },
          saved,
        );
        saveMessage(undefined, prompt);
        if (reply.definition) {
          edit(reply.definition, undefined, base ?? design);
          if (!reply.definition.views.some((v) => v.id === view?.id)) {
            select(reply.definition.views[0]!.id);
            pick("");
          }
        }
      } finally {
        active.current = "";
        setWorking("");
        if (host.chats.getState().builderPreview?.id === id)
          host.chats.setState({ builderPreview: undefined });
      }
    });
  }
  function submit(action: DesignWrite) {
    if (dirty && action.type !== "save") return;
    void write.run(async () => {
      const result = await remote.request({ type: "apps", action: builder(action) });
      if (!target && readLocal() === local) {
        const followUp = readMessage();
        if (followUp) moveMessage(result.id, followUp);
      }
      saveLocal(undefined, local);
      if (action.type === "save" && session) {
        const updated = { ...session, revision: result.revision };
        remember(updated, session);
        if (!target) moveConversation(result.id, updated);
      }
      clearHistory();
      setReceipt(result);
      if (action.type !== "save") {
        resize(undefined);
        pick("");
        select("");
        show("edit");
        forget();
      }
      setHint(
        action.type === "restore"
          ? "Restored as version " + result.published
          : action.type === "discard"
            ? "Draft discarded"
            : action.type === "recover"
              ? "Draft recovered"
              : "Draft saved",
      );
    });
  }
  function publish() {
    if (!target || dirty) return;
    void write.run(async () => {
      const result = await remote.request({
        type: "apps",
        action: { type: "publish", ...target },
      });
      forget();
      open({ ...result, draft: false });
    });
  }
  const diff =
    design && data && !stale
      ? changes(preview ? (local?.design ?? base) : dirty ? comparison : data.current, design)
      : [];
  return (
    <>
      {guard.dialog}
      <div className="apps-bar">
        <button className="text-action" disabled={write.busy} onClick={library}>
          <ArrowLeft />
          All apps
        </button>
        {receipt?.published != null && (
          <button
            className="soft-btn"
            disabled={write.busy}
            onClick={() => open({ ...receipt, draft: false })}
          >
            View published app
          </button>
        )}
      </div>
      <div className="apps-bar">
        <h2 dir="auto">{design?.name || (receipt ? "App design" : "Describe your app")}</h2>
        <span className="apps-label">
          {dirty
            ? "Unsaved changes"
            : data?.draft
              ? "Draft"
              : !receipt
                ? "New app"
                : receipt.published === null
                  ? "Draft"
                  : "Version " + receipt.published}
        </span>
        <div className="apps-buttons">
          {local && (
            <button
              className="text-action"
              disabled={write.busy}
              onClick={() =>
                guard.confirm(() => {
                  saveLocal(undefined, local);
                  forget();
                  clearHistory();
                  resize(undefined);
                  pick("");
                  write.clear();
                  select("");
                })
              }
            >
              Reset changes
            </button>
          )}
          {local && (
            <button
              className="primary-btn"
              disabled={busy || before || incomplete}
              onClick={() => submit({ type: "save", target, definition: local.design })}
            >
              Save draft
            </button>
          )}
          {!dirty && data?.draft && (
            <button disabled={busy} className="primary-btn" onClick={publish}>
              Publish app
            </button>
          )}
        </div>
      </div>
      {notice}
      {write.error && <p role="alert">{write.error}</p>}
      {local && (stale || !data) && (
        <div className="apps-form">
          <label>
            Unsaved design changes
            <textarea readOnly rows={3} value={changes(local.base, local.design).join("\n")} />
          </label>
          <p>
            {stale && data && "The preview shows the latest design. "}Copy your edits before
            resetting them.
          </p>
          <details className="apps-diff">
            <summary>Full unsaved design</summary>
            <label>
              Design JSON
              <textarea readOnly rows={6} value={JSON.stringify(local.design, null, 2)} />
            </label>
          </details>
        </div>
      )}
      {hint && <p role="status">{hint}</p>}
      <div className="apps-bar apps-views">
        <div className="apps-buttons">
          {design && (
            <button
              className="text-action"
              aria-pressed={panel === "edit"}
              disabled={write.busy}
              onClick={() => {
                resize(undefined);
                show(panel === "edit" ? "none" : "edit");
              }}
            >
              Edit design
            </button>
          )}
          {design && data && (
            <button
              className="text-action"
              aria-pressed={panel === "visual"}
              disabled={localBusy}
              onClick={() =>
                panel === "visual" ? show("none") : arrange(selected?.id ?? visible[0]!.id)
              }
            >
              <SlidersHorizontal />
              Arrange
            </button>
          )}
          <button
            className="text-action"
            aria-pressed={panel === "chat"}
            onClick={() => show(panel === "chat" ? "none" : "chat")}
          >
            <MessageCircle />
            Builder chat
          </button>
          {target && (
            <button
              className="text-action"
              disabled={dirty || write.busy}
              aria-pressed={panel === "history"}
              onClick={() => show(panel === "history" ? "none" : "history")}
            >
              <History />
              History
            </button>
          )}
        </div>
        {data && !stale && (!!past.length || !!future.length) && (
          <div className="apps-buttons">
            <button
              className="text-action"
              disabled={localBusy || !past.length}
              onClick={() => travel(true)}
            >
              <Undo2 />
              Undo
            </button>
            <button
              className="text-action"
              disabled={localBusy || !future.length}
              onClick={() => travel(false)}
            >
              <Redo2 />
              Redo
            </button>
          </div>
        )}
        {working && (
          <button
            className="soft-btn"
            onClick={() => {
              active.current = "";
              setWorking("");
              void remote
                .request({ type: "apps", action: builder({ type: "stop", id: working }) })
                .catch(() => setHint("This request has already ended."));
            }}
          >
            Stop builder
          </button>
        )}
      </div>
      <div className="apps-builder" data-panel={panel}>
        <div className="apps-main">
          {design && view ? (
            <>
              <div className="apps-bar">
                <h3>{before ? "Original preview" : preview ? "Live preview" : "Preview"}</h3>
                {dirty && !stale && previous && !working && (
                  <button
                    className="soft-btn"
                    aria-pressed={before}
                    onClick={() => compare(!before)}
                  >
                    {before ? "Show changes" : "Show original"}
                  </button>
                )}
                <span className="apps-label">Simulated data</span>
              </div>
              <div className="apps-buttons apps-views">
                {design.views.map((v) => (
                  <button
                    key={v.id}
                    className="text-action"
                    aria-pressed={v === view}
                    disabled={write.busy}
                    onClick={() => {
                      select(v.id);
                      pick("");
                      compare(false);
                    }}
                  >
                    {v.id}
                  </button>
                ))}
              </div>
              {(size || sizes.some((s) => view[s] || previous?.[s])) && (
                <ScreenPicker size={size} change={customize} busy={localBusy} />
              )}
              {before && previous && comparison ? (
                <Preview design={comparison} view={previous} size={size} />
              ) : (
                <Preview design={design} view={view} tools={tools} size={size} />
              )}
              {!!diff.length && (
                <details className="apps-diff" open>
                  <summary>
                    {dirty || preview
                      ? "Proposed changes"
                      : data?.current
                        ? "Changes since publication"
                        : "Draft contents"}
                  </summary>
                  <ul>
                    {diff.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          ) : (
            <div className="apps-empty">
              <h3>Preview your app here</h3>
              <p>Describe what you want to keep track of. Sample records stay out of your app.</p>
            </div>
          )}
        </div>
        {panel === "chat" && data && (
          <aside className="apps-chat" aria-label="Builder chat">
            <div className="apps-chat-head">
              <h3>Builder chat</h3>
              {!!thread.length && (
                <button className="text-action" disabled={write.busy} onClick={forget}>
                  Clear chat
                </button>
              )}
              {design && (
                <button
                  className="text-action"
                  aria-label="Close builder chat"
                  onClick={() => show("none")}
                >
                  <X />
                </button>
              )}
            </div>
            <div className="apps-transcript" ref={transcript}>
              <p>
                {available
                  ? "The builder can see this design. Your records stay private."
                  : "No verified builder agent is available. You can still edit the design manually."}
              </p>
              {thread.map((item, i) => (
                <div className="apps-exchange" key={i}>
                  <div className="apps-question">{item.question}</div>
                  {item.answer}
                </div>
              ))}
              {working && (
                <span role="status">
                  {preview ? "Previewing changes…" : "Preparing a suggestion…"}
                </span>
              )}
              {incomplete && <p>Complete the missing design details before asking the builder.</p>}
              {!available && !design && (
                <button className="soft-btn" onClick={setup}>
                  Start with fields or a template
                </button>
              )}
            </div>
            {(selected || size || invalidFocus) && (
              <div className="apps-bar">
                {!invalidFocus ? (
                  <span>
                    Selected · {view?.id}
                    {size && " / " + sizeName[size]}
                    {selected && " / " + fieldName(selected, visible)}
                  </span>
                ) : size || focus?.screen ? (
                  <span role="status">
                    The layout selection changed. Choose Ask builder again or clear the selection.
                  </span>
                ) : (
                  <span role="status">Select the field again or clear the selection.</span>
                )}
                <button
                  className="text-action"
                  disabled={write.busy}
                  aria-label="Clear builder selection"
                  onClick={() => {
                    resize(undefined);
                    pick("");
                    if (prompt) saveMessage({ text: prompt.text, recipient: prompt.recipient });
                  }}
                >
                  <X />
                </button>
              </div>
            )}
            {available && (
              <form
                className="apps-chat-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  ask();
                }}
              >
                <textarea
                  ref={composer}
                  aria-label="Message builder"
                  rows={3}
                  maxLength={12000}
                  value={message ?? ""}
                  onChange={(e) => {
                    const text = e.target.value;
                    if (!text) {
                      pick(selected?.id ?? "");
                      saveMessage(undefined);
                    } else {
                      saveMessage({
                        text,
                        recipient: { agent, model },
                        focus: prompt ? focus : selection(selected?.id ?? ""),
                      });
                    }
                  }}
                  placeholder={design ? "What would you like to change?" : "Describe your app…"}
                />
                {(!valid || multiple) && (
                  <div className="apps-chat-head">{controls("Builder", busy)}</div>
                )}
                {!valid && <small>Choose an available agent and model.</small>}
                <button
                  className="primary-btn"
                  title={valid ? "Send to " + agent + " / " + model : undefined}
                  disabled={!canAsk}
                >
                  Send to builder
                </button>
              </form>
            )}
          </aside>
        )}
        {panel === "visual" && data && design && view && (
          <div ref={inspector} className="apps-inspector" tabIndex={-1}>
            <ViewInspector
              key={JSON.stringify([view.id, size])}
              screen={size}
              customize={customize}
              design={design}
              view={view}
              field={picked}
              pick={pick}
              edit={edit}
              busy={localBusy}
              ask={(id) => {
                selectForChat(id);
                show("chat");
                requestAnimationFrame(() => composer.current?.focus());
              }}
            />
          </div>
        )}
        {panel === "edit" && data && design && view && (
          <DesignForm
            customize={customize}
            design={design}
            current={data.current}
            view={view}
            edit={edit}
            busy={localBusy}
            select={(id) => {
              select(id);
              pick("");
            }}
          />
        )}
        {panel === "history" && !dirty && data && receipt && target && (
          <HistoryPanel
            receipt={receipt}
            target={target}
            draft={!!data?.draft}
            busy={busy}
            submit={submit}
          />
        )}
      </div>
    </>
  );
}

function ScreenPicker({
  size,
  change,
  busy,
}: {
  size?: AppScreen;
  change: (size?: AppScreen) => void;
  busy: boolean;
}) {
  return (
    <div className="apps-buttons apps-views" role="group" aria-label="Preview layout">
      <button className="text-action" aria-pressed={!size} disabled={busy} onClick={() => change()}>
        Shared
      </button>
      {sizes.map((s) => (
        <button
          key={s}
          className="text-action"
          aria-pressed={size === s}
          disabled={busy}
          onClick={() => change(s)}
        >
          {sizeName[s]}
        </button>
      ))}
    </div>
  );
}

function Preview({
  design,
  view,
  tools,
  size,
}: {
  design: AppDesign;
  view: AppViewSpec;
  tools?: PreviewTools;
  size?: AppScreen;
}) {
  const fields = fieldsFor(design, view);
  return (
    <div className="apps-sample" data-size={size}>
      {size ? (
        <div className="apps-preview-width">
          {sampleLayout(screenView({ ...view, fields }, size), tools)}
        </div>
      ) : (
        sampleLayout({ ...view, fields }, tools)
      )}
      <p>
        Actions · {view.actions.map((a) => describeAction(a, fields)).join(", ") || "Read only"}
      </p>
    </div>
  );
}
function DesignForm({
  customize,
  design,
  view,
  current,
  edit,
  busy,
  select,
}: {
  customize: (screen: AppScreen) => void;
  design: AppDesign;
  view: AppViewSpec;
  current: AppDesign | null;
  edit: (design: AppDesign) => void;
  busy: boolean;
  select: (id: string) => void;
}) {
  const collection = design.collections.find((c) => c.id === view.collection)!;
  const published = current?.collections.find((c) => c.id === view.collection);
  function update(patch: Partial<AppViewSpec>) {
    edit({ ...design, views: design.views.map((v) => (v === view ? reviseView(v, patch) : v)) });
  }
  function changeField(f: AppField, patch: Partial<AppField> | null) {
    const fields = patch
      ? collection.fields.map((old) => (old === f ? { ...f, ...patch } : old))
      : collection.fields.filter((old) => old !== f);
    edit({
      ...design,
      collections: design.collections.map((c) => (c === collection ? { ...c, fields } : c)),
      views: design.views.map((v) => {
        if (v.collection !== collection.id) return v;
        return reviseView(v, {
          fields: patch ? v.fields : v.fields.filter((id) => id !== f.id),
          actions: v.actions.filter(
            (a) =>
              a.type !== "toggle" ||
              a.field !== f.id ||
              (!!patch && (patch.kind ?? f.kind).type === "boolean"),
          ),
        });
      }),
    });
  }
  function add() {
    const next = field("");
    edit({
      ...design,
      collections: design.collections.map((c) =>
        c === collection ? { ...c, fields: [...c.fields, next] } : c,
      ),
      views: design.views.map((v) => (v === view ? { ...v, fields: [...v.fields, next.id] } : v)),
    });
  }
  const image = fieldsFor(design, view).some((f) => f.kind.type === "image");
  const ordered = [
    ...fieldsFor(design, view),
    ...collection.fields.filter((f) => !view.fields.includes(f.id)),
  ];
  return (
    <div className="apps-form apps-design">
      <fieldset disabled={busy}>
        <label>
          App name
          <input
            value={design.name}
            maxLength={80}
            dir="auto"
            onChange={(e) => edit({ ...design, name: e.target.value })}
          />
        </label>
        <label>
          Opening view
          <select
            value={design.views[0]!.id}
            onChange={(e) => {
              const first = design.views.find((v) => v.id === e.target.value)!;
              edit({ ...design, views: [first, ...design.views.filter((v) => v !== first)] });
              select(first.id);
            }}
          >
            {design.views.map((v) => (
              <option key={v.id}>{v.id}</option>
            ))}
          </select>
        </label>
        <label>
          Layout for {view.id}
          {layoutSelect(view, image, customize, (layout) => update({ layout }))}
        </label>
        {!image && <small>Show an artwork field to use Gallery.</small>}
        <div className="apps-bar">
          <h3>Fields in {view.id}</h3>
          <button className="soft-btn" disabled={collection.fields.length >= 64} onClick={add}>
            <Plus />
            Add field
          </button>
        </div>
        {ordered.map((f, index) => {
          const visible = view.fields.includes(f.id);
          const fixed = published?.fields.some((old) => old.id === f.id);
          const lastImage =
            f.kind.type === "image" &&
            design.views.some(
              (v) =>
                v.collection === collection.id &&
                v.layout === "gallery" &&
                v.fields.includes(f.id) &&
                !collection.fields.some(
                  (other) =>
                    other !== f && other.kind.type === "image" && v.fields.includes(other.id),
                ),
            );
          const canRemove =
            !fixed &&
            !lastImage &&
            collection.fields.length > 1 &&
            !design.views.some(
              (v) =>
                v.collection === collection.id && v.fields.length === 1 && v.fields.includes(f.id),
            );
          const label = f.label || "Field " + (index + 1);
          return (
            <div className="apps-design-field" key={f.id}>
              <div className="apps-field">
                <input
                  aria-label={"Field " + (index + 1)}
                  dir="auto"
                  maxLength={80}
                  value={f.label}
                  placeholder="Field name"
                  onChange={(e) => changeField(f, { label: e.target.value })}
                />
                {fixed || f.kind.type === "references" ? (
                  <small>
                    {f.kind.type === "money"
                      ? f.kind.currency
                      : f.kind.type === "references"
                        ? "Links"
                        : types[f.kind.type]}
                    {f.required ? " · Required" : ""}
                  </small>
                ) : (
                  <select
                    aria-label={"Type of " + label}
                    disabled={lastImage}
                    value={f.kind.type}
                    onChange={(e) =>
                      changeField(f, { kind: kind(e.target.value as keyof typeof types) })
                    }
                  >
                    {Object.entries(types).map(([k, t]) => (
                      <option key={k} value={k}>
                        {t}
                      </option>
                    ))}
                  </select>
                )}
                {!fixed && f.kind.type === "money" && (
                  <input
                    aria-label={"Currency for " + label}
                    className="apps-currency"
                    maxLength={3}
                    value={f.kind.currency}
                    onChange={(e) =>
                      changeField(f, {
                        kind: { type: "money", currency: e.target.value.toUpperCase() },
                      })
                    }
                  />
                )}
              </div>
              <div className="apps-buttons">
                <label className="apps-check">
                  <input
                    type="checkbox"
                    checked={visible}
                    aria-label={"Show " + label}
                    disabled={
                      visible &&
                      (view.fields.length === 1 ||
                        (lastImage && view.layout === "gallery") ||
                        (f.required && view.actions.some((a) => a.type === "create")))
                    }
                    onChange={() =>
                      update({
                        fields: visible
                          ? view.fields.filter((id) => id !== f.id)
                          : [...view.fields, f.id],
                        actions: view.actions.filter(
                          (a) => a.type !== "toggle" || a.field !== f.id,
                        ),
                      })
                    }
                  />
                  Show
                </label>
                {visible && index > 0 && (
                  <button
                    className="text-action"
                    aria-label={"Move up " + label}
                    onClick={() => {
                      const ids = [...view.fields];
                      ids.splice(index, 1);
                      ids.splice(index - 1, 0, f.id);
                      update({ fields: ids });
                    }}
                  >
                    <ArrowUp />
                    Move up
                  </button>
                )}
                {visible && f.kind.type === "boolean" && (
                  <label className="apps-check">
                    <input
                      type="checkbox"
                      aria-label={"Quick toggle for " + label}
                      checked={view.actions.some((a) => a.type === "toggle" && a.field === f.id)}
                      onChange={(e) =>
                        update({
                          actions: e.target.checked
                            ? [...view.actions, { type: "toggle", field: f.id }]
                            : view.actions.filter((a) => a.type !== "toggle" || a.field !== f.id),
                        })
                      }
                    />
                    Quick toggle
                  </label>
                )}
                {canRemove && (
                  <button
                    className="text-action"
                    aria-label={"Remove " + label}
                    onClick={() => changeField(f, null)}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          );
        })}
        <h3>Record actions</h3>
        {(["create", "edit", "delete"] as const).map((type) => {
          const label =
            type === "create"
              ? "Add records"
              : type === "edit"
                ? "Edit records"
                : "Move records to bin";
          const checked = view.actions.some((a) => a.type === type);
          const missing =
            type === "create" &&
            collection.fields.some((f) => f.required && !view.fields.includes(f.id));
          return (
            <label className="apps-check" key={type}>
              <input
                type="checkbox"
                checked={checked}
                disabled={missing}
                onChange={() =>
                  update({
                    actions: checked
                      ? view.actions.filter(
                          (a) => a.type !== type && !(type === "delete" && a.type === "purge"),
                        )
                      : [...view.actions, { type }],
                  })
                }
              />
              {label}
              {missing ? " (show required fields first)" : ""}
            </label>
          );
        })}
        <small>
          Labels apply to all views. Hiding a field keeps its values. Published field types stay
          fixed.
        </small>
      </fieldset>
    </div>
  );
}

function HistoryPanel({
  target,
  receipt,
  draft,
  submit,
  busy,
}: {
  target: AppRevision;
  receipt: AppReceipt;
  draft: boolean;
  submit: (action: DesignWrite) => void;
  busy: boolean;
}) {
  const [pages, setPages] = useState<number[]>([]);
  const [choice, choose] =
    useState<Extract<AppBuilderAction, { type: "recover" | "restore" | "discard" }>>();
  const { data, notice } = usePage(
    builder({ type: "history", target, before: pages.at(-1) ?? null }),
  );
  return (
    <aside className="apps-design" aria-label="History">
      {notice}
      {choice ? (
        <div>
          {choice.type === "restore" ? (
            <VersionPreview action={choice} submit={submit} busy={busy || !!notice} />
          ) : (
            <>
              <p>
                {choice.type === "discard"
                  ? "Discard the draft and keep the published app?"
                  : "Recover draft " +
                    choice.checkpoint +
                    "? Your current draft will remain in history."}
              </p>
              <button
                className="primary-btn"
                disabled={busy || !!notice}
                onClick={() => submit(choice)}
              >
                {choice.type === "discard" ? "Confirm discard" : "Recover draft"}
              </button>
            </>
          )}
          <button className="text-action" disabled={busy} onClick={() => choose(undefined)}>
            Cancel
          </button>
        </div>
      ) : (
        data && (
          <>
            <h3>Draft history</h3>
            {draft && receipt.published != null && (
              <button className="text-action" onClick={() => choose({ type: "discard", target })}>
                Discard draft
              </button>
            )}
            {!data.drafts.length && <p>No earlier drafts.</p>}
            {data.drafts.map((d) => (
              <div key={d.revision} className="apps-library-row">
                <span>
                  {d.name} · Draft {d.revision}
                </span>
                <button
                  className="soft-btn"
                  onClick={() => choose({ type: "recover", target, checkpoint: d.revision })}
                >
                  Recover
                </button>
              </div>
            ))}
            <h3>Published versions</h3>
            {draft && <p>Publish or discard the draft before restoring a version.</p>}
            {!data.versions.length && <p>No published versions.</p>}
            {data.versions.map((v) => (
              <div key={v.version} className="apps-library-row">
                <div>
                  Version {v.version}
                  <small>{new Date(v.created).toLocaleDateString()}</small>
                </div>
                {receipt.published === v.version ? (
                  <span>Current</span>
                ) : (
                  <button
                    className="soft-btn"
                    disabled={draft}
                    onClick={() => choose({ type: "restore", target, version: v.version })}
                  >
                    Review version {v.version}
                  </button>
                )}
              </div>
            ))}
            {!!pages.length && (
              <button className="text-action" onClick={() => setPages(pages.slice(0, -1))}>
                Newer versions
              </button>
            )}
            {data.versions.length === 50 && data.versions[49]!.version > 1 && (
              <button
                className="text-action"
                onClick={() => setPages([...pages, data.versions[49]!.version])}
              >
                Older versions
              </button>
            )}
          </>
        )
      )}
    </aside>
  );
}

function VersionPreview({
  action,
  submit,
  busy,
}: {
  action: Extract<AppBuilderAction, { type: "restore" }>;
  submit: (action: DesignWrite) => void;
  busy: boolean;
}) {
  const { data, notice } = usePage(builder({ ...action, type: "previewVersion" }));
  const [size, resize] = useState<AppScreen>();
  return (
    <>
      {notice}
      {data && (
        <>
          <h3>
            {data.name} · Version {action.version}
          </h3>
          <p>
            Restore this layout as a new published version? All records and newer fields stay in the
            app.
          </p>
          <small>Simulated data</small>
          {data.views.some((v) => sizes.some((s) => v[s])) && (
            <ScreenPicker size={size} change={resize} busy={busy} />
          )}
          {data.views.map((v) => (
            <div key={v.id}>
              <h3>{v.id}</h3>
              <Preview design={data} view={v} size={size} />
            </div>
          ))}
          <button
            className="primary-btn"
            disabled={busy || !!notice}
            onClick={() => submit(action)}
          >
            Restore as new version
          </button>
        </>
      )}
    </>
  );
}
