import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import type { BoardAction, BoardView } from "@tuki/protocol";
import type { Elements } from "./sketches.ts";

// Resolve the shared client's extensionless imports as Vite does.
// The mutation run copies these files outside libs/client.
registerHooks({
  resolve: (spec, context, next) =>
    next(
      spec.startsWith(".") &&
        !spec.endsWith(".ts") &&
        !context.parentURL?.includes("/node_modules/")
        ? spec + ".ts"
        : spec,
      context,
    ),
});
const { createHost } = await import("../host/host.ts");
const { openSharedBoard } = await import("./shared.ts");

const at = (...xs: number[]) =>
  xs.map((x, i) => ({
    id: "s" + i,
    type: "rectangle",
    x,
    y: 0,
    width: 9,
    height: 9,
  })) as unknown as Elements;
const xs = (elements?: readonly unknown[]) => (elements as { x: number }[]).map(({ x }) => x);

/** The owner's side of one board, with the checks that the server makes. */
class Owner {
  elements = at(1);
  version = 1;
  access: BoardView["access"] = "edit";
  lost?: BoardView["lost"];
  /** An earlier Tuki version also changes the revision with permissions. */
  grants = 0;
  saves: number[][] = [];
  /** Runs instead of the next answer to a save. */
  interrupt?: (save: () => BoardView) => BoardView;

  get revision() {
    return this.version + "." + this.grants;
  }
  view(elements?: Elements): BoardView {
    if (this.lost)
      return {
        state: "unavailable",
        revision: "",
        drawing: "",
        access: "off",
        agent: "off",
        requests: [],
        lost: this.lost,
      };
    return {
      state: "shared",
      revision: this.revision,
      drawing: String(this.version),
      access: this.access,
      agent: "off",
      requests: [],
      ...(elements && { elements: structuredClone([...elements]) }),
    };
  }
  draw(...xs: number[]) {
    this.elements = at(...xs);
    this.version++;
  }
  answer = async (_: string, action: BoardAction): Promise<BoardView> => {
    if (action.type === "read")
      return this.view(action.known === this.revision ? undefined : this.elements);
    assert.equal(action.type, "save");
    const save = () => {
      if (this.lost) throw new Error("The board owner is offline.");
      if (this.access !== "edit") throw new Error("Whiteboard access denied.");
      if (action.type !== "save" || action.revision !== this.revision)
        throw new Error("Whiteboard changed. Read it again before editing.");
      this.elements = action.elements as unknown as Elements;
      this.version++;
      this.saves.push(xs(this.elements));
      return this.view();
    };
    const { interrupt } = this;
    this.interrupt = undefined;
    return interrupt ? interrupt(save) : save();
  };
}

let storage: Map<string, string>;
let owner: Owner;
let host: ReturnType<typeof createHost>;
beforeEach(() => {
  storage = new Map();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (name: string) => storage.get(name) ?? null,
      setItem: (name: string, value: string) => void storage.set(name, value),
      removeItem: (name: string) => void storage.delete(name),
    },
  });
  owner = new Owner();
  host = createHost(
    "",
    () => ({ board: (...of: Parameters<Owner["answer"]>) => owner.answer(...of) }) as never,
  );
  host.chats.setState({ threads: { map: {} as never } });
});
async function open() {
  const board = openSharedBoard(host, "map");
  await board.refresh();
  return board;
}

test("a clean board follows the owner in the same editor", async () => {
  const board = await open();
  assert.deepEqual([xs(board.state.scene), board.state.opened], [[1], 1]);
  owner.grants++;
  const { scene } = board.state;
  await board.refresh();
  assert.equal(board.state.scene, scene, "A permission change does not touch the canvas");
  owner.draw(1, 2);
  await board.refresh();
  assert.deepEqual([xs(board.state.incoming), board.state.opened], [[1, 2], 1]);
});

test("another person's save warns at once and never replaces either drawing", async () => {
  const board = await open();
  board.edit(at(1, 5));
  owner.draw(1, 7);
  await board.refresh();
  assert.deepEqual(xs(board.state.conflict?.elements), [1, 7]);
  assert.deepEqual(xs(board.state.scene), [1, 5]);
  await board.save();
  assert.deepEqual(owner.saves, []);
  assert.deepEqual(xs(board.changes()), [5]);
  board.discard();
  assert.deepEqual([xs(board.state.scene), board.state.dirty], [[1, 7], false]);
  board.edit(at(1, 7, 8));
  await board.save();
  assert.deepEqual(owner.saves, [[1, 7, 8]]);
});

