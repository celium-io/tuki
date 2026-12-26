import type { UtilityProcess } from "electron";

export type SpeechProcess = {
  kind: "parakeet" | "whisper";
  engine: string;
  model: string;
  files: readonly (readonly [name: string, size: number, hash: string])[];
  graphics?: number;
};
// The speech process exits with this code when it has no separate graphics card to use.
export const unsupported = 2;
// What to expect in a recording: its language and names the model should listen for.
export type SpeechHints = { language?: string; words?: readonly string[] };
export type SpeechJob = SpeechHints & { id: number; samples: Float32Array };
export type SpeechChild = Pick<UtilityProcess, "postMessage" | "kill" | "on" | "once">;

// Whisper continues this text, so names written here are spelled the same way.
export const glossary = (words: readonly string[]) => words.join(", ") + ".";

// Longer than the longest recording and transcription, so an active job never unloads.
const idle = 5 * 60 * 1000;

// Loading takes seconds and recognition a fraction of one. Keep one process with the
// model in memory between recordings and give the memory back when dictation goes quiet.
export function speechEngine<Model extends string>(launch: (model: Model) => SpeechChild) {
  let current: { child: SpeechChild; model: Model; ready: boolean } | undefined;
  let exited = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let last = 0;
  const waiting = new Map<number, (text?: string) => void>();

  function load(model: Model) {
    if (current && current.model !== model) void unload();
    clearTimeout(timer);
    timer = setTimeout(() => void unload(), idle);
    if (current) return current.child;
    const child = launch(model);
    const started = { child, model, ready: false };
    current = started;
    const { promise, resolve } = Promise.withResolvers<void>();
    const previous = exited;
    exited = promise.then(() => previous);
    child.on("message", (message: { ready: true } | { id: number; text?: string }) => {
      if ("ready" in message) started.ready = true;
      else waiting.get(message.id)?.(message.text);
    });
    // Electron reports a fatal engine error here. The exit that follows settles the job.
    child.on("error", () => {});
    child.once("exit", () => {
      resolve();
      if (current === started) release();
    });
    return child;
  }
  function release() {
    clearTimeout(timer);
    current = undefined;
    for (const settle of waiting.values()) settle();
  }
  // Windows locks the model files until the process exits. Wait before replacing them,
  // including for a process that something else already asked to stop.
  async function unload() {
    if (current) {
      const { child } = current;
      release();
      // Electron ignores a kill until the process has started.
      if (!child.kill()) child.once("spawn", () => child.kill());
    }
    await exited;
  }
  async function transcribe(
    model: Model,
    samples: Float32Array,
    signal: AbortSignal,
    hints: SpeechHints = {},
  ) {
    signal.throwIfAborted();
    const id = ++last;
    const { promise, resolve, reject } = Promise.withResolvers<string | undefined>();
    const abort = () => reject(signal.reason);
    const stuck = setTimeout(() => void unload(), 120000);
    signal.addEventListener("abort", abort);
    try {
      // Replacing another model fails the recordings it still owes. Add this one after.
      const child = load(model);
      waiting.set(id, resolve);
      child.postMessage({ ...hints, id, samples } satisfies SpeechJob);
      const text = await promise;
      if (text === undefined) throw new Error("No transcript returned.");
      return text;
    } finally {
      clearTimeout(stuck);
      waiting.delete(id);
      signal.removeEventListener("abort", abort);
      if (current?.model === model) load(model);
    }
  }
  return {
    load,
    unload,
    transcribe,
    ready: (model: Model) => current?.model === model && current.ready,
  };
}
