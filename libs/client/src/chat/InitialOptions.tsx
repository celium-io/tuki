import { useState } from "react";
import type { ConfigOption, SessionPreview } from "@tuki/protocol";
import { commandText, type Thread } from "./history";
import { setupTarget } from "./store";
import { ConfigChoices, optionChoices } from "./ConfigChoices";
import { Choices } from "../Choices";
import { useHost } from "../host/host";

type Override = { configId: string; value: boolean | string; type?: string };

export function parseInitial(text: string): Override[] | undefined {
  try {
    const data: unknown = JSON.parse(text.trim() || "[]");
    if (!Array.isArray(data)) return;
    const seen = new Set<string>();
    for (const item of data) {
      if (typeof item?.configId !== "string" || !item.configId || seen.has(item.configId)) return;
      if (
        item.type === "boolean"
          ? typeof item.value !== "boolean"
          : (item.type !== undefined && item.type !== "select" && item.type !== "id") ||
            typeof item.value !== "string"
      )
        return;
      seen.add(item.configId);
    }
    return data;
  } catch {
    return;
  }
}

export function InitialOptions({
  thread,
  directories,
  initial,
  onChange,
}: {
  thread: Thread;
  directories: string[];
  initial: string;
  onChange: (text: string) => void;
}) {
  const host = useHost();
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<SessionPreview>();
  const [error, setError] = useState("");
  const overrides = parseInitial(initial);
  async function load() {
    setLoading(true);
    setError("");
    setPreview(undefined);
    try {
      setPreview(
        await host.platform.remote.request<SessionPreview>({
          type: "sessionOptions",
          threadId: thread.id,
          target: setupTarget(thread),
          handoffPosition: thread.handoffPosition,
          directories,
        }),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not preview agent settings.");
    } finally {
      setLoading(false);
    }
  }
  function change(option: ConfigOption, value: string) {
    if (!overrides) return;
    const next = overrides.filter((item) => item.configId !== option.id);
    if (value)
      next.push({
        configId: option.id,
        ...(option.boolean ? { type: "boolean", value: value === "true" } : { value }),
      });
    onChange(next.length ? JSON.stringify(next) : "");
  }
  return (
    <section aria-label="Starting settings">
      <button type="button" disabled={loading} className="soft-btn" onClick={() => void load()}>
        {loading ? "Checking agent settings..." : "Preview agent settings"}
      </button>
      <small>Ask the agent about the selected folders without starting a session.</small>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <>
          {!overrides && <p role="alert">Fix the initial options JSON to edit these settings.</p>}
          {!preview.options.length && <p>The agent returned no editable settings.</p>}
          {preview.options.map((option) => {
            const selected = overrides?.find((item) => item.configId === option.id);
            const value = selected ? String(selected.value) : "";
            const current = option.choices.find((choice) => choice.id === option.value);
            if (
              option.boolean ||
              option.id === "mode" ||
              (option.id !== "model" && option.choices.length <= 4)
            ) {
              const choices = optionChoices(option);
              return (
                <div key={option.id} className="session-choice">
                  <span>{option.name}</span>
                  <Choices
                    label={option.name}
                    disabled={!overrides}
                    value={value}
                    choices={[
                      { id: "", name: "Agent default" },
                      ...choices,
                      ...(value && !choices.some((c) => c.id === value)
                        ? [{ id: value, name: "Saved value unavailable", disabled: true }]
                        : []),
                    ]}
                    onChange={(id) => change(option, id)}
                  />
                </div>
              );
            }
            return (
              <label key={option.id}>
                {option.name}
                <select
                  aria-label={option.name}
                  disabled={!overrides}
                  value={value}
                  onChange={(event) => change(option, event.target.value)}
                >
                  <option value="">
                    {current ? "Agent default (" + current.name + ")" : "Agent default"}
                  </option>
                  {selected && !option.choices.some((c) => c.id === value) && (
                    <option disabled value={value}>
                      Saved value unavailable
                    </option>
                  )}
                  <ConfigChoices option={option} />
                </select>
              </label>
            );
          })}
          {preview.legacyMode && <p>Reported mode: {preview.legacyMode}</p>}
          {!!preview.commands.length && (
            <p>
              Suggested commands and skills for a new session:{" "}
              {preview.commands.map((item) => commandText(item.name)).join(", ")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
