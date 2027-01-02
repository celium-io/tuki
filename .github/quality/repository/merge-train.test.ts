import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { taskTemp } from "../clean.ts";
import {
  capacity,
  admit,
  gitAt,
  members,
  outcome,
  runTrain,
  train,
  type Member,
} from "../merge-train.ts";
import { protectedQueue } from "../queue-protection.ts";
import { readYaml, root } from "./config.ts";

const repo = "demo/project";
const gates = ["plan", "verify", "coverage", "mutations", "merge-ready"].map((context) => ({
  context,
  integration_id: 15368,
}));
const protection = (checks = gates) => [
  { type: "merge_queue" },
  { type: "required_status_checks", parameters: { required_status_checks: checks } },
];

test("queue admission requires all five checks from GitHub Actions", async () => {
  const { tasks } = await readYaml("moon.yml");
  assert.ok(tasks["merge-train"]!.inputs.includes(".github/quality/queue-protection.ts"));
  assert.ok(protectedQueue(protection()));
  assert.ok(!protectedQueue(protection().slice(1)));
  for (const gate of gates) {
    assert.ok(!protectedQueue(protection(gates.filter((check) => check !== gate))));
    assert.ok(
      !protectedQueue(
        protection(
          gates.map((check) => (check === gate ? { ...check, integration_id: 42 } : check)),
        ),
      ),
    );
  }
});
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
    id: "PR" + number,
    body: "## Privacy review\nIndependent review complete.",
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

test("early batching only accepts same-repository intake drafts, never unchecked main PRs", () => {
  const pin = { number: 1, sha };
  const draft = {
    ...source(),
    isDraft: true,
    baseRefName: "merge-train/intake",
    commits: { nodes: [{ commit: { oid: sha, statusCheckRollup: null } }] },
  };
  assert.deepEqual(admit(repo, pin, draft, false, true), pin);
  assert.throws(() => admit(repo, pin, draft));
  for (const change of [
    { isDraft: false },
    { baseRefName: "main" },
    { headRepository: null },
    { reviewDecision: "CHANGES_REQUESTED" },
    { isInMergeQueue: true },
    { headRefOid: "b".repeat(40) },
    { autoMergeRequest: {} },
    { title: "invalid" },
  ])
    assert.throws(() => admit(repo, pin, { ...draft, ...change }, false, true));
  const failed = source();
  failed.commits.nodes[0]!.commit.statusCheckRollup.state = "FAILURE";
  assert.throws(() => admit(repo, pin, { ...draft, commits: failed.commits }, false, true));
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
  let active = 0;
  let peak = 0;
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
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return ids.includes(8) ? "failed" : "passed";
    },
    (m) => separate.push(m.number),
  );
  assert.equal(failed, 2);
  assert.equal(peak, 2);
  assert.equal(revision, 4);
  assert.deepEqual(
    groups.sort((a, b) => a[0]! - b[0]!),
    [
      [1, 2, 3, 4, 5],
      [6, 7, 8, 9, 10],
      [6, 7, 8],
      [6, 7],
      [9, 10],
      [11, 12, 13, 14, 15],
      [16, 17, 18, 19, 20],
    ],
  );
  assert.deepEqual(separate, [8]);
});

