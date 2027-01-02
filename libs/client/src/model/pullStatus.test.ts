import assert from "node:assert/strict";
import { test } from "node:test";
import type { GithubLink } from "@tuki/protocol";
import { pullStatus } from "./pullStatus.ts";

const link: GithubLink = {
  id: "12",
  repo: "example/project",
  title: "Fix search",
  kind: "pull",
  watching: true,
  revision: "one",
  status: "open",
};

test("only confirmed readiness earns a checkmark and a failed pull takes priority", () => {
  assert.equal(pullStatus([{ ...link, kind: "issue" }]), undefined);
  assert.equal(pullStatus([{ ...link, status: "checks passed" }])?.state, "open");
  assert.equal(pullStatus([{ ...link, status: "1 failed" }])?.state, "failed");
  const ready: GithubLink = {
    ...link,
    status: "checks passed",
    pullStatus: { failed: false, ready: true, review: "APPROVED" },
  };
  assert.equal(pullStatus([ready])?.state, "ready");
  assert.equal(pullStatus([{ ...link, status: "merged" }])?.state, "merged");
  assert.equal(pullStatus([{ ...link, status: "closed" }])?.state, "closed");
  const blocked: GithubLink = {
    ...link,
    id: "14",
    status: "1 failed",
    pullStatus: { failed: true, ready: false, review: "CHANGES_REQUESTED" },
  };
  assert.deepEqual(pullStatus([ready, blocked, { ...link, id: "15", status: "merged" }]), {
    state: "failed",
    label: "Pull request example/project#14 · 1 failed · changes requested · +2 more",
  });
  assert.equal(
    pullStatus([
      { ...link, pullStatus: { failed: false, ready: false, review: "REVIEW_REQUIRED" } },
    ])?.state,
    "review",
  );
});
