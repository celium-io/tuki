import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { z } from "zod";
import type { SpeechActivity } from "@tuki/client/shared/platform";
import { join as joinAudio, peak, quiet, wave } from "./audio.ts";
import { livePreview } from "./live-preview.ts";
import type { Recorder } from "./recorder";
import type { run, speechModels } from "./speech-models";

// Run only the installed recognizer. No path or command comes from the renderer.
const recognize = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Speech",
  "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
  "$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new()",
  "try {",
  "$engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())",
  "$engine.SetInputToWaveFile((Resolve-Path -LiteralPath speech.wav).Path)",
  "while ($result = $engine.Recognize()) { [Console]::WriteLine($result.Text) }",
  "} finally { $engine.Dispose() }",
].join("\n");

// Names the user wrote in Settings. They reach a model as text, never a command line switch.
const spokenWord = z.string().regex(/^[\p{L}\p{N}.@][\p{L}\p{M}\p{N} .@_/'’"״׳&+#-]{0,59}$/u);
const spokenWords = (value: unknown) =>
  (Array.isArray(value) ? value.slice(0, 100) : []).flatMap(
    (word) => spokenWord.safeParse(word).data ?? [],
  );

const unfocused = "Focus Tuki first.";

export function installDictation(
  win: BrowserWindow,
  models: ReturnType<typeof speechModels>,
  launch: typeof run,
  record: Recorder,
) {
  const host = win.webContents;
  let active: { controller: AbortController; finish: () => void } | undefined;
  function stop() {
    active?.controller.abort();
  }
  function cleanup() {
    stop();
    models.cancel();
  }
  host.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) cleanup();
  });
  host.once("destroyed", () => {
    cleanup();
    void models.unload();
  });
  host.on("render-process-gone", cleanup);
  // Closing to the tray only hides the window. Release the microphone and keep the words.
  win.on("hide", () => active?.finish());
  host.ipc.on("dictation:cancel", (event) => {
    if (event.senderFrame === host.mainFrame) stop();
  });
  host.ipc.on("dictation:finish", (event) => {
    if (event.senderFrame === host.mainFrame) active?.finish();
  });
  host.ipc.handle("dictation:settings", async (event, action) => {
    if (event.senderFrame !== host.mainFrame) throw new Error("Invalid frame.");
    // Turning dictation off also ends a recording. Any other change waits for it.
    if (action?.type === "unload") stop();
    else if (action && active) throw new Error("Finish dictation first.");
    try {
      return await models.settings(action);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return models.settings();
      throw new Error(
        "Could not update dictation. Check free space and connectivity, then try again.",
      );
    }
  });
  host.ipc.handle("dictation:start", async (event, words) => {
    if (event.senderFrame !== host.mainFrame || !win.isFocused()) throw new Error(unfocused);
    if (active) throw new Error("Dictation is already active.");
    const controller = new AbortController();
    const { signal } = controller;
    // Aborted when the microphone closes, for any reason.
    const recording = new AbortController();
    const chunks: Float32Array[] = [];
    const job = { controller, finish: () => finish(false) };
    let done: (() => void) | undefined;
    function report(activity: SpeechActivity) {
      if (job === active && !signal.aborted) host.send("dictation:activity", activity);
    }
    function finish(limit: boolean) {
      if (recording.signal.aborted) return;
      recording.abort();
      report({ type: "transcribing", limit });
      // Most people press stop while the last sound is still on its way.
      setTimeout(() => done?.(), chunks.length ? 200 : 0);
    }
    active = job;
    let dir: string | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      const state = await models.settings();
      if (
        state.needsSetup ||
        state.download ||
        (state.selected !== "windows" &&
          !state.models.some((m) => m.id === state.selected && m.installed))
      )
        throw new Error("Choose an installed recognizer first.");
      dir = await mkdtemp(join(tmpdir(), "tuki-speech-"));
      signal.throwIfAborted();
      if (event.senderFrame !== host.mainFrame || !win.isFocused()) throw new Error(unfocused);
      models.prepare(state);
      const request = { ...state, words: spokenWords(words) };
      const preview = livePreview(
        (samples) => models.preview(request, samples, recording.signal),
        (text) => recording.signal.aborted || report({ type: "preview", text }),
      );
      if (recording.signal.aborted) return "";
      const heard = Promise.withResolvers<void>();
      done = heard.resolve;
      signal.addEventListener("abort", () => heard.reject(signal.reason));
      timer = setTimeout(() => heard.reject(new Error("The microphone stayed silent.")), 15000);
      const close = record(
        (samples) => {
          if (!chunks.length) {
            clearTimeout(timer);
            timer = setTimeout(() => finish(true), 120000);
          }
          chunks.push(samples);
          if (recording.signal.aborted) return;
          report({ type: "level", value: Math.min(100, Math.round(peak(samples) * 100)) });
          preview(samples);
        },
        (failed) => {
          if (failed && !chunks.length) heard.reject(new Error("Microphone unavailable."));
          else finish(false);
        },
      );
      try {
        await heard.promise;
      } finally {
        clearTimeout(timer);
        recording.abort();
        close();
      }
      signal.throwIfAborted();
      const samples = joinAudio(chunks);
      // Whisper invents a sentence when nobody speaks.
      if (peak(samples) < quiet) return "";
      if (state.selected !== "windows")
        return await models.transcribe(dir, samples, request, signal);
      await writeFile(join(dir, "speech.wav"), wave(samples));
      const exe = join(
        process.env.SystemRoot || "C:\\Windows",
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      );
      const { stdout } = await launch(
        exe,
        ["-NoProfile", "-NonInteractive", "-Command", recognize],
        { cwd: dir, windowsHide: true, signal, timeout: 150000 },
      );
      return stdout.trim();
    } catch (error) {
      if (signal.aborted) throw new Error("Dictation cancelled.");
      if (error instanceof Error && error.message === unfocused) throw error;
      throw new Error("Dictation failed. Check your microphone, language and installed model.");
    } finally {
      clearTimeout(timer);
      active = undefined;
      if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
