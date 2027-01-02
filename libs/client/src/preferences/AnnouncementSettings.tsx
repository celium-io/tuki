import { SettingHelp } from "./SettingHelp";
import { useEffect, useState } from "react";
import { Choices } from "../Choices";
import { Toggle } from "./NotificationControls";
import { accessibilityKey, preferenceChange, readOption, titleKey } from "./notificationOptions";

export function AnnouncementSettings() {
  const [level, setLevel] = useState(() => readOption(accessibilityKey) || "status");
  const [title, setTitle] = useState(() => readOption(titleKey) === "true");
  const [error, setError] = useState(false);
  useEffect(() => {
    function refresh() {
      setLevel(readOption(accessibilityKey) || "status");
      setTitle(readOption(titleKey) === "true");
    }
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  function save(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
      window.dispatchEvent(new Event(preferenceChange));
      setError(false);
      return true;
    } catch {
      setError(true);
      return false;
    }
  }
  return (
    <section className="prefs-section" data-setting="announcements">
      <h2>Screen reader</h2>
      <div className="prefs-field">
        <span>
          Announcements{" "}
          <SettingHelp
            label="announcements"
            text="Messages are read when the turn finishes. Everything includes tools and progress."
          />
        </span>
        <Choices
          label="Announcements"
          value={level}
          onChange={(v) => {
            if (save(accessibilityKey, v)) setLevel(v);
          }}
          choices={[
            { id: "status", name: "Status only" },
            { id: "messages", name: "Status and messages" },
            { id: "all", name: "Everything" },
          ]}
        />
      </div>
      <Toggle
        label="Show thread and status in window title"
        value={title}
        change={(on) => {
          if (save(titleKey, String(on))) setTitle(on);
        }}
      />
      {title && <p>Thread titles may expose prompt text in the app switcher.</p>}
      {error && <p role="alert">Could not save these settings on this device.</p>}
    </section>
  );
}
