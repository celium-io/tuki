import assert from "node:assert/strict";
import test from "node:test";
import { entryAt } from "./transcript.ts";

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
