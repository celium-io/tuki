import assert from "node:assert/strict";
import { test } from "node:test";
import { failurePercent, rateChange, runDuration, runState, runSummary } from "./githubRuns.ts";

test("pass rate counts failures and timeouts but excludes blocked, active and inconclusive runs", () => {
  const excluded = [
    "waiting",
    "action_required",
    "pending",
    "queued",
    "requested",
    "in_progress",
    "cancelled",
    "skipped",
    "neutral",
    "unknown",
  ].map((state) => ({ state }));
  assert.equal(runSummary(excluded), "No pass or fail results on this page");
  assert.equal(runSummary([{ state: "timed_out" }]), "0% pass rate · 0 passed, 1 failed");
  assert.equal(
    runSummary([...excluded, { state: "success" }, { state: "failure" }, { state: "timed_out" }]),
    "33% pass rate · 1 passed, 2 failed",
  );
});

test("history distinguishes a stopped run from a skipped or blocked run and retains zero durations", () => {
  assert.deepEqual(
    ["cancelled", "skipped", "action_required", "waiting", "in_progress", "timed_out"].map(
      runState,
    ),
    [
      "Cancelled",
      "Skipped",
      "Blocked (action required)",
      "Blocked (waiting)",
      "Running",
      "Timed out",
    ],
  );
  assert.deepEqual([0, 59, 60, 83, 3720].map(runDuration), [
    "0s",
    "59s",
    "1m 0s",
    "1m 23s",
    "1h 2m",
  ]);
});

test("rounding does not turn small failure rates or changes into zero", () => {
  assert.equal(failurePercent(0), "0%");
  assert.equal(failurePercent(100 / 2001), "<0.1%");
  assert.equal(failurePercent(100 - 100 / 2001), ">99.9%");
  assert.equal(failurePercent(100), "100%");
  assert.equal(rateChange(-100 / 2001), "Failure rate down less than 0.1 percentage points");
  assert.equal(rateChange(1), "Failure rate up 1 percentage point");
  assert.equal(rateChange(0), "No change in failure rate");
});
