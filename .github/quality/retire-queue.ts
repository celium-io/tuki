import { execFileSync } from "node:child_process";

// A requeue can reuse a branch name. Snapshot candidate IDs before checking
// the ref, so a replacement created after the check can never be cancelled.
export function retireQueue(ref: string, api: (path: string, method: "GET" | "POST") => string) {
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
  if (!pending.length) return;
  const refs: unknown = JSON.parse(api("git/matching-refs/heads/" + ref, "GET"));
  if (!Array.isArray(refs) || refs.length !== 0) return;
  let failure: unknown;
  for (const run of pending) {
    const endpoint = "actions/runs/" + run.id;
    try {
      api(endpoint + "/cancel", "POST");
    } catch (error) {
      // GitHub can reject cancellation if the job finished after the snapshot.
      try {
        if (JSON.parse(api(endpoint, "GET")).status === "completed") continue;
      } catch {
        // Keep the original failure if the status cannot be confirmed.
      }
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

if (import.meta.main)
  retireQueue(process.env.DELETED_REF ?? "", (path, method) =>
    execFileSync("gh", ["api", "--method", method, "repos/{owner}/{repo}/" + path], {
      encoding: "utf8",
    }),
  );
