import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppDesign } from "@tuki/protocol";
import { changes } from "./design.ts";

const design: AppDesign = {
  name: "Field notes",
  format: 1,
  collections: [
    {
      id: "items",
      fields: ["a", "b"].map((id) => ({
        id,
        label: "Favorite",
        required: false,
        kind: { type: "boolean" },
      })),
    },
  ],
  views: [
    {
      id: "Main",
      collection: "items",
      layout: "table",
      fields: ["a", "b"],
      actions: [{ type: "delete" }, { type: "toggle", field: "a" }],
    },
  ],
};

test("a design review distinguishes identical labels and exposes newly allowed actions", () => {
  const next = structuredClone(design);
  next.views[0]!.actions = [{ type: "delete" }, { type: "toggle", field: "b" }];
  assert.deepEqual(changes(design, next), [
    "Main · Remove action · toggle Favorite (a)",
    "Main · Allow action · toggle Favorite (b)",
  ]);
  next.collections[0]!.fields[1]!.label = "Favorite, delete permanently";
  next.views[0]!.actions.push({ type: "purge" });
  assert.ok(changes(design, next).includes("Main · Allow action · delete permanently"));
});
test("hiding and reordering preserve field identity during review", () => {
  const next = structuredClone(design);
  next.views[0]!.fields.reverse();
  assert.deepEqual(changes(design, next), ["Main · Reorder fields"]);
  next.views[0]!.fields = ["a"];
  assert.deepEqual(changes(design, next), ["Main · Hide Favorite (b)"]);
  next.collections[0]!.fields[1]!.label = "Star";
  assert.ok(changes(design, next).some((line) => line.includes("Star")));
});
