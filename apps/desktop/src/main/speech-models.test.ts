import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import { mkdir, mkdtempDisposable, readFile, readdir, truncate, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { unsupported, type SpeechChild, type SpeechProcess } from "./speech-engine.ts";
import { promptArguments, downloadSpeechFile, run, speechModels } from "./speech-models.ts";

const { signal } = new AbortController();
const audio = new Float32Array([0.5, 0.25]);
// Installing and choosing models must never start the speech process.
const launch = () => assert.fail("Unexpected speech process");

for (const [scenario, name] of [
  ["oversized", "an oversized speech download waits for the file to open before reading"],
  ["cancelled", "cancelling while the speech file opens leaves no partial download"],
  ["collision", "a speech download never removes another writer's temporary file"],
]) {
  test(name, async (t) => {
    await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
    const models = speechModels(root.path, launch);
    const previous = join(root.path, "ggml-base.bin");
    await writeFile(previous, "previous");
    const events: string[] = [];
    const body = new ReadableStream(
      {
        pull(controller) {
          events.push("read");
          // The runtime is the first download on a fresh installation (under 10 MiB).
          controller.enqueue(new Uint8Array(10 * 1024 * 1024));
          controller.close();
        },
        cancel() {
          events.push("cancel");
        },
      },
      { highWaterMark: 0 },
    );
    t.mock.method(globalThis, "fetch", async () => new Response(body));
    const open = fs.open;
    const opened = Promise.withResolvers<void>();
    let part: string | undefined;
    t.mock.method(
      fs,
      "open",
      (
        file: fs.PathLike,
        flags: fs.OpenMode,
        mode: fs.Mode | null | undefined,
        callback: (error: NodeJS.ErrnoException | null, fd: number) => void,
      ) => {
        if (typeof file !== "string" || !file.startsWith(root.path) || !file.endsWith(".part"))
          return open(file, flags, mode, callback);
        part = file;
        // Let an eager reader consume the entire oversized response before the file exists.
        setImmediate(() => {
          if (scenario === "cancelled") models.cancel();
          if (scenario === "collision") fs.writeFileSync(file, "another writer");
          open(file, flags, mode, (error, fd) => {
            events.push(error ? "refused" : "opened");
            callback(error, fd);
            opened.resolve();
          });
        });
      },
    );
    const result = models.settings({ type: "install", id: "base" }).catch((error) => error);
    const [error] = await Promise.all([result, opened.promise]);
    assert.equal(await readFile(previous, "utf8"), "previous");
    const settings = await models.settings();
    assert.equal(settings.download, undefined);
    assert.equal(settings.selected, "windows");
    if (scenario === "collision") {
      assert.equal(error.code, "EEXIST");
      assert.deepEqual(events, ["refused", "cancel"]);
      assert.ok(part);
      assert.equal(await readFile(part, "utf8"), "another writer");
    } else {
      if (scenario === "cancelled") {
        assert.equal(error.name, "AbortError");
        assert.ok(!events.includes("read"));
      } else {
        assert.equal(error.message, "Unexpected file size.");
        assert.deepEqual(events, ["opened", "read"], "open the speech file before reading");
      }
      assert.deepEqual(await readdir(root.path), ["ggml-base.bin"]);
    }
  });
}

test("only a complete, verified speech download replaces a file", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const path = join(root.path, "model");
  await writeFile(path, "previous");
  const asset = {
    url: "data:application/octet-stream,abc",
    size: 3,
    hash: createHash("sha256").update("abc").digest("hex"),
  };
  for (const change of [{ size: 1 }, { size: 4 }, { hash: "wrong" }]) {
    await assert.rejects(
      downloadSpeechFile(path, { ...asset, ...change }, new AbortController().signal, () => {}),
      /verification|file size/,
    );
    assert.equal(await readFile(path, "utf8"), "previous");
    assert.deepEqual(await readdir(root.path), ["model"]);
  }
  const stop = new AbortController();
  await assert.rejects(
    downloadSpeechFile(path, asset, stop.signal, () => stop.abort()),
    { name: "AbortError" },
  );
  assert.deepEqual(await readdir(root.path), ["model"]);
  assert.equal(await readFile(path, "utf8"), "previous");
  let bytes;
  await downloadSpeechFile(path, asset, new AbortController().signal, (n) => (bytes = n));
  assert.equal(bytes, 3);
  assert.equal(await readFile(path, "utf8"), "abc");
});

test("cancelling Parakeet during setup never fetches a release or selects a model", async (t) => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const engine = speechModels(root.path, launch);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("unexpected"));
  const install = engine.settings({ type: "install", id: "parakeet" });
  engine.cancel();
  await assert.rejects(install, { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(await readdir(root.path), []);
  assert.equal((await engine.settings()).needsSetup, true);
});

