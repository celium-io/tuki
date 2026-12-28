import assert from "node:assert/strict";
import test from "node:test";
import { indexReply } from "./visibleText.ts";
import { threadMatches } from "./threadMatches.ts";

const visibleText = (source: string) => indexReply(source).text;

test("count each rendered phrase and only the additional source occurrences", () => {
  for (const prefix of ["", "İ "]) {
    const text = prefix + "**map**.ts [reference](map.ts) [map.ts](lib/map.ts)";
    assert.deepEqual(threadMatches(text, "map.ts", indexReply(text)), { total: 4, hidden: [0, 2] });
    assert.deepEqual(threadMatches(text, "reference", indexReply(text)), { total: 1 });
  }
});

test("join inline formatting but keep list items, quotes and table cells separate", () => {
  assert.equal(visibleText("**rain**bow\n\n- rain\n- bow"), "rainbow\nrain\nbow");
  const note = "**rain**bow\n\n<details><summary>rain</summary>bow</details>";
  assert.deepEqual(threadMatches(note, "rainbow", indexReply(note)), { total: 1 });
  assert.equal(visibleText("> rain\n>\n> bow"), "rain\nbow");
  assert.equal(visibleText("| A | B |\n|---|---|\n| rain | bow |"), "a\nb\nrain\nbow");
});

test("hard breaks and footnote references separate words without hiding a formatted hit", () => {
  for (const split of [
    "rain\\\nbow",
    "rain  \nbow",
    "rain[^1]bow\n\n[^1]: Survey",
    "rain![](map.png)bow",
  ]) {
    const source = "**rain**bow\n\n" + split;
    assert.deepEqual(threadMatches(source, "rainbow", indexReply(source)), { total: 1 }, split);
  }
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
