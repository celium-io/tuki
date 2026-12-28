import assert from "node:assert/strict";
import { test } from "node:test";
import { ariaKeys, keyLabel, menuKeys, type Keyboard } from "./keys.ts";

const pc: Keyboard = { mac: false, browser: false };
const macApp: Keyboard = { mac: true, browser: false };
const macBrowser: Keyboard = { mac: true, browser: true };

test("Windows and Linux keep Ctrl labels in the app and in a browser", () => {
  for (const keyboard of [pc, { ...pc, browser: true }]) {
    assert.equal(keyLabel("Ctrl+Shift+F", keyboard), "Ctrl+Shift+F");
    assert.equal(menuKeys("Ctrl+Shift+E", keyboard), "Ctrl Shift E");
    assert.equal(menuKeys("Ctrl+`", keyboard), "Ctrl `");
    assert.equal(ariaKeys("Ctrl+Shift+N", keyboard), "Control+Shift+N");
    assert.equal(keyLabel("Alt+1", keyboard), "Alt+1");
  }
});

test("Mac labels use Apple's symbols and order", () => {
  for (const keyboard of [macApp, macBrowser]) {
    assert.equal(menuKeys("Ctrl+K", keyboard), "⌘K");
    assert.equal(menuKeys("Ctrl+Shift+E", keyboard), "⇧⌘E");
    assert.equal(keyLabel("Ctrl+,", keyboard), "⌘,");
    assert.equal(keyLabel("Ctrl+Enter", keyboard), "⌘Enter");
    assert.equal(keyLabel("Alt+1", keyboard), "⌥1");
    assert.equal(ariaKeys("Ctrl+Shift+E", keyboard), "Meta+Shift+E");
    assert.equal(ariaKeys("Alt+1", keyboard), "Alt+1");
  }
});

test("Mac labels keep Control where macOS takes the Command shortcut", () => {
  for (const keyboard of [macApp, macBrowser]) {
    assert.equal(menuKeys("Ctrl+Tab", keyboard), "⌃Tab");
    assert.equal(menuKeys("Ctrl+`", keyboard), "⌃`");
    assert.equal(ariaKeys("Ctrl+`", keyboard), "Control+`");
  }
});

test("Mac labels keep Control only in a browser that takes the Command shortcut", () => {
  const shortcuts = [
    ["Ctrl+N", "⌘N", "Meta+N", "⌃N", "Control+N"],
    ["Ctrl+Shift+N", "⇧⌘N", "Meta+Shift+N", "⌃⇧N", "Control+Shift+N"],
    ["Ctrl+T", "⌘T", "Meta+T", "⌃T", "Control+T"],
  ] as const;
  for (const [keys, app, appAria, browser, browserAria] of shortcuts) {
    assert.equal(menuKeys(keys, macApp), app);
    assert.equal(ariaKeys(keys, macApp), appAria);
    assert.equal(menuKeys(keys, macBrowser), browser);
    assert.equal(ariaKeys(keys, macBrowser), browserAria);
  }
});
