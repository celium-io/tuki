import assert from "node:assert/strict";
import { test } from "node:test";
import { addCopies, changedShapes, findIssue, plain, same } from "./shapes.ts";
import type { Elements } from "./sketches.ts";

type Fields = Record<string, unknown>;
const box = (id: string, more: Fields = {}) => ({
  id,
  type: "rectangle",
  x: 10,
  y: 20,
  width: 100,
  height: 50,
  groupIds: [],
  boundElements: null,
  link: null,
  frameId: null,
  ...more,
});
const label = (id: string, text: string, more: Fields = {}) =>
  box(id, { type: "text", text, originalText: text, containerId: null, ...more });
const drawing = (...shapes: Fields[]) => shapes as unknown as Elements;

test("the first unsupported shape is named with a reason and a correction", () => {
  assert.equal(findIssue(drawing(box("a"), label("b", "Harbor"))), undefined);
  for (const [shape, message, removable] of [
    [box("b", { link: "https://example.org" }), /^The rectangle at 10, 20 has a link/, true],
    [box("b", { type: "frame" }), /^The frame at 10, 20 cannot be shared/, true],
    [box("b", { frameId: "f" }), /belongs to a frame/, true],
    // Four bytes each, so the length in characters stays under the limit.
    [label("b", "🧭".repeat(8193)), /^The text “(🧭){40}” is too long/u, false],
  ] as const) {
    const issue = findIssue(drawing(box("a"), shape))!;
    assert.match(issue.message, message);
    assert.deepEqual([issue.id, issue.removable], ["b", removable]);
    assert.equal(!!findIssue(plain(drawing(box("a"), shape))), !removable);
  }
  const many = Array.from({ length: 2001 }, (_, i) => box("s" + i));
  assert.match(findIssue(drawing(...many))!.message, /2001 shapes.*2000/);
  const points = Array.from({ length: 30000 }, () => [0.123456789012, 0.123456789012]);
  const strokes = ["a", "b", "c"].map((id) => box(id, { type: "freedraw", points }));
  assert.match(findIssue(drawing(...strokes))!.message, /larger than 2 MiB/);
});

test("drawings compare by what they show, whoever stored them", () => {
  const mine = drawing(box("a", { version: 4, versionNonce: 1, updated: 9, index: "a0", x: 0.1 }));
  const stored = drawing(
    Object.fromEntries(
      Object.entries(box("a", { version: 5, x: 0.1 + Number.EPSILON / 8 })).reverse(),
    ),
  );
  assert.ok(same(mine, stored));
  assert.ok(same(drawing(box("a", { customData: undefined })), drawing(box("a"))));
  assert.ok(!same(mine, drawing(box("a", { x: 0.2 }))));
  assert.ok(!same(drawing(box("a"), box("b")), drawing(box("b"), box("a"))), "Layers matter");
  assert.ok(!same(mine, []));
});

test("copied changes include the label and its box, and leave the rest", () => {
  const before = drawing(box("a"), box("c"), label("t", "Harbor", { containerId: "c" }));
  const after = drawing(box("a"), box("c"), label("t", "Bridge", { containerId: "c" }), box("new"));
  assert.deepEqual(
    changedShapes(before, after).map(({ id }) => id),
    ["c", "t", "new"],
  );
  assert.deepEqual(changedShapes(before, before), []);
});

test("a private copy sits beside the sketch and keeps its own connections", () => {
  const sketch = drawing(box("a"));
  const shared = drawing(
    box("a", { groupIds: ["g"], boundElements: [{ id: "t", type: "text" }] }),
    label("t", "Harbor", { containerId: "a", groupIds: ["g"] }),
    box("line", {
      type: "arrow",
      points: [
        [0, 0],
        [-40, 10],
      ],
      startBinding: { elementId: "a", focus: 0, gap: 1 },
      endBinding: { elementId: "missing", focus: 0, gap: 1 },
    }),
  );
  const copied = addCopies(sketch, shared) as unknown as ReturnType<typeof box>[] & Fields[];
  assert.equal(copied[0], sketch[0], "The private sketch stays as it was");
  const [, a, t, line] = copied as Fields[];
  assert.equal(new Set(copied.map(({ id }) => id)).size, 4);
  assert.deepEqual(a!.boundElements, [{ id: t!.id, type: "text" }]);
  assert.equal(t!.containerId, a!.id);
  assert.deepEqual(a!.groupIds, t!.groupIds);
  assert.notDeepEqual(a!.groupIds, ["g"]);
  assert.partialDeepStrictEqual(line, { startBinding: { elementId: a!.id }, endBinding: null });
  // The arrow reaches 40 to the left of its start and must still clear the sketch.
  assert.equal((line!.x as number) - 40, 110 + 80);
  assert.equal(addCopies([], shared)[0]!.x, 10);
  assert.deepEqual(shared[0]!.id, "a", "The shared drawing is not changed");
});
