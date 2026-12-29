import { test } from "node:test";
import assert from "node:assert/strict";
import { phraseSlot } from "./phraseKeys.ts";

function key(
  code: string,
  held: Partial<KeyboardEvent> = {},
  altGraph = false,
  inside = "",
  mac = false,
) {
  const event = {
    code,
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    getModifierState: (name: string) => name === "AltGraph" && altGraph,
    target: {
      closest: (selector: string) => (inside && selector.split(",").includes(inside) ? {} : null),
    } as unknown as EventTarget,
    ...held,
  };
  return phraseSlot(event, mac);
}

test("Alt and the number row choose a phrase without taking typed symbols", () => {
  assert.deepEqual(
    Array.from({ length: 9 }, (_, index) => key("Digit" + (index + 1))),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.equal(key("Digit0"), undefined);
  assert.equal(key("Numpad1"), undefined, "Alt and the numpad enter character codes");
  assert.equal(key("KeyA"), undefined);
  assert.equal(key("Digit1", { altKey: false }), undefined);
  assert.equal(key("Digit2", { ctrlKey: true }), undefined, "Windows reports AltGr as Ctrl+Alt");
  assert.equal(key("Digit2", {}, true), undefined, "AltGr types a symbol");
  assert.equal(key("Digit2", { shiftKey: true }), undefined);
  assert.equal(key("Digit2", { metaKey: true }), undefined);
});

test("Option chooses a phrase on a Mac even when Firefox reports it as AltGr", () => {
  assert.equal(key("Digit2", {}, true, "", true), 2);
  assert.equal(key("Digit2", {}, false, "", true), 2);
  assert.equal(key("Digit2", { ctrlKey: true }, true, "", true), undefined);
  assert.equal(key("Digit2", { altKey: false }, true, "", true), undefined);
});

test("dialogs, menus and web pages keep their own number keys", () => {
  for (const owner of ["dialog", "[role=dialog]", "[role=menu]", ".tuki-browser"])
    assert.equal(key("Digit1", {}, false, owner), undefined, owner);
});
