import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fieldName, screenFor, screenView } from "./design";
import * as Dialog from "@radix-ui/react-dialog";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import {
  Boxes,
  Coffee,
  Heart,
  Image,
  Leaf,
  Mountain,
  Pencil,
  Plus,
  RotateCcw,
  ShoppingBag,
  Sun,
  Trash2,
} from "lucide-react";
import type { AppField, AppRecords, AppRow, AppRowKey, AppSummary, AppView } from "@tuki/protocol";
import { markChanged, recordLabel, rowNumber, type Picked } from "./recordLabel";
import { useHost } from "../host/host";
import { usePage, useWrite } from "./requests";
import { edit, formatAmount, recordReferences } from "./values";

const artwork = { Mountain, Leaf, Sun, Coffee, ShoppingBag, Boxes };
function picture(id: string) {
  const Icon = Object.hasOwn(artwork, id) ? artwork[id as keyof typeof artwork] : Image;
  return (
    <span className="apps-art" data-art={id}>
      <Icon aria-label={id || "No artwork"} role="img" />
    </span>
  );
}

function key(row: AppRow): AppRowKey {
  return { id: row.id, revision: row.revision };
}

type Draft = {
  app: string;
  published: number;
  view: string;
  collection: string;
  row?: AppRowKey;
  context: { id: string; text: string }[];
  changes: Map<string, { label: string; value: string | boolean }>;
};
const useRecordDraft = editorDrafts<Draft>();
// A form can reopen while its original request still owns the save.
const usePendingSave = editorDrafts<true>();

function initial(field: AppField, row?: AppRow) {
  const value = row && Object.hasOwn(row.fields, field.id) ? row.fields[field.id] : undefined;
  if (field.kind.type === "boolean") return value === true;
  if (field.kind.type === "money" && typeof value === "number") return formatAmount(value);
  return Array.isArray(value) ? value.join(", ") : String(value ?? "").replace(/\r\n?/g, "\n");
}

// Keep only short hints from the form the user reviewed, never a whole row.
function reviewedText(view: AppView, row?: AppRow) {
  const hints: Draft["context"] = [];
  if (!row) return hints;
  for (const field of view.fields) {
    if (field.kind.type !== "text") continue;
    const value = String(initial(field, row)).trim();
    if (!value) continue;
    const text = (field === view.fields[0] ? value : field.label + " " + value)
      .replace(/\p{Bidi_Control}/gu, "")
      .replace(/\s+/g, " ");
    hints.push({ id: field.id, text: text.length > 64 ? text.slice(0, 63) + "…" : text });
    if (hints.length === 2) break;
  }
  return hints;
}

function rowLabel(row: AppRowKey, reference = row.id) {
  return "Row #" + reference + " · Revision " + row.revision;
}

function identity(draft: Draft, view: AppView, reference?: string) {
  const visible = draft.context.filter(
    ({ id }) =>
      draft.collection === view.collection && view.fields.some((field) => field.id === id),
  );
  const description = draft.row ? visible.map(({ text }) => text).join(" · ") : "New record";
  const source = [
    draft.row && rowLabel(draft.row, reference),
    draft.view,
    "App version " + draft.published,
  ]
    .filter(Boolean)
    .join(" · ");
  return { description, source, target: description ? description + " · " + source : source };
}

function UnsentRecords({
  drafts,
  references,
  view,
  items,
  trash,
}: {
  drafts: ReturnType<typeof useRecordDraft.useAll>;
  references: Map<string, string>;
  view: AppView;
  items?: AppRow[];
  trash: boolean;
}) {
  const guard = useDiscard(false);
  return (
    <>
      {guard.dialog}
      {drafts.map(({ key, value, discard }) => {
        const { description, source, target } = identity(
          value,
          view,
          value.row && references.get(value.row.id),
        );
        const present =
          value.collection === view.collection && items?.some((row) => row.id === value.row?.id);
        return (
          <details key={key} className="apps-diff">
            <summary>
              Unsaved record
              {description && (
                <>
                  {" "}
                  · <bdi>{description}</bdi>
                </>
              )}
              <small title={value.row?.id}>
                {source}
                {value.row && items && (!present ? " · Not on this page" : trash && " · In bin")}
              </small>
            </summary>
            <p>
              Only in this window. Reopen the same form to continue. If it changed, copy your edits
              into the latest record.
            </p>
            <div className="apps-form">
              {Array.from(value.changes, ([id, change]) => (
                <label key={id}>
                  {change.label}
                  <textarea
                    readOnly
                    rows={2}
                    dir="auto"
                    value={
                      change.value === true
                        ? "Yes"
                        : change.value === false
                          ? "No"
                          : change.value || "(cleared)"
                    }
                  />
                </label>
              ))}
            </div>
            <button
              className="text-action"
              type="button"
              onClick={() => guard.confirm(discard, true, target)}
            >
              Discard record edits
            </button>
          </details>
        );
      })}
    </>
  );
}

