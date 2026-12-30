import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, History, MessageCircle, Plus, X } from "lucide-react";
import type {
  AppBuilderAction,
  AppBuilderMessage,
  AppDesign,
  AppField,
  AppReceipt,
  AppRevision,
  AppViewSpec,
} from "@tuki/protocol";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import { useHost } from "../host/host";
import { field, kind, types } from "./NewApp";
import { sampleLayout } from "./Records";
import { usePage, useWrite } from "./requests";
import { changes, describeAction, fieldsFor } from "./design";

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
}>();
export const useBuilderPrompt = editorDrafts<string>();
type DesignWrite = Extract<AppBuilderAction, { type: "save" | "recover" | "restore" | "discard" }>;
function builder<A extends AppBuilderAction>(action: A) {
  return { type: "builder" as const, action };
}

export function AppBuilder({ initial, library, open, setup }: Props) {
  const host = useHost();
  const [receipt, setReceipt] = useState(initial);
  const target = receipt ? { app: receipt.id, revision: receipt.revision } : null;
  const key = target?.app ?? "new";
  const [local, saveLocal, readLocal] = useDesignDraft(key);
  const [message, saveMessage, readMessage, moveMessage] = useBuilderPrompt(key);
  const [thread, setThread] = useState<AppBuilderMessage[]>([]);
  const [panel, show] = useState<"edit" | "chat" | "history" | "none">(
    local || (initial && !message) ? "edit" : "chat",
  );
  const [viewId, select] = useState("");
  const [working, setWorking] = useState("");
  const [hint, setHint] = useState("");
  const write = useWrite();
  const { data, notice } = usePage(builder({ type: "open", target }), (app) => {
    write.clear();
    setHint("");
    setReceipt(app);
    select("");
    show("edit");
  });
  const guard = useDiscard(!!local, true);
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = transcript.current;
    if (list && thread.length) list.scrollTop = list.scrollHeight;
  }, [thread, panel, data?.available]);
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
  const stale = !!local && local.revision !== (target?.revision ?? null);
  const design = stale ? base : (local?.design ?? base);
  const dirty = !!local;
  const busy = write.busy || !!notice || stale;
  const view = design?.views.find((v) => v.id === viewId) ?? design?.views[0];
  function edit(next: AppDesign) {
    setHint("");
    saveLocal(
      JSON.stringify(next) === JSON.stringify(base)
        ? undefined
        : { revision: target?.revision ?? null, design: next, base },
    );
  }
  function ask() {
    if (!message?.trim() || busy || dirty) return;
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
          action: builder({ type: "suggest", target, id, text: message, history }),
        });
        if (active.current !== id || readLocal() !== local) return;
        setThread([...thread.slice(-49), { question: message, answer: reply.answer }]);
        saveMessage(undefined, message);
        if (reply.definition) {
          edit(reply.definition);
          select(reply.definition.views[0]!.id);
        }
      } finally {
        active.current = "";
        setWorking("");
      }
    });
  }
  function submit(action: DesignWrite) {
    void write.run(async () => {
      const result = await remote.request({ type: "apps", action: builder(action) });
      if (!target && readLocal() === local) {
        const followUp = readMessage();
        if (followUp) moveMessage(result.id, followUp);
      }
      saveLocal(undefined, local);
      setReceipt(result);
      if (action.type !== "save") {
        select("");
        show("edit");
        setThread([]);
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
      open({ ...result, draft: false });
    });
  }
  const diff = design && data && !stale ? changes(dirty ? base : data.current, design) : [];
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
              disabled={
                busy ||
                !local.design.name.trim() ||
                local.design.collections.some((c) =>
                  c.fields.some(
                    (f) =>
                      !f.label.trim() ||
                      (f.kind.type === "money" && !/^[A-Z]{3}$/.test(f.kind.currency)),
                  ),
                )
              }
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
              onClick={() => show(panel === "edit" ? "none" : "edit")}
            >
              Edit design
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
        {working && (
          <button
            className="soft-btn"
            onClick={() => {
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
                <h3>Preview</h3>
                <span className="apps-label">Simulated data</span>
              </div>
              <div className="apps-buttons apps-views">
                {design.views.map((v) => (
                  <button
                    key={v.id}
                    className="text-action"
                    aria-pressed={v === view}
                    onClick={() => select(v.id)}
                  >
                    {v.id}
                  </button>
                ))}
              </div>
              <Preview design={design} view={view} />
              {!!diff.length && (
                <details className="apps-diff" open>
                  <summary>
                    {dirty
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
                {data.available
                  ? "The builder can see this design. Your records stay private."
                  : "No verified builder agent is available. You can still edit the design manually."}
              </p>
              {thread.map((item, i) => (
                <div className="apps-exchange" key={i}>
                  <div className="apps-question">{item.question}</div>
                  {item.answer}
                </div>
              ))}
              {working && <span role="status">Preparing a suggestion…</span>}
              {dirty && <p>Save or reset the changes before asking for another suggestion.</p>}
              {!data.available && !design && (
                <button className="soft-btn" onClick={setup}>
                  Start with fields or a template
                </button>
              )}
            </div>
            {data.available && (
              <form
                className="apps-chat-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  ask();
                }}
              >
                <textarea
                  aria-label="Message builder"
                  rows={3}
                  maxLength={12000}
                  value={message ?? ""}
                  onChange={(e) => saveMessage(e.target.value || undefined)}
                  placeholder={design ? "What would you like to change?" : "Describe your app…"}
                />
                <button className="primary-btn" disabled={busy || dirty || !message?.trim()}>
                  Send to builder
                </button>
              </form>
            )}
          </aside>
        )}
        {panel === "edit" && data && design && view && (
          <DesignForm
            design={design}
            current={data.current}
            view={view}
            edit={edit}
            busy={write.busy || stale}
            select={select}
          />
        )}
        {panel === "history" && data && receipt && target && (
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

function Preview({ design, view }: { design: AppDesign; view: AppViewSpec }) {
  const fields = fieldsFor(design, view);
  return (
    <div className="apps-sample">
      {sampleLayout({ ...view, fields })}
      <p>
        Actions · {view.actions.map((a) => describeAction(a, fields)).join(", ") || "Read only"}
      </p>
    </div>
  );
}
function DesignForm({
  design,
  view,
  current,
  edit,
  busy,
  select,
}: {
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
    edit({ ...design, views: design.views.map((v) => (v === view ? { ...v, ...patch } : v)) });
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
        return {
          ...v,
          fields: patch ? v.fields : v.fields.filter((id) => id !== f.id),
          actions: v.actions.filter(
            (a) =>
              a.type !== "toggle" ||
              a.field !== f.id ||
              (!!patch && (patch.kind ?? f.kind).type === "boolean"),
          ),
        };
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
          <select
            value={view.layout}
            onChange={(e) => update({ layout: e.target.value as AppViewSpec["layout"] })}
          >
            <option value="table">Table</option>
            <option value="list">List</option>
            <option value="gallery" disabled={!image}>
              Gallery
            </option>
          </select>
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
          {data.views.map((v) => (
            <div key={v.id}>
              <h3>{v.id}</h3>
              <Preview design={data} view={v} />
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
