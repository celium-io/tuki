import assert from "node:assert/strict";
import test from "node:test";
import type { Entry } from "./model";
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

test("completed work counts edits without hiding live terminals or another agent's work", () => {
  const command = {
    type: "work" as const,
    threadId: "river",
    time: 1,
    owner: "root",
    position: 1,
    kind: "tool",
    id: "run",
    toolKind: "execute",
    status: "completed",
    title: "Survey",
    text: "",
    attachments: [],
    cancellable: false,
  };
  const edit = { ...command, position: 2, id: "label", toolKind: "edit" };
  const group = (change: Partial<Extract<Entry, { type: "work" }>>) =>
    groupCommands([command, { ...edit, ...change }]).get(0);
  assert.equal(group({})?.label, "1 command · 1 file edit");
  assert.equal(group({ toolKind: "other", hasDiff: true })?.label, "1 command · 1 file edit");
  for (const change of [
    { status: "in_progress" },
    { owner: "child" },
    { terminalId: "term" },
    { declinedPlan: "Review" },
  ])
    assert.equal(group(change), undefined);
  const changed = patchEntries(
    { entries: [command, { ...edit, toolKind: "read" }] },
    { length: 2, changed: [[1, edit]] },
  );
  assert.equal(changed.regroup, true);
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
