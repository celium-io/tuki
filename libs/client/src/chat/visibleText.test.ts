import assert from "node:assert/strict";
import test from "node:test";
import { visibleChunks } from "./visibleText.ts";

test("index a large reply incrementally, preserving complete formatted lines", () => {
  const line = "Read the **blue** map before the survey.\n";
  const chunks = [...visibleChunks(line.repeat(4000))];
  assert.ok(chunks.length > 40);
  assert.equal(chunks.join(""), "read the blue map before the survey.\n".repeat(4000).trimEnd());
  const long = "x".repeat(160000);
  const parts = [...visibleChunks(long)];
  assert.ok(parts.every((part) => part.length <= 2048));
  assert.equal(parts.join(""), long);
});
