import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  speechEngine,
  unsupported,
  type SpeechChild,
  type SpeechJob,
  type SpeechProcess,
} from "./speech-engine.ts";

class Child extends EventEmitter {
  constructor(model: string) {
    super();
    this.model = model;
  }
  model;
  jobs: SpeechJob[] = [];
  spawned = true;
  killed = false;
  postMessage(job: SpeechJob) {
    this.jobs.push(job);
  }
  kill() {
    return (this.killed = this.spawned);
  }
  answer(text?: string) {
    this.emit("message", { id: this.jobs.at(-1)!.id, text });
  }
}
function start() {
  const children: Child[] = [];
  const engine = speechEngine((model: "parakeet" | "small") => {
    children.push(new Child(model));
    return children.at(-1) as unknown as SpeechChild;
  });
  return { children, engine };
}
const { signal } = new AbortController();
const audio = new Float32Array([0.5, 0.25]);

test("recordings share one loaded model until dictation goes quiet", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { children, engine } = start();
  engine.load("parakeet");
  t.mock.timers.tick(4 * 60 * 1000);
  const first = engine.transcribe("parakeet", audio, signal);
  children[0]!.answer("one");
  assert.equal(await first, "one");
  // The quiet period restarts with the finished recording.
  t.mock.timers.tick(4 * 60 * 1000);
  assert.equal(children[0]!.killed, false);
  engine.load("parakeet");
  const second = engine.transcribe("parakeet", audio, signal);
  children[0]!.answer("two");
  assert.equal(await second, "two");
  assert.equal(children.length, 1, "each recording must reuse the loaded model");
  t.mock.timers.tick(5 * 60 * 1000 - 1);
  assert.equal(children[0]!.killed, false);
  t.mock.timers.tick(1);
  assert.equal(children[0]!.killed, true, "an idle model must release its memory");
  engine.load("parakeet");
  assert.equal(children.length, 2);
  await Promise.all([once(children[1]!, "exit"), children[1]!.emit("exit", 0)]);
});

test("one model is loaded at a time and reports when it is ready", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { children, engine } = start();
  engine.load("parakeet");
  assert.equal(engine.ready("parakeet"), false);
  children[0]!.emit("message", { ready: true });
  assert.equal(engine.ready("parakeet"), true);
  assert.equal(engine.ready("small"), false);
  const english = engine.transcribe("parakeet", audio, signal);
  const small = engine.transcribe("small", audio, signal, { language: "he", words: ["Noa"] });
  await assert.rejects(english, /No transcript/);
  assert.equal(children[0]!.killed, true, "the previous model must leave memory");
  // The replaced process exits late, or still reports that it loaded.
  children[0]!.emit("message", { ready: true });
  children[0]!.emit("exit", 0);
  assert.equal(engine.ready("small"), false);
  assert.deepEqual(children[1]!.jobs, [{ id: 2, samples: audio, language: "he", words: ["Noa"] }]);
  children[1]!.answer("shalom");
  assert.equal(await small, "shalom");
  assert.deepEqual(
    children.map((child) => child.model),
    ["parakeet", "small"],
  );
});

test("a crash fails the recording and the next one loads a new model", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { children, engine } = start();
  const lost = engine.transcribe("parakeet", audio, signal);
  children[0]!.emit("error", "FatalError");
  children[0]!.emit("exit", 1);
  await assert.rejects(lost, /No transcript/);
  const next = engine.transcribe("parakeet", audio, signal);
  // A late exit of the replaced process must not drop the new one.
  children[0]!.emit("exit", 1);
  children[1]!.answer("recovered");
  assert.equal(await next, "recovered");
  const unreadable = engine.transcribe("parakeet", audio, signal);
  children[1]!.answer();
  await assert.rejects(unreadable, /No transcript/);
  assert.equal(children.length, 2, "a bad recording keeps the model loaded");
});

