import type { GithubLink } from "@tuki/protocol";

// One icon per thread. A merged pull must not hide another pull that needs attention.
const priority = ["failed", "changes", "review", "open", "ready", "merged", "closed"] as const;
type State = (typeof priority)[number];

function state({ status, pullStatus }: GithubLink): State {
  if (status === "merged" || status === "closed") return status;
  // Earlier hosts stored only the failure count. Never infer readiness from text.
  if (pullStatus?.failed || (!pullStatus && /^[1-9]\d* failed$/.test(status))) return "failed";
  if (pullStatus?.review === "CHANGES_REQUESTED") return "changes";
  if (pullStatus?.review === "REVIEW_REQUIRED") return "review";
  return pullStatus?.ready ? "ready" : "open";
}

const reviews = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes requested",
  REVIEW_REQUIRED: "review required",
};

export function pullStatus(links?: GithubLink[]) {
  let primary: GithubLink | undefined;
  let count = 0;
  for (const link of links ?? []) {
    if (link.kind !== "pull") continue;
    count++;
    if (!primary || priority.indexOf(state(link)) < priority.indexOf(state(primary)))
      primary = link;
  }
  if (!primary) return;
  const { repo, id, status, pullStatus } = primary;
  const details = [status];
  if (pullStatus?.review) details.push(reviews[pullStatus.review]);
  if (pullStatus?.ready) details.push("ready to merge");
  if (count > 1) details.push(`+${count - 1} more`);
  return { state: state(primary), label: `Pull request ${repo}#${id} · ${details.join(" · ")}` };
}
