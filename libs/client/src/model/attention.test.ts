import assert from "node:assert/strict";
import { test } from "node:test";
import type { Workflow, WorkflowStatus } from "@tuki/protocol";
import { inboxItems, isWaiting, nextWaiting } from "./attention.ts";
import { patchHosts } from "./linkedHosts.ts";

const request = {
  id: "one",
  title: "Local",
  workspace: "/trails",
  provider: "codex",
  updated: 1,
  draft: "",
  waiting: true,
  busy: true,
  unread: false,
  pinned: false,
  archived: false,
  sideChat: false,
};
const local = { one: request };
const studio = {
  origin: "https://studio.example",
  status: "connected" as const,
  name: "Studio",
  control: "revision",
  threads: {
    one: { ...request, title: "Shared", updated: 2 },
    archived: { ...request, archived: true },
  },
};
const directory = patchHosts(undefined, { name: "Desk", linked: { studio } });

test("Inbox uses all live side chats on each computer before filtering and sorting", () => {
  const side = { ...request, sideChat: true, title: "Review", draft: "Private notes" };
  const first = { ...side, id: "abcd1" };
  const second = { ...side, id: "abcd2", updated: 2 };
  const threads = { abcd1: first, abcd2: second };
  const titles = (items: ReturnType<typeof inboxItems>["items"]) => items.map((t) => t.title);
  assert.deepEqual(titles(inboxItems(threads, [], { active: "" }).items), [
    "#abcd2 Review",
    "#abcd1 Review",
  ]);
  const reordered = { abcd2: second, abcd1: { ...first, updated: 3 } };
  assert.deepEqual(titles(inboxItems(reordered, [], { active: "" }).items), [
    "#abcd1 Review",
    "#abcd2 Review",
  ]);
  const remaining = { ...threads, abcd2: { ...second, waiting: false } };
  const linked = patchHosts(undefined, { linked: { studio: { ...studio, threads: remaining } } });
  assert.deepEqual(titles(inboxItems({}, [], { active: "", directory: linked }).items), [
    "#abcd1 Review",
  ]);
  assert.deepEqual(
    titles(inboxItems({}, [], { active: "studio", directory: linked, original: remaining }).items),
    ["#abcd1 Review"],
  );
  assert.deepEqual(
    titles(inboxItems({ abcd1: first }, [], { active: "", directory: linked }).items),
    ["Review", "#abcd1 Review"],
  );
  assert.equal(first.title, "Review");
});

test("Inbox keeps identical IDs on different computers separate and uses the active viewer once", () => {
  const before = inboxItems(local, [], { active: "", directory });
  assert.deepEqual(
    before.items.map((t) => t.title),
    ["Shared", "Local"],
  );
  assert.equal(before.currentName, "Desk");
  const switched = inboxItems({ one: { ...request, title: "Live", updated: 3 } }, [], {
    active: "studio",
    directory,
    original: local,
  });
  assert.equal(switched.currentName, "Studio");
  assert.deepEqual(
    switched.items.map((t) => t.title),
    ["Live", "Local"],
  );
  assert.deepEqual(
    switched.items.map((t) => ("computer" in t ? t.computer : null)),
    [null, ""],
  );
  assert.deepEqual(
    inboxItems({}, [], { active: "studio", directory, original: local }).items.map((t) => t.title),
    ["Local"],
  );
});

test("Inbox lists whiteboard requests by age and hides them while the viewer is disconnected", () => {
  const boards = [
    { id: "ask", threadId: "one", title: "Trail map", host: "Orchard", requested: 5 },
  ];
  const { items } = inboxItems(local, [], { active: "", boards });
  assert.deepEqual(
    items.map((t) => t.title),
    ["Trail map", "Local"],
  );
  assert.deepEqual(items[0], {
    board: "ask",
    threadId: "one",
    title: "Trail map",
    host: "Orchard",
    updated: 5,
  });
  const away = { active: "studio", disconnected: true, directory, boards };
  assert.deepEqual(inboxItems({}, [], away).items, []);
});

test("a disconnected active viewer hides its cached request but keeps the original computer live", () => {
  const inbox = inboxItems(local, [], {
    active: "studio",
    disconnected: true,
    directory,
    original: local,
  });
  assert.deepEqual(inbox.offline, ["Studio"]);
  assert.deepEqual(
    inbox.items.map((t) => t.title),
    ["Local"],
  );
  assert.equal("computer" in inbox.items[0]! && inbox.items[0].computer, "");
});

test("Inbox omits hidden and ended links and never counts cached offline requests", () => {
  const hidden = new Set(["studio"]);
  assert.deepEqual(inboxItems({}, [], { active: "", directory, hidden }).items, []);
  for (const status of ["offline", "connecting", "ended", "replaced", "update"] as const) {
    const stale = patchHosts(directory, { linked: { studio: { origin: studio.origin, status } } });
    const inbox = inboxItems({}, [], { active: "", directory: stale });
    assert.deepEqual(inbox.items, []);
    assert.deepEqual(
      inbox.offline,
      status === "offline" || status === "connecting" ? ["Studio"] : [],
    );
    assert.deepEqual(inboxItems({}, [], { active: "", directory: stale, hidden }).offline, []);
    assert.deepEqual(inboxItems(local, [], { active: "studio", directory: stale }).items, []);
  }
});

test("a paused workflow asks for attention with its reason until it runs or resumes", () => {
  const flow = (status: WorkflowStatus, paused?: string): Workflow => ({
    id: "nightly",
    root: "/trails",
    revision: "one",
    enabled: false,
    nextRunAt: null,
    paused,
    definition: { name: "Nightly", trigger: { type: "webhook" }, steps: [] },
    pendingDeliveries: [],
    runs: [{ id: "run", source: "Signed webhook", startedAt: 1, status, steps: [] }],
  });
  const inbox = (workflow: Workflow) => inboxItems({}, [workflow], { active: "" });
  const gate = { workflowId: "nightly", runId: "run", stepId: "start" };
  const { items, workflowCount } = inbox(flow("interrupted", "Tuki restarted."));
  assert.equal(workflowCount, 1);
  assert.deepEqual(items, [
    {
      gate,
      paused: "Tuki restarted.",
      review: "Review and resume",
      workspace: "/trails",
      title: "Nightly",
      updated: 1,
    },
  ]);
  // A one-time run whose moment has passed offers nothing to resume.
  const past = flow("interrupted", "Tuki restarted.");
  past.definition.trigger = { type: "schedule", timing: { type: "once", at: 1 } };
  assert.partialDeepStrictEqual(inbox(past).items, [{ gate, review: "Review stopped run" }]);
  assert.ok(isWaiting([flow("interrupted", "Tuki restarted.")], gate));
  assert.deepEqual(inbox(flow("interrupted")).items, []);
  assert.deepEqual(inbox(flow("running", "Tuki restarted.")).items, []);
});

test("Next waiting wraps in Inbox order and skips completed, hidden and current requests", () => {
  const threads = {
    ...local,
    done: { ...request, id: "done", updated: 5, waiting: false, unread: true },
    hidden: { ...request, id: "hidden", updated: 4, archived: true },
    pending: { ...request, id: "pending", updated: 2, sideChat: true },
  };
  assert.equal(nextWaiting(threads, "done")?.id, "pending");
  assert.equal(nextWaiting(threads, "pending")?.id, "one");
  assert.equal(nextWaiting(threads, "one")?.id, "pending");
  assert.equal(nextWaiting(local, "one"), undefined);
});
