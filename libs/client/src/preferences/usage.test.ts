import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { UsageRecord } from "../chat/history.ts";
import { aggregate, period, tokens } from "./aggregate.ts";

const now = +new Date(2026, 11, 17, 14, 15);
const row: UsageRecord = {
  id: "turn",
  time: now,
  threadId: "a",
  provider: "claude",
  workspace: "app",
};

test("A missing count stays unknown. An explicit total wins over the parts.", () => {
  assert.equal(tokens(row), undefined);
  assert.equal(tokens({ ...row, inputTokens: 40 }), undefined);
  assert.equal(tokens({ ...row, inputTokens: 40, outputTokens: 0 }), 40);
  assert.equal(tokens({ ...row, inputTokens: 40, outputTokens: 3, totalTokens: 99 }), 99);
  assert.equal(tokens({ ...row, totalTokens: 0 }), 0);
});

test("Only reports within the selected period contribute, including its endpoints", () => {
  for (const range of ["24h", "7d", "30d", "90d"] as const) {
    const { start } = period(range, now);
    const records: UsageRecord[] = [start - 1, start, now, now + 1].map((time) => ({
      ...row,
      time,
      totalTokens: 20,
    }));
    records.push({ ...row, threadId: "b" });
    const result = aggregate(records, range, now, "tokens", "");
    assert.equal(result.turns, 3);
    assert.equal(result.reported, 2);
    assert.equal(result.total, 40);
    assert.equal(result.bins[0]?.value, 20);
    assert.equal(result.bins.at(-1)?.value, 20);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0]?.value, 40);
  }
});

test("Calendar-day buckets survive spring and autumn clock changes", () => {
  for (const date of [new Date(2026, 2, 30), new Date(2026, 9, 26)]) {
    const { dates, index } = period("7d", +date);
    dates.forEach((day, i) => assert.equal(index(+day), i));
  }
});

test("Cost totals are per currency and distinguish unreported cost from free turns", () => {
  const records = [
    { ...row, cost: { currency: "USD", amount: 0.01 } },
    { ...row, cost: { currency: "EUR", amount: 0.33 } },
    { ...row, cost: { currency: "USD", amount: 0 } },
    row,
  ];
  const dollars = aggregate(records, "30d", now, "cost", "USD");
  assert.equal(dollars.total, 0.01);
  assert.equal(dollars.reported, 2);
  assert.equal(dollars.turns, 4);
  assert.equal(aggregate(records, "30d", now, "cost", "EUR").total, 0.33);
});

test("Provider lines and thread counts use only reports for the selected metric", () => {
  const records = [
    { ...row, totalTokens: 5 },
    { ...row, totalTokens: 10, time: now - 86_400_000 },
    { ...row, provider: "codex", threadId: "b", totalTokens: 7 },
    { ...row, provider: "other", threadId: "c" },
  ];
  const { providers, bins } = aggregate(records, "7d", now, "tokens", "");
  assert.deepEqual(
    providers.map((p) => [p.id, p.total, p.threads.size]),
    [
      ["claude", 15, 1],
      ["codex", 7, 1],
    ],
  );
  assert.deepEqual(providers[0]?.values.slice(-2), [10, 5]);
  assert.deepEqual(providers[1]?.values.slice(-2), [undefined, 7]);
  bins.forEach((bin, i) =>
    assert.equal(
      bin.value,
      providers.reduce((sum, p) => sum + (p.values[i] ?? 0), 0),
    ),
  );
});

test("Context shows each thread's latest reported window instead of summing snapshots", () => {
  const records = [
    { ...row, used: 45, size: 100 },
    { ...row, time: now - 1000, used: 96, size: 100 },
    { ...row, threadId: "b", used: 0, size: 400 },
    { ...row, threadId: "c", used: 1, size: 0 },
    { ...row, threadId: "d", used: 0 },
  ];
  const result = aggregate(records, "7d", now, "limits", "");
  assert.deepEqual(
    result.rows.map((item) => item.value),
    [0.45, 0],
  );
});
