import assert from "node:assert/strict";
import test from "node:test";
import type { Entry } from "./model";
import { entryAt, groupCommands, patchEntries, transcriptRows } from "./transcript.ts";

test("Replies only preserves compaction failures after the server removes the status", () => {
  const progress = {
    type: "activity" as const,
    threadId: "river",
    position: 1,
    time: 1,
    id: "update",
    title: "Working",
    text: "",
    append: false,
  };
  const failure = { ...progress, id: "compact:run", title: "Compaction failed" };
  const { entries, regroup } = patchEntries(
    { entries: [progress] },
    { length: 1, changed: [[0, failure]] },
  );
  assert.equal(regroup, true);
  assert.equal(groupCommands(entries).details.has(0), false);
  assert.equal(groupCommands([progress]).details.has(0), true);
});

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

test("filters preserve failed pairs, live controls, notices and the selected hidden hit", () => {
  for (const pair of [
    [linked, terminal],
    [terminal, linked],
  ]) {
    const base = { threadId: "river", time: 1 };
    const entries: Entry[] = [
      ...pair,
      read,
      { ...command, position: 4, status: "failed" },
      { ...command, position: 5, cancellable: true },
      { ...base, position: 6, type: "thought", text: "Check units" },
      { ...base, position: 7, type: "notice", text: "Interrupted", resumeId: "turn" },
      { ...base, position: 8, type: "agent", text: "Done" },
    ];
    const rows = (mode: "failures" | "replies", hit?: number) =>
      transcriptRows(entries.length, groupCommands(entries), new Set(), mode, undefined, hit)
        .indices;
    assert.deepEqual(rows("failures"), [3, 4, 5, 6, 7, 8]);
    assert.deepEqual(rows("replies"), [3, 4, 6, 7, 8]);
    assert.deepEqual(rows("replies", 0), [0, 3, 4, 6, 7, 8]);
    entries[1] = { ...pair[1]!, status: "failed" };
    assert.deepEqual(rows("replies"), [0, 3, 4, 6, 7, 8]);
  }
});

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

test("both halves must finish before a linked command can collapse", () => {
  for (const status of ["in_progress", "running", "pending", "paused"]) {
    const entries = [linked, { ...terminal, status }, read];
    assert.equal(groupCommands(entries).size, 0);
    const done = patchEntries({ entries }, { length: 3, changed: [[1, terminal]] });
    assert.equal(done.regroup, true);
    assert.equal(groupCommands(done.entries).size, 1);
  }
  for (const status of ["pending", "in_progress", "paused"]) {
    const entries = [terminal, { ...linked, status }, read];
    assert.equal(groupCommands(entries).size, 0);
    assert.equal(patchEntries({ entries }, { length: 3, changed: [[1, linked]] }).regroup, true);
  }
});

test("late outcomes count a linked command once and preserve the progress boundary", () => {
  const progress = {
    type: "agent" as const,
    threadId: "river",
    position: 4,
    time: 1,
    text: "Ready",
  };
  for (const [toolStatus, exit, outcome] of [
    ["completed", "Exit code 0", ""],
    ["failed", "Exit code 0", " · 1 failed"],
    ["completed", "Exit code 2", " · 1 failed"],
    ["failed", "Exit code 1", " · 1 failed"],
    ["completed", "exited", " · 1 exited"],
    ["cancelled", "exited", " · 1 cancelled"],
    ["completed", "SIGINT", " · 1 interrupted"],
    ["completed", "CTRL_C_EVENT", " · 1 interrupted"],
    ["completed", "SIGRTMIN+1", " · 1 interrupted"],
    ["completed", "cancelled", " · 1 cancelled"],
    ["interrupted", "Exit code 0", " · 1 interrupted"],
  ] as const) {
    for (const order of [
      [2, 4],
      [4, 2],
    ]) {
      const rows = [
        { ...command, id: "first" },
        { ...command, id: "second", position: 2 },
        { ...linked, position: 3, status: "pending" },
        progress,
        { ...terminal, position: 5, status: "in_progress" },
        { ...command, position: 6, id: "next" },
      ];
      let entries: Entry[] = rows;
      for (const index of order) {
        const done =
          index === 2
            ? { ...linked, position: 3, status: toolStatus }
            : { ...terminal, position: 5, status: exit };
        const patch = patchEntries({ entries }, { length: rows.length, changed: [[index, done]] });
        assert.equal(patch.regroup, true);
        entries = patch.entries;
        const groups = groupCommands(entries);
        assert.equal(groups.size, 1);
        assert.equal(groups.visibleIndex(4), 2);
        const finished = index === order[1];
        assert.equal(groups.get(0)?.end, finished ? 3 : 2);
        assert.equal(
          groups.get(0)?.label,
          finished ? "Ran 3 commands" + outcome : "Ran 2 commands",
        );
      }
    }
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

test("saved tools count each outcome and refresh the summary after a correction", () => {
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
  const entries = [tool(1), tool(2, "cancelled"), tool(3, "failed"), tool(4)];
  assert.equal(groupCommands(entries).get(0)?.label, "4 searches · 1 failed · 1 cancelled");
  const changed = patchEntries({ entries }, { length: 4, changed: [[1, tool(2, "failed")]] });
  assert.equal(changed.regroup, true);
  assert.equal(groupCommands(changed.entries).get(0)?.label, "4 searches · 2 failed");
  assert.equal(groupCommands([command, tool(2)], "river").size, 0);
  assert.equal(groupCommands([command, tool(2)], "root").get(0)?.label, "1 search · 1 command");
  assert.equal(
    groupCommands([tool(1), command, { ...command, owner: "child" }], "root").get(0)?.end,
    2,
  );
});

test("completed work counts edits without hiding live terminals or another agent's work", () => {
  const edit = { ...command, position: 2, id: "label", toolKind: "edit" };
  const group = (change: Partial<Extract<Entry, { type: "work" }>>) =>
    groupCommands([command, { ...edit, ...change }]).get(0);
  assert.equal(group({})?.label, "1 command · 1 file edit");
  assert.equal(group({ toolKind: "other", hasDiff: true })?.label, "1 command · 1 file edit");
  for (const change of [
    { status: "in_progress" },
    { status: "CTRL_C_EVENT" },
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
