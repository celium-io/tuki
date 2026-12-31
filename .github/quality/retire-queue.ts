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
  for (const run of pending) api("actions/runs/" + run.id + "/cancel", "POST");
}

if (import.meta.main)
  retireQueue(process.env.DELETED_REF ?? "", (path, method) =>
    execFileSync("gh", ["api", "--method", method, "repos/{owner}/{repo}/" + path], {
      encoding: "utf8",
    }),
  );
