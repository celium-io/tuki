import type { Elements } from "./sketches";

type Shape = Elements[number];
type Fields = Record<string, unknown>;

// The server applies the same limits. Checking here names the shape before anything is sent.
const maxShapes = 2000;
const maxBytes = 2 * 1024 * 1024;
const maxText = 32768;
const allowed = new Set(["rectangle", "ellipse", "diamond", "line", "arrow", "freedraw", "text"]);
const names: Record<string, string> = { freedraw: "pencil stroke", magicframe: "frame" };
const bytes = (text: string) => new TextEncoder().encode(text).length;

/** What stops a drawing from being shared. */
export interface Issue {
  message: string;
  id?: string;
  /** `plain` can correct it. */
  removable?: boolean;
}

function describe(shape: Shape) {
  const text = shape.type === "text" ? shape.text.trim() : "";
  if (text) return `The text “${Array.from(text).slice(0, 40).join("")}”`;
  return `The ${names[shape.type] ?? shape.type} at ${Math.round(shape.x)}, ${Math.round(shape.y)}`;
}

export function findIssue(elements: Elements): Issue | undefined {
  if (elements.length > maxShapes)
    return {
      message: `This drawing has ${elements.length} shapes. A shared board can hold up to ${maxShapes}. Remove some to save.`,
    };
  if (bytes(JSON.stringify(elements)) > maxBytes)
    return {
      message: "This drawing is larger than 2 MiB. Remove some shapes or pencil strokes to save.",
    };
  for (const shape of elements) {
    const found = (reason: string, removable = false) => ({
      message: `${describe(shape)} ${reason}`,
      id: shape.id,
      removable,
    });
    if (!allowed.has(shape.type))
      return found("cannot be shared. Shared boards hold shapes and text.", true);
    if (shape.link) return found("has a link. Shared boards cannot hold links.", true);
    if (shape.frameId) return found("belongs to a frame. Shared boards cannot hold frames.", true);
    if (
      shape.type === "text" &&
      (bytes(shape.text) > maxText || bytes(shape.originalText ?? "") > maxText)
    )
      return found("is too long. Split it into shorter texts to save.");
  }
}

/** Keeps shapes and text, without links, frames or attached data. */
export function plain(elements: Elements): Elements {
  return elements
    .filter((shape) => allowed.has(shape.type))
    .map((shape) => {
      if (!shape.link && !shape.frameId && !shape.customData) return shape;
      const { customData: _, ...rest } = shape;
      return { ...rest, link: null, frameId: null } as Shape;
    });
}

// The editor and the server change these without changing what a drawing shows.
const volatile = new Set(["version", "versionNonce", "updated", "index"]);

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  // A stored number can come back with a different last digit.
  if (typeof a === "number" && typeof b === "number")
    return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => equal(item, b[i]))
    );
  const left = a as Fields;
  const right = b as Fields;
  // JSON leaves out undefined fields.
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every(
    (key) => volatile.has(key) || equal(left[key], right[key]),
  );
}

/** Compares what two drawings contain, whoever stored them. */
export const same = (a: Elements, b: Elements) => equal(a, b);
export const sameShape = (a: Shape, b: Shape) => equal(a, b);

/** Shapes added or changed since `before`, with the labels and boxes they belong to. */
export function changedShapes(before: Elements, after: Elements): Elements {
  const old = new Map(before.map((shape) => [shape.id, shape]));
  const changed = new Set<string>();
  for (const shape of after) {
    const previous = old.get(shape.id);
    if (previous && equal(previous, shape)) continue;
    changed.add(shape.id);
    if (shape.type === "text" && shape.containerId) changed.add(shape.containerId);
  }
  return after.filter(
    (shape) =>
      changed.has(shape.id) ||
      (shape.type === "text" && !!shape.containerId && changed.has(shape.containerId)),
  );
}

/** Adds copies to the right of a drawing. New IDs keep both drawings intact. */
export function addCopies(elements: Elements, added: Elements): Elements {
  const ids = new Map(added.map((shape) => [shape.id, crypto.randomUUID() as string]));
  const groups = new Map<string, string>();
  const group = (id: string) => {
    if (!groups.has(id)) groups.set(id, crypto.randomUUID());
    return groups.get(id)!;
  };
  // A line can reach to the left of its own start.
  const edges = (shape: Shape) => {
    const xs = "points" in shape ? shape.points.map(([x]) => x) : [0, shape.width];
    return [shape.x + Math.min(...xs), shape.x + Math.max(...xs)] as const;
  };
  const right = Math.max(...elements.map((shape) => edges(shape)[1]));
  const left = Math.min(...added.map((shape) => edges(shape)[0]));
  const shift = elements.length && added.length ? right + 80 - left : 0;
  const copies = structuredClone([...added]).map((shape) => {
    const copy = shape as unknown as Fields;
    const binding = (key: string) => {
      const target = copy[key] as { elementId: string } | null | undefined;
      const id = target && ids.get(target.elementId);
      if (key in copy) copy[key] = id ? { ...target, elementId: id } : null;
    };
    copy.id = ids.get(shape.id);
    copy.x = shape.x + shift;
    copy.groupIds = (shape.groupIds ?? []).map(group);
    copy.boundElements = (shape.boundElements ?? []).flatMap((bound) => {
      const id = ids.get(bound.id);
      return id ? [{ ...bound, id }] : [];
    });
    if (shape.type === "text")
      copy.containerId = (shape.containerId && ids.get(shape.containerId)) ?? null;
    binding("startBinding");
    binding("endBinding");
    // The editor assigns the order again.
    delete copy.index;
    return shape;
  });
  return [...elements, ...copies];
}

/** The editor pastes this as shapes. */
export const clipboardText = (elements: Elements) =>
  JSON.stringify({ type: "excalidraw/clipboard", elements, files: {} });
