import assert from "node:assert/strict";
import { assignBinding, browserTakes, normalizeShortcut } from "./keys.ts";
import { test } from "node:test";
import { defaults, readBindings, shortcutIndex, reservedFor, bindingKey } from "./keys.ts";

test("conversation visibility does not replace a custom shortcut on upgrade", () => {
  const keys = readBindings({ find: defaults.visibility });
  assert.equal(keys.find, "Ctrl+Shift+;");
  assert.equal(keys.visibility, "");
  assert.equal(shortcutIndex(defaults)("Semicolon", true, false, true), "visibility");
});

test("the same physical keys resolve in the workspace and a focused page", () => {
  const resolve = shortcutIndex(defaults);
  assert.equal(resolve("KeyB", true, false, false), "sidebar");
  assert.equal(resolve("KeyB", true, false, true), "browser");
  assert.equal(resolve("KeyD", true, false, true), "dictate");
  assert.equal(resolve("Period", true, false, true), "nextWaiting");
  assert.equal(resolve("Comma", true, false, true), "focusApproval");
  assert.equal(resolve("KeyD", true, false, false), undefined);
  assert.equal(resolve("Digit1", false, true, false), undefined);
  assert.equal(resolve("KeyB", true, true, false), undefined);
  assert.equal(bindingKey("Comma", true, false, false), "Ctrl+,");
  assert.equal(bindingKey("Slash", true, false, false), "Ctrl+/");
  assert.equal(bindingKey("Space", true, false, false), undefined);
});

test("bookmark switching respects an existing shortcut assignment", () => {
  assert.equal(shortcutIndex(defaults)("KeyO", true, false, true), "bookmarks");
  const assigned = assignBinding(defaults, "files", "Ctrl+Shift+O", false);
  assert.equal(shortcutIndex(assigned)("KeyO", true, false, true), "files");
  const saved = readBindings({ files: "Ctrl+Shift+O" });
  assert.equal(saved.bookmarks, "");
  assert.equal(shortcutIndex(saved)("KeyO", true, false, true), "files");
});

test("a saved shortcut keeps its key when focus approval becomes available", () => {
  const saved = readBindings({ nextWaiting: "Ctrl+Shift+,", sidebar: "" });
  assert.equal(saved.focusApproval, "");
  assert.equal(saved.sidebar, "");
  assert.equal(shortcutIndex(saved)("Comma", true, false, true), "nextWaiting");
});

test("a saved shortcut keeps its key when next waiting thread becomes available", () => {
  const saved = readBindings({ files: "Ctrl+Shift+.", sidebar: "" });
  assert.equal(saved.nextWaiting, "");
  assert.equal(saved.sidebar, "");
  assert.equal(shortcutIndex(saved)("Period", true, false, true), "files");
  const reassigned = assignBinding(saved, "nextWaiting", "Ctrl+Shift+E", false);
  assert.equal(shortcutIndex(readBindings(reassigned))("KeyE", true, false, true), "nextWaiting");
});

test("remapping both halves of a swap never leaves a second owner", () => {
  const next = readBindings({ search: defaults.files, files: defaults.search, sidebar: "" });
  const resolve = shortcutIndex(next);
  assert.equal(resolve("KeyE", true, false, true), "search");
  assert.equal(resolve("KeyK", true, false, false), "files");
  assert.equal(resolve("KeyB", true, false, false), undefined);
  assert.deepEqual(readBindings(JSON.parse(JSON.stringify(next))), next);
  for (const bad of [
    { files: defaults.search },
    { search: 1 },
    { files: "Ctrl+C" },
    { settings: "Ctrl+Alt+Q" },
    { tab: "X" },
  ]) {
    assert.equal(readBindings(bad), defaults);
  }
  for (const key of Object.values(defaults)) assert.equal(reservedFor(key), undefined);
  assert.equal(reservedFor("Ctrl+C"), "Copy or interrupt");
  assert.equal(reservedFor("Ctrl+0"), "Reset zoom");
  assert.equal(reservedFor("Ctrl+Shift+0"), "Reset zoom");
});

test("a swap, replacement and reset resolve the displaced action explicitly", () => {
  const swapped = assignBinding(defaults, "files", defaults.changes, true);
  assert.equal(swapped.changes, defaults.files);
  assert.equal(swapped.files, defaults.changes);
  assert.deepEqual(assignBinding(swapped, "files", defaults.files, true), defaults);
  assert.equal(assignBinding(defaults, "files", defaults.changes, false).changes, "");
  assert.equal(normalizeShortcut("ctrl shift l"), normalizeShortcut("⇧⌘L"));
  for (const key of ["Ctrl+Shift+I", "Ctrl+Shift+J", "Ctrl+Shift+M", "Ctrl+E"]) {
    assert.equal(browserTakes(key, false), true);
    assert.equal(browserTakes(key, true), true);
  }
  for (const key of ["Ctrl+,", "Ctrl+[", "Ctrl+]"]) {
    assert.equal(browserTakes(key, false), false);
    assert.equal(browserTakes(key, true), true);
  }
  assert.equal(browserTakes("Ctrl+Shift+O", false), true);
  assert.equal(browserTakes("Ctrl+9", false), true);
  assert.equal(browserTakes("Ctrl+N", true), false);
  assert.equal(browserTakes("Ctrl+N", false), true);
  assert.equal(browserTakes("Ctrl+/", false), false);
});
