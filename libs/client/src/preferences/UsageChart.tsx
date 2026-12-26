import { useId, useState } from "react";
import type { aggregate } from "./aggregate";
import { useProviderColor, useProviderName } from "../agents/agents";

type Summary = ReturnType<typeof aggregate>;
type ChartProps = Pick<Summary, "bins" | "providers"> & {
  format: (value: number) => string;
  cost: boolean;
};

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
export const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
export const hour = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

// Only measured values anchor the curve. Horizontal tangents keep it within each pair's range.
function plot(values: (number | undefined)[], scale: number) {
  let first;
  let last;
  let path = "";
  for (const [i, value] of values.entries()) {
    if (value === undefined) continue;
    const x = (100 * i) / (values.length - 1);
    const y = 100 - value * scale;
    if (last) {
      const dx = (x - last.x) * 0.42;
      path += ` C${last.x + dx} ${last.y} ${x - dx} ${y} ${x} ${y}`;
    } else {
      first = x;
      path = `M${x} ${y}`;
    }
    last = { x, y };
  }
  if (!last || first === last.x) return { single: last };
  return { path, area: `${path} V100 H${first} Z` };
}

export function UsageChart({ bins, providers, format, cost }: ChartProps) {
  const providerColor = useProviderColor();
  const providerName = useProviderName();
  const [selected, setSelected] = useState<number>();
  const gradient = useId();
  const hourly = bins.length === 24;
  const label = hourly ? hour : day;
  const peak = Math.max(...providers.flatMap(({ values }) => values.map((v) => v ?? 0))) || 1;
  const unit = 10 ** Math.floor(Math.log10(peak / 3));
  const step = Math.max(cost ? 0.000001 : 1, Math.ceil(peak / 3 / unit) * unit);
  const scale = 100 / (step * 3);
  const lines = providers.map(({ id, values }, i) => ({
    id,
    color: providerColor(id),
    gradientId: `${gradient}-${i}`,
    ...plot(values, scale),
  }));
  const index = selected ?? bins.findLastIndex((bin) => bin.count > 0);
  const current = bins[index]!;
  const detail =
    label.format(current.date) + ", " + (current.count ? format(current.value) : "No report");
  const breakdown =
    current.count && providers.length > 1
      ? providers.map(({ id, values }) => ({
          id,
          text:
            providerName(id) +
            " " +
            (values[index] === undefined ? "No report" : format(values[index])),
        }))
      : [];
  const x = (100 * index) / (bins.length - 1);
  return (
    <figure className="usage-chart">
      <figcaption>
        {hourly ? "Hourly" : "Daily"} {cost ? "cost" : "tokens"}
      </figcaption>
      <div className="usage-plot">
        <div className="usage-ticks" aria-hidden="true">
          {[3, 2, 1, 0].map((n) => (
            <span key={n}>{cost ? format(n * step) : compact.format(n * step)}</span>
          ))}
        </div>
        <div className="usage-lines">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {lines.map(
              ({ id, area, color, gradientId }) =>
                area && (
                  <g key={id}>
                    <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                      <stop stopColor={color} stopOpacity="0.14" />
                      <stop offset="1" stopColor={color} stopOpacity="0.015" />
                    </linearGradient>
                    <path d={area} fill={`url(#${gradientId})`} />
                  </g>
                ),
            )}
            {lines.map(
              ({ id, path, color }) =>
                path && (
                  <path
                    key={id}
                    d={path}
                    stroke={color}
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                    fill="none"
                  />
                ),
            )}
          </svg>
          {lines.map(
            ({ id, single, color }) =>
              single && (
                <span
                  key={id}
                  aria-hidden
                  className="usage-single"
                  style={{ left: single.x + "%", top: single.y + "%", background: color }}
                />
              ),
          )}
          <input
            type="range"
            aria-label="Explore usage by time"
            aria-valuetext={[detail, ...breakdown.map(({ text }) => text)].join(", ")}
            min={0}
            max={bins.length - 1}
            value={index}
            onChange={(event) => setSelected(event.target.valueAsNumber)}
            onPointerMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              const offset = (event.clientX - rect.left) / rect.width;
              setSelected(Math.round(Math.max(0, Math.min(1, offset)) * (bins.length - 1)));
            }}
            onPointerLeave={(event) => {
              if (!event.currentTarget.matches(":focus-visible")) setSelected(undefined);
            }}
            onBlur={() => setSelected(undefined)}
          />
          <div className="usage-cursor" style={{ left: x + "%" }}>
            <output style={{ transform: `translateX(-${x}%)` }}>
              {detail}
              {breakdown.map(({ id, text }) => (
                <span key={id} style={{ color: providerColor(id) }}>
                  {text}
                </span>
              ))}
            </output>
          </div>
        </div>
        <div className="usage-axis">
          {[0, Math.floor(bins.length / 2), bins.length - 1].map((i) => (
            <span key={i}>{label.format(bins[i]!.date)}</span>
          ))}
        </div>
      </div>
    </figure>
  );
}
