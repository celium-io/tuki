import assert from "node:assert/strict";
import test from "node:test";
import { entryAt, groupCommands, patchEntries } from "./transcript.ts";

test("agent routes use late titles only within the same session", () => {
  const base = { threadId: "river", time: 1 };
  const msg = {
    ...base,
    type: "activity" as const,
    position: 1,
    id: "message:1",
    title: "root → scout / detail",
    append: false,
    text: "Ready",
  };
  const child = {
    ...base,
    type: "subagent" as const,
    position: 2,
    sessionId: "scout",
    title: "Inspect the bank",
    state: "Idle",
    description: null,
    cancellable: false,
  };
  const groups = groupCommands([
    msg,
    child,
    { ...base, type: "handoff", position: 3, from: "claude", to: "codex" },
    { ...msg, position: 4 },
  ]);
  assert.equal(groups.routes.get(0), "To Inspect the bank");
  assert.equal(groups.routes.get(3), "Agent message");
  const changed = patchEntries(
    { entries: [msg, child] },
    { length: 2, changed: [[1, { ...child, title: "Compare units" }]] },
  );
  assert.equal(changed.regroup, true);
  assert.equal(groupCommands(changed.entries).routes.get(0), "To Compare units");
});

test("a paged or rewound transcript can have gaps between entry positions", () => {
  const entries = [1, 4, 8].map((position) => ({
    type: "agent" as const,
    threadId: "routes",
    position,
    time: 12,
    text: "1. Follow the river",
  }));
  for (const entry of entries) assert.equal(entryAt(entries, entry.position), entry);
  for (const missing of [0, 3, 6, 11]) assert.equal(entryAt(entries, missing), undefined);
  assert.equal(entryAt([], 4), undefined);
});
