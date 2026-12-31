import { useState } from "react";
import { ArrowDown, ArrowUp, Copy, GripVertical, MessageCircle, Plus, X } from "lucide-react";
import type {
  AppAppearance,
  AppDesign,
  AppScreen,
  AppViewSpec,
  AppLayoutOverride,
} from "@tuki/protocol";
import {
  defaults,
  fieldName,
  fieldsFor,
  moveSection,
  moved,
  reviseView,
  visualView,
  sizes,
  sizeName,
  orderedFields,
  setScreen,
} from "./design";

type Props = {
  design: AppDesign;
  view: AppViewSpec;
  field: string;
  busy: boolean;
  pick: (id: string) => void;
  ask: (id: string) => void;
  edit: (next: AppDesign, id?: string) => void;
  screen?: AppScreen;
  customize: (size: AppScreen) => void;
};

export function layoutSelect(
  view: AppViewSpec,
  image: boolean,
  customize: Props["customize"],
  change: (layout: AppViewSpec["layout"]) => void,
) {
  return (
    <select
      value={view.layout}
      onChange={(e) => {
        const value = e.target.value;
        if (value === "list" || value === "table" || value === "gallery") change(value);
        else {
          const size = sizes.find((s) => s === value);
          if (size) customize(size);
        }
      }}
    >
      <option value="list">List</option>
      <option value="table">Table</option>
      <option value="gallery" disabled={!image}>
        Gallery
      </option>
      <optgroup label="Customize by pane width">
        {sizes.map((s) => (
          <option key={s} value={s}>
            {sizeName[s]} layout…
          </option>
        ))}
      </optgroup>
    </select>
  );
}

function Moves({
  name,
  index,
  count,
  move,
}: {
  name: string;
  index: number;
  count: number;
  move: (to: number) => void;
}) {
  return (
    <>
      <button
        className="text-action"
        aria-label={"Move up " + name}
        disabled={!index}
        onClick={() => move(index - 1)}
      >
        <ArrowUp />
      </button>
      <button
        className="text-action"
        aria-label={"Move down " + name}
        disabled={index === count - 1}
        onClick={() => move(index + 1)}
      >
        <ArrowDown />
      </button>
    </>
  );
}

