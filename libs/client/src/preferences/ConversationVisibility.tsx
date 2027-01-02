import { useState, useSyncExternalStore } from "react";
import { Choices } from "../Choices";
import type { Visibility } from "../model/transcript";
import { readOption } from "./notificationOptions";

const key = "tuki.conversationVisibility";
const changed = "tuki:conversationVisibility";
const choices = [
  { id: "everything", name: "Everything" },
  { id: "failures", name: "Failures only" },
  { id: "replies", name: "Replies only" },
];

function read(): Visibility {
  const value = readOption(key);
  return value === "failures" || value === "replies" ? value : "everything";
}

export function subscribeVisibility(refresh: () => void) {
  const storage = (event: StorageEvent) => {
    if (!event.key || event.key === key) refresh();
  };
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", storage);
  };
}

export function useVisibility() {
  return useSyncExternalStore(subscribeVisibility, read);
}

function save(value: string) {
  localStorage.setItem(key, value);
  window.dispatchEvent(new Event(changed));
}

export function cycleVisibility() {
  const mode = read();
  save(mode === "everything" ? "failures" : mode === "failures" ? "replies" : "everything");
}

export function ConversationVisibility() {
  const mode = useVisibility();
  const [error, setError] = useState(false);
  return (
    <section className="prefs-section" data-setting="visibility">
      <div className="prefs-field">
        <span>
          Conversation visibility<small>This device</small>
        </span>
        <Choices
          label="Conversation visibility"
          value={mode}
          choices={choices}
          onChange={(value) => {
            try {
              save(value);
              setError(false);
            } catch {
              setError(true);
            }
          }}
        />
      </div>
      <small>
        {mode === "everything"
          ? "Show all messages and activity."
          : mode === "failures"
            ? "Hide successful commands. Keep plans, progress and requests."
            : "Show prompts, replies, failures and requests that need you."}
      </small>
      {error && <p role="alert">Could not save conversation visibility on this device.</p>}
    </section>
  );
}