test("owners mark exact intake heads and competing assemblers cannot take the same draft", async (t) => {
  using dir = mkdtempDisposableSync(join(taskTemp(fileURLToPath(root)), "ready-"));
  const { git, combine } = gitAt(dir.path);
  git("init", "-b", "main");
  git("config", "user.name", "Example");
  git("config", "user.email", "dev@example.org");
  git("config", "commit.gpgSign", "false");
  git("commit", "--allow-empty", "-s", "-m", "base");
  git("remote", "add", "origin", dir.path);
  git("branch", "merge-train/intake");
  const pins = new Map<number, string>();
  const ref = (n: number) => "refs/heads/merge-train/ready/" + n;
  for (const [id, file] of [
    [1, "one"],
    [2, "one"],
    [3, "stack"],
    [4, "four"],
    [5, "five"],
    [6, "six"],
    [7, "seven"],
    [8, "eight"],
    [9, "nine"],
    [10, "ten"],
    [11, "eleven"],
    [12, "alpha"],
    [13, "alpha"],
    [14, "beta"],
  ] as const) {
    git("switch", "-C", "work", id === 3 ? "refs/pull/1/head" : "main");
    if (id === 3) git("rm", "one");
    if (id === 12) {
      writeFileSync(join(dir.path, "beta"), String(id));
      git("add", "beta");
    }
    writeFileSync(join(dir.path, file), String(id));
    git("add", file);
    git("commit", "-s", "-m", "change");
    git("update-ref", "refs/pull/" + id + "/head", "HEAD");
    pins.set(id, git("rev-parse", "HEAD"));
  }
  git("switch", "main");
  const mark = (n: number) => ["--ready", n + "@" + pins.get(n)];
  const drafts: string[] = [];
  let busy = false;
  let race = false;
  let withdraw = false;
  let moved = false;
  let closed = false;
  const local = {
    git: (...args: string[]) => {
      if (args[0] === "remote") return "https://github.com/" + repo + ".git";
      if (race && args.includes("--atomic"))
        git("update-ref", "refs/heads/merge-train/admission", "main");
      if (withdraw && args.includes("--atomic")) git("update-ref", "-d", ref(4));
      return git(...args);
    },
    combine,
  };
  const api = (path: string, body?: object) => {
    if (path.endsWith("?status=in_progress&per_page=10"))
      return { total_count: 0, workflow_runs: [] };
    if (path.endsWith("event=merge_group&status=in_progress&per_page=1")) return { total_count: 0 };
    if (path.endsWith("event=merge_group&status=queued&per_page=1"))
      return { total_count: Number(busy) };
    if (path === "graphql") {
      const { number } = (body as { variables: { number: number } }).variables;
      const pr = source(number, pins.get(number));
      pr.isDraft = true;
      if (number === 100) pr.headRefName = drafts[0]!;
      else pr.baseRefName = "merge-train/intake";
      if (number === 5) pr.isInMergeQueue = true;
      if (moved && number === 1) pr.headRefOid = sha;
      return { data: { repository: { pullRequest: pr } } };
    }
    if (
      path ===
      "repos/" + repo + "/pulls?state=all&base=main&head=" + encodeURIComponent("demo:" + drafts[0])
    )
      return [{ state: closed ? "closed" : "open", head: { sha: pins.get(100) } }];
    assert.equal(path, "repos/" + repo + "/pulls");
    const draft = body as { head: string; draft: boolean; body: string };
    assert.equal(draft.draft, true);
    assert.match(draft.head, /^merge-train\/1-4-/);
    assert.ok(draft.body.includes("#1 at " + pins.get(1)));
    assert.ok(draft.body.includes("#4 at " + pins.get(4)));
    assert.ok(
      draft.body.includes(
        "- [ ] Independent review of the combined diff, metadata and description passed at " +
          git("rev-parse", draft.head),
      ),
    );
    drafts.push(draft.head);
    pins.set(100, git("rev-parse", draft.head));
    return { number: 100 };
  };
  let collections = 0;
  const execute = (args: string[]) =>
    runTrain(args, local, api, async () => {
      collections++;
    });
  const print = t.mock.method(console, "log", () => {});
  const groups = () =>
    print.mock.calls
      .filter((c) => c.arguments[0] === "Candidate")
      .map((c) => c.arguments.slice(2).map((pin) => Number(String(pin).split("@")[0])));
  await assert.rejects(execute(["--ready", "1"]), /pin/);
  await assert.rejects(execute(["--ready", "1@" + sha]), /Ineligible/);
  await assert.rejects(execute(mark(5)), /Ineligible/);
  await assert.rejects(execute(["--auto", "1"]), /--auto/);
  await execute(mark(1));
  assert.equal(collections, 2, "a lone owner gives a second reviewer time to join");
  assert.equal(git("branch", "--list", "merge-train/ready/1"), "");
  assert.ok(print.mock.calls.some((c) => String(c.arguments[0]).startsWith("No partner")));
  for (const n of [12, 13, 14]) git("update-ref", ref(n), pins.get(n)!);
  await execute(["--auto"]);
  assert.deepEqual(groups(), [[13, 14]], "one broad PR must not block a compatible pair");
  for (const n of [12, 13, 14]) git("update-ref", "-d", ref(n));
  print.mock.resetCalls();
  git("update-ref", ref(1), pins.get(1)!);
  assert.equal(git("rev-parse", ref(1)), pins.get(1));
  moved = true;
  await execute(mark(4));
  assert.equal(drafts.length, 0);
  git("update-ref", ref(4), pins.get(4)!);
  moved = false;
  for (const n of [2, 3, 5]) git("update-ref", ref(n), pins.get(n)!);
  await execute(["--auto"]);
  assert.equal(drafts.length, 0);
  assert.ok(print.mock.calls.some((c) => c.arguments[0] === "Candidate"));
  assert.ok(print.mock.calls.some((c) => c.arguments[0] === "Review separately #2"));
  assert.ok(print.mock.calls.some((c) => c.arguments[0] === "Review separately #3"));
  race = true;
  await assert.rejects(execute(["--publish", "--auto"]), /push/);
  assert.equal(git("rev-parse", ref(4)), pins.get(4));
  race = false;
  withdraw = true;
  await assert.rejects(execute(["--publish", "--auto"]), /push/);
  assert.equal(drafts.length, 0);
  assert.equal(git("rev-parse", ref(1)), pins.get(1));
  assert.equal(git("branch", "--list", "merge-train/1-*"), "");
  withdraw = false;
  collections = 0;
  await execute(mark(4));
  assert.equal(collections, 0, "five marks trigger an immediate scan");
  assert.equal(drafts.length, 1);
  assert.equal(git("branch", "--list", "merge-train/ready/1", "merge-train/ready/4"), "");
  for (const n of [2, 3, 5]) assert.equal(git("rev-parse", ref(n)), pins.get(n));
  await assert.rejects(execute(mark(1)), /existing train/);
  await execute(mark(6));
  assert.equal(drafts.length, 1, "a dependent or overlapping file must stay out of a later draft");
  assert.equal(git("branch", "--list", "merge-train/ready/6"), "");
  git("update-ref", ref(6), pins.get(6)!);
  for (const n of [7, 8, 9, 10, 11]) git("update-ref", ref(n), pins.get(n)!);
  print.mock.resetCalls();
  await execute(["--auto"]);
  assert.deepEqual(groups(), [[6, 7, 8, 9]]);
  assert.equal(git("rev-parse", "merge-train/admission"), pins.get(100));
  busy = true;
  print.mock.resetCalls();
  await execute(["--auto"]);
  assert.deepEqual(groups(), []);
  await execute(["--publish", "--auto"]);
  assert.equal(drafts.length, 1);
  assert.equal(git("rev-parse", ref(6)), pins.get(6));
  busy = false;
  closed = true;
  git("update-ref", "-d", ref(3));
  print.mock.resetCalls();
  await execute(["--auto"]);
  assert.deepEqual(groups(), [
    [2, 6, 7, 8, 9],
    [10, 11],
  ]);
  assert.equal(git("status", "--porcelain"), "");
});

