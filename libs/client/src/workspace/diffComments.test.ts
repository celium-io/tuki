import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import {
  compactPatch,
  patchRows,
  changedLines,
  diffFeedback,
  diffBudget,
  diffSubmission,
  sameChange,
  validateDiffComment,
} from "./diffComments.ts";

const patch = [
  "diff --git a/routes b/routes",
  "--- a/routes",
  "+++ b/routes",
  "@@ -8,3 +12,4 @@ routes",
  " park",
  "-lake",
  "+garden",
  "+++ orchard",
  " home",
  "@@ -30 +35 @@",
  "--- field",
  "\\ No newline at end of file",
  "+path",
  "",
].join("\n");

test("review addresses use source positions on the correct side, excluding patch metadata", () => {
  assert.deepEqual(
    [...patchRows(patch).numbers],
    [
      [5, 12],
      [6, 9],
      [7, 13],
      [8, 14],
      [9, 15],
      [11, 30],
      [13, 35],
    ],
  );
  assert.equal(patchRows("@@ -1,2 +1 @@\n-removed").numbers.size, 0);
  const lines = changedLines(patch);
  assert.deepEqual(
    lines.map(({ row, number, text }) => [row, number, text]),
    [
      [6, 9, "-lake"],
      [7, 13, "+garden"],
      [8, 14, "+++ orchard"],
      [11, 30, "--- field"],
      [13, 35, "+path"],
    ],
  );
  assert.deepEqual(changedLines("Binary files differ\n"), []);
  assert.deepEqual(changedLines("@@@ -1 -1 +1 @@@\n+conflict"), []);
  assert.deepEqual(changedLines("@@ -1,2 +1 @@\n-removed"), []);
});

test("a stale hunk invalidates only its own comments, including when the selected line survived", () => {
  const before = changedLines(patch);
  const after = changedLines(patch.replace(" home", " cabin"));
  assert.equal(sameChange(before[0]!, after[0]!), false);
  assert.equal(sameChange(before[3]!, after[3]!), true);
  assert.equal(sameChange(before[0]!, before[1]!), false);
});

test("one diff submission fits the receipt window and preserves distinct IDs for identical notes", () => {
  const line = changedLines(patch)[0]!;
  const notes = Array.from({ length: 257 }, () => ({
    ...line,
    path: "routes",
    revision: "working" as const,
    comment: "Keep it.",
    id: crypto.randomUUID(),
    reviewRevision: 2,
  }));
  assert.ok(diffFeedback(notes).length < 32_000);
  assert.deepEqual(diffSubmission(notes), { error: "Review up to 256 comments at a time." });
  notes.pop();
  const { comments } = diffSubmission(notes);
  assert.ok(comments);
  assert.deepEqual(
    comments.map((item) => item.id),
    notes.map((note) => note.id),
  );
  assert.ok(
    comments.every((item) => item.revision === 2 && item.feedback === diffFeedback([notes[0]!])),
  );
});

test("multiple comments append in review order, with file, revision, line, excerpt and feedback", () => {
  const lines = changedLines(patch);
  assert.equal(
    diffFeedback([
      { ...lines[0]!, path: "north/routes", revision: "working", comment: "Keep it." },
      { ...lines[4]!, path: "south/routes", revision: "staged", comment: "Add a test." },
    ]),
    "north/routes:9 (working, removed)\n> -lake\nKeep it.\n\nsouth/routes:35 (staged, added)\n> +path\nAdd a test.",
  );
});

test("diff comments count the entire formatted message in UTF-8, replacing an edit once", () => {
  const line = {
    ...changedLines(patch)[1]!,
    text: "+🌿",
    path: "庭/été",
    revision: "working" as const,
  };
  const other = { ...line, number: 4, comment: "Keep it." };
  const edit = { ...line, comment: "Replace me." };
  const draft = "Map 🗺\n";
  const prefix =
    draft +
    "\n\nRepository: forêt\n\n庭/été:4 (working, added)\n> +🌿\nKeep it.\n\n庭/été:13 (working, added)\n> +🌿\n";
  const exact = "a".repeat(32_000 - Buffer.byteLength(prefix) - 3) + "山";
  for (const validate of [
    validateDiffComment(draft, [other], line, "forêt"),
    validateDiffComment(draft, [other, edit], edit, "forêt"),
  ]) {
    assert.equal(validate(exact), undefined);
    assert.match(validate(exact + "a")!, /1 byte over/);
    assert.match(validate(exact + "🌿")!, /4 bytes over/);
  }
});

test("an uncertain comment fits a full draft on retry but edits need space", () => {
  const note = {
    ...changedLines(patch)[1]!,
    path: "routes",
    revision: "working" as const,
    comment: "Keep it.",
    uncertain: true,
  };
  const full = "x".repeat(32_000);
  assert.equal(diffBudget(full, [note], "garden"), 0);
  assert.match(validateDiffComment(full, [note], note, "garden")("Replace it.")!, /over/);
  const fresh = { ...note, uncertain: false };
  assert.equal(diffBudget("Map", [note, fresh], "garden"), diffBudget("Map", [fresh], "garden"));
});

test("a long quote can leave no room even with an empty draft", () => {
  const line = {
    ...changedLines(patch)[1]!,
    text: "+" + "山".repeat(11_000),
    path: "garden",
    revision: "staged" as const,
  };
  const validate = validateDiffComment("", [], line);
  assert.match(validate("")!, /quoted line/);
  assert.match(validate("Keep it.")!, /line by number/);
  const full = validateDiffComment("x".repeat(32_000), [], { ...line, text: "+a" });
  assert.match(full("")!, /Shorten the draft/);
});

test("insertions and deletions preserve source numbering for generated zero-context hunks", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 10000 }),
      fc.array(fc.constantFrom("+", "-"), { minLength: 1 }),
      (start, signs) => {
        const removed = signs.filter((s) => s === "-").length;
        const rows = changedLines(
          [`@@ -${start},${removed} +${start},${signs.length - removed} @@`, ...signs].join("\r\n"),
        );
        for (const sign of ["+", "-"]) {
          assert.deepEqual(
            rows.filter((row) => row.text === sign).map((row) => row.number),
            signs.filter((s) => s === sign).map((_, i) => start + i),
          );
        }
      },
    ),
  );
});

test("fold only redundant Git headers and retain comment anchors", () => {
  const full = patch.replace("--- a/routes", "index abcd..bcde 100644\n--- a/routes");
  const folded = compactPatch(full);
  assert.equal(folded, patch.slice(patch.indexOf("@@")));
  const lines = changedLines(full);
  assert.ok(changedLines(folded).every((line, i) => sameChange(line, lines[i]!)));
  for (const raw of [
    full + full,
    full.replace("index", "old mode 100644\nnew mode 100755\nindex"),
    "diff --git a/r b/r\nBinary files differ",
    full.replace("@@", "@@@"),
  ])
    assert.equal(compactPatch(raw), raw);
});
