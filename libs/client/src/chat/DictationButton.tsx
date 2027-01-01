import { SettingsLink } from "../preferences/SettingsLink";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Mic, Square, X } from "lucide-react";
import type { SpeechModel, SpeechSettings } from "../platform/platform";
import { ariaKeys, keyLabel } from "../platform/keys";
import { modelSize, recognizers, useDictation } from "./dictation";
import { localHost, useHost } from "../host/host";
import { namesIn, spellNames, spokenWords } from "./spokenWords";
import { insertText, replaceText } from "./insertText";
import { tidySpeech } from "./tidySpeech";
import { registerDictation } from "./dictationKey";
import { dictationReviews } from "./dictationReview";
import type { usePromptEditor } from "./usePromptEditor";
import "./dictation.css";

import { useBindings } from "../app/bindings";
type State =
  | { phase: "choose"; settings: SpeechSettings }
  | { phase: "download"; progress?: SpeechSettings["download"] }
  | { phase: "listen"; levels: number[]; text?: string }
  | { phase: "transcribe"; limit: boolean; text?: string }
  | { phase: "message"; text: string; installing?: boolean }
  | { phase: "tidied"; at: number; text: string; original: string; names: boolean }
  | { phase: "starting" };

const isInstalled = ({ models }: SpeechSettings, id: SpeechSettings["selected"]) =>
  id === "windows" || models.some((m) => m.id === id && m.installed);

// Keep the words on screen until the final text replaces them.
const transcribing = (previous: State | undefined, limit: boolean): State => ({
  phase: "transcribe",
  limit,
  text: previous?.phase === "listen" || previous?.phase === "transcribe" ? previous.text : "",
});

// Main and side conversations share the desktop recorder and its unscoped IPC controls.
let microphone: AbortController | undefined;