type Props = {
  openLatest?: (app: AppSummary) => void;
  app: string;
  published: number;
  view: AppView;
  unavailable?: ReactNode;
  selection?: {
    picked: Picked[];
    pick: (rows: Picked[], reason?: "invalidate") => void;
    collection?: string;
  };
};
export function Records({ app, published, view, unavailable, selection, openLatest }: Props) {
  const bar = useRef<HTMLDivElement>(null);
  const [screen, setScreen] = useState<ReturnType<typeof screenFor>>();
  const adaptive = !!(view.desktop || view.tablet || view.phone);
  useLayoutEffect(() => {
    if (!adaptive) return;
    const pane = bar.current!.parentElement!;
    const measure = (width: number) => {
      if (width > 0) setScreen(screenFor(width));
    };
    measure(pane.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => measure(entry!.contentRect.width));
    observer.observe(pane);
    return () => observer.disconnect();
  }, [adaptive]);
  const display = screenView(view, screen);
  const [trash, showBin] = useState(false);
  const [pages, setPages] = useState<AppRowKey[]>([]);
  const [editing, setEditing] = useState<AppRow | "new">();
  const drafts = useRecordDraft.useAll(!editing).filter(({ value }) => value.app === app);
  const references = recordReferences(
    drafts.flatMap(({ value }) =>
      value.collection === view.collection && value.row ? [value.row.id] : [],
    ),
  );
  const target = { app, published, view: view.id };
  const host = useHost();
  const { data, notice } = usePage(
    {
      type: "records",
      target,
      change: { type: "list", trash, after: pages.at(-1) ?? null },
    },
    openLatest,
  );
  useLayoutEffect(() => {
    if (!data || !selection || selection.collection !== view.collection) return;
    const next = markChanged(selection.picked, data, pages.at(-1), trash);
    if (next !== selection.picked) selection.pick(next, "invalidate");
  }, [data, selection, pages, trash, view.collection]);
  const write = useWrite();
  const can = (type: AppView["actions"][number]["type"]) =>
    view.actions.some((a) => a.type === type);
  function change(input: AppRecords | (() => AppRecords), saved?: () => void) {
    return write.run(async () => {
      const action = typeof input === "function" ? input() : input;
      await host.platform.remote.request({
        type: "apps",
        action: { type: "records", target, change: action },
      });
      saved?.();
      setEditing(undefined);
      if (action.type === "create" || action.type === "delete" || action.type === "restore")
        setPages([]);
    });
  }
  const blocked = unavailable || notice;
  const changed =
    editing &&
    editing !== "new" &&
    data &&
    !data.items.some((row) => row.id === editing.id && row.revision === editing.revision);
  const busy = write.busy || !!blocked;
  function toggle(field: AppField) {
    return !trash && view.actions.some((a) => a.type === "toggle" && a.field === field.id);
  }
  function cell(row: AppRow, field: AppField) {
    const value = Object.hasOwn(row.fields, field.id) ? row.fields[field.id] : undefined;
    if (toggle(field))
      return (
        <button
          className="soft-btn apps-flag"
          aria-pressed={value === true}
          disabled={busy}
          onClick={() =>
            change({ type: "setFlag", row: key(row), field: field.id, value: value !== true })
          }
        >
          <Heart fill={value === true ? "currentColor" : "none"} />
          {field.label}
        </button>
      );
    if (field.kind.type === "image") return picture(String(value ?? ""));
    if (value === undefined) return "—";
    if (field.kind.type === "money" && typeof value === "number")
      return field.kind.currency + " " + formatAmount(value);
    if (typeof value === "boolean") return value ? "Yes" : "No";
    return <bdi>{Array.isArray(value) ? value.join(", ") : value}</bdi>;
  }
  const hasRowActions = !!selection || trash || can("edit") || can("delete");
  function actions(row: AppRow) {
    const label = recordLabel(view, row);
    const picked = selection?.picked.find((item) => item.id === row.id && item.view === view.id);
    const checked =
      !!picked &&
      !picked.stale &&
      picked.revision === row.revision &&
      picked.published === published;
    const action = checked ? "Selected" : picked ? "Reselect" : "Select";
    const next = { ...key(row), label, view: view.id, published };
    return (
      <div className="apps-buttons">
        {trash ? (
          <button
            className="soft-btn"
            disabled={busy}
            onClick={() => change({ type: "restore", row: key(row) })}
          >
            <RotateCcw /> Restore
          </button>
        ) : (
          <>
            {selection && (
              <button
                className="text-action apps-pick"
                title={row.id}
                aria-label={action + " " + rowNumber(row.id) + " · " + label + " for app chat"}
                aria-pressed={checked}
                disabled={
                  busy ||
                  (picked?.stale &&
                    picked.revision === row.revision &&
                    picked.published === published) ||
                  (!picked &&
                    (selection.picked.length >= 50 ||
                      selection.picked.some((item) => item.view !== view.id)))
                }
                onClick={() =>
                  selection.pick(
                    checked
                      ? selection.picked.filter((item) => item.id !== row.id)
                      : picked
                        ? selection.picked.map((item) => (item === picked ? next : item))
                        : [...selection.picked, next],
                  )
                }
              >
                {action} · {rowNumber(row.id)}
              </button>
            )}
            {can("edit") && (
              <button
                className="text-action"
                disabled={busy}
                onClick={() => {
                  write.clear();
                  setEditing(row);
                }}
              >
                <Pencil /> Edit
              </button>
            )}
            {can("delete") && (
              <button
                className="text-action"
                disabled={busy}
                onClick={() => change({ type: "delete", row: key(row) })}
              >
                <Trash2 /> Move to bin
              </button>
            )}
          </>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="apps-bar" ref={bar} data-adaptive={adaptive || undefined}>
        <h3>{trash ? "Bin" : "Records"}</h3>
        <div className="apps-buttons">
          {can("delete") && (
            <button
              className="soft-btn"
              disabled={write.busy}
              onClick={() => {
                setPages([]);
                write.clear();
                showBin(!trash);
              }}
            >
              {trash ? "Back to records" : "Bin"}
            </button>
          )}
          {!trash && can("create") && (
            <button
              className="primary-btn"
              disabled={busy}
              onClick={() => {
                write.clear();
                setEditing("new");
              }}
            >
              <Plus /> Add record
            </button>
          )}
        </div>
      </div>
      {!!drafts.length && (
        <UnsentRecords
          drafts={drafts}
          references={references}
          view={view}
          items={blocked ? undefined : data?.items}
          trash={trash}
        />
      )}
      {!editing && blocked}
      {write.error && !editing && <p role="alert">{write.error}</p>}
      {data?.items.length === 0 && (
        <div className="apps-empty">
          <h3>
            {pages.length ? "No more records" : trash ? "The bin is empty" : "No records yet"}
          </h3>
          {!trash && can("create") && !pages.length && <p>Add your first record to get started.</p>}
        </div>
      )}
      {!!data?.items.length && (
        <RecordLayout
          items={data.items}
          view={display}
          cell={(row, field) => {
            const content = cell(row, field);
            const reference = field === display.fields[0] && references.get(row.id);
            if (!reference) return content;
            return (
              <>
                {content}
                <small title={row.id}>{rowLabel(row, reference)}</small>
              </>
            );
          }}
          toggle={toggle}
          actions={hasRowActions ? actions : undefined}
        />
      )}
      <div className="apps-bar">
        {!!pages.length && (
          <button
            className="soft-btn"
            disabled={write.busy}
            onClick={() => setPages(notice ? [] : pages.slice(0, -1))}
          >
            {notice ? "First page" : "Previous page"}
          </button>
        )}
        {data?.next && (
          <button
            className="soft-btn"
            disabled={busy}
            onClick={() => setPages([...pages, data.next!])}
          >
            Next page
          </button>
        )}
      </div>
      {editing && (
        <Editor
          app={app}
          published={published}
          view={view}
          row={editing === "new" ? undefined : editing}
          busy={write.busy}
          error={write.error}
          blocked={
            blocked ||
            (changed && <p role="alert">Record changed. Reopen it to see the latest values.</p>)
          }
          close={() => {
            setEditing(undefined);
            write.clear();
          }}
          save={change}
        />
      )}
    </>
  );
}

function RecordLayout({
  items,
  view,
  cell,
  toggle,
  actions,
}: {
  items: AppRow[];
  view: AppView;
  cell: (row: AppRow, field: AppField) => ReactNode;
  toggle?: (field: AppField) => boolean;
  actions?: (row: AppRow) => ReactNode;
}) {
  const style = view.appearance;
  const attributes = {
    "data-spacing": style?.spacing,
    "data-align": style?.alignment,
    "data-artwork": style?.imageSize,
  };
  const headings = new Map(style?.sections.map((s) => [s.start, s.title]));
  // Pin only the toggle. Keep the heading beside the remaining group members.
  if (style?.corner) {
    const index = view.fields.findIndex((f) => f.id === style.corner && toggle?.(f));
    const title = headings.get(index);
    if (title && index + 1 < view.fields.length && !headings.has(index + 1)) {
      headings.delete(index);
      headings.set(index + 1, title);
    }
  }
  return view.layout === "table" ? (
    <div
      className="apps-scroll"
      tabIndex={0}
      role="region"
      aria-label="Record table"
      {...attributes}
    >
      <table>
        <thead>
          <tr>
            {view.fields.map((f, i) => (
              <th key={f.id} scope="col">
                {headings.has(i) && <strong className="apps-section">{headings.get(i)}</strong>}
                {f.label}
              </th>
            ))}
            {actions && <th scope="col">Actions</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((row) => (
            <tr key={row.id}>
              {view.fields.map((f) => (
                <td key={f.id}>{cell(row, f)}</td>
              ))}
              {actions && <td>{actions(row)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <div className={"apps-" + view.layout} {...attributes}>
      {items.map((row) => (
        <article key={row.id}>
          {view.fields.map((f, i) => (
            <div
              key={f.id}
              data-pinned={(style?.corner === f.id && toggle?.(f)) || undefined}
              data-section={headings.has(i) || undefined}
              className={
                f.kind.type === "image" ? "apps-picture" : i === 0 ? "apps-title" : "apps-value"
              }
            >
              {headings.has(i) && <strong className="apps-section">{headings.get(i)}</strong>}
              {i !== 0 && f.kind.type !== "image" && !toggle?.(f) && <small>{f.label}</small>}
              {cell(row, f)}
            </div>
          ))}
          {actions && actions(row)}
        </article>
      ))}
    </div>
  );
}

// No record query or live controls are mounted for simulated designs.
export type PreviewTools = {
  selected?: string;
  changed?: ReadonlySet<string>;
  pick: (id: string) => void;
  move: (from: string, to: string) => void;
};

export function sampleLayout(view: AppView, tools?: PreviewTools) {
  const items = ["Mountain", "Coffee", "Leaf"].map((id, index) => ({
    id,
    revision: index + 1,
    fields: {},
  }));
  function toggle(f: AppField) {
    return !!view.appearance && view.actions.some((a) => a.type === "toggle" && a.field === f.id);
  }
  function sample(row: AppRow, f: AppField) {
    switch (f.kind.type) {
      case "image":
        return picture(row.id);
      case "money":
        return f.kind.currency + " " + formatAmount(1299 * row.revision);
      case "integer":
        return row.revision * 3;
      case "boolean":
        return toggle(f) ? (
          <span className="soft-btn apps-flag" data-active={row.revision !== 2}>
            <Heart fill={row.revision !== 2 ? "currentColor" : "none"} />
            {f.label}
          </span>
        ) : row.revision === 2 ? (
          "No"
        ) : (
          "Yes"
        );
      case "references":
        return "?";
      case "text":
        return f.label + " " + row.revision;
    }
  }
  const transfer = "application/x-tuki-preview-field";
  return (
    <RecordLayout
      items={items}
      view={view}
      toggle={toggle}
      cell={(row, f) => {
        if (!tools) return sample(row, f);
        const name = fieldName(f, view.fields);
        const content = sample(row, f);
        const value =
          typeof content === "number" || typeof content === "string" ? " · " + content : "";
        return (
          <button
            type="button"
            className="apps-element"
            data-changed={tools.changed?.has(f.id) || undefined}
            aria-description={tools.changed?.has(f.id) ? "Changed in this preview" : undefined}
            draggable
            title={"Arrange " + name}
            aria-label={"Arrange " + name + " in sample " + row.revision + value}
            aria-pressed={tools.selected === f.id}
            onClick={() => tools.pick(f.id)}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData(transfer, f.id);
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(transfer)) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              const source = e.dataTransfer.getData(transfer);
              if (source !== f.id && view.fields.some((field) => field.id === source))
                tools.move(source, f.id);
            }}
          >
            {content}
          </button>
        );
      }}
    />
  );
}

function Editor({
  app,
  published,
  view,
  row,
  busy,
  error,
  blocked,
  close,
  save,
}: {
  view: AppView;
  app: string;
  published: number;
  row: AppRow | undefined;
  busy: boolean;
  error: string;
  blocked: ReactNode;
  close: () => void;
  save: (change: () => AppRecords, saved: () => void) => Promise<void>;
}) {
  const draftKey = JSON.stringify([app, published, view.id, row && key(row)]);
  const [draft, retain] = useRecordDraft(draftKey);
  const [pending, markPending] = usePendingSave(draftKey);
  const guard = useDiscard(!!draft, true);
  function remember(field: AppField, value: string | boolean) {
    const changes = new Map(draft?.changes);
    if (value === initial(field, row)) changes.delete(field.id);
    else {
      const label =
        field.kind.type === "money" ? field.label + " (" + field.kind.currency + ")" : field.label;
      changes.set(field.id, { label, value });
    }
    retain(
      changes.size
        ? {
            app,
            published,
            view: view.id,
            collection: view.collection,
            row: row && key(row),
            context: draft?.context ?? reviewedText(view, row),
            changes,
          }
        : undefined,
    );
  }
  const dismiss = () => {
    if (!busy)
      guard.confirm(
        () => {
          retain(undefined, draft);
          close();
        },
        !!draft,
        draft && identity(draft, view).target,
      );
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && dismiss()}>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog apps-editor"
          aria-describedby={undefined}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <form
            className="apps-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (blocked || pending) return;
              const data = new FormData(e.currentTarget);
              markPending(true);
              void save(
                () => edit(view.fields, data, row),
                () => retain(undefined, draft),
              ).finally(() => markPending(undefined));
            }}
          >
            <Dialog.Title>{row ? "Edit record" : "Add record"}</Dialog.Title>
            <fieldset disabled={busy}>
              {view.fields.map((f) => (
                <Field
                  key={f.id}
                  field={f}
                  original={initial(f, row)}
                  value={draft?.changes.get(f.id)?.value}
                  change={(value) => remember(f, value)}
                />
              ))}
              {blocked}
              {error && <p role="alert">{error}</p>}
              <div className="apps-end">
                {draft && blocked && (
                  <button className="soft-btn" type="button" onClick={close}>
                    Keep edits and close
                  </button>
                )}
                <button className="soft-btn" type="button" onClick={dismiss}>
                  Cancel
                </button>
                <button className="primary-btn" disabled={!!blocked || pending}>
                  Save record
                </button>
              </div>
            </fieldset>
          </form>
        </Dialog.Content>
        {guard.dialog}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Field({
  field,
  original,
  value = original,
  change,
}: {
  field: AppField;
  original: string | boolean;
  value?: string | boolean;
  change: (value: string | boolean) => void;
}) {
  const { id, label, kind, required } = field;
  const input = {
    name: id,
    required,
    value: String(value),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      change(e.target.value),
  };
  if (kind.type === "boolean")
    return (
      <label className="apps-check">
        <input
          type="checkbox"
          name={id}
          checked={value === true}
          onChange={(e) => change(e.target.checked)}
        />
        {label}
      </label>
    );
  if (kind.type === "image")
    return (
      <label>
        {label}
        <select {...input}>
          <option value="">No artwork</option>
          {original && !Object.hasOwn(artwork, String(original)) && (
            <option>{String(original)}</option>
          )}
          {Object.keys(artwork).map((id) => (
            <option key={id} value={id}>
              {id === "ShoppingBag" ? "Shopping bag" : id}
            </option>
          ))}
        </select>
      </label>
    );
  if (kind.type === "references")
    return (
      <label>
        {label}
        <small>Record IDs, separated by commas</small>
        <input {...input} />
      </label>
    );
  if (kind.type === "text" && (!required || /[\r\n]/.test(String(original))))
    return (
      <label>
        {label}
        <textarea {...input} rows={2} dir="auto" />
      </label>
    );
  const price = kind.type === "money";
  return (
    <label>
      {label}
      {price ? " (" + kind.currency + ")" : ""}
      <input
        {...input}
        dir="auto"
        inputMode={price ? "decimal" : kind.type === "integer" ? "numeric" : "text"}
      />
    </label>
  );
}