test("cancelling keeps the model and drops the late transcript", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { children, engine } = start();
  const stop = new AbortController();
  const cancelled = engine.transcribe("parakeet", audio, stop.signal);
  stop.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  children[0]!.answer("late words");
  const next = engine.transcribe("parakeet", audio, signal);
  children[0]!.answer("new words");
  assert.equal(await next, "new words");
  await assert.rejects(engine.transcribe("parakeet", audio, stop.signal), {
    name: "AbortError",
  });
  assert.equal(children[0]!.jobs.length, 2);
  assert.equal(children.length, 1);
});

test("unloading waits for the process to release its files and a stuck job is stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { children, engine } = start();
  await engine.unload();
  engine.load("parakeet");
  // Something else already asked it to stop, such as the idle timer.
  void engine.unload();
  let released = false;
  const unloading = engine.unload().then(() => (released = true));
  await new Promise(setImmediate);
  assert.equal(children[0]!.killed, true);
  assert.equal(released, false);
  children[0]!.emit("exit", 0);
  await unloading;
  const stuck = engine.transcribe("parakeet", audio, signal);
  t.mock.timers.tick(120000);
  await assert.rejects(stuck, /No transcript/);
  assert.equal(children[1]!.killed, true);
});

test("unloading stops a process that is still starting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { children, engine } = start();
  engine.load("parakeet");
  children[0]!.spawned = false;
  const unloading = engine.unload();
  assert.equal(children[0]!.killed, false);
  children[0]!.spawned = true;
  children[0]!.emit("spawn");
  assert.equal(children[0]!.killed, true, "a process that starts late must still stop");
  children[0]!.emit("exit", 0);
  await unloading;
});

// Stand in for Electron's message port and the native engines.
async function speechProcess(
  kind: SpeechProcess["kind"],
  {
    model = "model",
    engine = "",
    jobs = [{ id: 1, samples: [0.5, 0.25], language: "he" }],
    readOnly = false,
  } = {},
) {
  await using root = await mkdtempDisposable(join(tmpdir(), "speech-process-"));
  for (const name of ["sherpa-onnx-node", "@fugood/node-whisper-win32-x64-vulkan"]) {
    await mkdir(join(root.path, "node_modules", name), { recursive: true });
    await writeFile(join(root.path, "node_modules", name, "index.js"), engines + engine);
  }
  await writeFile(join(root.path, "tokens.txt"), model);
  if (readOnly) await mkdir(join(root.path, "bpe.vocab.part"));
  const port = `
    import { EventEmitter } from "node:events";
    const port = (process.parentPort = new EventEmitter());
    port.postMessage = (reply) => {
      console.log(JSON.stringify(reply));
      if (reply.id === ${jobs.length}) process.exit(0);
    };
    setTimeout(() => {}, 20000);
    await import(${JSON.stringify(new URL("./recognizer.ts", import.meta.url).href)});
    for (const data of ${JSON.stringify(jobs)}) 
      port.emit("message", { data: { ...data, samples: new Float32Array(data.samples) } });`;
  const config: SpeechProcess = {
    kind,
    engine: join(root.path, "engine.js"),
    model: root.path,
    files: [["tokens.txt", 5, createHash("sha256").update("model").digest("hex")]],
  };
  // node --eval keeps user arguments from index 1. Electron starts them at index 2.
  const child = spawn(process.execPath, [
    "--input-type=module",
    "--eval",
    port,
    "--",
    "entry",
    JSON.stringify(config),
  ]);
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  const [code] = await once(child, "close");
  const lines = output.replaceAll(root.path, "root").trim().split(/\r?\n/);
  return { code, output: lines.map((line) => line.replaceAll("\\\\", "/").replaceAll("\\", "/")) };
}
const engines = `
  let listen = () => {};
  class Recognizer {
    constructor({ modelConfig: { modelType, transducer } }) {
      console.log(modelType, transducer.encoder);
    }
    createStream(words) {
      return {
        acceptWaveform({ samples, sampleRate }) {
          if (!samples.length) throw new Error("unreadable");
          this.text = " heard " + samples.join() + " at " + sampleRate + (words ? " for " + words : "") + " ";
        },
      };
    }
    decode() {}
    getResult(stream) { return stream; }
  }
  exports.OfflineRecognizer = Recognizer;
  let device = "ggml_vulkan: found GPU device 0: Card (type: 1, gtt: 0)";
  exports.WhisperContext = class {
    static toggleNativeLog(enabled, listener) { listen = listener; }
    constructor({ filePath, useGpu }) {
      console.log("whisper", filePath, useGpu);
      setTimeout(() => listen("info", device), 10);
    }
    transcribeData(samples, options) {
      if (samples.length === 16000) console.log("prepared");
      const result = " heard " + samples.join() + " " + options.language + " " + (options.prompt ?? "");
      return { promise: samples.length ? Promise.resolve({ result }) : Promise.reject(new Error()) };
    }
  };`;
