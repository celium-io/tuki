import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTitle, types } from "./title.ts";

test("a typed title gives its type, scope, breaking mark and description", () => {
  assert.deepEqual(parseTitle("feat(whiteboard): keep diagrams connected (#81)"), {
    type: "feat",
    scope: "whiteboard",
    breaking: false,
    description: "keep diagrams connected (#81)",
  });
  assert.deepEqual(parseTitle("chore!: drop Node 24: it is no longer supported"), {
    type: "chore",
    scope: undefined,
    breaking: true,
    description: "drop Node 24: it is no longer supported",
  });
  for (const type of types) assert.equal(parseTitle(type + ": example")?.type, type);
  assert.equal(parseTitle("chore(deps-dev): Bump example from 1.0.0 to 2.0.0")?.scope, "deps-dev");
});

test("the nightly parser leaves untyped commit subjects unclassified", () => {
  for (const title of [
    "",
    "Keep diagrams connected",
    "feature: keep diagrams connected",
    "Feat: keep diagrams connected",
    "feat keep diagrams connected",
    "feat:keep diagrams connected",
    "feat: ",
    "feat:  keep diagrams connected",
    "feat(): keep diagrams connected",
    "feat (whiteboard): keep diagrams connected",
    "feat!(whiteboard): keep diagrams connected",
    " feat: keep diagrams connected",
    'Revert "feat: keep diagrams connected"',
    "Example\nfeat: keep diagrams connected",
    "::error::feat: keep diagrams connected",
  ])
    assert.equal(parseTitle(title), undefined, title);
});
