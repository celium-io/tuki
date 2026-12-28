import { Boxes, FilePlus2, Palette, Plus, ShoppingBag, X } from "lucide-react";
import { useState } from "react";
import type { AppCommand, AppField, AppFieldKind, AppLayout } from "@tuki/protocol";

const types = {
  text: "Text",
  integer: "Number",
  money: "Price",
  boolean: "Checkbox",
  image: "Artwork",
};
type Kind = keyof typeof types;
function kind(type: Kind): AppFieldKind {
  return type === "money" ? { type, currency: "USD" } : { type };
}
function field(label: string, type: Kind = "text", required = false): AppField {
  return { id: crypto.randomUUID(), label, kind: kind(type), required };
}
const starts = [
  { name: "Blank", icon: FilePlus2, layout: "list", fields: () => [field("Name", "text", true)] },
  {
    name: "Shopping",
    icon: ShoppingBag,
    layout: "table",
    fields: () => [
      field("Product", "text", true),
      field("Store"),
      field("Price", "money"),
      field("Favorite", "boolean"),
      field("Artwork", "image"),
    ],
  },
  {
    name: "Inventory",
    icon: Boxes,
    layout: "list",
    fields: () => [
      field("Item", "text", true),
      field("Quantity", "integer"),
      field("Location"),
      field("Reorder", "boolean"),
    ],
  },
  {
    name: "Inspiration board",
    icon: Palette,
    layout: "gallery",
    fields: () => [
      field("Title", "text", true),
      field("Artwork", "image"),
      field("Notes"),
      field("Favorite", "boolean"),
    ],
  },
] as const;
type Start = (typeof starts)[number];

export function NewApp({
  save,
  busy,
}: {
  save: (command: Extract<AppCommand, { type: "createDraft" }>) => void;
  busy: boolean;
}) {
  const [start, choose] = useState<Start>();
  if (!start)
    return (
      <>
        <h2>New app</h2>
        <p>Choose a starting point. You can change the fields before you save.</p>
        <div className="apps-starts">
          {starts.map(({ name, icon: Icon, fields }, index) => (
            <button key={name} onClick={() => choose(starts[index])}>
              <Icon />
              <strong>{name}</strong>
              <small>
                {index === 0
                  ? "Define your own fields"
                  : fields()
                      .map((f) => f.label)
                      .join(" · ")}
              </small>
            </button>
          ))}
        </div>
      </>
    );
  return <Setup start={start} back={() => choose(undefined)} save={save} busy={busy} />;
}

function Setup({
  start,
  back,
  busy,
  save,
}: { start: Start; back: () => void } & Parameters<typeof NewApp>[0]) {
  const [name, setName] = useState(start === starts[0] ? "" : String(start.name));
  const [fields, setFields] = useState<AppField[]>(start.fields);
  const [layout, setLayout] = useState<AppLayout>(start.layout);
  function change(next: AppField[]) {
    setFields(next);
    if (layout === "gallery" && !next.some((f) => f.kind.type === "image")) setLayout("list");
  }
  const labels = fields.map((f) => f.label.trim().toLowerCase());
  const duplicate = new Set(labels).size !== labels.length;
  return (
    <form
      className="apps-form"
      onSubmit={(event) => {
        event.preventDefault();
        save({
          type: "createDraft",
          name: name.trim(),
          fields: fields.map((f) => ({ ...f, label: f.label.trim() })),
          layout,
        });
      }}
    >
      <h2>New app</h2>
      <fieldset disabled={busy}>
        <label>
          App name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={80}
            dir="auto"
            placeholder="Name your app"
          />
        </label>
        <label>
          Opening view
          <select value={layout} onChange={(e) => setLayout(e.target.value as AppLayout)}>
            <option value="list">List</option>
            <option value="table">Table</option>
            {fields.some((f) => f.kind.type === "image") && (
              <option value="gallery">Gallery</option>
            )}
          </select>
        </label>
        <div className="apps-bar">
          <h3>Fields</h3>
          <button
            type="button"
            className="soft-btn"
            disabled={fields.length >= 64}
            onClick={() => change([...fields, field("")])}
          >
            <Plus /> Add field
          </button>
        </div>
        {fields.map((f, i) => {
          const update = (patch: Partial<AppField>) =>
            change(fields.map((x) => (x === f ? { ...f, ...patch } : x)));
          return (
            <div className="apps-field" key={f.id}>
              <input
                aria-label={"Field " + (i + 1)}
                required
                dir="auto"
                maxLength={80}
                value={f.label}
                onChange={(e) => update({ label: e.target.value })}
                placeholder="Field name"
              />
              {i === 0 ? (
                <small>Required text</small>
              ) : (
                <>
                  <select
                    aria-label={"Type " + (i + 1)}
                    value={f.kind.type}
                    onChange={(e) => update({ kind: kind(e.target.value as Kind) })}
                  >
                    {Object.entries(types).map(([key, text]) => (
                      <option key={key} value={key}>
                        {text}
                      </option>
                    ))}
                  </select>
                  {f.kind.type === "money" && (
                    <input
                      className="apps-currency"
                      aria-label="Currency code"
                      maxLength={3}
                      required
                      pattern="[A-Z]{3}"
                      value={f.kind.currency}
                      onChange={(e) =>
                        update({ kind: { type: "money", currency: e.target.value.toUpperCase() } })
                      }
                    />
                  )}
                  <button
                    aria-label={"Remove field " + (i + 1)}
                    className="text-action"
                    type="button"
                    onClick={() => change(fields.filter((x) => x !== f))}
                  >
                    <X />
                  </button>
                </>
              )}
            </div>
          );
        })}
        {duplicate && <p role="alert">Give each field a different name.</p>}
        <div className="apps-end">
          <button type="button" className="text-action" onClick={back}>
            Change template
          </button>
          <button
            className="primary-btn"
            disabled={!name.trim() || duplicate || labels.includes("")}
          >
            Save draft
          </button>
        </div>
      </fieldset>
    </form>
  );
}
