import { z } from "zod";

export type Dock = "right" | "bottom";
const group = z.object({
  tabs: z.array(z.string()).transform((tabs) => [...new Set(tabs)]),
  active: z.string().optional(),
});
export type TabGroup = z.infer<typeof group>;
// Keep the original right-hand fields so existing windows can read them.
const schema = group.extend({
  bottom: group.optional(),
  foreground: z.literal("bottom").optional(),
});
// A symbol survives layout edits but cannot be saved or restored by JSON.
const terminalOpened = Symbol("terminal opened in this viewer");
export type Layout = z.infer<typeof schema> & { [terminalOpened]?: true };
export const empty: Layout = { tabs: [] };

export function groups(layout: Layout): Record<Dock, TabGroup> {
  return {
    right: { tabs: layout.tabs, active: layout.active },
    bottom: layout.bottom ?? empty,
  };
}

export function location(layout: Layout, id: string): Dock {
  return layout.bottom?.tabs.includes(id) ? "bottom" : "right";
}

function pack(
  previous: Layout,
  { right, bottom }: Record<Dock, TabGroup>,
  foreground: Dock | undefined = previous.foreground,
): Layout {
  const next: Layout = bottom.tabs.length
    ? { ...right, bottom, foreground: foreground === "bottom" ? foreground : undefined }
    : right;
  if (
    previous[terminalOpened] &&
    (right.tabs.includes("terminal") || bottom.tabs.includes("terminal"))
  )
    next[terminalOpened] = true;
  return next;
}

export function filterLayout(layout: Layout, keep: (id: string) => boolean) {
  function filter(group: TabGroup, bottom = false) {
    const tabs = group.tabs.filter((id) => keep(id) && !(bottom && layout.tabs.includes(id)));
    const active = group.active && tabs.includes(group.active) ? group.active : undefined;
    return { tabs, active };
  }
  return pack(layout, { right: filter(layout), bottom: filter(layout.bottom ?? empty, true) });
}

export function openTab(layout: Layout, id?: string, preferred?: Dock): Layout {
  const panes = groups(layout);
  if (!id) {
    panes.right.active = undefined;
    panes.bottom = { tabs: panes.bottom.tabs };
    return pack(layout, panes, "right");
  }
  const target =
    layout.tabs.includes(id) || layout.bottom?.tabs.includes(id)
      ? location(layout, id)
      : (preferred ?? "right");
  const { tabs } = panes[target];
  panes[target] = { tabs: tabs.includes(id) ? tabs : [...tabs, id], active: id };
  const next = pack(layout, panes, target);
  if (id === "terminal") next[terminalOpened] = true;
  return next;
}

export function dismissGroup(layout: Layout, dock: Dock) {
  const panes = groups(layout);
  panes[dock] = { tabs: panes[dock].tabs };
  return pack(layout, panes, dock === "bottom" ? "right" : "bottom");
}

export function removeTab(layout: Layout, id: string): Layout {
  const panes = groups(layout);
  const dock = location(layout, id);
  const group = panes[dock];
  const index = group.tabs.indexOf(id);
  if (index < 0) return layout;
  const tabs = group.tabs.filter((tab) => tab !== id);
  const eligible = (tab: string) => tab !== "terminal" || !!layout[terminalOpened];
  const active =
    group.active === id
      ? (tabs.slice(index).find(eligible) ?? tabs.slice(0, index).findLast(eligible))
      : group.active;
  panes[dock] = { tabs, active };
  return pack(layout, panes);
}

export function moveTab(layout: Layout, id: string, to: Dock, before?: string): Layout {
  const from = location(layout, id);
  if (!groups(layout)[from].tabs.includes(id) || id === before) return layout;
  const panes = groups(removeTab(layout, id));
  const tabs = [...panes[to].tabs];
  const at = before === undefined ? tabs.length : tabs.indexOf(before);
  if (at < 0) return layout;
  tabs.splice(at, 0, id);
  const activate = id !== "terminal" || layout[terminalOpened];
  panes[to] = { tabs, active: activate ? id : panes[to].active };
  return pack(layout, panes, activate ? to : layout.foreground);
}

// Only inert tools can reopen from disk. A terminal's position is a preference,
// never permission to start a shell or replay input.
export function desktopLayouts(layouts: Record<string, Layout>, selected?: string) {
  const saved = Object.entries(layouts).flatMap(([id, layout]) => {
    const safe = filterLayout(
      layout,
      (tab) =>
        ["files", "changes", "browser", "details"].includes(tab) ||
        (tab === "terminal" && location(layout, tab) === "bottom"),
    );
    if (safe.bottom?.active === "terminal") safe.bottom.active = undefined;
    return safe.tabs.length || safe.bottom ? [[id, safe] as const] : [];
  });
  const current = saved.findIndex(([id]) => id === selected);
  if (current >= 0) saved.push(...saved.splice(current, 1));
  return Object.fromEntries(saved.slice(-100));
}

export function readLayouts(raw: string): Record<string, Layout> {
  const layouts = z.record(z.string(), schema.catch(empty)).parse(JSON.parse(raw));
  for (const [key, layout] of Object.entries(layouts)) {
    const safe = filterLayout(layout, () => true);
    if (safe.active === "terminal") safe.active = undefined;
    if (safe.bottom?.active === "terminal") safe.bottom.active = undefined;
    layouts[key] = safe;
  }
  return layouts;
}
