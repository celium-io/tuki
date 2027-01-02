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
  syncPages,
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

test("shared pages respect local order, split selection, popup return and background closure", () => {
  const pages = ["one", "two", "popup"].map((id) => ({ id, agentOwned: false }));
  const original = openTab({ tabs: ["chat"], active: "chat" }, "page:one");
  const layout = syncPages(original, pages);
  assert.deepEqual(layout.tabs, ["chat", "page:one", "page:two", "page:popup"]);
  const split = moveTab(layout, "page:two", "bottom");
  assert.equal(split.active, "chat");
  assert.equal(split.bottom?.active, "page:two");
  const hidden = syncPages(split, pages.slice(1));
  assert.equal(hidden.active, "chat");
  assert.equal(hidden.bottom?.active, "page:two");
  const popup = openTab(hidden, "page:popup");
  assert.equal(popup.bottom?.active, undefined);
  const back = syncPages(popup, pages.slice(1, 2), "two");
  assert.equal(back.active, "chat");
  assert.equal(back.bottom?.active, "page:two");
  assert.deepEqual(syncPages(back, []).tabs, ["chat"]);
  assert.doesNotMatch(JSON.stringify(desktopLayouts({ a: split })), /page:/);
  assert.equal(desktopLayouts({ a: split }).a?.bottom?.active, "browser");
});
test("closing a page never selects a neighboring agent page or opens an empty pane", () => {
  const layout = { tabs: ["page:user", "page:agent"], active: "page:user" };
  const next = syncPages(layout, [{ id: "agent", agentOwned: true }]);
  assert.equal(next.active, undefined);
  assert.deepEqual(next.tabs, ["page:agent"]);
  assert.equal(syncPages(layout, []).active, undefined);
});

test("switching between panes cannot launch a previously open shell after restore", () => {
  let layout = openTab({ tabs: [] }, "terminal");
  layout = openTab(layout, "page:a");
  layout = openTab(layout, "page:b", "bottom");
  layout = openTab(layout, "page:a");
  const restored = readLayouts(JSON.stringify({ a: layout })).a!;
  const next = openTab(restored, "page:b");
  assert.equal(next.active, undefined);
  assert.equal(next.bottom?.active, "page:b");
});
test("reordering and closing chats keep the visible page in the other pane", () => {
  const layout = {
    tabs: ["chat", "page:a"],
    active: "chat",
    bottom: { tabs: ["page:b"], active: "page:b" },
  };
  assert.equal(moveTab(layout, "chat", "right", "page:a").bottom?.active, "page:b");
  const closed = removeTab(layout, "chat");
  assert.equal(closed.active, undefined);
  assert.equal(closed.bottom?.active, "page:b");
});
test("a new page opens in the requesting pane even if the list arrived first", () => {
  const layout = { tabs: ["page:a"], active: "page:a", bottom: { tabs: ["chat"], active: "chat" } };
  const pages = [{ id: "a" }, { id: "b" }];
  for (const current of [layout, syncPages(layout, pages)]) {
    const result = syncPages(openTab(current, "page:b", "bottom"), pages);
    assert.equal(result.bottom?.active, "page:b");
    assert.deepEqual(result.tabs, ["page:a"]);
    assert.equal(result.active, undefined);
  }
});

test("a new page follows the bottom page in either reply order without replacing the right chat", () => {
  const layout = { tabs: ["chat"], active: "chat", bottom: { tabs: ["page:a"], active: "page:a" } };
  const pages = [{ id: "a" }, { id: "b" }];
  for (const current of [layout, syncPages(layout, pages)]) {
    const result = syncPages(openTab(current, "page:b"), pages);
    assert.equal(result.bottom?.active, "page:b");
    assert.deepEqual(result.bottom?.tabs, ["page:a", "page:b"]);
    assert.equal(result.active, "chat");
  }
});

test("a pending page can only keep a visible page in the same pane", () => {
  const opening = { pending: "page:b", previous: "page:a" };
  const layout = openTab(openTab({ tabs: ["chat"], active: "chat" }, "page:a", "bottom"), "page:b");
  const visible = (id: string) => id !== opening.pending;
  const waiting = filterLayout(layout, visible, opening);
  assert.equal(waiting.bottom?.active, "page:a");
  assert.equal(waiting.active, "chat");
  assert.equal(layout.bottom?.active, "page:b");
  assert.equal(filterLayout(layout, () => true, opening).bottom?.active, "page:b");
  assert.equal(filterLayout(layout, () => false, opening).bottom?.active, undefined);
  const moved = moveTab(layout, "page:b", "right");
  assert.equal(filterLayout(moved, visible, opening).active, undefined);
});

test("a retained blank draft cannot displace the active page's saved dock", () => {
  const layout = openTab(openTab({ tabs: [] }, "browser"), "page:a");
  assert.deepEqual(desktopLayouts({ a: layout }).a?.tabs, ["browser"]);
  const saved = desktopLayouts({ a: moveTab(layout, "page:a", "bottom") }).a!;
  assert.deepEqual(saved.tabs, []);
  assert.deepEqual(saved.bottom, { tabs: ["browser"], active: "browser" });
});
