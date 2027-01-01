import assert from "node:assert/strict";
import { test } from "node:test";
import {
  displayRows,
  parsePatch,
  sourceChange,
  sourceLines,
  turnDiffSources,
  untrackedPatch,
} from "./diffRows.ts";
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

test("end-of-file markers do not separate a split pair or shift review targets", () => {
  const marker = "\\ No newline at end of file";
  const data = parsePatch(["@@ -1 +1 @@", "-Mint", marker, "+Rosemary", marker].join("\n"));
  const pair = displayRows(data.cells, true, false)[1]!;
  assert.equal(pair.left?.change?.text, "-Mint");
  assert.equal(pair.right?.change?.text, "+Rosemary");
  assert.ok(pair.left?.noNewline && pair.right?.noNewline);
  assert.equal(pair.right?.change?.row, 4);
  assert.equal(sourceLines(file, data, new Map([[4, pair.right!.change!]]))[0]?.text, "Rosemary");
  assert.equal(displayRows(data.cells, false, false).length, 5);
  for (const missingBefore of [true, false]) {
    const lines = missingBefore ? ["-Mint", marker, "+Mint"] : ["-Mint", "+Mint", marker];
    const changedEnding = parsePatch(["@@ -1 +1 @@", ...lines].join("\n"));
    for (const split of [true, false]) {
      const rows = displayRows(changedEnding.cells, split, true);
      assert.equal(rows[1]?.left?.text, "-Mint");
      assert.equal(!!rows[1]?.left?.noNewline, missingBefore);
      const added = split ? rows[1]?.right : rows[2]?.left;
      assert.equal(added?.text, "+Mint");
      assert.equal(!!added?.noNewline, !missingBefore);
    }
  }
});

test("adding only a final newline invalidates an untracked finding", () => {
  assert.equal(untrackedPatch(""), "");
  const before = parsePatch(untrackedPatch("Mint"));
  const after = parsePatch(untrackedPatch("Mint\n"));
  assert.equal(displayRows(before.cells, true, false)[1]?.right?.noNewline, true);
  assert.equal(after.cells.length, 2);
  assert.equal(sameChange(before.changes[0]!, after.changes[0]!), false);
  assert.deepEqual(sourceLines(file, before), sourceLines(file, after));
  assert.equal(sourceLines(file, before).length, 1);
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
