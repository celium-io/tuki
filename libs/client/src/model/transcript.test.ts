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

const terminal = {
  ...command,
  kind: "terminal",
  id: "term",
  status: "Exit code 0",
  position: 2,
};
const linked = { ...command, terminalId: terminal.id };
const read = { ...command, id: "map", toolKind: "read", position: 3 };

test("successful terminal and tool pairs count once in either order", () => {
  for (const entries of [
    [linked, terminal, read],
    [terminal, linked, read],
    [terminal, read],
  ]) {
    const groups = groupCommands(entries);
    assert.equal(groups.size, 1);
    assert.equal(groups.get(0)?.label, "1 read · 1 command");
    assert.equal(groups.get(0)?.end, entries.length);
  }
  assert.equal(groupCommands([terminal, linked]).size, 0);
  const search = { ...read, id: "find", toolKind: "search", position: 4 };
  const groups = groupCommands([linked, read, terminal, search]);
  assert.equal(groups.get(0)?.label, "1 read · 1 search · 1 command");
  assert.equal(groups.get(0)?.end, 4);
});

test("both halves must succeed before a linked command can collapse", () => {
  for (const status of ["in_progress", "Exit code 1", "exited", "cancelled"]) {
    const entries = [linked, { ...terminal, status }, read];
    assert.equal(groupCommands(entries).size, 0);
    const done = patchEntries({ entries }, { length: 3, changed: [[1, terminal]] });
    assert.equal(done.regroup, true);
    assert.equal(groupCommands(done.entries).size, 1);
  }
  for (const status of ["pending", "failed", "cancelled"]) {
    const entries = [terminal, { ...linked, status }, read];
    assert.equal(groupCommands(entries).size, 0);
    assert.equal(patchEntries({ entries }, { length: 3, changed: [[1, linked]] }).regroup, true);
  }
});

test("a late terminal belongs to its original group, even after a reply", () => {
  const reply = { type: "agent" as const, threadId: "river", position: 4, time: 1, text: "Ready" };
  const groups = groupCommands([
    linked,
    read,
    reply,
    { ...terminal, position: 5 },
    { ...read, position: 6 },
    { ...read, id: "key", position: 7 },
  ]);
  assert.equal(groups.visibleIndex(3), 0);
  assert.deepEqual(
    [...groups],
    [
      [0, { position: 1, end: 2, label: "1 read · 1 command" }],
      [4, { position: 6, end: 6, label: "2 reads" }],
    ],
  );
});

test("consecutive searches in saved tool history stop at a failed call", () => {
  const tool = (position: number, status = "completed") => ({
    type: "tool" as const,
    threadId: "river",
    time: 1,
    position,
    id: String(position),
    title: "Find crossings",
    detail: "",
    kind: "search",
    status,
  });
  const groups = groupCommands([tool(1), tool(2), tool(3, "failed"), tool(4)]);
  assert.deepEqual([...groups], [[0, { position: 1, end: 2, label: "2 searches" }]]);
});

test("completed work counts edits without hiding live terminals or another agent's work", () => {
  const edit = { ...command, position: 2, id: "label", toolKind: "edit" };
  const group = (change: Partial<Extract<Entry, { type: "work" }>>) =>
    groupCommands([command, { ...edit, ...change }]).get(0);
  assert.equal(group({})?.label, "1 command · 1 file edit");
  assert.equal(group({ toolKind: "other", hasDiff: true })?.label, "1 command · 1 file edit");
  for (const change of [
    { status: "in_progress" },
    { cancellable: true },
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
