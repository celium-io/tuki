import { useEffect, useId, useState } from "react";
import { Download, Info, Trash2 } from "lucide-react";
import { localHost } from "../host/host";
import { modelSize, recognizers, useDictation } from "../chat/dictation";
import type { SpeechAction, SpeechSettings } from "../platform/platform";

function loading({ needsSetup, selected }: SpeechSettings) {
  if (needsSetup)
    return "A downloaded model loads when you press the microphone and stays ready for 5 minutes after you dictate.";
  if (selected === "parakeet")
    return "The model loads when you press the microphone, so the first recording can take a few seconds longer. It stays ready, using about 900 MB of memory, and unloads after 5 minutes without dictation.";
  if (selected === "windows")
    return "Windows speech recognition loads for each recording and uses no memory in between.";
  return "With a separate graphics card, the model stays ready, using about 1 GB of graphics memory, and unloads after 5 minutes without dictation. Preparing it the first time can take up to a minute. Without a graphics card, it loads for each recording, which can take 10 seconds or more.";
}

// Earlier versions offered more models. List them only where they are still installed.
function choices({ models, selected }: SpeechSettings) {
  const extra = models.filter(
    (m) => !recognizers.some((r) => r.id === m.id) && (m.installed || m.id === selected),
  );
  return [...recognizers, ...extra.map(({ id, name }) => ({ id, name, detail: "Multilingual." }))];
}

export function DictationSettings() {
  const { enabled, tidy, words, setEnabled, setTidy, setWords } = useDictation();
  const settings = localHost.platform?.dictation?.settings;
  const [state, setState] = useState<SpeechSettings>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const recognizer = useId();
  const downloading = !!state?.download;
  useEffect(() => {
    if (!settings) return;
    let live = true;
    const refresh = () =>
      void settings().then(
        (value) => {
          if (live) setState(value);
        },
        () => {
          if (live) setError("Could not read dictation settings.");
        },
      );
    refresh();
    const poll = busy || downloading ? setInterval(refresh, 400) : undefined;
    return () => {
      live = false;
      clearInterval(poll);
    };
  }, [settings, busy, downloading]);
  async function change(action: SpeechAction) {
    if (!settings) return;
    setBusy(true);
    setError("");
    try {
      setState(await settings(action));
    } catch {
      setError(
        "Could not update dictation. Finish any recording, check storage and your connection, then try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  const locked = busy || downloading;
  return (
    <section className="prefs-section">
      <h2>Dictation</h2>
      {localHost.platform?.dictation && (
        <label className="prefs-field">
          <span>
            Dictation on this device
            <small>
              Turn off to hide the microphone{settings && " and unload the speech model"}.
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Dictation on this device"
            checked={enabled}
            onChange={(event) => {
              setEnabled(event.target.checked);
              if (!event.target.checked && settings) void change({ type: "unload" });
            }}
          />
        </label>
      )}
      {!settings ? (
        <p>
          {localHost.platform?.dictation
            ? "Your browser may send audio to its speech service."
            : "Speech recognition is unavailable here."}{" "}
          Install local speech models in the Windows desktop app.
        </p>
      ) : (
        <>
          <p>Audio stays on this computer.</p>
          {state && (
            <>
              <span className="row speech-recognizer">
                <span id={recognizer}>Recognizer</span>
                <button
                  type="button"
                  className="icon"
                  aria-label="When the speech model loads"
                  data-tooltip={loading(state)}
                >
                  <Info />
                </button>
              </span>
              <div role="radiogroup" aria-labelledby={recognizer}>
                {choices(state).map(({ id, name, detail }) => {
                  const selected = !state.needsSetup && id === state.selected;
                  const installed =
                    id === "windows" || state.models.some((m) => m.id === id && m.installed);
                  return (
                    <div key={id} className="prefs-field">
                      <label className="speech-choice">
                        <input
                          type="radio"
                          name={recognizer}
                          aria-label={name}
                          checked={selected}
                          disabled={locked || !installed}
                          onChange={() => void change({ type: "select", id })}
                        />
                        <span>
                          {name}
                          {selected && !installed && " (missing)"}
                          <small>
                            {detail}
                            {id !== "windows" && " " + modelSize(state, id) + "."}
                          </small>
                        </span>
                      </label>
                      {id === "windows" ? null : state.download?.id === id ? (
                        <div className="row">
                          <progress
                            aria-label={
                              (state.download.installing ? "Installing " : "Downloading ") + name
                            }
                            value={state.download.installing ? undefined : state.download.percent}
                            max={100}
                          />
                          <button
                            className="soft-btn"
                            onClick={() => void change({ type: "cancel" })}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        !(installed && selected) && (
                          <button
                            className="soft-btn"
                            disabled={locked}
                            aria-label={(installed ? "Remove " : "Install ") + name}
                            onClick={() =>
                              void change({ type: installed ? "remove" : "install", id })
                            }
                          >
                            {installed ? <Trash2 /> : <Download />}
                            {installed ? "Remove" : "Install"}
                          </button>
                        )
                      )}
                    </div>
                  );
                })}
              </div>
              {state.selected !== "windows" && state.selected !== "parakeet" && (
                <label className="prefs-field">
                  <span>
                    Spoken language
                    <small id="spoken-language-hint">
                      Leave on automatic if you mix languages.
                    </small>
                  </span>
                  <select
                    aria-label="Spoken language"
                    aria-describedby="spoken-language-hint"
                    value={state.language}
                    disabled={locked}
                    onChange={(e) => void change({ type: "language", language: e.target.value })}
                  >
                    {Object.entries({
                      auto: "Detect automatically",
                      he: "Hebrew",
                      en: "English",
                      ar: "Arabic",
                      es: "Spanish",
                      fr: "French",
                      de: "German",
                      it: "Italian",
                      pt: "Portuguese",
                      ru: "Russian",
                      uk: "Ukrainian",
                      zh: "Chinese",
                      ja: "Japanese",
                      ko: "Korean",
                      hi: "Hindi",
                    }).map(([code, name]) => (
                      <option value={code} key={code}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
      {localHost.platform?.dictation && (
        <>
          <label className="prefs-field">
            <span>
              Tidy up speech
              <small>Leave out “um” and repeated words. You can bring back the original.</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="Tidy up speech"
              checked={tidy}
              onChange={(event) => setTidy(event.target.checked)}
            />
          </label>
          <label className="prefs-field speech-words">
            <span>
              Your words
              <small>Names and terms to spell your way, one per line.</small>
            </span>
            <textarea
              rows={4}
              dir="auto"
              spellCheck={false}
              maxLength={2000}
              placeholder={"Zustand\nNoa"}
              value={words}
              onChange={(event) => setWords(event.target.value)}
            />
          </label>
        </>
      )}
    </section>
  );
}
