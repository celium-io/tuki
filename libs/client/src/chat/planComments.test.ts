import { entryAt } from "../model/transcript.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { planFeedback, samePlan, type Plan } from "./planComments.ts";

const step = { content: "Check\nroutes", priority: "high", status: "pending" };
const map = { ...step, content: "Update map" };
const original: Plan = {
  type: "activity",
  id: "plan:a",
  threadId: "a",
  position: 4,
  time: 12,
  title: "Plan",
  append: false,
  text: "",
  planEntries: [step, map, step],
};

test("a paged or rewound transcript can have gaps between plan positions", () => {
  const entries = [{ ...original, position: 1 }, original, { ...original, position: 8 }];
  for (const entry of entries) assert.equal(entryAt(entries, entry.position), entry);
  for (const missing of [0, 3, 6, 11]) assert.equal(entryAt(entries, missing), undefined);
  assert.equal(entryAt([], 4), undefined);
});

test("only the same ordered plan can keep comments current across progress updates", () => {
  assert.ok(
    samePlan(original, { ...original, planEntries: [{ ...step, status: "completed" }, map, step] }),
  );
  for (const change of [
    { planEntries: [step, step, map] },
    { planEntries: [step, map] },
    { planEntries: [] },
    { planEntries: [map, map, step] },
    { threadId: "b" },
    { id: "plan:b" },
    { position: 8 },
    { time: 14 },
    { owner: "child" },
  ])
    assert.equal(
      samePlan(original, { ...original, ...change }),
      false,
      "never retarget a plan comment",
    );
  assert.equal(samePlan(original, undefined), false);
});

test("duplicate step labels keep their own numbers and every original line is quoted", () => {
  assert.equal(
    planFeedback({ plan: original, index: 2, comment: "Second route" }),
    "Plan step 3\n> Check\n> routes\nSecond route",
  );
  assert.equal(
    planFeedback({ plan: original, index: 0, comment: "First route" }),
    "Plan step 1\n> Check\n> routes\nFirst route",
  );
});
