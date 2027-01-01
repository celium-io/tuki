import assert from "node:assert/strict";
import test from "node:test";
import {
  desktopLayouts,
  dismissGroup,
  filterLayout,
  groups,
  moveTab,
  openTab,
  readLayouts,
  removeTab,
} from "./panelLayout.ts";

test("an existing layout opens on the right and moves without closing the tab", () => {
  const old = readLayouts('{"a":{"tabs":["changes","files","changes"],"active":"files"}}').a!;
  const layout = moveTab(old, "files", "bottom");
  assert.deepEqual(groups(layout), {
    right: { tabs: ["changes"], active: "changes" },
    bottom: { tabs: ["files"], active: "files" },
  });
  assert.deepEqual(old.tabs, ["changes", "files"]);
  assert.deepEqual(openTab(layout, "files", "right"), layout);
  const hidden = dismissGroup(layout, "bottom");
  assert.equal(hidden.active, "changes");
  assert.deepEqual(openTab(hidden, "files"), layout);
  assert.deepEqual(removeTab(layout, "files"), { tabs: ["changes"], active: "changes" });
  assert.equal(moveTab(layout, "missing", "right"), layout);
  assert.equal(moveTab(layout, "changes", "bottom", "missing"), layout);
});

test("drag positions use tab identity even when moving an earlier sibling", () => {
  const original = { tabs: ["files", "changes", "browser"], active: "files" };
  const reordered = moveTab(original, "files", "right", "browser");
  assert.deepEqual(reordered.tabs, ["changes", "files", "browser"]);
  const first = moveTab(reordered, "browser", "bottom");
  const moved = moveTab(first, "files", "bottom", "browser");
  assert.deepEqual(moved.bottom, { tabs: ["files", "browser"], active: "files" });
  assert.deepEqual(moved.tabs, ["changes"]);
  assert.equal(moved.active, "changes");
  assert.equal(moveTab(moved, "files", "right", "browser"), moved);
});

test("a damaged or repeated tab cannot select an unrelated tool on restore", () => {
  const layouts = readLayouts(
    JSON.stringify({
      bad: { tabs: 42 },
      ok: {
        tabs: ["files"],
        active: "absent",
        bottom: { tabs: ["files", "timeline", "browser"], active: "files" },
      },
    }),
  );
  assert.deepEqual(layouts.bad?.tabs, []);
  const layout = filterLayout(layouts.ok!, (id) => id !== "timeline");
  assert.deepEqual(layout.tabs, ["files"]);
  assert.deepEqual(layout.bottom?.tabs, ["browser"]);
  assert.equal(layout.active, undefined);
  assert.equal(layout.bottom?.active, undefined);
});

test("restore remembers the terminal location without launching a shell or watching a saved chat", () => {
  const layout = openTab({ tabs: ["changes", "side"], active: "changes" }, "terminal", "bottom");
  for (const restored of [
    desktopLayouts({ a: layout }),
    readLayouts(JSON.stringify({ a: layout })),
  ]) {
    assert.equal(restored.a?.active, "changes");
    assert.equal(restored.a?.bottom?.active, undefined);
    assert.equal(openTab(restored.a!, "terminal").bottom?.active, "terminal");
  }
  assert.deepEqual(desktopLayouts({ a: layout }).a!.tabs, ["changes"]);
});

test("moving or closing a neighbor cannot launch a restored terminal", () => {
  const running = openTab(openTab({ tabs: [] }, "terminal", "bottom"), "files", "bottom");
  assert.equal(moveTab(running, "files", "right").bottom?.active, "terminal");
  const saved = JSON.stringify({ a: running });
  for (const layout of [readLayouts(saved).a!, desktopLayouts(readLayouts(saved)).a!]) {
    assert.equal(removeTab(layout, "files").bottom?.active, undefined);
    assert.equal(moveTab(layout, "files", "right").bottom?.active, undefined);
    assert.equal(moveTab(layout, "terminal", "right").active, undefined);
    const reopened = openTab(openTab(layout, "terminal"), "files");
    assert.equal(removeTab(reopened, "files").bottom?.active, "terminal");
  }
});

test("skipping a dormant terminal preserves the next tab's position", () => {
  const layout = readLayouts(
    '{"a":{"tabs":["terminal","files","changes","browser"],"active":"files"}}',
  ).a!;
  assert.equal(removeTab(layout, "files").active, "changes");
  assert.equal(moveTab(layout, "files", "bottom").active, "changes");
});
