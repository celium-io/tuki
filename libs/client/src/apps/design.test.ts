import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppDesign } from "@tuki/protocol";
import {
  changes,
  designKey,
  moveSection,
  reviseView,
  visualView,
  reconcileScreens,
  screenFor,
  screenView,
  setScreen,
  defaults,
} from "./design.ts";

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

test("width overrides inherit independently and never remove editable fields or toggles", () => {
  assert.deepEqual([320, 559.9, 560, 899.9, 900, 1300].map(screenFor), [
    "phone",
    "phone",
    "tablet",
    "tablet",
    "desktop",
    "desktop",
  ]);
  const next = structuredClone(design);
  const view = next.views[0]!;
  view.appearance = {
    ...defaults,
    spacing: "relaxed",
    sections: [
      { start: 0, title: "First" },
      { start: 1, title: "Next" },
    ],
  };
  view.tablet = { order: ["b"], alignment: "end" };
  view.phone = { layout: "list", hidden: ["b"] };
  const source = { ...view, fields: next.collections[0]!.fields };
  assert.equal(screenView(source, "desktop"), source);
  const tablet = screenView(source, "tablet");
  assert.deepEqual(
    tablet.fields.map((f) => f.id),
    ["b", "a"],
  );
  assert.equal(tablet.appearance?.spacing, "relaxed");
  assert.equal(tablet.appearance?.alignment, "end");
  const phone = screenView(source, "phone");
  assert.deepEqual(phone.appearance?.sections, [{ start: 0, title: "First" }]);
  assert.equal(phone.layout, "list");
  assert.equal(phone.actions, source.actions);
  assert.deepEqual(view.fields, ["a", "b"]);
  assert.ok(changes(design, next).includes("Main · Phone · Hidden fields → Favorite (b)"));
  assert.equal(setScreen(view, "tablet", {}).tablet, undefined);
  const fixed = reconcileScreens(next, { ...view, fields: ["a"] });
  assert.deepEqual(fixed.phone, { layout: "list" });
  assert.deepEqual(fixed.tablet, { alignment: "end" });
  assert.deepEqual(
    reconcileScreens(next, { ...view, actions: [{ type: "toggle", field: "b" }] }).phone,
    { layout: "list" },
  );
});

test("recreating an override in another key order clears the edit without ignoring field order", () => {
  const old = structuredClone(design);
  old.views[0] = { phone: { order: ["b", "a"], spacing: "compact" }, ...old.views[0]! };
  const next = structuredClone(old);
  next.views[0] = setScreen(setScreen(next.views[0]!, "phone", {}), "phone", {
    spacing: "compact",
    order: ["b", "a"],
  });
  assert.equal(designKey(old), designKey(next));
  next.views[0].phone!.order!.reverse();
  assert.notEqual(designKey(old), designKey(next));
});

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

test("moving a section keeps its fields and hiding the last member drops only its title", () => {
  const source = visualView(design, design.views[0]!);
  const view = {
    ...source,
    fields: ["intro", "a", "b", "c"],
    appearance: {
      ...source.appearance,
      sections: [
        { start: 1, title: "First" },
        { start: 3, title: "Last" },
      ],
    },
  };
  const moved = moveSection(view, 1, 0);
  assert.deepEqual(moved.fields, ["intro", "c", "a", "b"]);
  assert.deepEqual(moved.appearance.sections, [
    { start: 1, title: "Last" },
    { start: 2, title: "First" },
  ]);
  const hidden = reviseView(moved, { fields: ["intro", "a", "b"] });
  assert.deepEqual(hidden.appearance?.sections, [{ start: 1, title: "First" }]);
  assert.deepEqual(reviseView(view, { fields: ["intro", "b", "c"] }).appearance?.sections, [
    { start: 1, title: "First" },
    { start: 2, title: "Last" },
  ]);
});

test("a gallery keeps its artwork first and drops invalid pins when changed", () => {
  const app = structuredClone(design);
  app.collections[0]!.fields[1]!.kind = { type: "image" };
  const gallery = visualView(app, { ...app.views[0]!, layout: "gallery" });
  assert.deepEqual(gallery.fields, ["b", "a"]);
  gallery.appearance = { ...gallery.appearance, corner: "a" };
  assert.equal(reviseView(gallery, { actions: [] }).appearance?.corner, null);
  assert.equal(reviseView(gallery, { layout: "list" }).appearance?.corner, null);
  assert.equal(reviseView(gallery, { fields: ["a", "b"] }).appearance?.corner, "a");
  assert.ok(
    changes(app, { ...app, views: [gallery] }).includes("Main · Pin Favorite (a) at top right"),
  );
});

test("review names both directions of a gallery order change with identical field IDs", () => {
  const app = structuredClone(design);
  app.collections[0]!.fields[1]!.kind = { type: "image" };
  const view = app.views[0]!;
  view.layout = "gallery";
  const explicit = {
    ...app,
    views: [{ ...view, appearance: visualView(app, view).appearance }],
  };
  assert.deepEqual(changes(app, explicit), ["Main · Use field order for artwork"]);
  assert.deepEqual(changes(explicit, app), ["Main · Show artwork first"]);
});
