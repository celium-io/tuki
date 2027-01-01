import { test } from "node:test";
import assert from "node:assert/strict";
import { pressDictation, registerDictation } from "./dictationKey.ts";

function composer(inputId: string) {
  const calls: string[] = [];
  let recording = false;
  let visible = true;
  const remove = registerDictation(inputId, {
    start() {
      calls.push("start");
      recording = true;
    },
    finish() {
      calls.push("finish");
      recording = false;
    },
    recording: () => recording,
    visible: () => visible,
  });
  return {
    calls,
    remove,
    end: () => (recording = false),
    show: (value: boolean) => (visible = value),
  };
}

test("a tap toggles dictation, a hold ends on release and one composer records at a time", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const window = new EventTarget();
  Object.assign(globalThis, { window });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  function key(type: string, code: string, repeat = false) {
    const event = Object.assign(new Event(type, { cancelable: true }), { code, repeat });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }
  assert.equal(pressDictation("prompt"), false, "a hidden microphone leaves the shortcut alone");
  const main = composer("prompt");
  const side = composer("side-prompt");

  pressDictation("prompt");
  now += 120;
  key("keyup", "KeyD");
  assert.deepEqual(main.calls, ["start"], "a tap keeps recording");
  now += 5000;
  key("keyup", "ShiftLeft");
  assert.deepEqual(main.calls, ["start"]);
  assert.equal(pressDictation("side-prompt"), true);
  assert.deepEqual(main.calls, ["start", "finish"], "the second tap finishes the active recording");
  assert.deepEqual(side.calls, []);

  pressDictation("side-prompt", "KeyY");
  assert.equal(key("keydown", "KeyY", true), true, "a held key must not reach the browser");
  now += 900;
  key("keyup", "KeyD");
  assert.deepEqual(side.calls, ["start"]);
  key("keyup", "KeyY");
  assert.deepEqual(side.calls, ["start", "finish"], "letting go finishes a held recording");
  assert.equal(key("keydown", "KeyY", true), true, "a key still held must not type");
  key("keyup", "KeyY");
  assert.equal(side.calls.length, 2);
  assert.equal(key("keydown", "KeyY"), false, "a new key press types as usual");
  assert.equal(key("keydown", "KeyY", true), false);

  pressDictation("prompt");
  now += 200;
  window.dispatchEvent(new Event("blur"));
  assert.deepEqual(main.calls.slice(2), ["start", "finish"], "another window took the release");

  pressDictation("prompt");
  main.end();
  now += 900;
  key("keyup", "KeyD");
  assert.deepEqual(main.calls.slice(4), ["start"], "a cancelled recording is not finished");

  // macOS drops the D release while ⌘ is down, so ⌘ can stay down across several taps.
  main.calls.length = 0;
  pressDictation("prompt");
  now += 900;
  pressDictation("prompt");
  pressDictation("prompt");
  now += 100;
  key("keyup", "MetaLeft");
  assert.deepEqual(main.calls, ["start", "finish", "start"], "an earlier press must not end this");
  main.end();

  main.show(false);
  pressDictation("prompt");
  assert.equal(main.calls.length, 3);
  assert.deepEqual(side.calls.slice(2), ["start"], "the chat on screen takes the shortcut");
  key("keyup", "KeyD");
  side.show(false);
  assert.equal(pressDictation("prompt"), true);
  assert.equal(key("keydown", "KeyD", true), true, "holding the second press must not type");
  assert.deepEqual(side.calls.slice(2), ["start", "finish"], "a hidden recording can still end");
  assert.equal(pressDictation("prompt"), false);
  main.remove();
  side.remove();
  assert.equal(pressDictation("prompt"), false);
});
