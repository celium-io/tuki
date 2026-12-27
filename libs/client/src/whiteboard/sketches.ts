import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { Host } from "../host/host";

// Sketches stay on this device. Nothing here may send one to the server.
const prefix = "tuki.whiteboard.";
const abandoned = 30 * 24 * 60 * 60 * 1000;
// A direct phone connection learns its public pairing ID in the first view.
// A linked host already carries the ID of the phone that opened it.
const phones = new WeakMap<Host, string | null>();
export function bindSketchPairing(host: Host, id?: string) {
  phones.set(host, id || null);
}
// Cleanup enumerates a prefix. Keep the entire pairing and host before
// the separator so a local sweep cannot treat a linked key as a thread.
const scope = (host: Host) => {
  const pairing = host.pairing ?? phones.get(host);
  if (pairing === null) throw new Error("Sketch storage needs a paired device.");
  if (pairing) return prefix + JSON.stringify([pairing, host.id]) + ":";
  return host.id ? prefix + host.id + ":" : prefix;
};
const key = (host: Host, id: string) => scope(host) + id;

export type Elements = readonly ExcalidrawElement[];
/** `changed` means another window wrote a newer version. `failed` means the browser refused. */
export type Problem = "changed" | "failed";

function read(host: Host, id: string) {
  // The stored text also identifies the version a window opened or wrote last.
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(key(host, id));
    const elements: unknown = saved && JSON.parse(saved).elements;
    return { saved, elements: Array.isArray(elements) ? (elements as Elements) : [] };
  } catch {
    return { saved, elements: [] };
  }
}

export const hasSketch = (host: Host, id: string) => !!read(host, id).elements.length;

/** One open board. Edits are saved after a short pause and when the board closes. */
export function openSketch(host: Host, id: string, report: (problem?: Problem) => void) {
  let { saved, elements } = read(host, id);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  function write(): Problem | undefined {
    try {
      const name = key(host, id);
      if (localStorage.getItem(name) !== saved) return "changed";
      const next = elements.length ? JSON.stringify({ updated: Date.now(), elements }) : null;
      if (next) localStorage.setItem(name, next);
      else localStorage.removeItem(name);
      saved = next;
      dirty = false;
    } catch {
      return "failed";
    }
  }
  function flush() {
    clearTimeout(timer);
    // A late save must not bring back the sketch of a deleted thread.
    const { threads, hiddenThreadIds } = host.chats.getState();
    if (!dirty || (!threads[id] && !hiddenThreadIds?.has(id))) return;
    const problem = write();
    report(problem);
    return problem;
  }
  return {
    get elements() {
      return elements;
    },
    change(next: Elements) {
      elements = next;
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(flush, 300);
    },
    flush,
    /** Replaces the version from the other window. */
    keep() {
      saved = read(host, id).saved;
      flush();
    },
    /** Drops these edits and opens the version from the other window. */
    reload() {
      clearTimeout(timer);
      ({ saved, elements } = read(host, id));
      dirty = false;
      report();
    },
  };
}

export function deleteSketch(host: Host, id: string) {
  try {
    localStorage.removeItem(key(host, id));
  } catch {
    // Storage cleanup must not interrupt a thread update.
  }
}

/** Removes sketches whose thread was deleted while this device was away. */
export function sweepSketches(host: Host, exists: (id: string) => boolean) {
  try {
    const own = scope(host);
    for (const name of Object.keys(localStorage)) {
      const id = name.startsWith(own) ? name.slice(own.length) : "";
      // A colon marks another host's sketch.
      if (!id || id.includes(":") || exists(id)) continue;
      // A host can restore a backup. Keep recent work in case the thread returns.
      if (!(Date.now() - updated(name) < abandoned)) localStorage.removeItem(name);
    }
  } catch {
    // A blocked store has nothing to clean up.
  }
}
function updated(name: string): number {
  try {
    return JSON.parse(localStorage.getItem(name) ?? "").updated;
  } catch {
    return NaN;
  }
}

/** A late revocation must not erase a newer pairing. Only a locked phone's
 * explicit local reset clears every sketch without a connected host. */
export function forgetSketches(host?: Host) {
  const pairing = host && phones.get(host);
  if (host && !pairing) return;
  if (host) phones.set(host, null);
  const own = pairing ? prefix + "[" + JSON.stringify(pairing) + "," : prefix;
  try {
    for (const name of Object.keys(localStorage))
      if (name.startsWith(own)) localStorage.removeItem(name);
  } catch {
    // Forgetting a computer continues without browser storage.
  }
}
