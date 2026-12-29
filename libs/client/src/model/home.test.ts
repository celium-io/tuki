import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { arrangeHome, homeSections, homeThreads, moveSection } from "./home.ts";
import type { Thread } from "./model.ts";

const thread = (id: string, changes: Partial<Thread> = {}): Thread => ({
  id,
  title: id,
  workspace: "D:/projects/trails",
  provider: "claude",
  draft: "",
  updated: 0,
  ...changes,
});
const ids = (threads: Thread[]) => threads.map(({ id }) => id);

test("any saved layout shows every known section once and keeps the saved order", async () => {
  const names = fc.oneof(
    fc.constantFrom(...Object.keys(homeSections)),
    fc.constantFrom("toString", "usage", ""),
  );
  await fc.assert(
    fc.property(
      fc.array(fc.record({ section: names, hidden: fc.boolean() }, { noNullPrototype: true })),
      (saved) => {
        const layout = arrangeHome(saved);
        assert.deepEqual(
          layout.map(({ section }) => section).sort(),
          Object.keys(homeSections).sort(),
        );
        const kept = saved.filter(
          ({ section }, at) =>
            Object.hasOwn(homeSections, section) &&
            saved.findIndex((other) => other.section === section) === at,
        );
        assert.deepEqual(layout.slice(0, kept.length), kept);
        assert.ok(layout.slice(kept.length).every(({ hidden }) => !hidden));
        assert.deepEqual(arrangeHome(layout), layout);
      },
    ),
  );
});

test("moving a section keeps its visibility and the order of the others", () => {
  const layout = arrangeHome([{ section: "recent", hidden: true }]);
  const moved = moveSection(layout, 0, 2);
  assert.deepEqual(moved, [layout[1], layout[2], layout[0], layout[3]]);
  assert.equal(layout[0]?.section, "recent");
  assert.deepEqual(moveSection(moved, 2, 0), layout);
});

test("unused threads never displace messages and drafts from the recent limit", () => {
  const threads = [
    ...Array.from({ length: 10 }, (_, at) =>
      thread("empty " + at, { noHistory: true, updated: 100 + at }),
    ),
    thread("fork", { noHistory: true, forkOrigin: { threadId: "message", checkpoint: true } }),
    thread("text", { noHistory: true, draft: "notes" }),
    thread("file", { noHistory: true, hasAttachments: true }),
    thread("message", { title: "New thread" }),
    thread("running", { noHistory: true, busy: true }),
    thread("blank", { noHistory: true, draft: "   " }),
  ];
  const lists = homeThreads(Object.fromEntries(threads.map((item) => [item.id, item])));
  assert.deepEqual(ids(lists.recent), ["file", "fork", "message", "text"]);
  assert.deepEqual(ids(lists.running), ["running"]);
});

test("threads that need nothing are listed once, newest first by the time shown", () => {
  const threads = [
    thread("side request", { waiting: true, sideChat: true, updated: 2 }),
    thread("request", { waiting: true, busy: true, updated: 3 }),
    thread("running", { busy: true, updated: 9 }),
    thread("finished", { updated: 5 }),
    thread("replied", {
      updated: 7,
      hasLocalTurn: true,
      agentUpdatedAt: new Date(2).toISOString(),
    }),
    thread("remote", { updated: 3, hasLocalTurn: true, agentUpdatedAt: new Date(6).toISOString() }),
    thread("imported", { updated: 9, running: false, agentUpdatedAt: new Date(4).toISOString() }),
    thread("side", { sideChat: true, updated: 8 }),
    thread("archived", { archived: true, waiting: true, updated: 8 }),
    thread("settled", { organization: { type: "settled" }, updated: 8 }),
    ...Array.from({ length: 12 }, (_, at) => thread("older " + at, { updated: -at })),
  ];
  const lists = homeThreads(Object.fromEntries(threads.map((item) => [item.id, item])));
  assert.deepEqual(ids(lists.running), ["running"]);
  assert.deepEqual(ids(lists.recent).slice(0, 5), [
    "replied",
    "remote",
    "finished",
    "imported",
    "older 0",
  ]);
  assert.equal(lists.recent.length, 8);
  assert.deepEqual(homeThreads({}), { running: [], recent: [] });
});

test("recent work counts a schedule once per project before limiting rows", () => {
  const runs = Array.from({ length: 5 }, (_, i) =>
    thread("run" + i, { updated: 100 + i, scheduleId: "forecast", scheduleStartedAt: 200 - i }),
  );
  const other = thread("other", {
    updated: 99,
    scheduleId: "forecast",
    workspace: "D:/projects/lake",
  });
  const notes = Array.from({ length: 8 }, (_, i) => thread("note" + i, { updated: i }));
  const { recent } = homeThreads(
    Object.fromEntries([...runs, other, ...notes].map((t) => [t.id, t])),
  );
  assert.deepEqual(ids(recent), [
    "run4",
    "other",
    "note7",
    "note6",
    "note5",
    "note4",
    "note3",
    "note2",
  ]);
  assert.deepEqual(ids(recent[0]?.scheduleRuns ?? []), ["run0", "run1", "run2", "run3", "run4"]);
});
