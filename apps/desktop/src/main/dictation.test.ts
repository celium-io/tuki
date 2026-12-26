import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SpeechSettings } from "@tuki/client/shared/platform";
import { installDictation } from "./dictation.ts";
import type { Recorder } from "./recorder";
import type { run, speechModels } from "./speech-models";

type Handler = (event: { senderFrame: object }, ...args: unknown[]) => Promise<string>;
// One tenth of a second, like the recorder sends it.
const sound = (level = 0.42) => new Float32Array(1600).fill(level);

function setup(t: TestContext, options: Partial<SpeechSettings> = {}) {
  const handlers = new Map<string, Handler>();
  const ipc = Object.assign(new EventEmitter(), {
    handle: (name: string, handler: Handler) => handlers.set(name, handler),
  });
  const host = Object.assign(new EventEmitter(), { mainFrame: {}, ipc, send: t.mock.fn() });
  const win = Object.assign(new EventEmitter(), {
    webContents: host,
    focused: true,
    isFocused: () => win.focused,
  });
  const state: SpeechSettings = { selected: "windows", language: "en", models: [], ...options };
  // Stands in for the hidden page. No test opens a microphone.
  const recordings: {
    hear: Parameters<Recorder>[0];
    end: Parameters<Recorder>[1];
    close: ReturnType<typeof t.mock.fn>;
  }[] = [];
  const record: Recorder = (hear, end) => {
    const close = t.mock.fn();
    recordings.push({ hear, end, close });
    return close;
  };
  let dir = "";
  const launch = t.mock.fn(async (...[, , { cwd }]: Parameters<typeof run>) => {
    dir = String(cwd);
    assert.equal(readFileSync(join(dir, "speech.wav")).toString("latin1", 0, 4), "RIFF");
    return { stdout: " recognized \n", stderr: "" };
  });
  const models = {
    settings: t.mock.fn(async () => state),
    cancel: () => {},
    prepare: t.mock.fn(),
    preview: t.mock.fn(
      (
        ...[, samples]: Parameters<ReturnType<typeof speechModels>["preview"]>
      ): Promise<string> | undefined => void samples,
    ),
    transcribe: t.mock.fn(
      async (...[folder]: Parameters<ReturnType<typeof speechModels>["transcribe"]>) => {
        dir = folder;
        assert.ok(existsSync(dir));
        return "Words from the model";
      },
    ),
    unload: t.mock.fn(async () => {}),
  };
  installDictation(win as unknown as Electron.BrowserWindow, models, launch, record);
  // A failed test must not wait for the two-minute limit.
  t.after(() => host.emit("render-process-gone"));
  const trusted = { senderFrame: host.mainFrame };
  return {
    host,
    win,
    state,
    recordings,
    launch,
    models,
    trusted,
    start: handlers.get("dictation:start")!,
    change: handlers.get("dictation:settings")!,
    activity: () => host.send.mock.calls.map(({ arguments: [, activity] }) => activity),
    folder: () => dir,
    async opened(count: number) {
      await t.waitFor(() => assert.equal(recordings.length, count));
      return recordings[count - 1]!;
    },
  };
}
const parakeet: Partial<SpeechSettings> = {
  selected: "parakeet",
  models: [{ id: "parakeet", name: "Parakeet", size: 1, installed: true }],
};

