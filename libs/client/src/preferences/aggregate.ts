import type { UsageRecord } from "../chat/history";

export const ranges = ["24h", "7d", "30d", "90d"] as const;
export type Range = (typeof ranges)[number];
export type Metric = "tokens" | "cost" | "limits";
const hour = 3_600_000;

export function period(range: Range, now: number) {
  const count = parseInt(range, 10);
  const hourly = range === "24h";
  const dates = Array.from({ length: count }, (_, index) => {
    if (hourly) return new Date(now - (count - index) * hour);
    const day = new Date(now);
    day.setDate(day.getDate() + index - count + 1);
    day.setHours(0, 0, 0, 0);
    return day;
  });
  const start = +dates[0]!;
  const index = (time: number) => {
    if (hourly) return Math.min(count - 1, Math.floor((time - start) / hour));
    const date = new Date(time);
    date.setHours(0, 0, 0, 0);
    // A calendar day can have 23 or 25 hours.
    return Math.round((+date - start) / (24 * hour));
  };
  return { dates, start, index };
}

export function tokens(record: UsageRecord) {
  const { totalTokens, inputTokens, outputTokens } = record;
  if (totalTokens !== undefined) return totalTokens;
  if (inputTokens !== undefined && outputTokens !== undefined) return inputTokens + outputTokens;
}

export function aggregate(
  records: UsageRecord[],
  range: Range,
  now: number,
  metric: Metric,
  currency: string,
) {
  const { dates, index, start } = period(range, now);
  const bins = dates.map((date) => ({ date, value: 0, count: 0 }));
  const providers = new Map<
    string,
    { id: string; total: number; values: (number | undefined)[]; threads: Set<string> }
  >();
  const threads = new Map<string, { latest: UsageRecord; value: number; count: number }>();
  let total = 0;
  let reported = 0;
  let turns = 0;
  for (const row of records) {
    if (row.time < start || row.time > now) continue;
    turns++;
    if (metric === "limits") {
      if (row.used === undefined || !row.size) continue;
      const prior = threads.get(row.threadId);
      if (!prior || row.time >= prior.latest.time) {
        threads.set(row.threadId, {
          latest: row,
          value: row.used / row.size,
          count: 1,
        });
      }
      continue;
    }
    const value =
      metric === "tokens"
        ? tokens(row)
        : row.cost?.currency === currency
          ? row.cost.amount
          : undefined;
    if (value === undefined) continue;
    const slot = index(row.time);
    const bin = bins[slot]!;
    bin.count++;
    bin.value += value;
    let provider = providers.get(row.provider);
    if (!provider) {
      provider = {
        id: row.provider,
        total: 0,
        values: dates.map(() => undefined),
        threads: new Set(),
      };
      providers.set(row.provider, provider);
    }
    provider.values[slot] = (provider.values[slot] ?? 0) + value;
    provider.total += value;
    provider.threads.add(row.threadId);
    const thread = threads.get(row.threadId) ?? {
      latest: row,
      value: 0,
      count: 0,
    };
    if (thread.latest.time < row.time) thread.latest = row;
    thread.count++;
    thread.value += value;
    threads.set(row.threadId, thread);
    total += value;
    reported++;
  }
  return {
    bins,
    providers: [...providers.values()].sort((a, b) => b.total - a.total),
    reported,
    turns,
    total,
    rows: [...threads.values()].sort((a, b) => b.value - a.value),
  };
}
