import { Boxes, FilePlus2, Palette, Plus, ShoppingBag, X } from "lucide-react";
import { useState } from "react";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import type { AppCommand, AppField, AppFieldKind, AppLayout } from "@tuki/protocol";

export const types = {
  text: "Text",
  integer: "Number",
  money: "Price",
  boolean: "Checkbox",
  image: "Artwork",
};
type Kind = keyof typeof types;
export function kind(type: Kind): AppFieldKind {
  return type === "money" ? { type, currency: "USD" } : { type };
}
export function field(label: string, type: Kind = "text", required = false): AppField {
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
type SetupFields = { name: string; fields: AppField[]; layout: AppLayout };
export const useAppSetup = editorDrafts<{ initial: SetupFields; current: SetupFields }>();

export function NewApp({
  describe,
  save,
  busy,
}: {
  describe?: () => void;
  save: (command: Extract<AppCommand, { type: "createDraft" }>) => void;
  busy: boolean;
}) {
  const [saved, write] = useAppSetup("new");
  const [start, choose] = useState<SetupFields | undefined>(saved?.initial);
  const guard = useDiscard(!!saved, true);
  const initial = saved?.initial ?? start;
  if (!initial)
    return (
      <>
        <h2>New app</h2>
        <p>Choose a starting point. You can change the fields before you save.</p>
        {describe && (
          <button className="soft-btn apps-describe" onClick={describe}>
            Describe your app
          </button>
        )}
        <div className="apps-starts">
          {starts.map(({ name, icon: Icon, fields, layout }, index) => (
            <button
              key={name}
              onClick={() => choose({ name: index === 0 ? "" : name, layout, fields: fields() })}
            >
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
  const current = saved?.current ?? initial;
  const { name, fields, layout } = current;
  function updateSetup(patch: Partial<SetupFields>) {
    const next = { ...current, ...patch };
    if (next.layout === "gallery" && !next.fields.some((f) => f.kind.type === "image"))
      next.layout = "list";
    write(
      JSON.stringify(next) === JSON.stringify(initial)
        ? undefined
        : { initial: initial!, current: next },
    );
  }
  const change = (fields: AppField[]) => updateSetup({ fields });
  const back = () =>
    guard.confirm(() => {
      write(undefined);
      choose(undefined);
    });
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
      {guard.dialog}
      <h2>New app</h2>
      <fieldset disabled={busy}>
        <label>
          App name
          <input
            value={name}
            onChange={(e) => updateSetup({ name: e.target.value })}
            required
            maxLength={80}
            dir="auto"
            placeholder="Name your app"
          />
        </label>
        <label>
          Opening view
          <select
            value={layout}
            onChange={(e) => updateSetup({ layout: e.target.value as AppLayout })}
          >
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