test("a corrupt Parakeet runtime never replaces a selected recognizer or leaves installed files", async (t) => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const engine = speechModels(root.path, launch);
  await engine.settings({ type: "select", id: "windows" });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("truncated"));
  await assert.rejects(engine.settings({ type: "install", id: "parakeet" }), /verification failed/);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(await readdir(root.path), ["settings.json"]);
  const state = await engine.settings();
  assert.equal(state.selected, "windows");
  assert.equal(state.needsSetup, false);
  assert.equal(state.download, undefined);
});

test("local speech preferences persist, reject uninstalled models, and stay inside one profile", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const engine = speechModels(root.path, launch);
  const initial = await engine.settings();
  assert.equal(initial.selected, "windows");
  assert.equal(initial.needsSetup, true);
  const offer = initial.models.find((m) => m.id === "parakeet");
  assert.ok(offer && !offer.installed);
  assert.equal(offer.size, 501350460);
  const multilingual = initial.models.find((m) => m.id === "large-v3-turbo-q5_0");
  assert.equal(multilingual?.size, 574041195 + 9168428, "Whisper also downloads its program");
  await assert.rejects(engine.settings({ type: "select", id: "parakeet" }), /Install/);
  await engine.settings({ type: "language", language: "he" });
  assert.equal((await speechModels(root.path, launch).settings()).needsSetup, true);
  await engine.settings({ type: "select", id: "windows" });
  assert.equal((await speechModels(root.path, launch).settings()).needsSetup, false);
  assert.equal((await speechModels(root.path, launch).settings()).language, "he");
  assert.equal((await speechModels(join(root.path, "other"), launch).settings()).language, "auto");
  await assert.rejects(engine.settings({ type: "language", language: "invalid" }), /Unknown/);
  await assert.rejects(engine.settings({ type: "select", id: "small" }), /Install/);
  // The IPC boundary can receive an untyped value from an outdated renderer.
  const malformed = JSON.parse('{"type":"remove","id":"../outside"}');
  await assert.rejects(engine.settings(malformed), /Unknown/);
  assert.equal((await engine.settings()).language, "he");
  assert.equal((await engine.settings()).selected, "windows");
});

type Started = EventEmitter &
  Pick<SpeechProcess, "kind" | "model" | "files" | "graphics"> & { jobs: unknown[] };
function processes() {
  const started: Started[] = [];
  return {
    started,
    launch(config: Omit<SpeechProcess, "engine">) {
      const jobs: unknown[] = [];
      const child = Object.assign(new EventEmitter(), config, {
        jobs,
        postMessage: (job: unknown) => jobs.push(job),
        kill: () => child.emit("killed"),
      });
      started.push(child);
      return child as unknown as SpeechChild;
    },
  };
}

test("a loaded model leaves memory before its files change", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const english = join(root.path, "parakeet");
  const { started, launch } = processes();
  const models = speechModels(root.path, launch);
  const parakeet = { ...(await models.settings()), selected: "parakeet" as const };
  models.prepare({ ...parakeet, selected: "windows" });
  assert.equal(started.length, 0, "Windows speech recognition has no model to load");
  models.prepare(parakeet);
  assert.equal(started[0]!.model, english);
  await mkdir(english);
  for (const [name, size] of started[0]!.files) {
    await writeFile(join(english, name), "");
    await truncate(join(english, name), size);
  }
  assert.equal((await models.settings()).selected, "parakeet");

  async function unloads(action: Parameters<typeof models.settings>[0]) {
    const child = started.at(-1)!;
    const killed = once(child, "killed");
    const change = models.settings(action);
    await Promise.race([killed, change.then(() => assert.fail("the model must unload first"))]);
    // Windows refuses to delete the files while the process still runs.
    assert.equal((await readdir(english)).length, started[0]!.files.length);
    child.emit("exit", 0);
    return change;
  }
  await unloads({ type: "unload" });
  models.prepare(parakeet);
  assert.equal((await unloads({ type: "select", id: "windows" })).selected, "windows");
  models.prepare(parakeet);
  const { models: left } = await unloads({ type: "remove", id: "parakeet" });
  assert.equal(left.find((m) => m.id === "parakeet")?.installed, false);
  assert.ok(!(await readdir(root.path)).includes("parakeet"));
  assert.equal(started.length, 3);
});

async function whisper(root: string) {
  const { started, launch } = processes();
  const runs: { signal: AbortSignal; finish(text: string): void; exited: boolean }[] = [];
  const models = speechModels(root, launch, (_root, id, dir, samples, hints, signal) => {
    assert.deepEqual([id, dir], ["large-v3-turbo-q5_0", root]);
    assert.deepEqual(hints, { language: "he", words: ["Noa"] });
    assert.equal(samples, audio);
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const run = { signal, finish: resolve, exited: false };
    // A stopped program keeps its files a little longer.
    signal.addEventListener("abort", () =>
      setTimeout(() => {
        run.exited = true;
        reject(signal.reason);
      }, 20),
    );
    runs.push(run);
    return promise;
  });
  const state = {
    ...(await models.settings()),
    selected: "large-v3-turbo-q5_0" as const,
    language: "he",
    words: ["Noa"],
  };
  return {
    started,
    runs,
    prepare: () => models.prepare(state),
    transcribe: (by = signal) => models.transcribe(root, audio, state, by),
    preview: () => models.preview(state, audio, signal),
  };
}
const settled = () => new Promise(setImmediate);

