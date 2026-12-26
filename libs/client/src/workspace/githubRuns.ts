import type { GithubRun } from "@tuki/protocol";

export function runDuration(seconds: number) {
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? minutes + "m " + (seconds % 60) + "s"
    : Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
}

export function runState(state: string) {
  switch (state) {
    case "success":
      return "Passed";
    case "failure":
      return "Failed";
    case "waiting":
      return "Blocked (waiting)";
    case "action_required":
      return "Blocked (action required)";
    case "in_progress":
      return "Running";
    default:
      return state.slice(0, 1).toUpperCase() + state.slice(1).replaceAll("_", " ");
  }
}

// GitHub returns each run once with its latest attempt. Only decisive outcomes count.
export function runSummary(runs: Pick<GithubRun, "state">[]) {
  const passed = runs.filter((run) => run.state === "success").length;
  const failed = runs.filter((run) => run.state === "failure" || run.state === "timed_out").length;
  const total = passed + failed;
  if (!total) return "No pass or fail results on this page";
  return (
    Math.round((passed / total) * 100) +
    "% pass rate · " +
    passed +
    " passed, " +
    failed +
    " failed"
  );
}

export function failurePercent(rate: number) {
  if (rate > 0 && rate < 0.1) return "<0.1%";
  if (rate < 100 && rate > 99.9) return ">99.9%";
  return Number(rate.toFixed(1)) + "%";
}

export function rateChange(delta: number) {
  if (!delta) return "No change in failure rate";
  const magnitude = Math.abs(delta);
  const value = Number(magnitude.toFixed(1));
  return (
    "Failure rate " +
    (delta > 0 ? "up " : "down ") +
    (magnitude < 0.1 ? "less than 0.1" : value) +
    (value === 1 ? " percentage point" : " percentage points")
  );
}
