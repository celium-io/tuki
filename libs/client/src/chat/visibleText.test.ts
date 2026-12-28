import assert from "node:assert/strict";
import test from "node:test";
import { visibleText } from "./visibleText.ts";

test("keep formatting across long lines and preserve literal text inside fences", () => {
  const prefix = "x".repeat(2034);
  const line = "Read the **blue** map before the survey.\n";
  assert.equal(visibleText(prefix + " " + line), prefix + " read the blue map before the survey.");
  const fenced = "~~~md\n" + line.repeat(500) + "~~~";
  assert.equal(visibleText(fenced), line.repeat(500).trimEnd().toLowerCase());
  assert.equal(
    visibleText(line.repeat(4000)),
    "read the blue map before the survey.\n".repeat(4000).trimEnd(),
  );
});
