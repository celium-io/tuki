import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import type { AppField } from "@tuki/protocol";
import { edit, formatAmount } from "./values.ts";

const price: AppField = {
  id: "cost",
  label: "Price",
  kind: { type: "money", currency: "USD" },
  required: false,
};
test("editing a price preserves every cent including negative amounts and large values", () => {
  fc.assert(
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
