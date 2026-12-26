import { ChartNoAxesColumn, ChevronDown, RefreshCw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { basename, type Thread, type UsageRecord } from "../chat/history";
import { aggregate, period, ranges, type Metric, type Range } from "./aggregate";
import { useProjectLabel } from "./store";
import { useChats } from "../chat/state";
import { useAgents, useProviderColor, useProviderName } from "../agents/agents";
import { day, hour, UsageChart } from "./UsageChart";
import "./usage.css";

const metrics = { cost: "Cost", tokens: "Tokens", limits: "Limits" } as const;
const duration = { "24h": "Past 24h", "7d": "7 days", "30d": "30 days", "90d": "90 days" };
const number = new Intl.NumberFormat();
const amount = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});
const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const tokenFields = [
  ["inputTokens", "Input"],
  ["cachedReadTokens", "Cache reads"],
  ["cachedWriteTokens", "Cache writes"],
  ["outputTokens", "Output"],
  ["thoughtTokens", "Reasoning"],
] as const;

interface UsageProps {
  records: UsageRecord[];
  threads: Record<string, Thread>;
  onThread: (id: string) => void;
  onClose: () => void;
  onRefresh: () => void;
  loading?: boolean;
  error?: boolean;
}

function Filter({
  name,
  value,
  label,
  onChange,
  children,
}: {
  name: string;
  value: string;
  label: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="usage-filter">
      <span dir="auto">{label}</span>
      <ChevronDown aria-hidden="true" />
      <select
        aria-label={name}
        title={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </label>
  );
}

function Totals({ records }: { records: UsageRecord[] }) {
  const totals = tokenFields.flatMap(([key, label]) => {
    let total: number | undefined;
    for (const row of records) {
      if (row[key] != null) total = (total ?? 0) + row[key];
    }
    return total === undefined ? [] : [{ label, total }];
  });
  if (!totals.length) return null;
  return (
    <section>
      <h2>Totals</h2>
      <dl className="usage-totals">
        {totals.map(({ label, total }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{number.format(total)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

type Summary = ReturnType<typeof aggregate>;
function Breakdown({
  projectName,
  result,
  metric,
  threads,
  onThread,
  format,
}: Pick<UsageProps, "threads" | "onThread"> & {
  projectName: (root: string) => string;
  result: Summary;
  metric: Metric;
  format: (value: number) => string;
}) {
  const providerColor = useProviderColor();
  const providerName = useProviderName();
  const [byTime, setByTime] = useState(false);
  const [page, setPage] = useState(1);
  const context = metric === "limits";
  const hourly = result.bins.length === 24;
  const interval = hourly ? "Hour" : "Day";
  const rows = byTime && !context ? result.bins.filter((bin) => bin.count).reverse() : result.rows;
  return (
    <section>
      <div className="usage-section-head">
        <h2>{context ? "Context limits" : "Breakdown"}</h2>
        {!context && (
          <div className="usage-switch" role="group" aria-label="Breakdown">
            <button aria-pressed={!byTime} onClick={() => setByTime(false)}>
              Thread
            </button>
            <button aria-pressed={byTime} onClick={() => setByTime(true)}>
              {interval}
            </button>
          </div>
        )}
      </div>
      {context && (
        <p>
          Latest reported context window per thread. Subscription limits and reset times are
          unavailable here.
        </p>
      )}
      <table className="usage-table">
        <thead>
          <tr>
            <th>#</th>
            <th>{byTime && !context ? interval : "Thread"}</th>
            <th>{context ? "Context used" : metrics[metric]}</th>
            <th>{context ? "Used" : "Share"}</th>
            {!context && <th>Reports</th>}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, page * 12).map((row, i) => {
            const latest = "latest" in row ? row.latest : undefined;
            const share = context ? row.value : result.total ? row.value / result.total : undefined;
            const color = latest ? providerColor(latest.provider) : "var(--fg)";
            return (
              <tr key={"date" in row ? +row.date : row.latest.threadId}>
                <td>{i + 1}</td>
                <td>
                  {latest && (
                    <div className="usage-thread">
                      <i style={{ background: color }} />
                      <button
                        dir="auto"
                        onClick={() => onThread(latest.threadId)}
                        disabled={!threads[latest.threadId]}
                        title={
                          providerName(latest.provider) +
                          " · " +
                          projectName(latest.workspace) +
                          " · " +
                          day.format(latest.time)
                        }
                      >
                        {threads[latest.threadId]?.title ?? "Unknown thread"}
                      </button>
                      <small>
                        {projectName(latest.workspace)} · <time>{day.format(latest.time)}</time>
                      </small>
                    </div>
                  )}
                  {"date" in row && (hourly ? hour : day).format(row.date)}
                  {context ? (
                    <progress aria-label="Context used" value={Math.min(1, row.value)} max={1} />
                  ) : (
                    <div className="usage-share">
                      <div style={{ width: (share ?? 0) * 100 + "%", background: color }} />
                    </div>
                  )}
                </td>
                <td>
                  {context && latest
                    ? number.format(latest.used!) + " / " + number.format(latest.size!)
                    : format(row.value)}
                </td>
                <td>{share === undefined ? "—" : percent.format(share)}</td>
                {!context && <td>{row.count}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length > page * 12 && (
        <button className="usage-more" onClick={() => setPage(page + 1)}>
          Show more {byTime && !context ? "periods" : "threads"}
        </button>
      )}
    </section>
  );
}

export function Usage({
  records: reports,
  threads,
  onThread,
  onClose,
  onRefresh,
  loading,
  error,
}: UsageProps) {
  const providerName = useProviderName();
  const providerColor = useProviderColor();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const folders = useChats((state) => state.projectFolders);
  const label = useProjectLabel();
  const managed = new Set(
    folders?.filter((folder) => folder.kind === "managed").map((folder) => folder.root),
  );
  const projectName = (root: string) => (managed.has(root) ? label(root) : basename(root));
  const scratch = new Set(
    folders?.filter((folder) => folder.kind === "scratch").map((folder) => folder.root),
  );
  // Only project the display and filter key. Navigation still uses the original thread ID.
  const records = reports.map((row) =>
    scratch.has(row.workspace) ? { ...row, workspace: "No Project" } : row,
  );
  const agents = useAgents((state) => state.all);
  const [range, setRange] = useState<Range>("7d");
  const [provider, setProvider] = useState("");
  const [selected, setProject] = useState("");
  const [metric, setMetric] = useState<Metric>("tokens");
  const [preferredCurrency, setCurrency] = useState("");
  const [time, setTime] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now()), 60_000);
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey) {
        const selected = ranges[Number(event.code.replace("Digit", "")) - 1];
        if (event.shiftKey && selected) {
          event.preventDefault();
          setRange(selected);
        }
      } else if (!(event.target instanceof HTMLSelectElement)) {
        if (event.key === "t") setMetric("tokens");
        if (event.key === "c") setMetric("cost");
        if (event.key === "l") setMetric("limits");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const now = Math.max(time, records.at(-1)?.time ?? 0);
  const { start } = period(range, now);
  const projects = [...new Set(records.map((row) => row.workspace))].sort();
  const project = projects.includes(selected) ? selected : "";
  const filtered = records.filter(
    (row) =>
      row.time >= start &&
      row.time <= now &&
      (!project || row.workspace === project) &&
      (!provider || row.provider === provider),
  );
  const currencies = [...new Set(filtered.flatMap((row) => (row.cost ? [row.cost.currency] : [])))];
  const currency = currencies.includes(preferredCurrency)
    ? preferredCurrency
    : (currencies[0] ?? "");
  const result = aggregate(filtered, range, now, metric, currency);
  const context = metric === "limits";
  const format = (value: number) =>
    metric === "cost" ? currency + " " + amount.format(value) : number.format(value);

  const cost = metric === "cost";
  const providers = [...new Set([...agents.map((a) => a.id), ...records.map((r) => r.provider)])];
  return (
    <dialog className="usage" ref={dialog} aria-labelledby="usage-heading" onCancel={onClose}>
      <header className="usage-header">
        <div className="usage-breadcrumbs">
          <h1 id="usage-heading" tabIndex={-1}>
            Usage
          </h1>
          <span>/</span>
          <Filter
            name="Project"
            label={project ? projectName(project) : "All projects"}
            value={project}
            onChange={setProject}
          >
            <option value="">All projects</option>
            {projects.map((path) => (
              <option key={path} value={path}>
                {managed.has(path) ? label(path) : path}
              </option>
            ))}
          </Filter>
          <span>/</span>
          <Filter
            name="Provider"
            label={provider ? providerName(provider) : "All providers"}
            value={provider}
            onChange={setProvider}
          >
            <option value="">All providers</option>
            {providers.map((id) => (
              <option key={id} value={id}>
                {providerName(id)}
              </option>
            ))}
          </Filter>
        </div>
        <div className="usage-controls">
          <div className="usage-switch" role="radiogroup" aria-label="Date range">
            {ranges.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="range"
                  checked={range === value}
                  onChange={() => setRange(value)}
                />
                {duration[value]}
              </label>
            ))}
          </div>
          <div className="usage-switch" role="group" aria-label="Usage metric">
            {(["cost", "tokens", "limits"] as const).map((id) => (
              <button key={id} aria-pressed={metric === id} onClick={() => setMetric(id)}>
                {metrics[id]}
              </button>
            ))}
          </div>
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
          {error && <p role="alert">Couldn’t load the latest usage. Refresh to try again.</p>}
          {loading && !records.length ? (
            <p role="status">Loading usage…</p>
          ) : error && !records.length ? null : (
            <>
              {!context && result.reported > 0 && (
                <div className="usage-overview">
                  <div>
                    <div className="usage-total prefs-counts">
                      <strong>{format(result.total)}</strong>
                      {cost && currencies.length > 1 && (
                        <Filter
                          name="Currency"
                          value={currency}
                          onChange={setCurrency}
                          label={currency}
                        >
                          {currencies.map((code) => (
                            <option key={code}>{code}</option>
                          ))}
                        </Filter>
                      )}
                    </div>
                    <p>
                      {result.rows.length} {result.rows.length === 1 ? "thread" : "threads"} ·{" "}
                      {cost ? "Reported cost" : "Total tokens"}
                    </p>
                    {result.providers.map(({ id, total, threads: group }) => (
                      <div className="usage-provider" key={id}>
                        <div>
                          <i style={{ background: providerColor(id) }} />
                          <span>{providerName(id)}</span>
                          <small>
                            {group.size} {group.size === 1 ? "thread" : "threads"}
                          </small>
                          <strong>{format(total)}</strong>
                        </div>
                        {!!result.total && (
                          <p>
                            {percent.format(total / result.total)} of {cost ? "cost" : "tokens"}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                  <UsageChart
                    key={range}
                    bins={result.bins}
                    providers={result.providers}
                    format={format}
                    cost={cost}
                  />
                </div>
              )}
              {!context && (
                <Totals
                  records={
                    cost ? filtered.filter((row) => row.cost?.currency === currency) : filtered
                  }
                />
              )}
              {!result.rows.length ? (
                <div className="usage-empty" role="status">
                  <ChartNoAxesColumn />
                  <strong>
                    {!records.length
                      ? "No usage reports yet"
                      : !filtered.length
                        ? "No reports match these filters"
                        : context
                          ? "Context size unavailable"
                          : metric === "cost"
                            ? "No costs reported"
                            : "No token totals reported"}
                  </strong>
                  <p>
                    {!records.length
                      ? "Usage appears when an agent reports it after a turn."
                      : !filtered.length
                        ? "Try another time range, project or agent."
                        : "Some agents omit this information. Missing reports are excluded from totals."}
                  </p>
                </div>
              ) : (
                <Breakdown
                  projectName={projectName}
                  result={result}
                  metric={metric}
                  threads={threads}
                  onThread={onThread}
                  format={format}
                />
              )}
              {!context && !!result.reported && (
                <p className="usage-coverage">
                  {result.reported} of {result.turns} usage reports include{" "}
                  {cost ? "cost in " + currency : "a token total"}.{" "}
                  {cost && "Reported costs may be estimates. "}Times use your local clock.
                </p>
              )}
            </>
          )}
        </div>
      </main>
    </dialog>
  );
}
