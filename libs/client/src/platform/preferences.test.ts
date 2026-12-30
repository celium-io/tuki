import assert from "node:assert/strict";
import { test } from "node:test";
import { arrangeHome } from "../model/home.ts";
import { schema } from "./preferences.ts";

test("Home keeps saved rows separate from defaults when a newer host adds a section", () => {
  const recent = { section: "recent", hidden: false };
  const running = { section: "running", hidden: true };
  const future = { section: "usage", hidden: false };
  for (const homeLayout of [
    [recent, running],
    [recent, future, running],
  ]) {
    const saved = schema.parse({ homeLayout }).homeLayout;
    assert.deepEqual(saved, [recent, running]);
    assert.deepEqual(arrangeHome(saved), [
      recent,
      running,
      { section: "prompt", hidden: false },
      { section: "attention", hidden: false },
    ]);
  }
});
