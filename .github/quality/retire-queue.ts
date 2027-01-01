import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

type Api = (path: string, method: "GET" | "POST") => string;

function deleted(ref: string, api: Api) {
  const refs: unknown = JSON.parse(api("git/matching-refs/heads/" + ref, "GET"));
  return Array.isArray(refs) && refs.length === 0;
}

function cancel(id: number, action: "cancel" | "force-cancel", api: Api) {
  const endpoint = "actions/runs/" + id;
  try {
    api(endpoint + "/" + action, "POST");
    return true;
  } catch (error) {
    try {
      if (JSON.parse(api(endpoint, "GET")).status === "completed") return false;
    } catch {
      // Keep the original failure if the status cannot be confirmed.
    }
    throw error;
  }
}

// A requeue can reuse a branch name. Snapshot candidate IDs before checking
// the ref, so a replacement created after the check can never be cancelled.
export async function retireQueue(ref: string, api: Api, wait = () => delay(5000)) {
  if (!/^gh-readonly-queue\/main\/pr-\d+-[a-f0-9]+$/.test(ref)) return;
  const path =
    "actions/workflows/quality.yml/runs?event=merge_group&branch=" + encodeURIComponent(ref);
  const { workflow_runs } = JSON.parse(api(path, "GET")) as {
    workflow_runs: { id: number; head_branch: string; event: string; status: string }[];
  };
  const pending = workflow_runs.filter(
    (run) =>
      run.event === "merge_group" &&
      run.head_branch === ref &&
      Number.isSafeInteger(run.id) &&
      run.status !== "completed",
  );
  if (!pending.length || !deleted(ref, api)) return;
  const accepted: number[] = [];
  let failure: unknown;
  for (const run of pending) {
    try {
      if (cancel(run.id, "cancel", api)) accepted.push(run.id);
    } catch (error) {
      failure ??= error;
    }
  }
  if (accepted.length) await wait();
  for (const id of accepted) {
    try {
      retireGate(ref, id, api);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

function retireGate(ref: string, id: number, api: Api) {
  const { jobs, total_count } = JSON.parse(
    api("actions/runs/" + id + "/jobs?per_page=100", "GET"),
  ) as {
    jobs: { name: string; status: string; conclusion: string | null }[];
    total_count: number;
  };
  if (jobs.length !== total_count || !jobs.some((job) => job.conclusion === "cancelled")) return;
  const pending = jobs.filter((job) => job.status !== "completed");
  if (pending.length !== 1 || pending[0]!.name !== "merge-ready" || pending[0]!.status !== "queued")
    return;
  if (deleted(ref, api)) cancel(id, "force-cancel", api);
}

if (import.meta.main) {
  const api: Api = (path, method) =>
    execFileSync("gh", ["api", "--method", method, "repos/{owner}/{repo}/" + path], {
      encoding: "utf8",
    });
  const ref = process.env.DELETED_REF ?? "";
  await retireQueue(ref, api);
}
