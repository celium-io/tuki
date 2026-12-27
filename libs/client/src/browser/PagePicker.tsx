import { useState } from "react";
import { browser, type Picker } from "./client";

export function PagePicker({
  event,
  onClose,
  onError,
}: {
  event: Picker;
  onClose: () => void;
  onError: (error: unknown) => void;
}) {
  const { control, tab, picker } = event;
  const [busy, setBusy] = useState(false);
  const label =
    control.kind === "select"
      ? "Choose an option"
      : control.kind === "date"
        ? "Choose a date"
        : "Choose a color";
  return (
    <form
      className="bp-picker"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        const value = new FormData(e.currentTarget).get("choice");
        if (typeof value !== "string" || busy) return;
        setBusy(true);
        void browser
          .request({ type: "choose", id: tab, picker, value })
          .catch(onError)
          .finally(onClose);
      }}
    >
      <strong>{label}</strong>
      {control.kind === "select" ? (
        <select
          autoFocus
          size={Math.max(2, Math.min(control.options.length, 8))}
          aria-label="Page value"
          name="choice"
          defaultValue={control.selected}
        >
          {control.options.map((option, i) => (
            <option key={i} value={i} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={control.kind}
          autoFocus
          aria-label="Page value"
          name="choice"
          defaultValue={control.value}
          {...(control.kind === "date" && {
            min: control.min,
            max: control.max,
            step: control.step,
          })}
        />
      )}
      <div>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" disabled={busy} className="bp-render">
          Apply
        </button>
      </div>
    </form>
  );
}
