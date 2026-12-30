import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { Host } from "../host/host";

// Sketches stay on this device. Nothing here may send one to the server.
const prefix = "tuki.whiteboard.";
// Whether a thread last showed its shared board, and edits that are not saved there yet.
const sharedPrefix = "tuki.sharedBoard.";
const prefixes = [prefix, sharedPrefix];
const abandoned = 30 * 24 * 60 * 60 * 1000;
// A direct phone connection learns its public pairing ID in the first view.
// A linked host already carries the ID of the phone that opened it.
const phones = new WeakMap<Host, string | null>();
export function bindSketchPairing(host: Host, id?: string) {
  phones.set(host, id || null);
}
// Cleanup enumerates a prefix. Keep the entire pairing and host before
// the separator so a local sweep cannot treat a linked key as a thread.
const scope = (host: Host, prefix: string) => {
  const pairing = host.pairing ?? phones.get(host);
  if (pairing === null) throw new Error("Sketch storage needs a paired device.");
  if (pairing) return prefix + JSON.stringify([pairing, host.id]) + ":";
  return host.id ? prefix + host.id + ":" : prefix;
};
const key = (host: Host, id: string) => scope(host, prefix) + id;
/** A late save must not bring back the drawing of a deleted thread. */
function threadExists(host: Host, id: string) {
  const { threads, hiddenThreadIds } = host.chats.getState();
  return !!threads[id] || !!hiddenThreadIds?.has(id);
}

export type Elements = readonly ExcalidrawElement[];
/** `changed` means another window wrote a newer version. `failed` means the browser refused. */
export type Problem = "changed" | "failed";

function read(host: Host, id: string) {
  // The stored text also identifies the version a window opened or wrote last.
  let saved: string | null;
  try {
    saved = localStorage.getItem(key(host, id));
  } catch {
    return;
  }
  try {
    const elements: unknown = saved && JSON.parse(saved).elements;
    return { saved, elements: Array.isArray(elements) ? (elements as Elements) : [] };
  } catch {
    return { saved, elements: [] };
  }
}

export const hasSketch = (host: Host, id: string) => !!read(host, id)?.elements.length;

/** Discard a blank side chat only when both local stores are known to be empty. */
export function hasBoardRecord(host: Host, id: string) {
  try {
    return prefixes.some((prefix) => localStorage.getItem(scope(host, prefix) + id) !== null);
  } catch {
    return true;
  }
}

