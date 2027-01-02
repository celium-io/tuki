import { test } from "node:test";
import assert from "node:assert/strict";
import { sideChatsByParent, sideChatParent } from "./sideChats.ts";

test("only live side chats follow their own parent, regardless of its section", () => {
  const first = {
    id: "first",
    workspace: "garden",
    provider: "demo",
    title: "Route",
    updated: 1,
    draft: "",
  };
  const second = { ...first, id: "second", organization: { type: "settled" as const } };
  const side = { ...first, id: "side", sideChat: true, parentId: first.id };
  const recent = { ...side, id: "recent", updated: 2 };
  const another = { ...side, id: "another", parentId: second.id };
  const threads = {
    first,
    second,
    side,
    recent,
    another,
    task: { ...side, id: "task", sideChat: false },
    archived: { ...side, id: "archived", archived: true },
    other: { ...side, id: "other", workspace: "lake" },
    missing: { ...side, id: "missing", parentId: "gone" },
  };
  assert.deepEqual(
    [...sideChatsByParent(threads)],
    [
      ["first", [recent, side]],
      ["second", [another]],
    ],
  );
  assert.equal(
    sideChatParent({ ...threads, first: { ...first, archived: true } }, side),
    undefined,
  );
  assert.equal(sideChatParent(threads, undefined), undefined);
});
