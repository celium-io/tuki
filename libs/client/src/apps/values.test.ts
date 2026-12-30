import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import type { AppField } from "@tuki/protocol";
import { edit, formatAmount, recordReferences } from "./values.ts";

test("repeated edits share one short row reference unless different rows share its prefix", () => {
  const north = "12345678-aaaa";
  const south = "12345678-bbbb";
  const east = "87654321-cccc";
  assert.equal(recordReferences([north, north]).get(north), "12345678");
  const rows = recordReferences([north, south, north, east]);
  assert.equal(rows.get(north), north);
  assert.equal(rows.get(south), south);
  assert.equal(rows.get(east), "87654321");
});

const price: AppField = {
  id: "cost",
  label: "Price",
  kind: { type: "money", currency: "USD" },
  required: false,
};
test("editing a price preserves every cent including negative amounts and large values", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }),
      (value) => {
        const form = new FormData();
        form.set("cost", formatAmount(value));
        const action = edit([price], form);
        assert.ok(action.type === "create");
        assert.equal(action.fields.cost, value);
      },
    ),
  );
  const form = new FormData();
  for (const input of ["1.234", "1e4", "3,200", "90071992547409.92"]) {
    form.set("cost", input);
    assert.throws(() => edit([price], form), /valid price/);
  }
});

test("a price edit leaves existing blank and multiline text untouched", () => {
  const notes: AppField = { id: "notes", label: "Notes", required: false, kind: { type: "text" } };
  for (const before of ["", "   ", "A\r\nB", "A\rB"]) {
    const form = new FormData();
    form.set("cost", "5.25");
    form.set("notes", before.replace(/\r\n?/g, "\n"));
    const action = edit([price, notes], form, {
      id: "sample",
      revision: 2,
      fields: { notes: before },
    });
    assert.ok(action.type === "edit");
    assert.deepEqual(action.clear, []);
    assert.deepEqual({ ...action.set }, { cost: 525 });
  }
});

test("clear exactly the removed value without filling in missing flags", () => {
  const form = new FormData();
  const flag: AppField = {
    id: "favorite",
    label: "Favorite",
    kind: { type: "boolean" },
    required: false,
  };
  form.set("cost", "");
  const row = { id: "r", revision: 4, fields: { cost: 0 } };
  const action = edit([price, flag], form, row);
  assert.ok(action.type === "edit");
  assert.deepEqual(action.clear, ["cost"]);
  assert.deepEqual(Object.keys(action.set), []);
  assert.deepEqual(action.row, { id: "r", revision: 4 });
  form.set("cost", "0.00");
  assert.throws(() => edit([price, flag], form, row), /Change a field/);
});
