import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { Host } from "../host/host.ts";
import type { Elements, Problem } from "./sketches.ts";

// Resolve the shared client's extensionless imports as Vite does.
registerHooks({
  resolve: (spec, context, next) =>
    next(
      spec.startsWith(".") && !spec.endsWith(".ts") && context.parentURL?.includes("/libs/client/")
        ? spec + ".ts"
        : spec,
      context,
    ),
});
const { createHost } = await import("../host/host.ts");
const {
  bindSketchPairing,
  deleteSketch,
  forgetSketches,
  hasBoardRecord,
  hasSketch,
  openSketch,
  sharedRecord,
  sweepSketches,
} = await import("./sketches.ts");

const day = 24 * 60 * 60 * 1000;
const shapes = (...ids: string[]) => ids.map((id) => ({ id })) as unknown as Elements;
let full = false;
/** Object.keys lists only entries, as it does for the browser's own storage. */
class MemoryStorage {
  [name: string]: unknown;
  static {
    for (const [name, value] of Object.entries({
      getItem(this: MemoryStorage, name: string) {
        return Object.hasOwn(this, name) ? this[name] : null;
      },
      setItem(this: MemoryStorage, name: string, value: string) {
        if (full) throw new DOMException("Full", "QuotaExceededError");
        this[name] = value;
      },
      removeItem(this: MemoryStorage, name: string) {
        delete this[name];
      },
    }))
      Object.defineProperty(this.prototype, name, { value });
  }
}
let storage: MemoryStorage;
let here: Host;
let orchard: Host;
const saved = (name: string) => {
  const text = storage["tuki.whiteboard." + name];
  return text ? JSON.parse(text as string).elements.map(({ id }: { id: string }) => id) : null;
};
const put = (name: string, updated: number) =>
  (storage["tuki.whiteboard." + name] = JSON.stringify({ updated, elements: shapes(name) }));

beforeEach(() => {
  full = false;
  storage = new MemoryStorage();
  Object.assign(globalThis, { localStorage: storage });
  const host = (id: string) => {
    const host = createHost(id, () => ({}) as never);
    host.chats.setState({ threads: { map: {} as never, guide: {} as never } });
    return host;
  };
  here = host("");
  orchard = host("orchard");
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100 * day });
});
afterEach(() => mock.timers.reset());

test("side chat cleanup requires both board records to be absent on this device", () => {
  put("map", 1);
  assert.equal(hasBoardRecord(here, "map"), true, "keep the side chat with a private sketch");
  assert.equal(hasBoardRecord(orchard, "map"), false);
  assert.equal(hasBoardRecord(here, "guide"), false);
  storage["tuki.sharedBoard.guide"] = "unreadable";
  assert.equal(hasBoardRecord(here, "guide"), true);
  deleteSketch(here, "map");
  assert.equal(hasBoardRecord(here, "map"), false);
  Object.defineProperty(storage, "getItem", {
    value: () => {
      throw new DOMException("Blocked");
    },
  });
  assert.equal(hasBoardRecord(here, "map"), true);
});

test("edits are saved after a pause and when the board closes, for one thread and host", () => {
  const sketch = openSketch(here, "map", () => {});
  sketch.change(shapes("box"));
  sketch.change(shapes("box", "arrow"));
  assert.equal(saved("map"), null);
  mock.timers.tick(300);
  assert.deepEqual(saved("map"), ["box", "arrow"]);
  sketch.change(shapes("box"));
  sketch.flush();
  assert.deepEqual(saved("map"), ["box"]);
  assert.equal(hasSketch(here, "guide"), false);
  assert.equal(hasSketch(orchard, "map"), false);
  openSketch(orchard, "map", () => {}).change(shapes("tree"));
  mock.timers.tick(300);
  assert.deepEqual([saved("map"), saved("orchard:map")], [["box"], ["tree"]]);
  assert.deepEqual(openSketch(here, "map", () => {}).elements, shapes("box"));
});