test("desktop dictation limits capture to a focused main frame and ends on navigation", async (t) => {
  const { host, win, state, start, trusted, ...app } = setup(t, { needsSetup: true });
  win.focused = false;
  await assert.rejects(start(trusted), /Focus/);
  win.focused = true;
  await assert.rejects(start({ senderFrame: {} }), /Focus/);
  await assert.rejects(start(trusted), /Check your microphone/);
  state.needsSetup = false;
  const lostFocus = start(trusted);
  win.focused = false;
  await assert.rejects(lostFocus, /Focus Tuki first/);
  win.focused = true;
  assert.equal(app.recordings.length, 0);
  assert.equal(app.models.prepare.mock.callCount(), 0, "a refused recording loads no model");

  const first = start(trusted, "untrusted argument");
  await assert.rejects(start(trusted), /already active/);
  const recording = await app.opened(1);
  recording.hear(sound());
  host.ipc.emit("dictation:finish", { senderFrame: {} });
  assert.deepEqual(app.activity(), [{ type: "level", value: 42 }]);
  host.ipc.emit("dictation:finish", trusted);
  host.ipc.emit("dictation:finish", trusted);
  assert.deepEqual(app.activity().slice(1), [{ type: "transcribing", limit: false }]);
  assert.equal(await first, "recognized");
  assert.equal(recording.close.mock.callCount(), 1, "every ending must close the microphone");
  const [exe, args, options] = app.launch.mock.calls[0]!.arguments;
  assert.match(exe, /powershell\.exe$/);
  assert.ok(!args.join(" ").includes("untrusted argument"));
  assert.equal(options.windowsHide, true);
  assert.ok(!existsSync(app.folder()), "the recording is deleted");

  // Leaving the page, pressing cancel or losing the page must release the microphone.
  const endings = [
    () => host.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false }),
    () => host.ipc.emit("dictation:cancel", trusted),
    () => host.emit("render-process-gone"),
  ];
  for (const [index, end] of endings.entries()) {
    const cancelled = start(trusted);
    const open = await app.opened(index + 2);
    open.hear(sound());
    host.ipc.emit("dictation:cancel", { senderFrame: {} });
    assert.equal(open.close.mock.callCount(), 0);
    end();
    await assert.rejects(cancelled, /Dictation cancelled/);
    assert.equal(open.close.mock.callCount(), 1);
  }
  assert.equal(app.launch.mock.callCount(), 1);

  // Cancelling before the microphone opens keeps it closed.
  const early = start(trusted).catch((error: Error) => error.message);
  host.ipc.emit("dictation:cancel", trusted);
  await Promise.race([early, app.opened(5)]);
  assert.equal(app.recordings.length, 4, "a cancelled start must never open the microphone");
  assert.equal(await early, "Dictation cancelled.");

  // Stopping before the first sound has nothing to recognize.
  const brief = start(trusted);
  const { close } = await app.opened(5);
  host.ipc.emit("dictation:finish", trusted);
  assert.equal(await brief, "");
  assert.equal(close.mock.callCount(), 1);
  assert.equal(app.launch.mock.callCount(), 1);

  // Cancelling stops the recognizer too and removes what it left behind.
  let scratch = "";
  app.launch.mock.mockImplementationOnce(async (_exe, _args, { cwd, signal }) => {
    scratch = join(String(cwd), "leftover.tmp");
    writeFileSync(scratch, "synthetic recording");
    host.ipc.emit("dictation:cancel", trusted);
    assert.ok(signal!.aborted);
    throw new Error("aborted");
  });
  const recognizing = start(trusted);
  const last = await app.opened(6);
  last.hear(sound());
  last.end(false);
  await assert.rejects(recognizing, /Dictation cancelled/);
  assert.ok(scratch && !existsSync(scratch));
});