test("a save that meets a newer drawing becomes a conflict", async () => {
  const board = await open();
  board.edit(at(5));
  owner.draw(7);
  await board.save();
  assert.deepEqual(owner.saves, [], "a retry must not replace a newer drawing");
  assert.deepEqual(xs(owner.elements), [7]);
  assert.ok(board.state.conflict);
  assert.equal(board.state.dirty, true);
});

test("a permission change on an older owner retries the same drawing once", async () => {
  const board = await open();
  board.edit(at(5));
  owner.grants++;
  await board.save();
  assert.deepEqual(
    [owner.saves, board.state.dirty, board.state.problem],
    [[[5]], false, undefined],
  );
});

test("a lost answer is checked against the owner before anything is sent again", async () => {
  const board = await open();
  // The drawing arrived and only the answer was lost.
  board.edit(at(5));
  owner.interrupt = (save) => {
    save();
    throw new Error("Connection lost.");
  };
  await board.save();
  assert.deepEqual([owner.saves, board.state.dirty], [[[5]], false]);

  // It arrived, and the owner went away before it could be checked.
  board.edit(at(6));
  owner.interrupt = (save) => {
    save();
    owner.lost = "offline";
    throw new Error("The board owner is offline.");
  };
  await board.save();
  assert.deepEqual([board.state.dirty, board.state.lost], [true, "offline"]);
  board.edit(at(6, 9));
  owner.lost = undefined;
  await board.refresh();
  assert.deepEqual([board.state.conflict, board.state.lost], [undefined, undefined]);
  await board.save();
  assert.deepEqual([owner.saves, board.state.dirty], [[[5], [6], [6, 9]], false]);

  // It never arrived. Trying again sends it once.
  board.edit(at(4));
  owner.interrupt = () => {
    throw new Error("Connection lost.");
  };
  await board.save();
  assert.deepEqual([board.state.problem, board.state.dirty], ["Connection lost.", true]);
  await board.save();
  assert.deepEqual(owner.saves.at(-1), [4]);
  assert.equal(owner.saves.length, 4);
});

test("drawing during a save stays unsaved on the new version", async () => {
  const board = await open();
  board.edit(at(5));
  owner.interrupt = (save) => {
    board.edit(at(5, 6));
    return save();
  };
  await board.save();
  assert.deepEqual([owner.saves, board.state.dirty], [[[5]], true]);
  assert.deepEqual(xs(board.changes()), [6]);
  await board.save();
  assert.deepEqual(owner.saves, [[5], [5, 6]]);
});

test("a drawing stays while the owner is offline and goes when access ends", async () => {
  const board = await open();
  owner.lost = "offline";
  await board.refresh();
  assert.deepEqual([xs(board.state.scene), board.state.lost], [[1], "offline"]);
  owner.lost = undefined;
  await board.refresh();
  assert.deepEqual([board.state.lost, board.state.opened], [undefined, 1]);
  board.edit(at(3));
  owner.lost = "ended";
  await board.refresh();
  assert.deepEqual([xs(board.state.scene), board.state.dirty], [[3], true]);
  await board.save();
  assert.deepEqual(owner.saves, []);
  board.discard();
  assert.deepEqual([board.state.open, board.state.scene], [undefined, []]);
});

test("losing edit access keeps the shapes and sends them no further", async () => {
  const board = await open();
  board.edit(at(3));
  owner.access = "view";
  owner.grants++;
  await board.save();
  assert.deepEqual([owner.saves, board.state.open?.access], [[], "view"]);
  assert.deepEqual(xs(board.state.scene), [3]);
});

test("a drawing that cannot be shared is never sent", async () => {
  const board = await open();
  board.edit([{ ...at(3)[0]!, link: "https://example.org" }]);
  await board.save();
  assert.match(board.state.issue!.message, /has a link/);
  assert.deepEqual(owner.saves, []);
  board.edit(at(3));
  assert.equal(board.state.issue, undefined);
});

test("unsaved edits return after a restart and never hide a newer drawing", async () => {
  const first = await open();
  first.record.remember(true);
  first.edit(at(1, 4));
  first.record.flush();

  const second = await open();
  assert.deepEqual([xs(second.state.scene), second.state.dirty], [[1, 4], true]);
  assert.equal(second.state.conflict, undefined);
  owner.draw(8);
  const third = await open();
  assert.ok(third.state.conflict, "restored edits must not hide a newer drawing");
  assert.deepEqual(xs(third.state.conflict.elements), [8]);
  // Reading the same newer drawing again must not make it look settled.
  await third.refresh();
  assert.ok(third.state.conflict);
  assert.deepEqual(xs(third.state.scene), [1, 4]);
  await third.save();
  assert.deepEqual(owner.saves, []);
  third.edit(at(1, 4, 5));
  third.record.flush();
  const again = await open();
  assert.ok(again.state.conflict, "Editing further does not hide the newer drawing");
  again.discard();
  const fourth = await open();
  assert.deepEqual([xs(fourth.state.scene), fourth.state.dirty], [[8], false]);
  assert.equal(fourth.record.open, true);

  // A late save must not bring back the drawing of a deleted thread.
  fourth.edit(at(2));
  storage.clear();
  host.chats.setState({ threads: {} });
  fourth.record.flush();
  assert.equal(storage.size, 0);
});