test("looking at a sketch writes nothing and an emptied one leaves nothing behind", () => {
  put("map", 1);
  const before = storage["tuki.whiteboard.map"];
  const sketch = openSketch(here, "map", () => {});
  sketch.flush();
  assert.equal(storage["tuki.whiteboard.map"], before);
  sketch.change([]);
  sketch.flush();
  assert.deepEqual(Object.keys(storage), []);
});

test("another window's newer sketch survives until someone chooses", () => {
  const problems: (Problem | undefined)[] = [];
  const mine = openSketch(here, "map", (problem) => problems.push(problem));
  const theirs = openSketch(here, "map", () => {});
  theirs.change(shapes("theirs"));
  theirs.flush();
  mine.change(shapes("mine"));
  mine.flush();
  assert.deepEqual(saved("map"), ["theirs"], "an older window must not replace a newer sketch");
  assert.deepEqual(problems, ["changed"]);
  assert.equal(mine.flush(), "changed");
  assert.deepEqual(saved("map"), ["theirs"]);

  mine.reload();
  assert.deepEqual(mine.elements, shapes("theirs"));
  assert.equal(problems.at(-1), undefined);
  mine.change(shapes("theirs", "mine"));
  mine.flush();
  assert.deepEqual(saved("map"), ["theirs", "mine"]);

  theirs.change(shapes("again"));
  theirs.flush();
  assert.deepEqual(saved("map"), ["theirs", "mine"]);
  theirs.keep();
  assert.deepEqual(saved("map"), ["again"]);
});

test("a failed copy never schedules a rollback over the private sketch", () => {
  put("map", 1);
  const sketch = openSketch(here, "map", () => {});
  full = true;
  assert.equal(sketch.saveCopy(shapes("copy")), false);
  assert.deepEqual(sketch.elements, shapes("map"));
  full = false;
  put("map", 2);
  assert.equal(sketch.saveCopy(shapes("copy")), false);
  assert.equal(sketch.flush(), undefined);
  assert.equal(sketch.reload(), true);
  assert.equal(sketch.saveCopy(shapes("map", "copy")), true);
  assert.deepEqual(saved("map"), ["map", "copy"]);
});

test("discard cancels the pending save and the final flush", () => {
  put("map", 1);
  const sketch = openSketch(here, "map", () => {});
  sketch.change(shapes("new"));
  full = true;
  assert.equal(sketch.flush(), "failed");
  sketch.change(shapes("newer"));
  sketch.discard();
  full = false;
  mock.timers.tick(300);
  sketch.flush();
  assert.deepEqual(saved("map"), ["map"]);
});

test("a blocked read cannot replace local edits or accept a different version", () => {
  const problems: (Problem | undefined)[] = [];
  const sketch = openSketch(here, "map", (problem) => problems.push(problem));
  sketch.change(shapes("mine"));
  put("map", 1);
  assert.equal(sketch.flush(), "changed");
  Object.assign(globalThis, { localStorage: undefined });
  try {
    assert.equal(sketch.reload(), false);
    assert.deepEqual(sketch.elements, shapes("mine"));
    sketch.keep();
    assert.equal(problems.at(-1), "failed");
  } finally {
    Object.assign(globalThis, { localStorage: storage });
  }
  assert.equal(sketch.flush(), "changed");
  assert.deepEqual(saved("map"), ["map"]);
  sketch.keep();
  assert.deepEqual(saved("map"), ["mine"]);
});

test("a full store reports the unsaved edit and the next save recovers", () => {
  const problems: (Problem | undefined)[] = [];
  const sketch = openSketch(here, "map", (problem) => problems.push(problem));
  full = true;
  sketch.change(shapes("box"));
  mock.timers.tick(300);
  assert.deepEqual(problems, ["failed"]);
  assert.equal(sketch.flush(), "failed");
  problems.pop();
  full = false;
  sketch.flush();
  assert.deepEqual(problems, ["failed", undefined]);
  assert.deepEqual(saved("map"), ["box"]);
});