for (const delayed of [false, true])
  test("a changed draft stops new work, delayed peer: " + delayed, async () => {
    const seen: number[] = [];
    await assert.rejects(
      train(
        () => "main",
        members(
          Array.from({ length: 15 }, (_, i) => String(i + 1)),
          false,
        ),
        (head, m) => head + m.number,
        async ({ group }) => {
          const id = group[0]!.number;
          seen.push(id);
          if (id === 1) throw Error("moved");
          if (delayed) await new Promise((resolve) => setImmediate(resolve));
          seen.push(-id);
          return "failed";
        },
        () => assert.fail("unexpected singleton"),
      ),
      /moved/,
    );
    assert.deepEqual(seen, [1, 6, -6]);
  });

test("preview and publication preserve the checkout, skip a conflict and verify the pushed tree", async (t) => {
  using dir = mkdtempDisposableSync(join(taskTemp(fileURLToPath(root)), "train-"));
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
    if (path.endsWith("?status=in_progress&per_page=10"))
      return { total_count: 0, workflow_runs: [] };
    if (path.includes("actions/workflows/quality.yml/runs?event=merge_group"))
      return { total_count: 0 };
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
    if (
      path ===
      "repos/" + repo + "/pulls?state=all&base=main&head=" + encodeURIComponent("demo:" + branch)
    )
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
  await assert.rejects(runTrain(["--publish", "--intake", "1", "3"], local, api), /pin/);
  await assert.rejects(runTrain(["--intake", "1", "3"], local, api), /Ineligible/);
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
  const intakeApi: typeof api = (path, body) => {
    const response = api(path, body)!;
    if ("data" in response && response.data) {
      const pr = response.data.repository.pullRequest;
      if (pr.number !== 4) {
        pr.isDraft = true;
        pr.baseRefName = "merge-train/intake";
        pr.commits.nodes[0]!.commit.statusCheckRollup.contexts.nodes = [];
      }
    }
    return response;
  };
  const early = ["--publish", "--intake", ...args.slice(1)];
  git("update-ref", "refs/heads/merge-train/intake", selected[0]!.sha);
  await assert.rejects(runTrain(early, local, intakeApi), /merge-base/);
  assert.equal(opened, 0);
  git("update-ref", "refs/heads/merge-train/intake", base);
  assert.equal(await runTrain(early, local, intakeApi), 0);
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
  const submit = ["--submit", "4@" + published, args[1]!, args[3]!];
  const batch = { ...source(4, published), headRefName: branch };
  let mutations = 0;
  let protectedMain = false;
  const submission = (path: string, body?: object) => {
    if (path.endsWith("rules/branches/main")) return protection(protectedMain ? gates : []);
    const request = body as { query: string; variables: { number?: number; input?: object } };
    if (path === "graphql" && request.variables.number === 4)
      return { data: { repository: { pullRequest: batch } } };
    if (path === "graphql" && request.query.startsWith("mutation")) {
      mutations++;
      assert.deepEqual(request.variables.input, {
        pullRequestId: "PR4",
        expectedHeadOid: published,
      });
      if (request.query.includes("enqueuePullRequest"))
        return { data: { enqueuePullRequest: { mergeQueueEntry: { id: "Q1" } } } };
      assert.match(request.query, /enablePullRequestAutoMerge/);
      return {
        data: {
          enablePullRequestAutoMerge: { pullRequest: { autoMergeRequest: { enabledAt: "now" } } },
        },
      };
    }
    return api(path, body);
  };
  const evidence =
    "## Privacy review\n- [x] Independent review of the combined diff, metadata and description passed at " +
    published;
  batch.body = evidence;
  await assert.rejects(runTrain(submit, local, submission), /queue not confirmed/);
  protectedMain = true;
  batch.isDraft = true;
  await assert.rejects(runTrain(submit, local, submission), /reviewed/);
  batch.isDraft = false;
  for (const text of [
    "## Privacy review\nPending",
    source().body,
    evidence.replace("[x]", "[ ]"),
    evidence.replace(published, sha),
    evidence.replace("## Privacy review", "## Change"),
  ]) {
    batch.body = text;
    await assert.rejects(runTrain(submit, local, submission), /reviewed/);
  }
  batch.body = evidence.replaceAll("\n", "\r\n");
  await assert.rejects(
    runTrain(["--submit", "4@" + sha, ...submit.slice(2)], local, submission),
    /moved/,
  );
  const result = batch.commits.nodes[0]!.commit.statusCheckRollup;
  result.state = "FAILURE";
  await assert.rejects(runTrain(submit, local, submission), /did not pass/);
  assert.equal(mutations, 0);
  result.state = "PENDING";
  assert.equal(await runTrain(submit, local, submission), 0);
  result.state = "SUCCESS";
  assert.equal(await runTrain(submit, local, submission), 0);
  assert.equal(mutations, 2);
  git("update-ref", "refs/heads/" + branch, base);
  await assert.rejects(runTrain(args, local, api), /Unexpected train parents/);
  assert.equal(git("rev-parse", branch), base);
});

test("live runner waits reduce the train before another admission", () => {
  const now = Date.now();
  let age = 119999;
  let queued = 0;
  let running = 0;
  let runner: number | null = null;
  const api = (path: string) => {
    if (path.includes("status=queued")) return { total_count: queued };
    if (path.includes("event=merge_group&status=in_progress")) return { total_count: running };
    if (path.includes("status=in_progress"))
      return { total_count: 1, workflow_runs: [{ id: 9, event: "push" }] };
    assert.equal(path, "actions/runs/9/jobs?per_page=100");
    return {
      total_count: 1,
      jobs: [
        { status: "queued", runner_id: runner, created_at: new Date(now - age).toISOString() },
      ],
    };
  };
  assert.equal(capacity(api, "", now), 2);
  age++;
  assert.equal(capacity(api, "", now), 1);
  runner = 1;
  assert.equal(capacity(api, "", now), 2);
  running = 2;
  assert.equal(capacity(api, "", now), 0);
  running = 0;
  queued = 2;
  assert.equal(capacity(api, "", now), 0);
});