test("an installed model hears the whole recording, up to two minutes", async (t) => {
  const { state, start, trusted, ...app } = setup(t, parakeet);
  state.models[0]!.installed = false;
  await assert.rejects(start(trusted), /Check your microphone/);
  assert.equal(app.recordings.length, 0);
  state.models[0]!.installed = true;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const unusable = ["--help", "one\ntwo", "long".repeat(20), 7];
  const limited = start(trusted, ["Noa", "CI/CD", ".NET", ...unusable, 'צה"ל']);
  const { hear, close } = await app.opened(1);
  assert.deepEqual(app.models.prepare.mock.calls[0]!.arguments, [state]);
  hear(sound(0.2));
  t.mock.timers.tick(119999);
  assert.equal(app.activity().length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(app.activity().at(-1), { type: "transcribing", limit: true });
  // The last sound can still be on its way when the recording ends.
  hear(sound(0.3));
  t.mock.timers.tick(200);
  t.mock.timers.reset();
  assert.equal(await limited, "Words from the model");
  assert.equal(close.mock.callCount(), 1);
  const [folder, samples, { words }] = app.models.transcribe.mock.calls[0]!.arguments;
  assert.deepEqual(words, ["Noa", "CI/CD", ".NET", 'צה"ל'], "a word must never become a switch");
  assert.equal(samples.length, 3200);
  assert.deepEqual([samples[0], samples[3199]], [...new Float32Array([0.2, 0.3])]);
  assert.ok(!existsSync(folder));
  assert.equal(app.launch.mock.callCount(), 0);
});

test("words appear while the recording is open and never after it ends", async (t) => {
  const { host, start, trusted, ...app } = setup(t, parakeet);
  const answers: ((text: string) => void)[] = [];
  app.models.preview.mock.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  const speech = start(trusted);
  const { hear } = await app.opened(1);
  for (let i = 0; i < 9; i++) hear(sound());
  answers[0]!("Check the");
  await t.waitFor(() =>
    assert.deepEqual(app.activity().at(-1), { type: "preview", text: "Check the" }),
  );
  for (let i = 0; i < 9; i++) hear(sound());
  const [, , signal] = app.models.preview.mock.calls[1]!.arguments;
  assert.ok(!signal.aborted);
  host.ipc.emit("dictation:finish", trusted);
  assert.ok(signal.aborted, "the final text must not wait for a preview");
  answers[1]!("Too late");
  assert.equal(await speech, "Words from the model");
  assert.deepEqual(app.activity().at(-1), { type: "transcribing", limit: false });
});

test("a silent or missing microphone never reaches a recognizer", async (t) => {
  const { start, trusted, ...app } = setup(t, parakeet);
  const quiet = start(trusted);
  const first = await app.opened(1);
  first.hear(sound(0.001));
  first.end(false);
  assert.equal(await quiet, "", "Whisper invents a sentence for silence");

  // Some microphones record a clear voice this faintly.
  const faint = start(trusted);
  const soft = await app.opened(2);
  soft.hear(sound(0.004));
  soft.end(false);
  assert.equal(await faint, "Words from the model");

  const missing = start(trusted);
  (await app.opened(3)).end(true);
  await assert.rejects(missing, /Check your microphone/);

  // Unplugging it keeps the words that were already spoken.
  const unplugged = start(trusted, "not a list");
  const third = await app.opened(4);
  third.hear(sound());
  third.end(true);
  assert.equal(await unplugged, "Words from the model");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stuck = start(trusted);
  const fourth = await app.opened(5);
  t.mock.timers.tick(15000);
  await assert.rejects(stuck, /Check your microphone/);
  assert.equal(fourth.close.mock.callCount(), 1);
  assert.equal(app.models.transcribe.mock.callCount(), 2);
});

test("hiding the window keeps the words and switching off drops them", async (t) => {
  const { host, win, start, change, trusted, ...app } = setup(t, parakeet);
  win.emit("hide");
  const hidden = start(trusted);
  const first = await app.opened(1);
  first.hear(sound());
  win.emit("hide");
  assert.deepEqual(
    app.activity().at(-1),
    { type: "transcribing", limit: false },
    "hiding the window must end the recording",
  );
  assert.equal(await hidden, "Words from the model");
  assert.equal(first.close.mock.callCount(), 1);

  // Hidden before the microphone opened: it must stay closed.
  const early = start(trusted);
  win.emit("hide");
  assert.equal(await early, "");
  assert.equal(app.recordings.length, 1);

  const switchedOff = start(trusted);
  const second = await app.opened(2);
  await assert.rejects(change(trusted, { type: "select", id: "windows" }), /Finish dictation/);
  assert.equal(second.close.mock.callCount(), 0);
  await change(trusted, { type: "unload" });
  await assert.rejects(switchedOff, /Dictation cancelled/);
  assert.equal(second.close.mock.callCount(), 1);
  assert.equal(app.models.unload.mock.callCount(), 0);
  host.emit("destroyed");
  assert.equal(app.models.unload.mock.callCount(), 1);
});