const twice = [
  { id: 1, samples: [], language: "he" },
  { id: 2, samples: [0.5, 0.25], language: "he" },
];

test("the speech process checks the model before opening it", async () => {
  for (const kind of ["parakeet", "whisper"] as const)
    assert.deepEqual(await speechProcess(kind, { model: "changed" }), { code: 1, output: [""] });
});

test("each engine reports when it is ready and survives a bad recording", async () => {
  assert.deepEqual(await speechProcess("parakeet", { jobs: twice }), {
    code: 0,
    output: [
      "nemo_transducer root/encoder.int8.onnx",
      '{"ready":true}',
      '{"id":1}',
      '{"id":2,"text":"heard 0.5,0.25 at 16000"}',
    ],
  });
  assert.deepEqual(await speechProcess("whisper", { jobs: twice }), {
    code: 0,
    output: [
      "whisper root/tokens.txt true",
      "prepared",
      '{"ready":true}',
      '{"id":1}',
      '{"id":2,"text":"heard 0.5,0.25 he"}',
    ],
  });
});

test("the user's words reach each engine in its own form", async () => {
  const words = ["useEffect", "sherpa-onnx", "a/b", "נועה", "José", "S3"];
  const jobs = [{ id: 1, samples: [0.5], language: "he", words }];
  const english = await speechProcess("parakeet", { jobs });
  assert.equal(
    english.output.at(-1),
    '{"id":1,"text":"heard 0.5 at 16000 for useEffect/sherpa onnx/a b/Jose"}',
    "a slash or a letter outside the model must not reach the engine",
  );
  const full = await speechProcess("parakeet", { jobs, readOnly: true });
  assert.equal(
    full.output.at(-1),
    '{"id":1,"text":"heard 0.5 at 16000"}',
    "a full disk must not stop dictation",
  );
  const { output } = await speechProcess("whisper", { jobs });
  assert.equal(
    output.at(-1),
    '{"id":1,"text":"heard 0.5 he useEffect, sherpa-onnx, a/b, נועה, José, S3."}',
  );
});

test("a graphics card that fails to prepare is worth another try", async () => {
  const engine = `exports.WhisperContext.prototype.transcribeData = () => ({
    promise: Promise.reject(new Error("Out of memory")),
  });`;
  const { code } = await speechProcess("whisper", { engine });
  assert.equal(code, 1);
});

test("Whisper leaves the speech process without a separate graphics card", async () => {
  for (const engine of [
    'device = "ggml_vulkan: found GPU device 0: Built-in (type: 2, gtt: 0)";',
    'device = "ggml_vulkan: no devices found";',
    'throw new Error("vulkan-1.dll is missing");',
  ]) {
    const { code, output } = await speechProcess("whisper", { engine });
    assert.equal(code, unsupported, engine);
    assert.ok(!output.some((line) => /ready|prepared/.test(line)), engine);
  }
});