export function ViewInspector(props: Props) {
  const { design, view, field, busy, pick, ask, edit, screen, customize } = props;
  const [name, setName] = useState("");
  if (screen) return <ScreenInspector {...props} screen={screen} />;
  const named = /^[a-zA-Z0-9_-]{1,64}$/.test(name) && !design.views.some((v) => v.id === name);
  const visual = visualView(design, view);
  const fields = fieldsFor(design, visual);
  const index = Math.max(0, visual.fields.indexOf(field));
  const selected = fields[index]!;
  const style = visual.appearance;
  const sections = style.sections;
  const heading = sections.find((s) => s.start === index);
  const collection = design.collections.find((c) => c.id === view.collection)!;
  function update(next: AppViewSpec) {
    edit({ ...design, views: design.views.map((v) => (v === view ? next : v)) });
  }
  function appearance(patch: Partial<AppAppearance>) {
    update({ ...visual, appearance: { ...style, ...patch } });
  }
  function create(duplicate: boolean) {
    if (!named || design.views.length >= 16) return;
    const next: AppViewSpec = duplicate
      ? { ...view, id: name }
      : {
          id: name,
          collection: view.collection,
          layout: "list",
          fields: [...view.fields],
          actions: [],
        };
    edit({ ...design, views: [...design.views, next] }, name);
  }
  return (
    <aside className="apps-form apps-design apps-arrange" aria-label="Visual designer">
      <fieldset disabled={busy}>
        <div className="apps-bar">
          <h3>{fieldName(selected, fields) || "Selected field"}</h3>
          <button className="text-action" onClick={() => ask(selected.id)}>
            <MessageCircle />
            Ask builder
          </button>
        </div>
        <label>
          Field label across views
          <input
            value={selected.label}
            maxLength={80}
            dir="auto"
            onChange={(e) =>
              edit({
                ...design,
                collections: design.collections.map((c) =>
                  c === collection
                    ? {
                        ...c,
                        fields: c.fields.map((f) =>
                          f === selected ? { ...f, label: e.target.value } : f,
                        ),
                      }
                    : c,
                ),
              })
            }
          />
        </label>
        {view.layout === "gallery" &&
          view.actions.some((a) => a.type === "toggle" && a.field === selected.id) && (
            <label className="apps-check">
              <input
                type="checkbox"
                checked={style.corner === selected.id}
                onChange={(e) => appearance({ corner: e.target.checked ? selected.id : null })}
              />
              Pin at top right
            </label>
          )}
        <h3>Layout in {view.id}</h3>
        <label>
          View type
          {layoutSelect(
            view,
            fields.some((f) => f.kind.type === "image"),
            customize,
            (layout) => update(reviseView(view, { layout })),
          )}
        </label>
        {fields.some((f) => f.kind.type === "image") && (
          <label>
            Artwork size
            <select
              value={style.imageSize}
              onChange={(e) =>
                appearance({ imageSize: e.target.value as AppAppearance["imageSize"] })
              }
            >
              <option value="small">Small</option>
              <option value="medium">Medium</option>
              <option value="large">Large</option>
            </select>
          </label>
        )}
        <label>
          Spacing
          <select
            value={style.spacing}
            onChange={(e) => appearance({ spacing: e.target.value as AppAppearance["spacing"] })}
          >
            <option value="compact">Compact</option>
            <option value="normal">Normal</option>
            <option value="relaxed">Relaxed</option>
          </select>
        </label>
        <label>
          Alignment
          <select
            value={style.alignment}
            onChange={(e) =>
              appearance({ alignment: e.target.value as AppAppearance["alignment"] })
            }
          >
            <option value="start">Start</option>
            <option value="center">Center</option>
            <option value="end">End</option>
          </select>
        </label>
        <h3>Fields and sections</h3>
        <small>
          Drag a field in the preview or use the arrows. A heading groups the fields below it.
        </small>
        <div>
          {fields.map((f, i) => {
            const sectionIndex = sections.findIndex((s) => s.start === i);
            const section = sections[sectionIndex];
            const label = fieldName(f, fields) || "Field " + (i + 1);
            const transfer = "application/x-tuki-section";
            return (
              <div key={f.id}>
                {section && (
                  <div
                    className="apps-arrange-row"
                    data-group
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData(transfer, String(sectionIndex));
                    }}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes(transfer)) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const value = e.dataTransfer.getData(transfer);
                      if (
                        value &&
                        Number.isInteger(+value) &&
                        sections[+value] &&
                        +value !== sectionIndex
                      )
                        update(moveSection(visual, +value, sectionIndex));
                    }}
                  >
                    <GripVertical />
                    <input
                      aria-label={"Section " + (sectionIndex + 1)}
                      maxLength={80}
                      value={section.title}
                      onChange={(e) =>
                        appearance({
                          sections: sections.map((s) =>
                            s === section ? { ...s, title: e.target.value } : s,
                          ),
                        })
                      }
                    />
                    <Moves
                      name={"section " + section.title}
                      index={sectionIndex}
                      count={sections.length}
                      move={(to) => update(moveSection(visual, sectionIndex, to))}
                    />
                    <button
                      className="text-action"
                      aria-label={"Remove heading " + section.title}
                      onClick={() =>
                        appearance({ sections: sections.filter((s) => s !== section) })
                      }
                    >
                      <X />
                    </button>
                  </div>
                )}
                <div className="apps-arrange-row">
                  <button
                    className="text-action"
                    aria-pressed={i === index}
                    onClick={() => pick(f.id)}
                  >
                    {label}
                  </button>
                  <Moves
                    name={label}
                    index={i}
                    count={fields.length}
                    move={(to) => {
                      update({ ...visual, fields: moved(visual.fields, i, to) });
                      pick(f.id);
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
        <button
          className="soft-btn"
          disabled={!!heading}
          onClick={() =>
            appearance({
              sections: [
                ...sections,
                { start: index, title: "Section " + (sections.length + 1) },
              ].sort((a, b) => a.start - b.start),
            })
          }
        >
          <Plus />
          Start section here
        </button>
        <h3>Another view of these records</h3>
        {design.views.length >= 16 ? (
          <small>This app has all 16 views.</small>
        ) : (
          <>
            <label>
              New view name
              <input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
            </label>
            <small>
              {design.views.some((v) => v.id === name)
                ? "Choose a different name."
                : "Use letters A–Z, numbers, hyphens or underscores. Published views keep their names."}
            </small>
            <div className="apps-buttons">
              <button className="soft-btn" disabled={!named} onClick={() => create(false)}>
                <Plus />
                New list
              </button>
              <button className="soft-btn" disabled={!named} onClick={() => create(true)}>
                <Copy />
                Duplicate view
              </button>
            </div>
            <small>A new list starts read-only. Duplicating copies the layout and actions.</small>
          </>
        )}
        <h3>Screen layouts</h3>
        <small>Customize this view for the space beside chat or a wider pane.</small>
        <div className="apps-buttons">
          {sizes.map((s) => (
            <button key={s} className="soft-btn" onClick={() => customize(s)}>
              {sizeName[s]} layout
            </button>
          ))}
        </div>
      </fieldset>
    </aside>
  );
}

function ScreenInspector({
  design,
  view,
  field,
  busy,
  pick,
  ask,
  edit,
  screen,
}: Props & { screen: AppScreen }) {
  const values = view[screen] ?? {};
  const fields = orderedFields({ ...view, fields: fieldsFor(design, view) }, screen);
  const ids = fields.map((f) => f.id);
  const hidden = values.hidden ?? [];
  const visible = fields.filter((f) => !hidden.includes(f.id));
  const image = visible.some((f) => f.kind.type === "image");
  const shared = view.appearance ?? defaults;
  function update(next: AppLayoutOverride) {
    edit({
      ...design,
      views: design.views.map((v) => (v === view ? setScreen(v, screen, next) : v)),
    });
  }
  function property(
    key: "layout" | "imageSize" | "spacing" | "alignment",
    label: string,
    choices: string[],
  ) {
    const fallback = key === "layout" ? view.layout : shared[key];
    return (
      <label>
        {label}
        <select
          value={values[key] ?? ""}
          onChange={(e) => update({ ...values, [key]: e.target.value || undefined })}
        >
          <option value="" disabled={fallback === "gallery" && !image}>
            Shared · {fallback}
          </option>
          {choices.map((value) => (
            <option key={value} value={value} disabled={value === "gallery" && !image}>
              {value[0]!.toUpperCase() + value.slice(1)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <aside className="apps-form apps-design apps-arrange" aria-label="Screen layout">
      <fieldset disabled={busy}>
        <div className="apps-bar">
          <h3>{sizeName[screen]} layout</h3>
          <button
            className="text-action"
            onClick={() => ask(visible.find((f) => f.id === field)?.id ?? "")}
          >
            <MessageCircle />
            Ask builder
          </button>
        </div>
        <small>
          {screen === "phone"
            ? "Below 560 px"
            : screen === "tablet"
              ? "560–899 px"
              : "900 px and up"}{" "}
          · Shared settings follow changes to the main design.
        </small>
        {property("layout", "View type", ["list", "table", "gallery"])}
        {image && property("imageSize", "Artwork size", ["small", "medium", "large"])}
        {property("spacing", "Spacing", ["compact", "normal", "relaxed"])}
        {property("alignment", "Alignment", ["start", "center", "end"])}
        <div className="apps-bar">
          <h3>Fields in {view.id}</h3>
          {values.order && (
            <button className="text-action" onClick={() => update({ ...values, order: undefined })}>
              Reset order
            </button>
          )}
        </div>
        <small>Hidden fields stay in forms. Quick toggles stay visible.</small>
        <div>
          {fields.map((f, i) => {
            const name = fieldName(f, fields);
            const shown = !hidden.includes(f.id);
            return (
              <div key={f.id} className="apps-arrange-row">
                <button
                  className="text-action"
                  aria-pressed={field === f.id}
                  disabled={!shown}
                  onClick={() => pick(f.id)}
                >
                  {name}
                </button>
                <label className="apps-check">
                  <input
                    type="checkbox"
                    aria-label={"Show " + name}
                    checked={shown}
                    disabled={
                      (shown && visible.length === 1) ||
                      view.actions.some((a) => a.type === "toggle" && a.field === f.id)
                    }
                    onChange={() => {
                      if (shown && field === f.id) pick("");
                      update({
                        ...values,
                        hidden: shown ? [...hidden, f.id] : hidden.filter((id) => id !== f.id),
                      });
                    }}
                  />
                  Show
                </label>
                <Moves
                  name={name}
                  index={i}
                  count={fields.length}
                  move={(to) => update({ ...values, order: moved(ids, i, to) })}
                />
              </div>
            );
          })}
        </div>
        <button className="soft-btn" disabled={!view[screen]} onClick={() => update({})}>
          Reset {sizeName[screen]} layout
        </button>
      </fieldset>
    </aside>
  );
}