test("a damaged sketch opens empty and someone can replace it", () => {
  for (const damaged of ["{", "null", '{"updated":1}']) {
    storage["tuki.whiteboard.map"] = damaged;
    const problems: (Problem | undefined)[] = [];
    const sketch = openSketch(here, "map", (problem) => problems.push(problem));
    assert.deepEqual(sketch.elements, []);
    sketch.flush();
    assert.equal(storage["tuki.whiteboard.map"], damaged);
    sketch.change(shapes("box"));
    assert.equal(sketch.flush(), undefined);
    assert.deepEqual(problems, [undefined]);
    assert.deepEqual(saved("map"), ["box"]);
  }
});

test("a pending sketch save survives hiding its project", () => {
  const sketch = openSketch(here, "map", () => {});
  sketch.change(shapes("box"));
  here.chats.setState({ threads: {}, hiddenThreadIds: new Set(["map"]) });
  sketch.flush();
  assert.deepEqual(saved("map"), ["box"], "hiding a project must preserve a pending sketch edit");
});

test("a late save cannot bring back the sketch of a deleted thread", () => {
  const saved = openSketch(here, "map", () => {});
  saved.change(shapes("box"));
  saved.flush();
  saved.change(shapes("box", "arrow"));
  const unsaved = openSketch(here, "guide", () => {});
  unsaved.change(shapes("box"));
  here.chats.setState({ threads: {} });
  deleteSketch(here, "map");
  deleteSketch(here, "guide");
  mock.timers.tick(300);
  saved.flush();
  unsaved.flush();
  assert.deepEqual(Object.keys(storage), [], "a deleted thread must stay without a sketch");
});

test("the sweep removes only this host's sketches of long-gone threads", () => {
  put("map", 1);
  put("gone", 1);
  put("recent", 80 * day);
  put("orchard:gone", 1);
  storage["tuki.whiteboard.damaged"] = "{";
  storage["tuki.selectedThread"] = "gone";
  sweepSketches(here, (id) => id === "map");
  assert.deepEqual(Object.keys(storage).sort(), [
    "tuki.selectedThread",
    "tuki.whiteboard.map",
    "tuki.whiteboard.orchard:gone",
    "tuki.whiteboard.recent",
  ]);
  sweepSketches(orchard, () => false);
  assert.equal(saved("orchard:gone"), null);
  assert.deepEqual(saved("map"), ["map"]);
});

test("a local reconnect cannot sweep sketches on a paired host or another pairing", () => {
  const paired = createHost("orchard", () => ({}) as never, "first");
  const other = createHost("orchard", () => ({}) as never, "second");
  for (const host of [paired, other]) {
    host.chats.setState({ threads: here.chats.getState().threads });
    for (const id of ["map", "guide"]) {
      const sketch = openSketch(host, id, () => {});
      sketch.change(shapes(host.pairing!));
      sketch.flush();
    }
  }
  mock.timers.tick(31 * day);
  sweepSketches(here, () => false);
  sweepSketches(orchard, () => false);
  assert.ok(hasSketch(paired, "map"), "Local cleanup must preserve a live paired sketch");
  sweepSketches(paired, (id) => id === "map");
  assert.ok(hasSketch(paired, "map"));
  assert.equal(hasSketch(paired, "guide"), false);
  assert.ok(hasSketch(other, "guide"));
  assert.deepEqual(openSketch(other, "map", () => {}).elements, shapes("second"));
});

test("revoking a pairing clears only its direct and linked sketches", () => {
  const phone = createHost("", () => ({}) as never);
  bindSketchPairing(phone, "first");
  put('["first",""]:map', 1);
  put('["first","orchard"]:map', 1);
  put('["first-other",""]:map', 1);
  put("map", 1);
  assert.ok(hasSketch(phone, "map"));
  forgetSketches(phone);
  assert.equal(saved('["first",""]:map'), null);
  assert.equal(saved('["first","orchard"]:map'), null);
  assert.ok(saved('["first-other",""]:map'), "Revocation must preserve another pairing");
  assert.ok(hasSketch(here, "map"));
  assert.equal(hasSketch(phone, "map"), false);
});

