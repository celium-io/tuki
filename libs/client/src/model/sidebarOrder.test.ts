import assert from "node:assert/strict";
import { test } from "node:test";
import { orderPins } from "./sidebarOrder.ts";

test("pin order ignores activity and preserves other projects, replies and attention slots", () => {
  const pin = (id: string, pinRank: number, workspace = "garden") => ({
    id,
    pinRank,
    workspace,
    pinned: true,
    title: id,
    updated: 2,
    provider: "demo",
    draft: "",
  });
  const rows = [
    pin("b", 1),
    pin("other", 0, "park"),
    pin("a", 1),
    pin("first", 0),
    { ...pin("latest", 0), pinned: false },
  ];
  orderPins(rows, (t) => t.workspace);
  assert.deepEqual(
    rows.map((t) => t.id),
    ["first", "other", "a", "b", "latest"],
  );
});
