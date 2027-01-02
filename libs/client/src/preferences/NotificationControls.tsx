import { SettingHelp } from "./SettingHelp";
import type { NotificationOptions } from "@tuki/protocol";
import { Choices } from "../Choices";

export function Toggle({
  label,
  value,
  disabled,
  change,
}: {
  label: string;
  value: boolean;
  disabled?: boolean;
  change(value: boolean): void;
}) {
  return (
    <label className="prefs-field notification-toggle">
      <span>{label}</span>
      <input
        type="checkbox"
        role="switch"
        checked={value}
        disabled={disabled}
        onChange={(event) => change(event.currentTarget.checked)}
      />
    </label>
  );
}

export function EventChoices({
  options,
  pending,
  change,
}: {
  options: NotificationOptions;
  pending: boolean;
  change(options: NotificationOptions): void;
}) {
  return (
    <>
      {(
        [
          ["approvals", "Approvals"],
          ["questions", "Questions"],
          ["finished", "Finished turns"],
          ["failures", "Failures"],
          ["sideChats", "Include side chats"],
          ["sound", "Sound"],
        ] as const
      ).map(([key, label]) => (
        <Toggle
          key={key}
          label={label}
          value={options[key]}
          disabled={pending}
          change={(value) => change({ ...options, [key]: value })}
        />
      ))}
    </>
  );
}

export function PreviewChoice({
  options,
  pending,
  change,
}: {
  options: NotificationOptions;
  pending: boolean;
  change(options: NotificationOptions): void;
}) {
  return (
    <>
      <div className="prefs-field">
        <span>
          Notification details{" "}
          <SettingHelp
            label="notification details"
            text="Names may appear on the lock screen. Thread titles can contain prompt text."
          />
        </span>
        <Choices
          label="Notification details"
          value={options.preview}
          disabled={pending}
          choices={[
            { id: "private", name: "Private" },
            { id: "project", name: "Project name" },
            { id: "thread", name: "Project and title" },
          ]}
          onChange={(value) =>
            change({
              ...options,
              preview: value === "thread" || value === "project" ? value : "private",
            })
          }
        />
      </div>
    </>
  );
}
