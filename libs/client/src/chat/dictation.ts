import { create } from "zustand";
import type { Platform, SpeechModel, SpeechSettings } from "../platform/platform";

// The microphone and speech model belong to one computer, so this stays off the server.
const enabledKey = "tuki.dictation";
const wordsKey = "tuki.dictation.words";
const tidyKey = "tuki.dictation.tidy";
function saved(key: string) {
  try {
    return globalThis.localStorage?.getItem(key) ?? "";
  } catch {
    return "";
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The choice still applies until this window closes.
  }
}
export const useDictation = create<{
  enabled: boolean;
  tidy: boolean;
  words: string;
  setEnabled(enabled: boolean): void;
  setTidy(tidy: boolean): void;
  setWords(words: string): void;
}>((set) => ({
  enabled: saved(enabledKey) !== "off",
  tidy: saved(tidyKey) !== "off",
  words: saved(wordsKey),
  setEnabled(enabled) {
    set({ enabled });
    save(enabledKey, enabled ? "on" : "off");
  },
  setTidy(tidy) {
    set({ tidy });
    save(tidyKey, tidy ? "on" : "off");
  },
  setWords(words) {
    set({ words });
    save(wordsKey, words);
  },
}));

export const recognizers = [
  {
    id: "windows",
    name: "System",
    detail: "Windows speech recognition in your Windows speech language. Nothing to download.",
  },
  { id: "parakeet", name: "English only", detail: "Parakeet. Fast on any computer." },
  {
    id: "large-v3-turbo-q5_0",
    name: "Multilingual",
    detail: "Whisper. Hebrew, Spanish, Arabic and many more. Fast with a separate graphics card.",
  },
] as const satisfies { id: SpeechSettings["selected"]; name: string; detail: string }[];
export const modelSize = ({ models }: SpeechSettings, id: SpeechModel) =>
  Math.ceil((models.find((m) => m.id === id)?.size ?? 0) / 1048576) + " MiB";

// Schedule the next progress read only after the current one settles.
export function watchSpeechSettings(
  read: () => Promise<SpeechSettings>,
  receive: (settings: SpeechSettings | undefined) => number | undefined,
  delay = 0,
) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  async function refresh() {
    const value = await read().catch(() => undefined);
    if (stopped) return;
    const next = receive(value);
    if (next !== undefined) timer = setTimeout(refresh, next);
  }
  if (delay) timer = setTimeout(refresh, delay);
  else void refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

type Spoken = ArrayLike<{ transcript: string }> & { isFinal: boolean };
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  abort(): void;
  stop(): void;
  onresult(event: { results: ArrayLike<Spoken> }): void;
  onerror(event: { error: string }): void;
  onend(): void;
  onspeechstart(): void;
  onspeechend(): void;
}

const transcript = (results: Spoken[]) =>
  results
    .map((result) => result[0]?.transcript.trim())
    .filter(Boolean)
    .join(" ");

export function webDictation(): Platform["dictation"] {
  const browser = globalThis as {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  if (!Recognition) return;
  let active: Recognition | undefined;
  return {
    local: false,
    async start(onActivity) {
      if (active) throw new Error("Dictation is already active.");
      const speech = new Recognition();
      speech.lang = navigator.language;
      speech.continuous = true;
      speech.interimResults = true;
      active = speech;
      try {
        return await new Promise<string>((resolve, reject) => {
          let text = "";
          // Browsers expose voice activity, not PCM volume. Avoid a second microphone stream.
          speech.onspeechstart = () => onActivity?.({ type: "level", value: 100 });
          speech.onspeechend = () => onActivity?.({ type: "level", value: 0 });
          speech.onresult = (event) => {
            const results = Array.from(event.results);
            // A guess can still change, so only finished words reach the message.
            text = transcript(results.filter(({ isFinal }) => isFinal));
            onActivity?.({ type: "preview", text: transcript(results) });
          };
          speech.onend = () => resolve(text);
          speech.onerror = ({ error }) =>
            reject(
              new Error(
                error === "not-allowed" || error === "service-not-allowed"
                  ? "Allow microphone access or use your keyboard’s dictation."
                  : "Speech recognition failed. Check your microphone and connection.",
              ),
            );
          speech.start();
        });
      } finally {
        if (active === speech) active = undefined;
      }
    },
    finish() {
      active?.stop();
    },
    cancel() {
      active?.abort();
      active = undefined;
    },
  };
}
