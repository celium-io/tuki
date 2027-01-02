import assert from "node:assert/strict";
import { test } from "node:test";
import type { SidebarFilter } from "@tuki/protocol";
import { filterFamily, savedFilter } from "./savedFilter.ts";

test("saved views honor every scope and fail closed for deleted references", () => {
  const layout = {
    revision: "1",
    groups: [{ id: "group", name: "Garden", projects: ["map"] }],
    projects: ["map", "tools"],
    views: [],
  };
  const labels = ["blue", "red"].map((id) => ({
    id,
    name: id,
    revision: "1",
    color: "#012345",
    description: "",
  }));
  const filter: SidebarFilter = {
    name: "Review",
    groups: ["group"],
    projects: [],
    labels: ["blue", "red"],
    pinnedOnly: true,
    matchAny: true,
    status: "active",
  };
  const thread = {
    id: "a",
    workspace: "map",
    provider: "demo",
    updated: 1,
    title: "Review",
    draft: "",
    labelIds: ["red"],
    pinned: true,
  };
  const matches = savedFilter(filter, layout, labels)!;
  assert.ok(matches(thread, "map", "active"));
  const parent = { ...thread, id: "parent", labelIds: [] };
  const other = { ...thread, id: "other", title: "Different", labelIds: [] };
  assert.equal(
    filterFamily(
      parent,
      [thread, other],
      (t) => matches(t, "map", "active") && t.title === "Different",
    ),
    undefined,
  );
  assert.deepEqual(
    filterFamily(parent, [thread, other], (t) => matches(t, "map", "active")),
    [thread],
  );
  assert.ok(!matches(thread, "tools", "active"));
  assert.ok(!matches({ ...thread, pinned: false }, "map", "active"));
  assert.ok(!matches(thread, "map", "settled"));
  assert.ok(!savedFilter({ ...filter, matchAny: false }, layout, labels)!(thread, "map", "active"));
  assert.equal(savedFilter(filter, layout, labels.slice(1)), undefined);
  assert.equal(savedFilter(filter, { ...layout, groups: [] }, labels), undefined);
  assert.equal(savedFilter({ ...filter, projects: ["missing"] }, layout, labels), undefined);
  assert.ok(
    !savedFilter(filter, { ...layout, groups: [{ ...layout.groups[0]!, projects: [] }] }, labels)!(
      thread,
      "map",
      "active",
    ),
  );
});
