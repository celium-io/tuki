import type {
  AppAction,
  AppAppearance,
  AppDesign,
  AppField,
  AppLayoutOverride,
  AppScreen,
  AppView,
  AppViewSpec,
} from "@tuki/protocol";

// Reapplying a reset property can change object key order. Only array order matters.
export function designKey(design: AppDesign | AppField | null) {
  return JSON.stringify(design, (_, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

export function fieldName(f: AppField, fields: AppField[]) {
  return fields.some((other) => other.id !== f.id && other.label === f.label)
    ? f.label + " (" + f.id + ")"
    : f.label;
}

function sameAction(a: AppAction, b: AppAction) {
  return a.type === "toggle" ? b.type === "toggle" && a.field === b.field : a.type === b.type;
}

export function describeAction(action: AppAction, fields: AppField[]) {
  return action.type === "toggle"
    ? "toggle " +
        fieldName(
          fields.find((f) => f.id === action.field)!,
          fields,
        )
    : action.type === "delete"
      ? "move to bin"
      : action.type === "purge"
        ? "delete permanently"
        : action.type;
}

export function fieldsFor(design: AppDesign, view: AppViewSpec) {
  const fields = design.collections.find((c) => c.id === view.collection)!.fields;
  return view.fields.map((id) => fields.find((f) => f.id === id)!);
}

export const defaults: AppAppearance = {
  imageSize: "medium",
  alignment: "start",
  spacing: "normal",
  corner: null,
  sections: [],
};

export const sizes = ["desktop", "tablet", "phone"] as const;
export const sizeName = { desktop: "Desktop", tablet: "Tablet", phone: "Phone" };

export function screenFor(width: number): AppScreen {
  return width < 560 ? "phone" : width < 900 ? "tablet" : "desktop";
}

// Omitted IDs follow the shared order, including fields added after customization.
export function orderedFields(view: AppView, screen: AppScreen) {
  const fields = [...view.fields];
  if (!view.appearance && view.layout === "gallery")
    fields.sort((a, b) => Number(b.kind.type === "image") - Number(a.kind.type === "image"));
  const order = view[screen]?.order;
  if (!order) return fields;
  const byId = new Map(fields.map((f) => [f.id, f]));
  return [...order.map((id) => byId.get(id)!), ...fields.filter((f) => !order.includes(f.id))];
}

export function screenView(view: AppView, screen?: AppScreen): AppView {
  if (!screen || !view[screen]) return view;
  const { layout = view.layout, hidden, imageSize, spacing, alignment } = view[screen];
  const style = view.appearance ?? defaults;
  const all = orderedFields(view, screen);
  const fields = all.filter((f) => !hidden?.includes(f.id));
  // Headings follow positions in the ordered view. Omit empty groups.
  const sections = style.sections.flatMap(({ start, title }, i) => {
    const first = all
      .slice(start, style.sections[i + 1]?.start)
      .find((f) => !hidden?.includes(f.id));
    return first ? [{ start: fields.indexOf(first), title }] : [];
  });
  return {
    ...view,
    layout,
    fields,
    appearance: {
      spacing: spacing ?? style.spacing,
      imageSize: imageSize ?? style.imageSize,
      alignment: alignment ?? style.alignment,
      sections,
      corner: layout === "gallery" ? style.corner : null,
    },
  };
}

export function setScreen(view: AppViewSpec, screen: AppScreen, patch: AppLayoutOverride) {
  const next = { ...view };
  const values = Object.fromEntries(
    Object.entries(patch).filter(([, v]) => v !== undefined && (!Array.isArray(v) || v.length)),
  );
  if (Object.keys(values).length) next[screen] = values;
  else delete next[screen];
  return next;
}

// Reconcile inherited constraints when a shared field disappears or becomes a toggle.
export function reconcileScreens(design: AppDesign, view: AppViewSpec) {
  let next = view;
  for (const size of sizes) {
    if (!view[size]) continue;
    const patch = { ...view[size] };
    patch.order = patch.order?.filter((id) => view.fields.includes(id));
    patch.hidden = patch.hidden?.filter(
      (id) =>
        view.fields.includes(id) &&
        !view.actions.some((a) => a.type === "toggle" && a.field === id),
    );
    if (patch.hidden?.length === view.fields.length) patch.hidden.shift();
    if (
      (patch.layout ?? view.layout) === "gallery" &&
      !fieldsFor(design, view).some((f) => f.kind.type === "image" && !patch.hidden?.includes(f.id))
    )
      patch.layout = "list";
    next = setScreen(next, size, patch);
  }
  return next;
}

// Older galleries always put artwork first. Preserve that order when the user
// starts placing fields explicitly, including when they change only spacing.
export function visualView(design: AppDesign, view: AppViewSpec) {
  if (view.appearance) return { ...view, appearance: view.appearance };
  const fields = fieldsFor(design, view);
  if (view.layout === "gallery")
    fields.sort((a, b) => Number(b.kind.type === "image") - Number(a.kind.type === "image"));
  return { ...view, fields: fields.map((f) => f.id), appearance: defaults };
}

export function reviseView(view: AppViewSpec, patch: Partial<AppViewSpec>) {
  const next = { ...view, ...patch };
  if (next.appearance) {
    const { sections, corner } = next.appearance;
    // Section boundaries are positions. A hidden field shifts the subsequent
    // boundaries, and a group with no remaining fields disappears.
    const removed = view.fields.findIndex((id) => !next.fields.includes(id));
    next.appearance = {
      ...next.appearance,
      corner:
        next.layout === "gallery" &&
        next.actions.some((a) => a.type === "toggle" && a.field === corner)
          ? corner
          : null,
      sections:
        removed < 0
          ? sections
          : sections.flatMap((s, i) => {
              const end = sections[i + 1]?.start ?? view.fields.length;
              if (s.start === removed && end === removed + 1) return [];
              return [{ ...s, start: s.start > removed ? s.start - 1 : s.start }];
            }),
    };
  }
  return next;
}

export function moved<T>(items: T[], from: number, to: number) {
  const copy = [...items];
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}

export function moveSection(view: ReturnType<typeof visualView>, from: number, to: number) {
  const { sections } = view.appearance;
  const groups = sections.map(({ title, start }, i) => ({
    title,
    ids: view.fields.slice(start, sections[i + 1]?.start),
  }));
  const fields = view.fields.slice(0, sections[0]!.start);
  const reordered = moved(groups, from, to).map(({ title, ids }) => {
    const start = fields.length;
    fields.push(...ids);
    return { title, start };
  });
  return { ...view, fields, appearance: { ...view.appearance, sections: reordered } };
}

function description(field: AppField) {
  const kind = field.kind;
  const type =
    kind.type === "money"
      ? kind.currency
      : kind.type === "references"
        ? "links to " + kind.collection
        : kind.type;
  return field.label + " (" + type + (field.required ? ", required" : "") + ")";
}

// Compare by stable IDs, including fields that are hidden in every view.
export function changes(before: AppDesign | null, after: AppDesign) {
  const lines: string[] = [];
  if (!before) lines.push("New app · " + after.name);
  else if (before.name !== after.name) lines.push("Rename " + before.name + " → " + after.name);
  for (const c of before?.collections ?? [])
    if (!after.collections.some((n) => n.id === c.id)) lines.push("Remove collection " + c.id);
  for (const c of after.collections) {
    const old = before?.collections.find((b) => b.id === c.id);
    const prefix = after.collections.length > 1 ? c.id + " · " : "";
    if (!old && before) lines.push("New collection " + c.id);
    for (const f of old?.fields ?? [])
      if (!c.fields.some((n) => n.id === f.id)) lines.push(prefix + "Remove " + description(f));
    for (const f of c.fields) {
      const prior = old?.fields.find((b) => b.id === f.id);
      if (!prior) lines.push(prefix + "Add " + description(f));
      else if (description(prior) !== description(f))
        lines.push(prefix + description(prior) + " → " + description(f));
    }
  }
  for (const v of before?.views ?? [])
    if (!after.views.some((n) => n.id === v.id)) lines.push("Remove view " + v.id);
  if (before && before.views[0]?.id !== after.views[0]?.id)
    lines.push("Open in " + after.views[0]!.id);
  for (const v of after.views) {
    const prior = before?.views.find((b) => b.id === v.id);
    const prefix = v.id + " · ";
    for (const size of sizes) {
      const old = prior?.[size];
      const next = v[size];
      if (!old && !next) continue;
      const labels = {
        layout: "View type",
        imageSize: "Artwork size",
        spacing: "Spacing",
        alignment: "Alignment",
        order: "Field order",
        hidden: "Hidden fields",
      };
      for (const key of Object.keys(labels) as (keyof AppLayoutOverride)[]) {
        if (JSON.stringify(old?.[key]) === JSON.stringify(next?.[key])) continue;
        const value = next?.[key];
        const fields = fieldsFor(after, v);
        const result = Array.isArray(value)
          ? value
              .map((id) =>
                fieldName(
                  fields.find((f) => f.id === id)!,
                  fields,
                ),
              )
              .join(", ")
          : (value ?? "Shared");
        lines.push(prefix + sizeName[size] + " · " + labels[key] + " → " + result);
      }
    }
    if (!prior) lines.push(prefix + "New " + v.layout + " view of " + v.collection);
    else if (prior.layout !== v.layout || prior.collection !== v.collection)
      lines.push(
        prefix +
          prior.layout +
          " of " +
          prior.collection +
          " → " +
          v.layout +
          " of " +
          v.collection,
      );
    const fields = fieldsFor(after, v);
    const style = v.appearance ?? defaults;
    const oldStyle = prior?.appearance ?? defaults;
    if (style.imageSize !== oldStyle.imageSize)
      lines.push(prefix + "Artwork size · " + style.imageSize);
    if (style.spacing !== oldStyle.spacing) lines.push(prefix + "Spacing · " + style.spacing);
    if (style.alignment !== oldStyle.alignment)
      lines.push(prefix + "Alignment · " + style.alignment);
    if (style.corner !== oldStyle.corner)
      lines.push(
        prefix +
          (style.corner
            ? "Pin " +
              fieldName(
                fields.find((f) => f.id === style.corner)!,
                fields,
              ) +
              " at top right"
            : "Unpin toggle"),
      );
    if (JSON.stringify(style.sections) !== JSON.stringify(oldStyle.sections))
      lines.push(
        prefix +
          (style.sections.length
            ? "Sections · " + style.sections.map((s) => s.title + " at " + (s.start + 1)).join(", ")
            : "Remove sections"),
      );
    if (prior && !!prior.appearance !== !!v.appearance && v.layout === "gallery")
      lines.push(prefix + (v.appearance ? "Use field order for artwork" : "Show artwork first"));
    if (prior && before) {
      const old = fieldsFor(before, prior);
      for (const f of old)
        if (!v.fields.includes(f.id)) lines.push(prefix + "Hide " + fieldName(f, old));
      if (
        v.fields.filter((id) => prior.fields.includes(id)).join(",") !==
        prior.fields.filter((id) => v.fields.includes(id)).join(",")
      )
        lines.push(prefix + "Reorder fields");
    }
    const shown = fields.filter((f) => !prior?.fields.includes(f.id));
    if (shown.length)
      lines.push(prefix + "Show " + shown.map((f) => fieldName(f, fields)).join(", "));
    if (before && prior) {
      const old = fieldsFor(before, prior);
      for (const action of prior.actions)
        if (!v.actions.some((a) => sameAction(a, action)))
          lines.push(prefix + "Remove action · " + describeAction(action, old));
    }
    for (const action of v.actions)
      if (!prior?.actions.some((a) => sameAction(a, action)))
        lines.push(prefix + "Allow action · " + describeAction(action, fields));
    if (!prior && !v.actions.length) lines.push(prefix + "Read only");
  }
  return lines;
}
