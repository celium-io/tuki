import { test } from "node:test";
import assert from "node:assert/strict";
import { type useDictation, webDictation } from "./dictation.ts";
import { pastedPromptHash, promptLink, readPrompt } from "./promptLink.ts";

test("prompt links round-trip text and strip private host credentials", () => {
  const text = "Two lines\n#2 & 100% + שלום";
  const link = promptLink("https://name:secret@host:456/path?token=private#password", text);
  assert.equal(link, "https://host:456/#prompt=" + encodeURIComponent(text));
  const hash = pastedPromptHash(link);
  assert.ok(hash);
  assert.equal(readPrompt(hash), text);
  assert.equal(pastedPromptHash("https://host/#access-token"), undefined);
  assert.equal(pastedPromptHash("https://host/document#prompt=other"), undefined);
  assert.equal(pastedPromptHash("javascript:alert(1)#prompt=text"), undefined);
  for (const hash of [
    "#prompt=",
    "#prompt=%",
    "#prompt=%00",
    "#prompt=%20",
    "#secret",
    "#prompt=" + "a".repeat(8192),
  ]) {
    assert.equal(readPrompt(hash), undefined);
  }
  assert.throws(() => promptLink("https://host", "x".repeat(8192)), /8 KB/);
});

test("browser speech handles missing support, permission errors, results and cancellation", async (t) => {
  assert.equal(webDictation(), undefined);
  const said = (transcript: string, isFinal = true) => Object.assign([{ transcript }], { isFinal });
  const starts: Speech[] = [];
  class Speech {
    onend!: () => void;
    onerror!: (event: { error: string }) => void;
    onresult!: (event: { results: ReturnType<typeof said>[] }) => void;
    start() {
      starts.push(this);
    }
    abort() {
      this.onend();
    }
    stop() {
      this.onend();
    }
  }
  const browser = globalThis as { webkitSpeechRecognition?: typeof Speech };
  browser.webkitSpeechRecognition = Speech;
  t.after(() => {
    delete browser.webkitSpeechRecognition;
  });
  const voice = webDictation();
  assert.ok(voice);
  const failed = voice.start();
  assert.ok(starts[0]);
  starts[0].onerror({ error: "not-allowed" });
  await assert.rejects(failed, /Allow microphone/);
  const heard: unknown[] = [];
  const next = voice.start((activity) => heard.push(activity));
  await assert.rejects(voice.start(), /already active/);
  assert.ok(starts[1]);
  starts[1].onresult({ results: [said("  Full text  "), said("again"), said("half gue", false)] });
  assert.deepEqual(heard, [{ type: "preview", text: "Full text again half gue" }]);
  voice.finish?.();
  assert.equal(await next, "Full text again", "an unfinished guess stays out of the message");
  const cancelled = voice.start();
  voice.cancel();
  assert.equal(await cancelled, "");
});

test("the dictation choice survives a reload and blocked storage", async (t) => {
  const saved = new Map<string, string>();
  let blocked = false;
  const storage = {
    getItem(key: string) {
      if (blocked) throw new Error("Storage blocked");
      return saved.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (blocked) throw new Error("Storage blocked");
      saved.set(key, value);
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  // A query gives each import its own module, like a fresh page.
  const reload = async (id: string): Promise<typeof useDictation> =>
    (await import("./dictation.ts?" + id)).useDictation;
  const first = await reload("first");
  assert.equal(first.getState().enabled, true);
  first.getState().setEnabled(false);
  assert.equal(first.getState().enabled, false);
  const second = await reload("second");
  assert.equal(second.getState().enabled, false);
  second.getState().setEnabled(true);
  assert.equal((await reload("third")).getState().enabled, true);
  blocked = true;
  const locked = await reload("locked");
  assert.equal(locked.getState().enabled, true);
  locked.getState().setEnabled(false);
  assert.equal(locked.getState().enabled, false);
});
