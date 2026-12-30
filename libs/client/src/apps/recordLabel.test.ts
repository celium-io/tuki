import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppView } from "@tuki/protocol";
import { markChanged, recordLabel, rowNumber } from "./recordLabel.ts";

test("app record labels use bounded fields from the reviewed view and never hidden values", () => {
  const view: AppView = {
    id: "Table",
    collection: "products",
    layout: "table",
    actions: [],
    fields: [
      { id: "title", label: "Product", kind: { type: "text" }, required: true },
      { id: "store", label: "Store", kind: { type: "text" }, required: false },
      { id: "price", label: "Price", kind: { type: "money", currency: "USD" }, required: false },
    ],
  };
  const fields = { title: "Trail mug", store: "North", price: 1200, private: "secret" };
  assert.equal(recordLabel(view, { fields }), "Trail mug · Store North · USD 12.00");
  assert.equal(recordLabel({ ...view, fields: view.fields.slice(0, 1) }, { fields }), "Trail mug");
  assert.equal(
    recordLabel(view, { fields: { ...fields, title: "x".repeat(200) } }),
    "x".repeat(39) + "… · Store North · USD 12.00",
  );
  assert.equal(rowNumber("12345678-1234"), "Row #12345678");
});

test("only changed, removed or binned picks become stale and off-page picks stay intact", () => {
  const picked = ["a", "b", "c", "d", "e"].map((id) => ({
    id,
    revision: 1,
    view: "Table",
    label: "Mug",
    published: 1,
  }));
  const page = {
    items: [
      { id: "c", revision: 2, fields: {} },
      { id: "d", revision: 1, fields: {} },
    ],
    next: picked[3]!,
  };
  const changed = markChanged(picked, page, picked[0], false);
  assert.deepEqual(
    changed.map((row) => !!row.stale),
    [false, true, true, false, false],
  );
  assert.equal(markChanged(changed, page, picked[0], false), changed);
  assert.deepEqual(
    markChanged(picked, page, undefined, true).map((row) => !!row.stale),
    [false, false, true, true, false],
  );
  assert.equal(
    markChanged(picked, { items: [], next: null }, undefined, false).every((row) => row.stale),
    true,
  );
  assert.equal(markChanged(picked, { items: [], next: null }, undefined, true), picked);
});
