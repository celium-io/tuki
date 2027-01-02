import { useState, useSyncExternalStore } from "react";
import { Choices } from "../Choices";
import { readOption } from "./notificationOptions";
import type { StreamingMode as Mode } from "../chat/streaming";

const key = "tuki.streamingMode";
const changed = "tuki:streamingMode";

function readMode(): Mode {
  const value = readOption(key);
  return value === "messages" || value === "tokens" ? value : "paragraphs";
}

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export function useStreamingMode() {
  return useSyncExternalStore(subscribe, readMode);
}

const explanation = {
  tokens: "Show text as it arrives.",
  paragraphs: "Show each paragraph or code block when complete.",
  messages: "Show replies when the agent finishes its turn.",
};

export function StreamingMode() {
  const mode = useStreamingMode();
  const [error, setError] = useState(false);
  return (
    <section className="prefs-section" data-setting="streaming">
      <div className="prefs-field">
        <span>
          Streaming mode
          <small>This device</small>
        </span>
        <Choices
          label="Streaming mode"
          value={mode}
          choices={[
            { id: "tokens", name: "Tokens" },
            { id: "paragraphs", name: "Paragraphs" },
            { id: "messages", name: "Messages" },
          ]}
          onChange={(value) => {
            try {
              localStorage.setItem(key, value);
              window.dispatchEvent(new Event(changed));
              setError(false);
            } catch {
              setError(true);
            }
          }}
        />
      </div>
      <small>{explanation[mode]}</small>
      {error && <p role="alert">Could not save streaming mode on this device.</p>}
    </section>
  );
}
