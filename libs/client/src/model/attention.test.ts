import assert from "node:assert/strict";
import { test } from "node:test";
import type { Workflow, WorkflowStatus } from "@tuki/protocol";
import {
  attentionItems,
  linkedAttention,
  needsAttention,
  isWaiting,
  nextWaiting,
} from "./attention.ts";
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
    broken: { ...request, waiting: false, busy: false, failed: true },
  },
};
const directory = patchHosts(undefined, { name: "Desk", linked: { studio } });

test("only active failures and requests draw attention", () => {
  const broken = {
    ...request,
    busy: false,
    waiting: false,
    agentFailure: { kind: "other" as const, text: "Try again" },
  };
  assert.equal(needsAttention(broken), true);
  for (const state of [
    { busy: true },
    { transient: true },
    { archived: true },
    { organization: { type: "settled" as const } },
    { quotaPause: { id: "retry", scheduled: true } },
  ])
    assert.equal(needsAttention({ ...broken, ...state }), false);
  assert.equal(needsAttention({ ...request, organization: { type: "settled" } }), true);
});

test("linked counts skip the active computer, hidden links and cached offline requests", () => {
  assert.equal(linkedAttention(directory, ""), 2);
  assert.equal(linkedAttention(directory, "studio"), 0);
  assert.equal(linkedAttention(directory, "", new Set(["studio"])), 0);
  for (const status of ["offline", "connecting", "ended", "replaced", "update"] as const) {
    const stale = patchHosts(directory, { linked: { studio: { origin: studio.origin, status } } });
    assert.equal(linkedAttention(stale, ""), 0);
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
  const requests = (workflow: Workflow) => attentionItems({}, [workflow]);
  const gate = { workflowId: "nightly", runId: "run", stepId: "start" };
  const items = requests(flow("interrupted", "Tuki restarted."));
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
  assert.partialDeepStrictEqual(requests(past), [{ gate, review: "Review stopped run" }]);
  assert.ok(isWaiting([flow("interrupted", "Tuki restarted.")], gate));
  assert.deepEqual(requests(flow("interrupted")), []);
  assert.deepEqual(requests(flow("running", "Tuki restarted.")), []);
});

test("Next waiting wraps by recency and skips completed, hidden and current requests", () => {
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