test("forgetting a locked phone clears every sketch and nothing else", () => {
  put("map", 1);
  put("orchard:map", 1);
  storage["tuki.recentIcons"] = "[]";
  forgetSketches();
  assert.deepEqual(Object.keys(storage), ["tuki.recentIcons"]);
});

test("unsaved shared edits return on this device and leave with their thread", () => {
  const names = () =>
    Object.keys(storage)
      .filter((name) => name.startsWith("tuki.sharedBoard."))
      .sort();
  const edited = (host: Host, id: string) => {
    const record = sharedRecord(host, id, () => {});
    record.remember(true);
    record.keep({ drawing: "first", elements: shapes("box") });
    record.flush();
    return record;
  };
  edited(here, "map");
  const again = sharedRecord(here, "map", () => {});
  assert.equal(again.open, true);
  assert.deepEqual(again.unsaved, { drawing: "first", elements: shapes("box") });
  assert.equal(sharedRecord(orchard, "map", () => {}).open, false);
  // Saving clears the edits. The thread still reopens its shared board.
  again.keep(undefined);
  assert.equal(sharedRecord(here, "map", () => {}).unsaved, undefined);
  assert.equal(sharedRecord(here, "map", () => {}).open, true);
  again.remember(false);
  assert.deepEqual(names(), []);

  const late = edited(here, "map");
  edited(orchard, "map");
  deleteSketch(here, "map");
  assert.deepEqual(names(), ["tuki.sharedBoard.orchard:map"]);
  late.keep({ drawing: "first", elements: shapes("late") });
  here.chats.setState({ threads: {} });
  late.flush();
  assert.deepEqual(names(), ["tuki.sharedBoard.orchard:map"], "a deleted thread stays gone");
  mock.timers.tick(31 * day);
  sweepSketches(here, () => false);
  assert.deepEqual(names(), ["tuki.sharedBoard.orchard:map"], "another host keeps its edits");
  sweepSketches(orchard, () => false);
  assert.deepEqual(names(), []);

  const phone = createHost("", () => ({}) as never);
  phone.chats.setState({ threads: orchard.chats.getState().threads });
  bindSketchPairing(phone, "first");
  edited(phone, "map");
  edited(orchard, "map");
  forgetSketches(phone);
  assert.deepEqual(names(), ["tuki.sharedBoard.orchard:map"], "revocation clears one pairing");
  forgetSketches();
  assert.deepEqual(names(), []);
});

test("a full store reports unsaved shared edits and keeps them for the next attempt", () => {
  const reports: (Problem | undefined)[] = [];
  const record = sharedRecord(here, "map", (problem) => reports.push(problem));
  full = true;
  record.keep({ drawing: "first", elements: shapes("box") });
  mock.timers.tick(300);
  assert.deepEqual(reports, ["failed"]);
  full = false;
  record.flush();
  assert.deepEqual(reports, ["failed", undefined]);
  assert.deepEqual(sharedRecord(here, "map", () => {}).unsaved?.elements, shapes("box"));
});

test("blocked storage opens an empty board and never interrupts a thread update", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("Blocked", "SecurityError");
    },
  });
  try {
    const problems: (Problem | undefined)[] = [];
    const sketch = openSketch(here, "map", (problem) => problems.push(problem));
    assert.deepEqual(sketch.elements, []);
    sketch.change(shapes("box"));
    sketch.flush();
    assert.deepEqual(problems, ["failed"]);
    assert.doesNotThrow(() => {
      deleteSketch(here, "map");
      sweepSketches(here, () => false);
      forgetSketches();
    });
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: storage,
    });
  }
});
