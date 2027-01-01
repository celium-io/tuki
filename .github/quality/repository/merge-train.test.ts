import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { taskTemp } from "../clean.ts";
import { admit, gitAt, members, outcome, runTrain, train, type Member } from "../merge-train.ts";

const repo = "demo/project";
const sha = "a".repeat(40);
function source(number = 1, headRefOid = sha) {
  const nodes = ["plan", "verify", "coverage", "mutations", "merge-ready"].map((name) => ({
    name,
    conclusion: name === "mutations" ? "SKIPPED" : "SUCCESS",
    checkSuite: {
      app: { slug: "github-actions" },
      workflowRun: {
        event: "pull_request",
        databaseId: 42,
        workflow: { name: "Quality" },
      },
    },
  }));
  return {
    number,
    title: "fix(chat): preserve draft selection",
    headRefOid,
    state: "OPEN",
    isDraft: false,
    baseRefName: "main",
    headRefName: "work",
    headRepository: { nameWithOwner: repo },
    reviewDecision: null,
    isInMergeQueue: false,
    autoMergeRequest: null,
    commits: {
      nodes: [
        {
          commit: {
            oid: headRefOid,
            statusCheckRollup: {
              state: "SUCCESS",
              contexts: { pageInfo: { hasNextPage: false }, nodes },
            },
          },
        },
      ],
    },
  };
}

test("the train checks titles without a hosted title job and requires all five Quality gates", () => {
  const pin = { number: 1, sha };
  const pr = source();
  assert.deepEqual(admit(repo, pin, pr), pin);
  assert.equal(
    outcome({ ...pr, isDraft: true }, sha, () => false),
    "passed",
  );
  for (const gate of pr.commits.nodes[0]!.commit.statusCheckRollup.contexts.nodes) {
    const partial = source();
    const checks = partial.commits.nodes[0]!.commit.statusCheckRollup.contexts;
    checks.nodes = checks.nodes.filter((check) => check.name !== gate.name);
    assert.throws(() => admit(repo, pin, partial), /Ineligible/);
    assert.equal(
      outcome({ ...partial, isDraft: true }, sha, () => false),
      "waiting",
    );
  }
  pr.title = "Missing type";
  assert.throws(() => admit(repo, pin, pr), /title/);
  assert.throws(() => outcome({ ...pr, isDraft: true }, sha, () => false), /title/);
});

test("publication pins unique, green, independent source PRs before queue admission", () => {
  const pin = { number: 1, sha };
  assert.deepEqual(admit(repo, pin, source()), pin);
  assert.deepEqual(admit(repo, pin, { ...source(), isInMergeQueue: true }, true), pin);
  for (const args of [
    ["1", "2"],
    ["1@" + sha, "1@" + sha],
    ["0", "2"],
    ["--force", "2"],
  ])
    assert.throws(() => members(args, true));
  for (const changes of [
    { isDraft: true },
    { state: "CLOSED" },
    { headRepository: { nameWithOwner: "fork/project" } },
    { baseRefName: "feature" },
    { headRefName: "merge-train/123" },
    { reviewDecision: "CHANGES_REQUESTED" },
    { isInMergeQueue: true },
    { autoMergeRequest: {} },
    { number: 2 },
    { headRefOid: "b".repeat(40) },
  ])
    assert.throws(() => admit(repo, pin, { ...source(), ...changes }));
  for (const mode of [
    "missing",
    "unexpected skip",
    "untrusted",
    "stale",
    "partial",
    "mixed",
    "pending",
  ]) {
    const pr = source();
    const result = pr.commits.nodes[0]!.commit.statusCheckRollup;
    const { nodes, pageInfo } = result.contexts;
    if (mode === "missing") nodes.pop();
    if (mode === "unexpected skip") nodes.find((c) => c.name === "verify")!.conclusion = "SKIPPED";
    if (mode === "untrusted") nodes[0]!.checkSuite.app.slug = "other";
    if (mode === "stale") pr.commits.nodes[0]!.commit.oid = "b".repeat(40);
    if (mode === "partial") pageInfo.hasNextPage = true;
    if (mode === "mixed") nodes[2]!.checkSuite.workflowRun.databaseId++;
    if (mode === "pending") result.state = "PENDING";
    assert.throws(() => admit(repo, pin, pr));
  }
});

test("only confirmed Quality failures split drafts, even when a worker cancelled its run", () => {
  const pr = { ...source(), isDraft: true };
  const result = pr.commits.nodes[0]!.commit.statusCheckRollup;
  const job = result.contexts.nodes.find((c) => c.name === "verify")!;
  assert.equal(
    outcome(pr, sha, () => false),
    "passed",
  );
  result.state = "PENDING";
  assert.equal(
    outcome(pr, sha, () => false),
    "waiting",
  );
  job.conclusion = "CANCELLED";
  result.contexts.nodes.find((c) => c.name === "merge-ready")!.conclusion = "FAILURE";
  assert.throws(() => outcome(pr, sha, () => false), /cancelled/);
  assert.equal(
    outcome(pr, sha, (id) => id === 42),
    "failed",
  );
  job.conclusion = "FAILURE";
  assert.equal(
    outcome(pr, sha, () => false),
    "failed",
  );
  assert.throws(() => outcome(pr, "b".repeat(40), () => true), /changed/);
  assert.throws(() => outcome({ ...pr, isDraft: false }, sha, () => true), /changed/);
});