/** One open board. Edits are saved after a short pause and when the board closes. */
export function openSketch(host: Host, id: string, report: (problem?: Problem) => void) {
  let { saved, elements } = read(host, id) ?? { saved: null, elements: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  function write(drawing: Elements): Problem | undefined {
    try {
      const name = key(host, id);
      if (localStorage.getItem(name) !== saved) return "changed";
      const next = drawing.length
        ? JSON.stringify({ updated: Date.now(), elements: drawing })
        : null;
      if (next) localStorage.setItem(name, next);
      else localStorage.removeItem(name);
      saved = next;
      elements = drawing;
      dirty = false;
    } catch {
      return "failed";
    }
  }
  function flush() {
    clearTimeout(timer);
    if (!dirty || !threadExists(host, id)) return;
    const problem = write(elements);
    report(problem);
    return problem;
  }
  function discard() {
    clearTimeout(timer);
    dirty = false;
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
    discard,
    /** A failed copy stays on the shared board. It isn't an edit to the private sketch. */
    saveCopy(drawing: Elements) {
      return !dirty && threadExists(host, id) && !write(drawing);
    },
    /** Replaces the version from the other window. */
    keep() {
      const current = read(host, id);
      if (!current) return report("failed");
      saved = current.saved;
      flush();
    },
    /** Drops these edits and opens the version from the other window. */
    reload() {
      const current = read(host, id);
      if (!current) {
        if (dirty) report("failed");
        return false;
      }
      discard();
      ({ saved, elements } = current);
      report();
      return true;
    },
  };
}

interface SharedRecord {
  /** Reopen the shared board instead of the private sketch. */
  open?: boolean;
  /** `drawing` identifies the saved version that these edits started from. */
  unsaved?: { drawing: string; elements: Elements };
  /** Changes each time a window stores `unsaved`. */
  version?: string;
}

/** What this device remembers about a thread's shared board. */
export function sharedRecord(host: Host, id: string, report: (problem?: Problem) => void) {
  const key = () => scope(host, sharedPrefix) + id;
  function load(): SharedRecord {
    try {
      return JSON.parse(localStorage.getItem(key()) ?? "{}") ?? {};
    } catch {
      return {};
    }
  }
  let record = load();
  // The edits this window opened or stored last.
  let known = record.version;
  let changes: SharedRecord = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    clearTimeout(timer);
    if (!threadExists(host, id)) return;
    const stored = load();
    // Another window can have settled or replaced the edits that this one still shows.
    if (record.unsaved && stored.version !== known)
      changes = { unsaved: record.unsaved, ...changes };
    if (!Object.keys(changes).length) return;
    try {
      const name = key();
      const { open, unsaved } = { ...stored, ...changes };
      // Another window can have written either field. Its edits stay until it settles them.
      const other = "unsaved" in changes && !!stored.unsaved && stored.version !== known;
      const next: SharedRecord = { open, unsaved: other ? stored.unsaved : unsaved };
      if (next.unsaved)
        next.version = "unsaved" in changes && !other ? crypto.randomUUID() : stored.version;
      // Writing what is stored already would wake every other window, and each would answer.
      const written = other && !!open === !!stored.open;
      if (!written) {
        if (next.open || next.unsaved)
          localStorage.setItem(name, JSON.stringify({ ...next, updated: Date.now() }));
        else localStorage.removeItem(name);
      }
      if (other && unsaved) {
        changes = { unsaved };
        return report("changed");
      }
      if ("unsaved" in changes && !other) known = next.version;
      changes = {};
      report();
    } catch {
      report("failed");
    }
  }
  function change(next: SharedRecord) {
    record = { ...record, ...next };
    changes = { ...changes, ...next };
  }
  return {
    get open() {
      return !!record.open;
    },
    get unsaved() {
      return record.unsaved;
    },
    remember(open: boolean) {
      if (!!record.open === open) return;
      change({ open });
      flush();
    },
    keep(unsaved: SharedRecord["unsaved"]) {
      if (!unsaved && !record.unsaved) return;
      change({ unsaved });
      clearTimeout(timer);
      if (unsaved) timer = setTimeout(flush, 300);
      else flush();
    },
    flush,
    /** Another window changed this device's storage. */
    changed({ key }: Pick<StorageEvent, "key">) {
      if (record.unsaved && key?.startsWith(sharedPrefix) && key.endsWith(id)) flush();
    },
  };
}

export function deleteSketch(host: Host, id: string) {
  try {
    for (const prefix of prefixes) localStorage.removeItem(scope(host, prefix) + id);
  } catch {
    // Storage cleanup must not interrupt a thread update.
  }
}

/** Removes sketches whose thread was deleted while this device was away. */
export function sweepSketches(host: Host, exists: (id: string) => boolean) {
  try {
    const owned = prefixes.map((prefix) => scope(host, prefix));
    for (const name of Object.keys(localStorage)) {
      const own = owned.find((own) => name.startsWith(own));
      const id = own ? name.slice(own.length) : "";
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
  const owned = prefixes.map((prefix) =>
    pairing ? prefix + "[" + JSON.stringify(pairing) + "," : prefix,
  );
  try {
    for (const name of Object.keys(localStorage))
      if (owned.some((own) => name.startsWith(own))) localStorage.removeItem(name);
  } catch {
    // Forgetting a computer continues without browser storage.
  }
}
