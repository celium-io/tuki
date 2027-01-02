import type { Timing } from "@tuki/protocol";
import { Choices } from "../../Choices";

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function defaultTiming(type: Timing["type"]): Timing {
  if (type === "once") return { type, at: Math.ceil((Date.now() + 3600000) / 60000) * 60000 };
  if (type === "interval") return { type, minutes: 60 };
  return {
    type,
    days: [1, 2, 3, 4, 5],
    time: "09:00",
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}
export function dateInput(ms: number) {
  if (!Number.isFinite(ms)) return "";
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function dateLabel(ms: number) {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
export function timingDescription(timing: Timing) {
  if (timing.type === "once") return "Once · " + dateLabel(timing.at);
  if (timing.type === "interval")
    return timing.minutes === 1 ? "Every minute" : "Every " + timing.minutes + " minutes";
  const days =
    timing.days.length === 7
      ? "Daily"
      : weekdays.filter((_, d) => timing.days.includes(d)).join(", ");
  return days + " at " + timing.time + " · " + timing.zone;
}

export function TimingFields({
  value,
  onChange,
}: {
  value: Timing;
  onChange: (timing: Timing) => void;
}) {
  return (
    <>
      <div className="schedule-pair">
        <div className="schedule-repeat">
          <span>Repeat</span>
          <Choices
            label="Repeat"
            value={value.type}
            onChange={(type) => onChange(defaultTiming(type as Timing["type"]))}
            choices={[
              { id: "once", name: "Once" },
              { id: "weekly", name: "On selected days" },
              { id: "interval", name: "At an interval" },
            ]}
          />
        </div>
        {value.type === "once" ? (
          <label>
            Run at
            <input
              type="datetime-local"
              required
              value={dateInput(value.at)}
              onChange={(e) => onChange({ ...value, at: new Date(e.target.value).getTime() })}
            />
          </label>
        ) : value.type === "interval" ? (
          <label>
            Every (minutes)
            <input
              type="number"
              min="1"
              max="525600"
              required
              value={value.minutes || ""}
              onChange={(e) => onChange({ ...value, minutes: Number(e.target.value) })}
            />
          </label>
        ) : (
          <label>
            Time in {value.zone}
            <input
              type="time"
              required
              value={value.time}
              onChange={(e) => onChange({ ...value, time: e.target.value })}
            />
          </label>
        )}
      </div>
      {value.type === "weekly" && (
        <div className="schedule-days" role="group" aria-label="Days of the week">
          {weekdays.map((day, i) => {
            const checked = value.days.includes(i);
            return (
              <button
                key={day}
                type="button"
                aria-pressed={checked}
                onClick={() =>
                  onChange({
                    ...value,
                    days: checked ? value.days.filter((d) => d !== i) : [...value.days, i],
                  })
                }
              >
                {day}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
