import { useState } from "react";
import type { readings } from "./aggregate";

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const hour = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
export function percent(value: number) {
  return value > 0 && value < 0.01 ? "<0.01%" : number.format(value) + "%";
}
type Bins = ReturnType<typeof readings>;

export function UsageChart({ bins, color }: { bins: Bins; color: string }) {
  const [selected, setSelected] = useState<number>();
  const label = bins.length === 24 ? hour : day;
  const last = bins.length - 1;
  const position = (i: number) => (100 * i) / last;
  const index = selected ?? last;
  const current = bins[index]!;
  const detail =
    label.format(current.date) +
    ", " +
    (current.value === null ? "No report" : percent(current.value) + " used");
  const x = position(index);
  // The reference spans the full range. Start a new measured path after every gap.
  let path = "";
  const points = [];
  for (const [i, { value }] of bins.entries()) {
    if (value === null) continue;
    const y = 100 - Math.min(value, 100);
    const start = bins[i - 1]?.value == null;
    const end = bins[i + 1]?.value == null;
    if (start && end)
      points.push(
        <span
          key={i}
          className="usage-point"
          style={{ left: position(i) + "%", top: y + "%", background: color }}
        />,
      );
    else {
      const left = position(Math.max(0, i - 0.5));
      const right = position(Math.min(last, i + 0.5));
      path += (start ? "M" + left + " " + y : "V" + y) + "H" + right;
    }
  }
  return (
    <div className="usage-plot">
      <div className="usage-ticks" aria-hidden="true">
        <span>100%</span>
        <span>50%</span>
        <span>0%</span>
      </div>
      <div className="usage-lines">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path
            d="M0 100H100"
            stroke="var(--muted)"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
          {path && (
            <path
              d={path}
              stroke={color}
              strokeWidth="2.5"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              fill="none"
            />
          )}
        </svg>
        {points}
        <input
          type="range"
          aria-label="Explore limit by time"
          aria-valuetext={detail}
          min={0}
          max={last}
          value={index}
          onChange={(e) => setSelected(e.target.valueAsNumber)}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setSelected(
              Math.round(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * last),
            );
          }}
          onPointerLeave={(e) => {
            if (!e.currentTarget.matches(":focus-visible")) setSelected(undefined);
          }}
          onBlur={() => setSelected(undefined)}
        />
        <div className="usage-cursor" style={{ left: x + "%" }}>
          <output style={{ transform: "translateX(-" + x + "%)" }}>{detail}</output>
        </div>
      </div>
      <div className="usage-axis">
        {[0, Math.floor(last / 2), last].map((i) => (
          <span key={i}>{label.format(bins[i]!.date)}</span>
        ))}
      </div>
      {bins.some((b) => b.value === null) && (
        <p className="usage-key">
          {bins.every((b) => b.value === null)
            ? "No reports in this range"
            : "Gray baseline · No report"}
        </p>
      )}
    </div>
  );
}
