import { test } from "node:test";
import assert from "node:assert/strict";
import { deliveryKeys } from "./deliveryKeys.ts";

test("delivery hints follow both preferences and reserve plain Enter on phones", () => {
  for (const mac of [true, false]) {
    const keyboard = { mac, browser: true };
    const mod = mac ? "⌘Enter" : "Ctrl+Enter";
    const shifted = mac ? "⇧⌘Enter" : "Ctrl+Shift+Enter";
    for (const first of [true, false]) {
      const normal = deliveryKeys(false, "enter", first, keyboard);
      assert.equal(normal.steer, first ? "Enter" : mod);
      assert.equal(normal.queue, first ? mod : "Enter");
      const custom = deliveryKeys(false, "mod-enter", first, keyboard);
      assert.equal(custom.steer, first ? mod : shifted);
      assert.equal(custom.queue, first ? shifted : mod);
      assert.deepEqual(deliveryKeys(true, "enter", first, keyboard), custom);
    }
  }
});
