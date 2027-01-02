import { strict as assert } from "node:assert";
import { test } from "node:test";
import { approvalKeys } from "./approvalKeys.ts";

test("one-time shortcuts never stand in for remembered choices", () => {
  const choices = ["reject_always", "allow_always", "reject_once", "allow_once"].map((kind) => ({
    kind,
  }));
  assert.deepEqual(approvalKeys(choices, false), ["Shift+D", "Shift+A", "D", "A"]);
  assert.deepEqual(approvalKeys(choices.slice(0, 2), false), ["Shift+D", "Shift+A"]);
  assert.deepEqual(approvalKeys(choices.reverse(), true), ["A", "1", "Shift+A", "Shift+D"]);
});

test("ambiguous and unknown scopes get distinct numbers", () => {
  const choices = [
    "allow_once",
    "custom",
    "allow_always",
    "allow_once",
    "allow_always",
    "reject_once",
  ];
  assert.deepEqual(
    approvalKeys(
      choices.map((kind) => ({ kind })),
      false,
    ),
    ["1", "2", "3", "4", "5", "D"],
  );
});

test("a number is never the prefix of another choice", () => {
  const keys = approvalKeys(
    Array.from({ length: 12 }, () => ({ kind: "allow_once" })),
    false,
  );
  assert.equal(keys[0], "01");
  assert.equal(keys[11], "12");
  assert.equal(new Set(keys).size, 12);
});
