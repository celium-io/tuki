import assert from "node:assert/strict";
import test from "node:test";
import { visibleText } from "./visibleText.ts";

test("join inline formatting but keep list items, quotes and table cells separate", () => {
  assert.equal(visibleText("**rain**bow\n\n- rain\n- bow"), "rainbow\nrain\nbow");
  assert.equal(visibleText("> rain\n>\n> bow"), "rain\nbow");
  assert.equal(visibleText("| A | B |\n|---|---|\n| rain | bow |"), "a\nb\nrain\nbow");
});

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
