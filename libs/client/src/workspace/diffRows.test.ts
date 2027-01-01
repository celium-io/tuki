import assert from "node:assert/strict";
import { test } from "node:test";
import { displayRows, parsePatch, sourceChange, sourceLines, turnDiffSources } from "./diffRows.ts";
import { sameChange } from "./diffComments.ts";

const file = { path: "src/routes.ts", revision: "working", load: async () => ({ patch: "" }) };
test("turn comparisons request only the chosen path and retain original numbers", async () => {
  const reads: string[] = [];
  const files = turnDiffSources(
    "turn-1",
    [file, { path: "new.txt" }, { path: "image.png" }],
    async (path) => {
      reads.push(path);
      return { path, binary: path.endsWith(".png"), before: null, after: "Lake\nGarden\n" };
    },
  );
  assert.deepEqual(reads, []);
  const data = parsePatch((await files[1]!.load()).patch);
  assert.deepEqual(reads, ["new.txt"]);
  assert.equal(data.changes[1]?.number, 2);
  assert.equal(data.changes[1]?.text, "+Garden");
  await assert.rejects(files[2]!.load(), /unavailable/);
});
const patch = "@@ -3,3 +3,3 @@\n-old\n+new\n anchor\n-  unchanged\n+    unchanged\n";
test("a removed and added line with the same number retain distinct comments through layout and whitespace changes", () => {
  const parsed = parsePatch(patch);
  const [before, after] = parsed.changes;
  assert.equal(before!.number, 3);
  assert.equal(after!.number, 3);
  const split = displayRows(parsed.cells, true, true);
  assert.match(split[0]!.left!.text, /^@@/);
  assert.equal(split[1]!.left!.change, before);
  assert.equal(split[1]!.right!.change, after);
  assert.equal(split[3]!.hidden, 1);
  assert.equal(displayRows(parsed.cells, false, false)[2]!.left!.change, after);
  const selection = new Map([[after!.row, after!]]);
  assert.deepEqual(sourceLines(file, parsed, selection), [
    { file: "src/routes.ts", line: 3, side: "added", revision: "working", text: "new" },
  ]);
  const finding = {
    file: file.path,
    line: 3,
    revision: "working",
    side: "added",
    severity: "high",
    finding: "Check input",
  } as const;
  assert.equal(sourceChange(parsed, finding), after);
  const changed = parsePatch(patch.replace("+new", "+updated"));
  assert.throws(() => sourceLines(file, changed, selection), /selected line changed/);
  assert.equal(sameChange(sourceChange(changed, finding)!, after!), false);
  assert.deepEqual(parsePatch("@@ -1 +1 @@\n-partial").changes, []);
});

test("large lockfile keeps the final source number across unequal split runs", () => {
  const data = parsePatch(
    "@@ -1 +1,20000 @@\n-old\n" +
      Array.from({ length: 20000 }, (_, i) => "+dependency-" + i + "\n").join(""),
  );
  const rows = displayRows(data.cells, true, true);
  assert.equal(rows.length, 20001);
  assert.equal(rows[1]!.left!.change?.text, "-old");
  assert.equal(rows.at(-1)!.right?.change?.number, 20000);
  assert.equal(rows.at(-1)!.left, undefined);
});
