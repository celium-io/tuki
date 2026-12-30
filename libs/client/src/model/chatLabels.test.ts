import { test } from "node:test";
import assert from "node:assert/strict";
import { panelLabels, sideChatLabels } from "./chatLabels.ts";

test("code collisions, tool names and ordinary tabs keep distinct labels without showing drafts", () => {
  const base = {
    workspace: "/trails",
    provider: "codex",
    updated: 1,
    sideChat: true,
    title: "New thread",
    draft: "Private notes",
  };
  const threads = {
    abcd1: { ...base, id: "abcd1" },
    abcd2: { ...base, id: "abcd2", title: "Side chat" },
    abcd3: { ...base, id: "abcd3", title: "#abcd1 Side chat" },
    efgh: { ...base, id: "efgh", title: "Files" },
    ijkl: { ...base, id: "ijkl", title: "Review" },
    other: { ...base, id: "other", title: "Review", archived: true },
    main: { ...base, id: "main", title: "Review", sideChat: false },
  };
  const expected = {
    abcd1: "##abcd1 Side chat",
    abcd2: "#abcd2 Side chat",
    abcd3: "#abcd1 Side chat",
    efgh: "#efgh Files",
    ijkl: "Review",
  };
  assert.deepEqual(Object.fromEntries(sideChatLabels(Object.entries(threads))), expected);
  assert.deepEqual(Object.fromEntries(panelLabels(threads, ["files", "abcd1", "main"])), {
    ...expected,
    main: "#main Review",
  });
});
