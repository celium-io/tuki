import { useRef, useState } from "react";
import { RotateCcw, Search, X } from "lucide-react";
import { useBindings, saveBindings } from "../app/bindings";

import {
  keyLabel,
  onMac,
  normalizeShortcut as normalize,
  sendShortcut,
  phraseKeys,
  bindingKey,
  commandIds,
  commands,
  defaults,
  reservedFor,
  assignBinding,
  browserTakes,
  type Bindings,
  type CommandId,
} from "../platform/keys";
import { ShortcutLabel } from "../ShortcutLabel";
import { usePreferences } from "./store";
import { useHost } from "../host/host";
import type { SettingsPage } from "./settingsPages";
import "./keyboard.css";

export function KeyboardShortcuts({ navigate }: { navigate: (page: SettingsPage) => void }) {
  const bindings = useBindings();
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<{ id: CommandId; key?: string; error?: string }>();
  const [reset, setReset] = useState(false);
  const [error, setError] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const filter = useRef<HTMLInputElement>(null);
  const send = usePreferences((s) => s.sendKey);
  const web = !useHost().platform?.browser?.setBindings;
  const query = normalize(search);
  const matches = (name: string, key: string) =>
    normalize(name).includes(query) || normalize(key).includes(query);
  const results = commandIds.filter((id) => matches(commands[id][0], bindings[id]));
  const sendKey = sendShortcut(send === "mod-enter");
  const phrases = phraseKeys.some((key) => matches("Pinned phrases", key));
  const conflict =
    edit?.key && commandIds.find((id) => id !== edit.id && bindings[id] === edit.key);
  function cancel() {
    setEdit(undefined);
    setReset(false);
    setError(false);
    trigger.current?.focus();
    trigger.current = null;
  }
  function save(next: Bindings) {
    try {
      saveBindings(next);
      cancel();
      if (edit && !matches(commands[edit.id][0], next[edit.id])) filter.current?.focus();
    } catch {
      setError(true);
    }
  }
  return (
    <section className="key-settings">
      <p>
        Select a shortcut to change it on this device. Custom shortcuts also work in the terminal.
      </p>
      <div className="key-tools">
        <label>
          <Search />
          <input
            type="search"
            ref={filter}
            placeholder="Search by action or keys"
            aria-label="Search keyboard shortcuts"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setEdit(undefined);
              setReset(false);
              setError(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && search) {
                e.preventDefault();
                setSearch("");
              }
            }}
          />
        </label>
        <button
          className="text-action"
          disabled={!commandIds.some((id) => bindings[id] !== defaults[id])}
          onClick={(e) => {
            trigger.current = e.currentTarget;
            setEdit(undefined);
            setReset(true);
          }}
        >
          Reset all
        </button>
      </div>
      {reset && (
        <div
          className="key-edit"
          role="group"
          aria-label="Reset shortcuts"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              cancel();
            }
          }}
        >
          <p>Restore all workspace shortcuts on this device?</p>
          <button className="text-action" onClick={cancel}>
            Cancel
          </button>
          <button className="text-action" onClick={() => save(defaults)}>
            Restore defaults
          </button>
        </div>
      )}
      {error && (
        <p role="alert">Couldn’t save shortcuts. Allow storage on this device and try again.</p>
      )}
      {!results.length && !matches("Send message", sendKey) && !phrases && (
        <p role="status">No matching shortcuts</p>
      )}
      {results.map((id) => {
        const key = bindings[id];
        const name = commands[id][0];
        return (
          <div className="key-entry" key={id}>
            <div className="key-row">
              <span>
                {name}
                {id === "thread1" && <small>Numbers follow visible sidebar rows</small>}
                {id === "find" && key === defaults.find && (
                  <small>Finds text in the focused chat, file or page</small>
                )}
                {web && browserTakes(key, onMac) && <small>Browser may use this shortcut</small>}
                {key !== defaults[id] && <small>Default {keyLabel(defaults[id])}</small>}
              </span>
              <button
                className="key-bind"
                aria-label={(key ? keyLabel(key) : "Unassigned") + " · Change " + name}
                onClick={(e) => {
                  trigger.current = e.currentTarget;
                  setError(false);
                  setReset(false);
                  setEdit({ id });
                }}
              >
                {key ? <ShortcutLabel>{keyLabel(key)}</ShortcutLabel> : "Unassigned"}
              </button>
              <button
                className="icon"
                title="Unassign"
                aria-label={"Unassign " + name}
                disabled={!key}
                onClick={() => save({ ...bindings, [id]: "" })}
              >
                <X />
              </button>
              <button
                className="icon"
                title="Reset"
                aria-label={"Reset " + name}
                disabled={key === defaults[id]}
                onClick={(e) => {
                  const original = defaults[id];
                  if (commandIds.some((other) => bindings[other] === original)) {
                    trigger.current = e.currentTarget;
                    setReset(false);
                    setEdit({ id, key: original });
                  } else save({ ...bindings, [id]: original });
                }}
              >
                <RotateCcw />
              </button>
            </div>
            {edit?.id === id && (
              <div
                className="key-edit"
                role="group"
                aria-label={"Edit " + name}
                data-unsaved-setting={edit.key ? "" : undefined}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancel();
                  }
                }}
              >
                <input
                  readOnly
                  autoFocus
                  aria-label="Record shortcut"
                  value={edit.key ? keyLabel(edit.key) : ""}
                  placeholder="Press new keys"
                  onKeyDown={(e) => {
                    if (
                      e.key === "Escape" ||
                      (e.key === "Tab" && !e.ctrlKey && !e.metaKey) ||
                      e.nativeEvent.isComposing
                    )
                      return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat || ["Control", "Meta", "Shift", "Alt"].includes(e.key)) return;
                    if (e.key === "Enter" && edit.key && !conflict) {
                      save({ ...bindings, [id]: edit.key });
                      return;
                    }
                    const next = bindingKey(e.code, e.ctrlKey || e.metaKey, e.altKey, e.shiftKey);
                    const reason = next && reservedFor(next);
                    if (!next || reason)
                      setEdit({
                        id,
                        error: reason
                          ? "Reserved for " + reason + "."
                          : "Hold " +
                            (onMac ? "Command" : "Control") +
                            " with a letter, number or punctuation key.",
                      });
                    else setEdit({ id, key: next });
                  }}
                />
                {edit.error && <p role="alert">{edit.error}</p>}
                {conflict && (
                  <p role="status">
                    {keyLabel(edit.key!)} is assigned to {commands[conflict][0]}.{" "}
                    {key
                      ? "Swap to give it " + keyLabel(key) + ", or replace to unassign it."
                      : "Replace to unassign it."}
                  </p>
                )}
                {web && edit.key && browserTakes(edit.key, onMac) && (
                  <p role="status">Your browser may use this shortcut first.</p>
                )}
                <button className="text-action" onClick={cancel}>
                  Cancel
                </button>
                {conflict && key && (
                  <button
                    className="text-action"
                    onClick={() => save(assignBinding(bindings, id, edit.key!, true))}
                  >
                    Swap
                  </button>
                )}
                <button
                  className="text-action"
                  disabled={!edit.key || edit.key === key}
                  onClick={() => save(assignBinding(bindings, id, edit.key!, false))}
                >
                  {conflict ? "Replace" : "Save"}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {matches("Send message", sendKey) && (
        <div className="key-row">
          <span>Send message</span>
          <ShortcutLabel>{keyLabel(sendKey)}</ShortcutLabel>
          <button className="text-action" onClick={() => navigate("chat")}>
            Chat &amp; dictation
          </button>
        </div>
      )}
      {phrases && (
        <div className="key-row">
          <span>
            Pinned phrases<small>Assign numbers when editing phrases above the message box.</small>
          </span>
          <ShortcutLabel>{keyLabel("Alt+1") + " – " + keyLabel("Alt+9")}</ShortcutLabel>
          <button className="text-action" onClick={() => navigate("lab")}>
            Lab
          </button>
        </div>
      )}
    </section>
  );
}
