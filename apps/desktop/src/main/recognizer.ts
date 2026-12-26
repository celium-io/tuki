// Entry point of the speech process. A crash in a native engine stays outside Tuki.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { sampleRate } from "./audio.ts";
import { glossary, unsupported, type SpeechJob, type SpeechProcess } from "./speech-engine.ts";

type Sherpa = {
  OfflineRecognizer: new (config: object) => {
    createStream(hotwords?: string): {
      acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
    };
    decode(stream: object): void;
    getResult(stream: object): { text: string };
  };
};
type Whisper = {
  WhisperContext: {
    new (options: { filePath: string; useGpu: boolean }): {
      transcribeData(
        samples: Float32Array,
        options: object,
      ): { promise: Promise<{ result: string }> };
    };
    toggleNativeLog(enabled: boolean, listener: (level: string, text: string) => void): void;
  };
};

const { kind, engine, model, files }: SpeechProcess = JSON.parse(process.argv[2]!);
const load = createRequire(engine);

async function verify() {
  for (const [name, , hash] of files) {
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(join(model, name), { highWaterMark: 1024 * 1024 }))
      digest.update(chunk);
    if (digest.digest("hex") !== hash) throw new Error("Reinstall the speech model.");
  }
}

// The engine splits a word into the model's own pieces and needs them listed by rank.
async function listenForWords() {
  const path = join(model, "bpe.vocab");
  const tokens = await readFile(join(model, "tokens.txt"), "utf8");
  const pieces = tokens.split("\n").flatMap((line) => line.match(/^([^<\s]\S*) \d+$/)?.[1] ?? []);
  const list = pieces.map((piece, rank) => piece + "\t" + -rank + "\n").join("");
  await writeFile(path + ".part", list);
  await rename(path + ".part", path);
  return { modelingUnit: "bpe", bpeVocab: path };
}
// A slash separates words here. Parakeet only writes English letters.
const hotwords = (words: readonly string[]) =>
  words
    .map((word) => word.normalize("NFD").replace(/\p{M}/gu, ""))
    .filter((word) => !/\d|(?![A-Za-z])\p{L}/u.test(word))
    .map((word) => word.replace(/[^A-Za-z']+/g, " ").trim())
    .filter(Boolean)
    .join("/");

type Recognize = (job: SpeechJob) => string | Promise<string>;
const engines: Record<SpeechProcess["kind"], () => Promise<Recognize>> = {
  async parakeet() {
    const { OfflineRecognizer }: Sherpa = load("sherpa-onnx-node");
    // A full or read-only disk must not stop dictation.
    const listening = await listenForWords().catch(() => undefined);
    const recognizer = new OfflineRecognizer({
      featConfig: { sampleRate, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: join(model, "encoder.int8.onnx"),
          decoder: join(model, "decoder.int8.onnx"),
          joiner: join(model, "joiner.int8.onnx"),
        },
        tokens: join(model, "tokens.txt"),
        modelType: "nemo_transducer",
        numThreads: 3,
        ...listening,
      },
      // The cheapest search that can listen for words. A higher score repeats or drops
      // the words around them.
      ...(listening && {
        decodingMethod: "modified_beam_search",
        maxActivePaths: 1,
        hotwordsScore: 1.5,
      }),
    });
    return ({ samples, words = [] }) => {
      const stream = listening
        ? recognizer.createStream(hotwords(words))
        : recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate });
      recognizer.decode(stream);
      return recognizer.getResult(stream).text;
    };
  },
  async whisper() {
    let addon: Whisper;
    try {
      addon = load("@fugood/node-whisper-win32-x64-vulkan");
    } catch {
      // The module needs the Vulkan library that graphics drivers install.
      return process.exit(unsupported);
    }
    const { WhisperContext } = addon;
    // Integrated graphics are no faster than the processor. The log is the only place
    // that names the kind of device in use: type 1 is a separate graphics card.
    let card = false;
    WhisperContext.toggleNativeLog(true, (_level, text) => {
      card ||= /found GPU device \d+: .*\(type: 1\b/.test(text);
    });
    const context = new WhisperContext({ filePath: join(model, files[0]![0]), useGpu: true });
    await setTimeout(100);
    if (!card) process.exit(unsupported);
    // The first run after an install or driver update prepares the card, which can take
    // most of a minute. Do it before the model counts as ready.
    await context.transcribeData(new Float32Array(sampleRate), { language: "en" }).promise;
    return async ({ samples, language, words }) => {
      const prompt = words?.length ? { prompt: glossary(words) } : {};
      const options = { language, temperature: 0, ...prompt };
      return (await context.transcribeData(samples, options).promise).result;
    };
  },
};

const ready = verify()
  .then(() => engines[kind]())
  .catch(() => process.exit(1));
void ready.then(() => process.parentPort.postMessage({ ready: true }));
process.parentPort.on("message", async ({ data }: { data: SpeechJob }) => {
  const recognize = await ready;
  let text: string | undefined;
  try {
    text = (await recognize(data)).trim();
  } catch {
    // The caller reports a failed recording. Keep the model for the next one.
  }
  process.parentPort.postMessage({ id: data.id, text });
});