test("only a changed board code refreshes a rejected review when a code is supplied", async () => {
  const board = await open();
  const answer = owner.answer;
  const grant = { type: "grant", id: "r", revision: "old", access: "edit" } as const;
  let failure = Object.assign(new Error("Whiteboard changed."), { code: "futureError" });
  owner.answer = async (thread, action) => {
    if (action.type === "grant") throw failure;
    return answer(thread, action);
  };
  owner.draw(7);
  assert.equal(await board.run(grant), false);
  assert.equal(board.state.problem, failure.message);
  assert.deepEqual(xs(board.state.scene), [1]);
  failure = Object.assign(new Error("Review access again."), { code: "whiteboardChanged" });
  assert.equal(await board.run(grant), false);
  assert.match(board.state.problem!, /Access changed/);
  assert.deepEqual(xs(board.state.scene), [7]);
});

test("a stale review refreshes access and an answer that comes late is dropped", async () => {
  const board = await open();
  const answer = owner.answer;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  owner.answer = async (thread) => {
    const old = await answer(thread, { type: "read" });
    await held;
    return old;
  };
  const late = board.refresh();
  owner.answer = async (thread, action) => {
    if (action.type !== "grant") return answer(thread, action);
    throw new Error("Whiteboard changed. Read it again before editing.");
  };
  owner.draw(6);
  assert.equal(await board.run({ type: "grant", id: "r", revision: "old", access: "edit" }), false);
  assert.match(board.state.problem!, /Access changed/);
  assert.deepEqual(xs(board.state.scene), [6]);
  release();
  await late;
  assert.deepEqual(xs(board.state.scene), [6]);
});

test("unsaved edits open again while the owner's drawing cannot be read", async () => {
  const first = await open();
  first.edit(at(1, 4));
  first.record.flush();
  for (const lost of ["offline", "ended"] as const) {
    owner.lost = lost;
    const board = await open();
    assert.deepEqual(
      [xs(board.state.scene), board.state.dirty],
      [[1, 4], true],
      "Unsaved edits must open while the owner is away",
    );
    assert.equal(board.state.lost, lost);
    assert.deepEqual(xs(board.changes()), [1, 4], "Every shape can still be copied");
    await board.save();
    assert.deepEqual(owner.saves, []);
  }

  // More drawing continues on the version these edits started from.
  const board = await open();
  board.edit(at(1, 4, 5));
  owner.lost = undefined;
  await board.refresh();
  assert.deepEqual([xs(board.state.scene), board.state.opened], [[1, 4, 5], 1]);
  assert.deepEqual([board.state.incoming, board.state.conflict], [undefined, undefined]);
  await board.save();
  assert.deepEqual([owner.saves, board.state.dirty], [[[1, 4, 5]], false]);

  // This device can also be the one without a connection.
  board.edit(at(9));
  board.record.flush();
  owner.draw(2);
  const answer = owner.answer;
  owner.answer = () => Promise.reject(new Error("Disconnected"));
  host.chats.setState({ disconnected: true });
  const again = await open();
  assert.deepEqual([xs(again.state.scene), again.state.lost], [[9], "connection"]);
  host.chats.setState({ disconnected: false });
  await again.refresh();
  assert.equal(again.state.lost, "unknown", "A refused read is not a lost connection");
  owner.answer = answer;
  await again.refresh();
  assert.deepEqual(xs(again.state.conflict?.elements), [2]);
  assert.deepEqual(xs(again.state.scene), [9]);

  owner.lost = "ended";
  const last = await open();
  last.discard();
  assert.deepEqual([last.state.open, last.state.scene, last.state.dirty], [undefined, [], false]);
  assert.equal((await open()).state.open, undefined, "Discarded edits do not return");
});

test("nothing can discard a drawing while it is being saved", async () => {
  const board = await open();
  board.edit(at(5));
  owner.interrupt = (save) => {
    board.discard();
    return save();
  };
  await board.save();
  assert.deepEqual([owner.saves, xs(board.state.scene)], [[[5]], [5]]);
  assert.deepEqual([xs(board.state.open?.elements), board.state.dirty], [[5], false]);
});