export function DictationButton({
  inputId,
  inputKey,
  threadId,
  addSpeech,
  disabled,
}: {
  inputId: string;
  inputKey?: number;
  threadId?: string;
  addSpeech?: ReturnType<typeof usePromptEditor>["addSpeech"];
  disabled?: boolean;
}) {
  const [state, setState] = useState<State>();
  const active = useRef<AbortController | undefined>(undefined);
  // Only a recording that can still be finished. A download or transcription is neither.
  const recording = useRef(false);
  const [byKeyboard, setByKeyboard] = useState(false);
  const returnFocus = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const composer = useRef<Element>(null!);
  const host = useHost();
  const { dictate } = useBindings();
  const shortcut = dictate ? " (" + keyLabel(dictate) + ")" : "";
  const leave = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      if (leave.current) leave.current();
      else active.current?.abort();
    },
    [],
  );

  function close() {
    active.current?.abort();
    leave.current = undefined;
    active.current = undefined;
    recording.current = false;
    setState(undefined);
  }

  async function download(id: SpeechModel) {
    const settings = localHost.platform?.dictation?.settings;
    if (!settings || active.current) return;
    const job = (active.current = new AbortController());
    setState({ phase: "download" });
    const poll = setInterval(async () => {
      const value = await settings().catch(() => undefined);
      if (active.current === job && value?.download)
        setState({ phase: "download", progress: value.download });
    }, 350);
    job.signal.addEventListener("abort", () => {
      clearInterval(poll);
      void settings({ type: "cancel" }).catch(() => {});
    });
    try {
      const result = await settings({ type: "install", id });
      if (!job.signal.aborted) {
        if (result.selected !== id || !isInstalled(result, id))
          throw new Error("Installation incomplete.");
        setState({ phase: "message", text: "Ready. Press the microphone to dictate." });
      }
    } catch {
      if (!job.signal.aborted)
        setState({
          phase: "message",
          text: "Download failed. Check your connection and free space, then try again.",
        });
    } finally {
      clearInterval(poll);
      if (active.current === job) active.current = undefined;
    }
  }

  async function choose(id: SpeechSettings["selected"], settings: SpeechSettings) {
    if (id !== "windows" && !isInstalled(settings, id)) return download(id);
    if (active.current) return;
    const job = (active.current = new AbortController());
    setState({ phase: "starting" });
    let saved = true;
    try {
      await localHost.platform?.dictation?.settings?.({ type: "select", id });
    } catch {
      saved = false;
      if (!job.signal.aborted)
        setState({ phase: "message", text: "Could not save your choice. Try again." });
    }
    // Closing the popup or leaving the chat must not open the microphone.
    if (job.signal.aborted) return;
    active.current = undefined;
    if (saved) await start();
  }

  async function start() {
    if (active.current || disabled) return;
    const voice = localHost.platform?.dictation;
    if (!voice) {
      setState({
        phase: "message",
        text: "Speech recognition is unavailable here. Use your keyboard’s dictation.",
      });
      return;
    }
    const job = (active.current = new AbortController());
    const expected = threadId ? host.chats.getState().threads[threadId] : undefined;
    const reviews = dictationReviews(host);
    let detached = false;
    let listening = false;
    function message(text: string) {
      if (detached && threadId) reviews.show(threadId, { phase: "failed", message: text });
      else setState({ phase: "message", text });
    }
    recording.current = true;
    setState({ phase: "starting" });
    try {
      const config = await voice.settings?.();
      if (job.signal.aborted) return;
      if (config?.download) {
        setState({
          phase: "message",
          text: "A speech model is installing.",
          installing: true,
        });
        return;
      }
      if (config && (config.needsSetup || !isInstalled(config, config.selected))) {
        setState({ phase: "choose", settings: config });
        return;
      }
      if (voice.local) {
        if (microphone) throw new Error("Dictation already active");
        microphone = job;
        if (expected?.transient) {
          try {
            await reviews.hold(expected);
          } catch {
            if (!job.signal.aborted) message("Could not keep this draft open. Try again.");
            return;
          }
          if (job.signal.aborted) return;
        }
        if (threadId && expected && addSpeech && voice.finish) {
          leave.current = () => {
            if (
              job.signal.aborted ||
              (!listening && recording.current) ||
              !useDictation.getState().enabled ||
              (!host.chats.getState().threads[threadId] &&
                !host.chats.getState().hiddenThreadIds?.has(threadId))
            ) {
              job.abort();
              return;
            }
            detached = true;
            returnFocus.current = false;
            if (recording.current) voice.finish?.();
            recording.current = false;
            reviews.show(threadId, {
              phase: "transcribing",
              cancel() {
                job.abort();
                reviews.clear(threadId);
              },
            });
          };
        }
      }
      job.signal.addEventListener("abort", () => voice.cancel());
      if (!voice.local && recording.current) setState({ phase: "listen", levels: [] });
      const { tidy, words: list } = useDictation.getState();
      const words = spokenWords(list);
      const names = namesIn((threadId && host.chats.getState().chats[threadId]?.entries) || []);
      const clean = (text: string) => (tidy ? tidySpeech(text) : text.trim());
      const write = (text: string) => spellNames(clean(text), words, names);
      const speech = voice.start((activity) => {
        if (job.signal.aborted || detached) return;
        listening = true;
        if (activity.type === "transcribing") {
          recording.current = false;
          setState((previous) => transcribing(previous, activity.limit));
          return;
        }
        setState((previous) => {
          if (previous?.phase === "transcribe") return previous;
          const { levels, text } =
            previous?.phase === "listen" ? previous : { levels: [], text: undefined };
          return activity.type === "preview"
            ? { phase: "listen", levels, text: write(activity.text) }
            : { phase: "listen", levels: [...levels.slice(-15), activity.value], text };
        });
      }, words);
      // A quick press can end before the recorder exists.
      if (!recording.current) voice.finish?.();
      // The message field turns Windows line endings into plain ones.
      const original = (await speech).trim().replace(/\r\n?/g, "\n");
      if (job.signal.aborted) return;
      leave.current = undefined;
      active.current = undefined;
      recording.current = false;
      const text = write(original);
      if (!text) {
        message("No speech detected. Try again.");
        return;
      }
      if (voice.local && expected && addSpeech) {
        setState(undefined);
        const at = await addSpeech(
          { original, text },
          expected,
          () => !detached && !!button.current,
        );
        if (at !== undefined && text !== original && button.current)
          setState({ phase: "tidied", at, text, original, names: clean(original) === original });
        return;
      }
      // Insert in two steps, so that undo in the message also brings back the exact words.
      const at = insertText(inputId, original);
      if (at !== undefined && text !== original) {
        replaceText(inputId, at, original, text);
        setState({ phase: "tidied", at, text, original, names: clean(original) === original });
      } else setState(undefined);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Could not start dictation.";
      if (!job.signal.aborted)
        message(
          reason.includes("already active")
            ? "The last recording is still finishing. Try again in a moment."
            : reason.includes("Focus Tuki")
              ? "Keep Tuki in front while dictation starts, then try again."
              : voice.local
                ? "Could not dictate. Check microphone access and your speech model."
                : reason,
        );
    } finally {
      if (expected?.transient && !reviews.store.getState()[expected.id])
        reviews.release(expected.id);
      if (microphone === job) microphone = undefined;
      if (active.current === job) {
        leave.current = undefined;
        active.current = undefined;
        recording.current = false;
      }
    }
  }

  function finish() {
    recording.current = false;
    setState((previous) => transcribing(previous, false));
    localHost.platform.dictation?.finish?.();
  }

  useEffect(() =>
    registerDictation(inputId, {
      start() {
        setByKeyboard(true);
        returnFocus.current = true;
        void start();
      },
      finish,
      recording: () => recording.current,
      visible: () => !!button.current?.checkVisibility(),
    }),
  );

  // Retire the old Undo offer without interrupting an active recording.
  useLayoutEffect(() => {
    setState((current) => (current?.phase === "tidied" ? undefined : current));
  }, [inputKey]);

  useEffect(() => {
    if (state?.phase !== "tidied") return;
    const input = document.getElementById(inputId);
    const dismiss = () => setState(undefined);
    const timer = setTimeout(dismiss, 10000);
    const send = (event: KeyboardEvent) => event.key === "Enter" && dismiss();
    input?.addEventListener("input", dismiss);
    input?.addEventListener("keydown", send);
    return () => {
      clearTimeout(timer);
      input?.removeEventListener("input", dismiss);
      input?.removeEventListener("keydown", send);
    };
  }, [state, inputId]);

  const listening = state?.phase === "listen";
  const capturing = listening || state?.phase === "starting" || state?.phase === "transcribe";
  return (
    <Popover.Root
      open={!!state}
      onOpenChange={(open) => {
        if (open) void start();
        else close();
      }}
    >
      {/* Open above the whole message, so its text stays readable while you speak. */}
      <Popover.Anchor virtualRef={composer} />
      <Popover.Trigger
        ref={(element) => {
          button.current = element;
          if (element) composer.current = element.closest(".composer") ?? element;
        }}
        className="icon"
        disabled={disabled}
        aria-keyshortcuts={dictate ? ariaKeys(dictate) : undefined}
        onClick={(event) => {
          setByKeyboard(false);
          returnFocus.current = false;
          if (state?.phase === "message" || state?.phase === "tidied" || listening) {
            event.preventDefault();
            if (listening) finish();
            else void start();
          }
        }}
        title={
          listening
            ? "Stop dictation" + shortcut
            : localHost.platform?.dictation?.local === false
              ? "Dictate" + shortcut + " · Your browser may send audio to its speech service"
              : "Dictate" + shortcut
        }
        aria-label={listening ? "Finish recording" : "Dictate"}
      >
        <Mic />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popup dictation"
          aria-label="Dictation"
          align="end"
          side="top"
          sideOffset={8}
          collisionPadding={10}
          onOpenAutoFocus={(event) => {
            // The shortcut leaves the caret in the message.
            if (byKeyboard) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            const input = document.getElementById(inputId);
            if (returnFocus.current && document.activeElement === document.body)
              input?.focus({ preventScroll: true });
            if (document.activeElement === input) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (capturing || state?.phase === "download") event.preventDefault();
            else returnFocus.current = false;
          }}
        >
          {state?.phase === "choose" ? (
            <section>
              <strong>Choose how to dictate</strong>
              <p>
                Audio stays on this computer. Change this in{" "}
                <SettingsLink page="chat" onOpen={close}>
                  Chat &amp; dictation
                </SettingsLink>
                .
              </p>
              {recognizers.map(({ id, name, detail }) => (
                <button
                  key={id}
                  className="speech-choice"
                  onClick={() => void choose(id, state.settings)}
                >
                  <strong>{name}</strong>
                  <small>{detail}</small>
                  {!isInstalled(state.settings, id) && id !== "windows" && (
                    <small>Download {modelSize(state.settings, id)}</small>
                  )}
                </button>
              ))}
              <button className="text-action" autoFocus={byKeyboard} onClick={close}>
                Cancel
              </button>
            </section>
          ) : (
            <>
              {state?.phase === "download" && (
                <section>
                  <span role="status">
                    {state.progress?.installing
                      ? "Installing…"
                      : "Downloading" + (state.progress ? " " + state.progress.percent + "%" : "…")}
                  </span>
                  <progress
                    aria-label="Speech model download"
                    max={100}
                    value={state.progress?.installing ? undefined : state.progress?.percent}
                  />
                </section>
              )}
              {state?.phase === "message" && (
                <span role="status">
                  {state.text}
                  {state.installing && (
                    <>
                      {" "}
                      <SettingsLink page="chat" onOpen={close}>
                        Check progress in Chat &amp; dictation
                      </SettingsLink>
                    </>
                  )}
                </span>
              )}
              {state?.phase === "tidied" && (
                <>
                  <span role="status">
                    {state.names ? "Fixed the spelling" : "Tidied up what you said"}
                  </span>
                  <button
                    className="text-action"
                    title="You can also undo in the message"
                    onClick={() => {
                      replaceText(inputId, state.at, state.text, state.original);
                      setState(undefined);
                    }}
                  >
                    Use original
                  </button>
                </>
              )}
              {state?.phase === "starting" && <span role="status">Preparing microphone…</span>}
              {state?.phase === "transcribe" && (
                <span role="status">
                  {state.limit && "Two-minute limit reached. "}Transcribing…
                </span>
              )}
              {listening && (
                <>
                  <span role="status">Listening</span>
                  <span className="speech-levels" aria-hidden>
                    {Array.from({ length: 16 }, (_, i) => (
                      <i
                        key={i}
                        style={{
                          transform:
                            "scaleY(" +
                            (0.12 + 0.88 * Math.sqrt((state.levels.at(i - 16) ?? 0) / 100)) +
                            ")",
                        }}
                      />
                    ))}
                  </span>
                  <button
                    className="icon end-speech"
                    aria-label="Stop dictation"
                    title="Stop and transcribe"
                    onClick={finish}
                  >
                    <Square fill="currentColor" />
                  </button>
                </>
              )}
              <button
                className="icon"
                aria-label={
                  state?.phase === "message" || state?.phase === "tidied"
                    ? "Dismiss"
                    : state?.phase === "download"
                      ? "Cancel download"
                      : "Cancel dictation"
                }
                onClick={close}
              >
                <X />
              </button>
              {(listening || state?.phase === "transcribe") && state.text && (
                // The transcript is announced once, when it reaches the message.
                <p className="speech-preview" dir="auto" aria-hidden>
                  {state.text}
                </p>
              )}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
