import { useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useFormDiscard } from "../host/editorDrafts";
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
import type {
  AppField,
  AppRecords,
  AppRow,
  AppRowKey,
  AppRows,
  AppValue,
  AppView,
} from "@tuki/protocol";
import type { Picked } from "./AppChatPanel";
import { useHost } from "../host/host";
import { usePage, useWrite } from "./requests";
import { edit, formatAmount } from "./values";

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

type Props = {
  app: string;
  published: number;
  view: AppView;
  unavailable?: ReactNode;
  selection?: { picked: Picked[]; pick: (rows: Picked[]) => void };
};
export function Records({ app, published, view, unavailable, selection }: Props) {
  const [trash, showBin] = useState(false);
  const [pages, setPages] = useState<AppRowKey[]>([]);
  const [editing, setEditing] = useState<AppRow | "new">();
  const target = { app, published, view: view.id };
  const host = useHost();
  const { data, notice } = usePage<AppRows>({
    type: "records",
    target,
    change: { type: "list", trash, after: pages.at(-1) ?? null },
  });
  const write = useWrite();
  const can = (type: AppView["actions"][number]["type"]) =>
    view.actions.some((a) => a.type === type);
  function change(input: AppRecords | (() => AppRecords)) {
    void write.run(async () => {
      const action = typeof input === "function" ? input() : input;
      await host.platform.remote.request({
        type: "apps",
        action: { type: "records", target, change: action },
      });
      setEditing(undefined);
      if (action.type === "create" || action.type === "delete" || action.type === "restore")
        setPages([]);
    });
  }
  const blocked = unavailable || notice;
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
    const title = view.fields.find((f) => f.kind.type === "text");
    const label = String(
      (title && Object.hasOwn(row.fields, title.id) && row.fields[title.id]) || row.id,
    );
    const checked =
      selection?.picked.some((item) => item.id === row.id && item.view === view.id) ?? false;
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
                aria-label={"Select " + label + " for app chat"}
                aria-pressed={checked}
                disabled={
                  busy ||
                  (!checked &&
                    (selection.picked.length >= 50 ||
                      selection.picked.some((item) => item.view !== view.id)))
                }
                onClick={() =>
                  selection.pick(
                    checked
                      ? selection.picked.filter((item) => item.id !== row.id)
                      : [...selection.picked, { ...key(row), label, view: view.id, published }],
                  )
                }
              >
                {checked ? "Selected" : "Select"}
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
      <div className="apps-bar">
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
          view={view}
          cell={cell}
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
          view={view}
          row={editing === "new" ? undefined : editing}
          busy={write.busy}
          error={write.error}
          blocked={blocked}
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
  return view.layout === "table" ? (
    <div className="apps-scroll" tabIndex={0} role="region" aria-label="Record table">
      <table>
        <thead>
          <tr>
            {view.fields.map((f) => (
              <th key={f.id} scope="col">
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
    <div className={"apps-" + view.layout}>
      {items.map((row) => (
        <article key={row.id}>
          {view.fields.map((f, i) => (
            <div
              key={f.id}
              className={
                f.kind.type === "image" ? "apps-picture" : i === 0 ? "apps-title" : "apps-value"
              }
            >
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
export function sampleLayout(view: AppView) {
  const items = ["Mountain", "Coffee", "Leaf"].map((id, index) => ({
    id,
    revision: index + 1,
    fields: {},
  }));
  return (
    <RecordLayout
      items={items}
      view={view}
      cell={(row, f) => {
        switch (f.kind.type) {
          case "image":
            return picture(row.id);
          case "money":
            return f.kind.currency + " " + formatAmount(1299 * row.revision);
          case "integer":
            return row.revision * 3;
          case "boolean":
            return row.revision === 2 ? "No" : "Yes";
          case "references":
            return "?";
          case "text":
            return f.label + " " + row.revision;
        }
      }}
    />
  );
}

function Editor({
  view,
  row,
  busy,
  error,
  blocked,
  close,
  save,
}: {
  view: AppView;
  row: AppRow | undefined;
  busy: boolean;
  error: string;
  blocked: ReactNode;
  close: () => void;
  save: (change: () => AppRecords) => void;
}) {
  const guard = useFormDiscard();
  const dismiss = () => {
    if (!busy) guard.confirm(close);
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
            {...guard.form}
            className="apps-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (blocked) return;
              const data = new FormData(e.currentTarget);
              save(() => edit(view.fields, data, row));
            }}
          >
            <Dialog.Title>{row ? "Edit record" : "Add record"}</Dialog.Title>
            <fieldset disabled={busy}>
              {view.fields.map((f) => (
                <Field
                  key={f.id}
                  field={f}
                  value={row && Object.hasOwn(row.fields, f.id) ? row.fields[f.id] : undefined}
                />
              ))}
              {blocked}
              {error && <p role="alert">{error}</p>}
              <div className="apps-end">
                <button className="soft-btn" type="button" onClick={dismiss}>
                  Cancel
                </button>
                <button className="primary-btn" disabled={!!blocked}>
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

function Field({ field, value }: { field: AppField; value: AppValue | undefined }) {
  const { id, label, kind, required } = field;
  const input = { name: id, required };
  if (kind.type === "boolean")
    return (
      <label className="apps-check">
        <input type="checkbox" name={id} defaultChecked={value === true} />
        {label}
      </label>
    );
  if (kind.type === "image")
    return (
      <label>
        {label}
        <select {...input} defaultValue={String(value ?? "")}>
          <option value="">No artwork</option>
          {value && !Object.hasOwn(artwork, String(value)) && <option>{String(value)}</option>}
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
        <input {...input} defaultValue={Array.isArray(value) ? value.join(", ") : ""} />
      </label>
    );
  if (kind.type === "text" && (!required || /[\r\n]/.test(String(value ?? ""))))
    return (
      <label>
        {label}
        <textarea {...input} rows={2} dir="auto" defaultValue={String(value ?? "")} />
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
        defaultValue={
          price && typeof value === "number" ? formatAmount(value) : String(value ?? "")
        }
      />
    </label>
  );
}