test("twenty sources use four candidates and only the failing group splits from main", async () => {
  const groups: number[][] = [];
  const separate: number[] = [];
  let revision = 0;
  const failed = await train(
    () => "main" + ++revision,
    members(
      Array.from({ length: 20 }, (_, i) => String(i + 1)),
      false,
    ),
    (head, m) => head + "-" + m.number,
    async ({ head, group }) => {
      const ids = group.map((m) => m.number);
      assert.equal(head, "main" + Math.ceil(ids[0]! / 5) + "-" + ids.join("-"));
      groups.push(ids);
      return ids.includes(8) ? "failed" : "passed";
    },
    (m) => separate.push(m.number),
  );
  assert.equal(failed, 2);
  assert.equal(revision, 4);
  assert.deepEqual(groups, [
    [1, 2, 3, 4, 5],
    [6, 7, 8, 9, 10],
    [6, 7, 8],
    [6, 7],
    [9, 10],
    [11, 12, 13, 14, 15],
    [16, 17, 18, 19, 20],
  ]);
  assert.deepEqual(separate, [8]);
});

test("preview and publication preserve the checkout, skip a conflict and verify the pushed tree", async (t) => {
  using dir = mkdtempDisposableSync(join(taskTemp(), "train-"));
  const { git, combine } = gitAt(dir.path);
  git("init", "-b", "main");
  git("config", "user.name", "Example");
  git("config", "user.email", "dev@example.org");
  git("config", "commit.gpgSign", "false");
  git("commit", "--allow-empty", "-s", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("remote", "add", "origin", dir.path);
  const selected: Member[] = [];
  for (const [i, file] of ["one", "one", "three"].entries()) {
    git("switch", "-C", "work", "main");
    writeFileSync(join(dir.path, file), String(i));
    git("add", file);
    git("commit", "-s", "-m", "change");
    git("update-ref", "refs/pull/" + (i + 1) + "/head", "HEAD");
    selected.push({ number: i + 1, sha: git("rev-parse", "HEAD") });
  }
  git("switch", "main");
  const local = {
    git: (...args: string[]) =>
      args[0] === "remote" ? "https://github.com/" + repo + ".git" : git(...args),
    combine,
  };
  let published = "";
  let branch = "";
  let opened = 0;
  const api = (path: string, body?: object) => {
    if (path === "graphql") {
      assert.match(
        (body as { query: string }).query,
        /pullRequest\(number:\$number\)\s*\{[^}]*\btitle\b/,
      );
      const {
        variables: { number },
      } = body as { variables: { number: number } };
      const pr =
        number === 4
          ? { ...source(4, published), isDraft: true, headRefName: branch }
          : source(number, selected[number - 1]!.sha);
      return { data: { repository: { pullRequest: pr } } };
    }
    if (path === "repos/" + repo + "/pulls?state=all&head=" + encodeURIComponent("demo:" + branch))
      return [{ number: 4 }];
    assert.equal(path, "repos/" + repo + "/pulls");
    opened++;
    const draft = body as { head: string; draft: boolean; body: string; base: string };
    assert.equal(draft.draft, true);
    assert.equal(draft.base, "main");
    assert.match(draft.head, /^merge-train\/1-3-/);
    branch = draft.head;
    published = git("rev-parse", "refs/heads/" + draft.head);
    assert.ok(draft.body.includes(git("rev-parse", published + "^{tree}")));
    return { number: 4 };
  };
  const print = t.mock.method(console, "log", () => {});
  await runTrain(["1", "2", "3"], local, api);
  assert.equal(published, "");
  assert.equal(git("branch", "--list", "merge-train/*"), "");
  assert.ok(print.mock.calls.some((c) => c.arguments[0] === "Review separately #2"));
  const args = ["--publish", ...selected.map((m) => m.number + "@" + m.sha)];
  let reads = 0;
  await assert.rejects(
    runTrain(args, local, (path, body) => {
      if (path === "graphql" && ++reads > selected.length) {
        const response = api(path, body)!;
        if ("data" in response && response.data)
          response.data.repository.pullRequest.isInMergeQueue = true;
        return response;
      }
      return api(path, body);
    }),
    /Ineligible/,
  );
  assert.equal(published, "");
  assert.equal(git("branch", "--list", "merge-train/*"), "");
  assert.equal(await runTrain(args, local, api), 0);
  assert.equal(await runTrain(args, local, api), 0);
  assert.equal(opened, 1);
  assert.equal(git("show", published + ":one"), "0");
  assert.equal(git("show", published + ":three"), "2");
  assert.equal(git("rev-parse", published + "^2"), selected[2]!.sha);
  assert.equal(git("rev-parse", published + "^1^2"), selected[0]!.sha);
  assert.match(
    git("log", "-1", "--format=%B", published),
    /Signed-off-by: Example <dev@example.org>/,
  );
  assert.equal(git("rev-parse", "HEAD"), base);
  assert.equal(git("status", "--porcelain"), "");
  git("update-ref", "refs/heads/" + branch, base);
  await assert.rejects(runTrain(args, local, api), /Unexpected train parents/);
  assert.equal(git("rev-parse", branch), base);
});