test("a prepared graphics card transcribes alone, and the processor repeats what it fails", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const { started, runs, prepare, preview, transcribe } = await whisper(root.path);
  prepare();
  assert.equal(preview(), undefined, "a model that is still loading has no preview");
  assert.equal(started[0]!.kind, "whisper");
  assert.deepEqual(
    started[0]!.files.map(([name]) => name),
    ["ggml-large-v3-turbo-q5_0.bin"],
  );
  started[0]!.emit("message", { ready: true });
  const fast = transcribe();
  await settled();
  assert.deepEqual(started[0]!.jobs, [{ id: 1, samples: audio, language: "he", words: ["Noa"] }]);
  started[0]!.emit("message", { id: 1, text: "from the card" });
  assert.equal(await fast, "from the card");
  assert.equal(runs.length, 0, "a ready card must not start the slow program");
  const early = preview();
  started[0]!.emit("message", { id: 2, text: "from the" });
  assert.equal(await early, "from the");
  assert.equal(runs.length, 0);
  const repeated = transcribe();
  started[0]!.emit("exit", 1);
  await settled();
  assert.equal(runs.length, 1, "a driver failure must not lose the recording");
  runs[0]!.finish("from the processor");
  assert.equal(await repeated, "from the processor");
});

test("the first result wins while the graphics card is being prepared", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const { started, runs, prepare, transcribe } = await whisper(root.path);
  prepare();
  const slow = transcribe();
  await settled();
  runs[0]!.finish("from the processor");
  assert.equal(await slow, "from the processor");
  const late = transcribe();
  await settled();
  started[0]!.emit("message", { id: 2, text: "from the card" });
  assert.equal(await late, "from the card");
  assert.equal(runs[1]!.exited, true, "the recording folder is deleted next, so wait");
  const cancel = new AbortController();
  const cancelled = transcribe(cancel.signal);
  await settled();
  cancel.abort();
  await assert.rejects(cancelled);
  assert.equal(runs[2]!.exited, true);
  assert.equal(started.length, 1);
  started[0]!.emit("exit", 0);
});

test("without a separate graphics card Whisper keeps using the processor", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const { started, runs, prepare, transcribe } = await whisper(root.path);
  prepare();
  const first = transcribe();
  await settled();
  assert.equal(started[0]!.graphics, 0);
  started[0]!.emit("exit", unsupported);
  runs[0]!.finish("one");
  assert.equal(await first, "one");
  await settled();
  // A laptop can list its card after the built-in graphics.
  assert.equal(started[1]!.graphics, 1);
  started[1]!.emit("exit", unsupported);
  await settled();
  prepare();
  const second = transcribe();
  await settled();
  runs[1]!.finish("two");
  assert.equal(await second, "two");
  assert.equal(started.length, 2, "each recording must not look for a card again");
});

test("Whisper finds a graphics card behind the built-in graphics", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const { started, runs, prepare, transcribe } = await whisper(root.path);
  prepare();
  started[0]!.emit("exit", unsupported);
  await settled();
  started[1]!.emit("message", { ready: true });
  const fast = transcribe();
  await settled();
  started[1]!.emit("message", { id: 1, text: "from the card" });
  assert.equal(await fast, "from the card");
  assert.equal(runs.length, 0);
  // A crash is not a missing card. The next recording tries it again.
  started[1]!.emit("exit", 1);
  prepare();
  assert.equal(started[2]!.graphics, 1);
  started[2]!.emit("exit", 0);
});

test("a stopped program has exited before its folder is deleted", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-"));
  const cancel = new AbortController();
  const children: ChildProcess[] = [];
  const created = (event: unknown) => children.push((event as { process: ChildProcess }).process);
  subscribe("child_process", created);
  const options = { cwd: root.path, signal: cancel.signal };
  const running = run(process.execPath, ["-e", "setInterval(() => {}, 9)"], options);
  unsubscribe("child_process", created);
  await once(children[0]!, "spawn");
  cancel.abort();
  await assert.rejects(running, { name: "AbortError" });
  // Node rejects as soon as it asks the program to stop.
  assert.ok(children[0]!.signalCode, "the program must have exited");
  await assert.rejects(run(join(root.path, "missing.exe"), [], { cwd: root.path }), {
    code: "ENOENT",
  });
});

test("the Whisper program only gets names its command line can carry", () => {
  assert.deepEqual(promptArguments(["Noa", "נועה", "CI/CD", "José"]), ["--prompt", "Noa, CI/CD."]);
  assert.deepEqual(promptArguments(["נועה"]), []);
  assert.deepEqual(promptArguments(), []);
});
