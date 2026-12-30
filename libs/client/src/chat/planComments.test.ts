import assert from "node:assert/strict";
import test from "node:test";
import {
  planCommentBudget,
  planCommentError,
  planReviewSize,
  planFeedback,
  samePlan,
  type Plan,
} from "./planComments.ts";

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

test("plan limits count UTF-8, quoted lines, labels and draft separators", () => {
  const line = { quote: "北\r\n駅\r🚉", index: 11, source: "request" };
  const prefix = "Plan line 12\n> 北\n> 駅\n> 🚉\n";
  const budget = 32000 - Buffer.byteLength(prefix);
  assert.equal(planCommentBudget(line), budget);
  const comment = "é".repeat(Math.floor(budget / 2)) + "x".repeat(budget % 2);
  assert.equal(planCommentError(budget, comment), undefined);
  assert.match(planCommentError(budget, comment + "界")!, /3 bytes/);
  const note = { ...line, comment };
  assert.equal(planReviewSize("", [note]).over, false);
  assert.equal(planReviewSize("x", [note]).over, true);
  assert.equal(planReviewSize("é", [{ ...note, comment: comment.slice(2) }]).over, false);
  assert.equal(planReviewSize(prefix + comment, [{ ...note, uncertain: true }]).over, false);
  const previous = planReviewSize("", [
    { ...line, comment: "ok" },
    { ...note, comment: comment + "x" },
  ]);
  assert.equal(previous.errors[0], undefined);
  assert.match(previous.errors[1]!, /1 byte/);
  const full = { ...line, quote: line.quote + "x".repeat(budget) };
  assert.match(planCommentError(planCommentBudget(full), "")!, /quote is too long/);
});
