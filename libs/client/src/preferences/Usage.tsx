import { ChevronDown, RefreshCw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LimitMeter, LimitSnapshot } from "@tuki/protocol";
import { readings, ranges, type Range } from "./aggregate";
import { useAgents, useProviderColor, useProviderName } from "../agents/agents";
import { percent, UsageChart } from "./UsageChart";
import "./usage.css";

const duration = { "24h": "24h", "7d": "7 days", "30d": "30 days", "90d": "90 days" };
const timestamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
interface UsageProps {
  records: LimitSnapshot[];
  onClose: () => void;
  onRefresh: () => void;
  loading?: boolean;
  error?: boolean;
}

function resetLabel(reset: string | null, now: number) {
  const time = reset ? Date.parse(reset) : NaN;
  if (!Number.isFinite(time)) return "Reset time unavailable";
  const minutes = Math.ceil((time - now) / 60000);
  if (minutes <= 0) return "Reset due · Awaiting update";
  const hours = Math.floor(minutes / 60);
  const left =
    hours >= 24
      ? Math.floor(hours / 24) + "d " + (hours % 24) + "h"
      : (hours ? hours + "h " : "") + (minutes % 60) + "m";
  return "Resets in " + left + " · " + timestamp.format(time);
}

function meterValue(m: LimitMeter) {
  if (m.percent !== null) return percent(m.percent) + " used";
  if (m.remaining !== null)
    return [m.remaining.toLocaleString(), m.unit, "left"].filter(Boolean).join(" ");
  if (m.status === "exhausted") return "Limit reached";
  if (m.status === "unavailable") return "Unavailable";
  return "Limit unknown";
}

function key(meter: LimitMeter) {
  return JSON.stringify([meter.pool, meter.id]);
}

function AccountLimits({
  records,
  color,
  now,
  range,
  onRange,
}: {
  records: LimitSnapshot[];
  color: string;
  now: number;
  range: Range;
  onRange: (range: Range) => void;
}) {
  const [selected, select] = useState("");
  const reported = records.filter((row) => row.meters.length > 0);
  const latest = reported.at(-1);
  const stale = latest !== records.at(-1);
  const meters = latest?.meters ?? [];
  const numeric = meters.filter((m) => m.percent !== null);
  const meter = numeric.find((m) => key(m) === selected) ?? numeric[0];
  if (!meters.length)
    return (
      <div className="usage-empty">
        <h2>Limits unavailable</h2>
        <p>No account limits reported. Check sign-in and usage in the agent account.</p>
      </div>
    );
  return (
    <>
      {stale && <p role="status">Limits unavailable. Showing the last report.</p>}
      <div className="usage-meters">
        {meters.map((m) => (
          <section key={key(m)}>
            <div className="usage-row">
              <h2 dir="auto">{m.label}</h2>
              <strong>{meterValue(m)}</strong>
            </div>
            {m.percent !== null && (
              <div className="usage-track" aria-hidden="true">
                <div style={{ background: color, width: Math.min(100, m.percent) + "%" }} />
              </div>
            )}
            {m.status !== "unavailable" && (
              <p>
                {m.status === "exhausted" &&
                  (m.percent !== null || m.remaining !== null) &&
                  "Limit reached · "}
                {m.status === "warning" && "Near limit · "}
                {resetLabel(m.resetsAt, now)}
              </p>
            )}
          </section>
        ))}
      </div>
      {meter && (
        <figure>
          <div className="usage-row">
            <label className="usage-filter">
              <span dir="auto">{meter.label}</span>
              {numeric.length > 1 && (
                <>
                  <ChevronDown aria-hidden />
                  <select
                    aria-label="Limit history"
                    value={key(meter)}
                    onChange={(e) => select(e.target.value)}
                  >
                    {numeric.map((m) => (
                      <option key={key(m)} value={key(m)}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </label>
            <div className="usage-switch" role="radiogroup" aria-label="Date range">
              {ranges.map((value) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="range"
                    checked={range === value}
                    onChange={() => onRange(value)}
                  />
                  {duration[value]}
                </label>
              ))}
            </div>
          </div>
          <UsageChart
            key={range + key(meter)}
            bins={readings(reported, meter, range, now)}
            color={color}
          />
        </figure>
      )}
      {latest && <p>Last report · {timestamp.format(latest.time)}</p>}
    </>
  );
}

export function Usage({ records, onRefresh, onClose, loading, error }: UsageProps) {
  const providerName = useProviderName();
  const providerColor = useProviderColor();
  const agents = useAgents((s) => s.all);
  const dialog = useRef<HTMLDialogElement>(null);
  const [range, setRange] = useState<Range>("7d");
  const [selected, select] = useState("");
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.defaultPrevented || event.isComposing) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey) {
        const next = ranges[Number(event.code.replace("Digit", "")) - 1];
        if (next) {
          event.preventDefault();
          setRange(next);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  const providers = [
    ...new Set([
      ...records.map((r) => r.provider),
      ...agents.filter((a) => a.enabled).map((a) => a.id),
    ]),
  ];
  const provider = providers.includes(selected)
    ? selected
    : (providers.find((id) => records.findLast((r) => r.provider === id)?.meters.length) ??
      providers[0]);
  const color = provider ? providerColor(provider) : "var(--fg)";
  const history = records.filter((r) => r.provider === provider);
  return (
    <dialog className="usage" ref={dialog} aria-labelledby="usage-heading" onCancel={onClose}>
      <header className="usage-header">
        <div className="usage-breadcrumbs">
          <h1 id="usage-heading" tabIndex={-1}>
            Usage
          </h1>
          {provider && (
            <>
              <span>/</span>
              <label className="usage-filter">
                <i style={{ background: color }} />
                <span dir="auto">{providerName(provider)}</span>
                <ChevronDown aria-hidden />
                <select
                  aria-label="Provider account"
                  value={provider}
                  onChange={(e) => select(e.target.value)}
                >
                  {providers.map((id) => (
                    <option key={id} value={id}>
                      {providerName(id)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>
        <div className="usage-actions">
          <button
            aria-label="Refresh usage"
            title="Refresh usage"
            disabled={loading}
            onClick={onRefresh}
          >
            <RefreshCw />
          </button>
          <button aria-label="Close usage" title="Close usage (Esc)" onClick={onClose}>
            <X />
          </button>
        </div>
      </header>
      <main className="usage-scroll" aria-busy={loading}>
        <div className="usage-content">
          {error && <p role="alert">Couldn’t load the latest limits. Refresh to try again.</p>}
          {loading && !records.length ? (
            <p role="status">Loading limits…</p>
          ) : error && !records.length ? null : (
            <AccountLimits
              key={provider}
              records={history}
              color={color}
              now={Math.max(now, history.at(-1)?.time ?? 0)}
              range={range}
              onRange={setRange}
            />
          )}
        </div>
      </main>
    </dialog>
  );
}