test("two windows keep their own unsaved edits", async () => {
  const mine = await open();
  const theirs = await open();
  theirs.edit(at(1, 7));
  theirs.record.flush();
  mine.edit(at(1, 5));
  mine.record.flush();
  assert.equal(mine.state.unstored, "changed", "One window must not replace the edits of another");
  assert.deepEqual(xs((await open()).state.scene), [1, 7], "The first edits stay stored");
  await mine.save();
  assert.deepEqual([owner.saves, mine.state.dirty], [[[1, 5]], false]);
  const later = await open();
  assert.deepEqual(xs(later.state.scene), [1, 7], "Saving here keeps the other window's edits");
  assert.deepEqual(xs(later.state.conflict?.elements), [1, 5]);

  // Once the other window settles its edits, the next ones are stored again.
  theirs.edit(at(1, 7, 8));
  theirs.record.flush();
  assert.equal(theirs.state.unstored, undefined);
  mine.edit(at(1, 5, 6));
  mine.record.flush();
  assert.equal(mine.state.unstored, "changed");
  await theirs.refresh();
  theirs.discard();
  mine.record.flush();
  assert.equal(mine.state.unstored, undefined);
  assert.deepEqual(xs((await open()).state.scene), [1, 5, 6]);
});

test("a window that opened another one's unsaved edits cannot erase later ones", async () => {
  const first = await open();
  first.edit(at(1, 4));
  first.record.flush();
  const second = await open();
  assert.deepEqual(xs(second.state.scene), [1, 4]);
  first.edit(at(1, 4, 5));
  first.record.flush();

  second.edit(at(1, 4, 6));
  second.record.flush();
  assert.equal(second.state.unstored, "changed");
  assert.deepEqual(xs((await open()).state.scene), [1, 4, 5]);
  await second.save();
  const reopened = await open();
  assert.deepEqual(xs(reopened.state.scene), [1, 4, 5], "A save here keeps the later edits");
  assert.ok(reopened.state.conflict);

  // Discarding in one window leaves the edits that another window still shows.
  reopened.discard();
  assert.deepEqual([...storage.keys()], []);
  first.record.changed({ key: "tuki.sharedBoard.another" });
  assert.deepEqual([...storage.keys()], []);
  first.record.changed({ key: "tuki.sharedBoard.map" });
  assert.deepEqual(xs((await open()).state.scene), [1, 4, 5]);
});

test("windows that cannot store their edits leave the stored ones alone", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const [first, second, third] = [await open(), await open(), await open()];
  for (const [board, x] of [
    [first, 4],
    [second, 5],
    [third, 6],
  ] as const) {
    board.edit(at(1, x));
    board.record.flush();
  }
  const stored = storage.get("tuki.sharedBoard.map");
  for (const board of [second, third, second]) {
    t.mock.timers.tick(5);
    board.record.changed({ key: "tuki.sharedBoard.map" });
    assert.equal(
      storage.get("tuki.sharedBoard.map"),
      stored,
      "Windows must not wake each other with the same edits",
    );
    assert.equal(board.state.unstored, "changed");
  }
  second.record.remember(true);
  assert.equal((await open()).record.open, true, "Another field is still stored");
  assert.deepEqual(xs((await open()).state.scene), [1, 4]);
});

test("a late answer never replaces a newer one", async () => {
  const board = await open();
  const { answer } = owner;
  const old = await answer("map", { type: "read" });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  owner.answer = () => held.then(() => old);
  const late = board.refresh();
  owner.answer = answer;
  owner.draw(6);
  await board.refresh();
  release();
  await late;
  assert.deepEqual(xs(board.state.scene), [6]);
});

test("an older owner's permission change is not another person's drawing", async () => {
  const board = await open();
  board.edit(at(1, 4));
  board.record.flush();
  owner.version++;
  await board.refresh();
  board.record.flush();
  const reopened = await open();
  assert.deepEqual([xs(reopened.state.scene), reopened.state.conflict], [[1, 4], undefined]);
});

test("discarding edits without a connection keeps the drawing locked", async () => {
  const board = await open();
  board.edit(at(1, 4));
  const { answer } = owner;
  owner.answer = () => Promise.reject(new Error("Disconnected"));
  host.chats.setState({ disconnected: true });
  await board.refresh();
  board.discard();
  assert.deepEqual([xs(board.state.scene), board.state.lost], [[1], "connection"]);
  owner.answer = answer;
  await board.refresh();
  assert.equal(board.state.lost, undefined);
});
