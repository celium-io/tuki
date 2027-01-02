import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { protectedQueue } from "./queue-protection.ts";
import { parseTitle } from "./title.ts";

export type Member = { number: number; sha: string };
type Check = {
  name?: string;
  conclusion?: string;
  checkSuite?: {
    app?: { slug: string };
    workflowRun?: { event: string; workflow: { name: string }; databaseId: number };
  };
};
type Rollup = { state: string; contexts: { pageInfo: { hasNextPage: boolean }; nodes: Check[] } };
type Pull = {
  id: string;
  body: string;
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  headRepository: { nameWithOwner: string } | null;
  reviewDecision: string | null;
  isInMergeQueue: boolean;
  autoMergeRequest: object | null;
  commits: { nodes: { commit: { oid: string; statusCheckRollup: Rollup | null } }[] };
};

function member(arg: string, publish: boolean) {
  const match = /^([1-9]\d*)(?:@([0-9a-f]{40}))?$/.exec(arg);
  const number = Number(match?.[1]);
  if (!Number.isSafeInteger(number) || (publish && !match?.[2]))
    throw Error("Use unique PR numbers and pin each published head with @fullSHA.");
  return { number, sha: match?.[2] ?? "" };
}

export function members(args: string[], publish: boolean) {
  if (args.length < 2) throw Error("Select at least two PRs. Use number@fullSHA to publish.");
  const selected = args.map((arg) => member(arg, publish));
  if (new Set(selected.map((m) => m.number)).size !== selected.length)
    throw Error("Use unique PR numbers.");
  return selected;
}

function rollup(pr: Pull) {
  // A title edit does not change the commit or rerun Quality.
  if (!parseTitle(pr.title)) throw Error("Invalid pull request title for #" + pr.number);
  const commit = pr.commits.nodes[0]?.commit;
  if (commit?.oid !== pr.headRefOid) throw Error("Inconsistent head for #" + pr.number);
  const result = commit.statusCheckRollup;
  if (result?.contexts.pageInfo.hasNextPage) throw Error("Incomplete checks for #" + pr.number);
  return result;
}

function checks(result: Rollup) {
  return result.contexts.nodes.filter(
    ({ checkSuite: suite }) =>
      suite?.app?.slug === "github-actions" &&
      suite.workflowRun?.event === "pull_request" &&
      suite.workflowRun.workflow.name === "Quality",
  );
}

function green(result: Rollup | null) {
  if (result?.state !== "SUCCESS") return false;
  const quality = checks(result);
  const runs = new Set(quality.map((c) => c.checkSuite?.workflowRun?.databaseId));
  const passed = (name: string, skip = false) =>
    quality.some(
      (c) =>
        c.name === name && (c.conclusion === "SUCCESS" || (skip && c.conclusion === "SKIPPED")),
    );
  return (
    runs.size === 1 &&
    passed("plan") &&
    passed("verify") &&
    passed("merge-ready") &&
    passed("coverage", true) &&
    passed("mutations", true)
  );
}

export function admit(repo: string, expected: Member, pr: Pull, preview = false, intake = false) {
  const result = rollup(pr);
  if (
    pr.number !== expected.number ||
    pr.state !== "OPEN" ||
    pr.isDraft !== intake ||
    pr.baseRefName !== (intake ? "merge-train/intake" : "main") ||
    pr.headRepository?.nameWithOwner !== repo ||
    pr.headRefName.startsWith("merge-train/") ||
    (!preview && (pr.isInMergeQueue || pr.autoMergeRequest)) ||
    (pr.reviewDecision !== null && pr.reviewDecision !== "APPROVED") ||
    !/^[0-9a-f]{40}$/.test(pr.headRefOid) ||
    (expected.sha && expected.sha !== pr.headRefOid) ||
    (intake ? result !== null && result.state !== "SUCCESS" : !green(result))
  )
    throw Error(
      "Ineligible or changed PR #" + expected.number + ". Check its head, reviews, CI and queue.",
    );
  return { number: pr.number, sha: pr.headRefOid };
}

export function gitAt(cwd: string) {
  const options = { cwd, encoding: "utf8", stdio: "pipe" } as const;
  const git = (...args: string[]) => execFileSync("git", args, options).trim();
  // Build the tree without checking out or running any contributor code.
  function combine(parent: string, member: Member) {
    const merge = spawnSync("git", ["merge-tree", "--write-tree", parent, member.sha], options);
    if (merge.status === 1) return;
    const tree = merge.stdout?.trim();
    if (merge.status !== 0 || !/^[a-f0-9]{40}$/.test(tree))
      throw Error("Could not compute merge for #" + member.number);
    if (tree === git("rev-parse", parent + "^{tree}")) return;
    const author = git("var", "GIT_AUTHOR_IDENT").replace(/> \d+ [+-]\d+$/, ">");
    const message = "Merge reviewed PR #" + member.number + "\n\nSigned-off-by: " + author;
    return git("commit-tree", tree, "-p", parent, "-p", member.sha, "-m", message);
  }
  return { git, combine };
}

type Candidate = { base: string; head: string; group: Member[] };
type Result = "passed" | "failed" | "preview" | "draft";

const admission = "refs/heads/merge-train/admission";
const readyRef = (number: number) => "refs/heads/merge-train/ready/" + number;

function readySources(git: ReturnType<typeof gitAt>["git"]) {
  let generation = "";
  const ready = new Map<number, string>();
  const claimed = new Set<number>();
  const batches = new Map<string, string>();
  for (const line of git("ls-remote", "--heads", "origin", "refs/heads/merge-train/*").split(
    "\n",
  )) {
    const [sha, ref] = line.split("\t");
    if (!ref || !sha) continue;
    if (ref === admission) generation = sha;
    const name = ref.slice("refs/heads/merge-train/".length);
    const mark = /^ready\/([1-9]\d*)$/.exec(name);
    if (mark) {
      const pin = member(mark[1] + "@" + sha, true);
      ready.set(pin.number, pin.sha);
    } else if (/^[1-9]\d*(?:-[1-9]\d*){1,4}(?:-[0-9a-f]{12}){2,5}$/.test(name)) {
      const parts = name.split("-");
      batches.set(ref, sha);
      for (const id of parts.slice(0, parts.length / 2)) claimed.add(Number(id));
    }
  }
  return { ready, claimed, batches, generation };
}

function independent(
  git: ReturnType<typeof gitAt>["git"],
  base: string,
  sources: Member[],
  batches: Map<string, string>,
) {
  const commits = new Set<string>();
  const paths = new Set<string>();
  const heads = new Set(sources.map((m) => m.sha));
  const changedPaths = (sha: string) =>
    git("diff", "--name-status", "--no-renames", "-z", base + "..." + sha, "--")
      .split("\0")
      .filter((_, index) => index % 2 === 1);
  if (batches.size) {
    git("fetch", "--no-tags", "origin", ...batches.keys());
    for (const id of git("rev-list", ...batches.values(), "^" + base).split("\n")) commits.add(id);
    for (const head of batches.values()) for (const file of changedPaths(head)) paths.add(file);
  }
  const candidates = sources
    .map((member) => ({
      member,
      changes: git("rev-list", member.sha, "^" + base).split("\n"),
      files: changedPaths(member.sha),
    }))
    .filter(
      ({ member, changes, files }) =>
        files.length &&
        !files.some((file) => paths.has(file)) &&
        !changes.some((id) => commits.has(id) || (id !== member.sha && heads.has(id))),
    );
  function pack(order: typeof candidates) {
    const usedFiles = new Set<string>();
    const usedCommits = new Set<string>();
    return order.filter(({ files, changes }) => {
      if (files.some((file) => usedFiles.has(file)) || changes.some((id) => usedCommits.has(id)))
        return false;
      for (const file of files) usedFiles.add(file);
      for (const id of changes) usedCommits.add(id);
      return true;
    });
  }
  const first = pack(candidates);
  // A broad change can block several smaller, mutually independent changes.
  const narrow = pack(candidates.toSorted((a, b) => a.files.length - b.files.length));
  const selected = new Set((narrow.length > first.length ? narrow : first).map((c) => c.member));
  for (const member of sources)
    if (!selected.has(member)) console.log("Review separately #" + member.number);
  return sources.filter((member) => selected.has(member));
}

export async function train(
  fetchBase: (group: Member[]) => string,
  selected: Member[],
  combine: ReturnType<typeof gitAt>["combine"],
  verify: (candidate: Candidate) => Promise<Result>,
  separate: (member: Member) => void,
) {
  let failures = 0;
  let stopped = false;
  async function batch(input: Member[], base: string) {
    if (stopped) return;
    let head = base;
    const group: Member[] = [];
    for (const member of input) {
      const next = combine(head, member);
      if (!next) separate(member);
      else {
        head = next;
        group.push(member);
      }
    }
    if (group.length < 2) {
      if (group[0]) separate(group[0]);
      return;
    }
    try {
      if ((await verify({ base, head, group })) !== "failed") return;
    } catch (error) {
      stopped = true;
      throw error;
    }
    failures++;
    // Start each half at main. A passing prefix must not mask an interaction.
    const mid = Math.ceil(group.length / 2);
    await batch(group.slice(0, mid), base);
    await batch(group.slice(mid), base);
  }
  let next = 0;
  async function worker() {
    while (!stopped && next < selected.length) {
      const group = selected.slice(next, next + 5);
      next += 5;
      try {
        await batch(group, fetchBase(group));
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  }
  const results = await Promise.allSettled([worker(), worker()]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
  return failures;
}

const query = `query($owner:String!, $name:String!, $number:Int!) {
 repository(owner:$owner,name:$name){
  pullRequest(number:$number){
   number title id body state isDraft baseRefName headRefName headRefOid headRepository { nameWithOwner }
   reviewDecision isInMergeQueue autoMergeRequest { enabledAt }
   commits(last:1) {nodes {commit {oid statusCheckRollup {state contexts(first:100){pageInfo {hasNextPage} nodes {
    ... on CheckRun { name conclusion status checkSuite {app {slug} workflowRun {databaseId event workflow {name}}}}
   }}}}}}
  }
 }
}`;

export function outcome(pr: Pull, head: string, failedSteps: (run: number) => boolean) {
  if (pr.headRefOid !== head || pr.baseRefName !== "main" || pr.state !== "OPEN" || !pr.isDraft)
    throw Error("Candidate changed during verification.");
  const result = rollup(pr);
  if (!result) return "waiting";
  const jobs = checks(result);
  if (jobs.some((c) => c.conclusion === "FAILURE" && c.name !== "merge-ready")) return "failed";
  const cancelled = jobs.find((c) => c.conclusion === "CANCELLED");
  if (cancelled) {
    // Quality cancels the entire PR run on the first worker failure.
    const id = cancelled.checkSuite!.workflowRun!.databaseId;
    if (Number.isSafeInteger(id) && failedSteps(id)) return "failed";
    throw Error("Quality cancelled without a confirmed failure. Inspect the draft.");
  }
  if (green(result)) return "passed";
  if (result.state === "FAILURE" || result.state === "ERROR")
    throw Error("Inspect the draft's other checks.");
  return "waiting";
}

function github(path: string, body?: object) {
  return JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        path,
        ...(body ? ["--method", "POST", "--input", "-"] : []),
      ],
      {
        encoding: "utf8",
        stdio: "pipe",
        input: body ? JSON.stringify(body) : undefined,
        maxBuffer: 16 * 1024 * 1024,
      },
    ),
  );
}

function reviewEvidence(head: string) {
  return "Independent review of the combined diff, metadata and description passed at " + head;
}

function batchBranch(group: Member[]) {
  return (
    "merge-train/" +
    group.map((m) => m.number).join("-") +
    "-" +
    group.map((m) => m.sha.slice(0, 12)).join("-")
  );
}

type ActiveRun = { id: number };
type Worker = { status: string; created_at: string; runner_id: number | null };

export function capacity(api: typeof github, endpoint: string, now = Date.now()) {
  const runs = endpoint + "actions/workflows/quality.yml/runs?";
  const queued = api(runs + "event=merge_group&status=queued&per_page=1").total_count;
  const running = api(runs + "event=merge_group&status=in_progress&per_page=1").total_count;
  if (queued + running >= 2) return 0;
  if (queued + running === 1) return 1;
  const active = api(runs + "status=in_progress&per_page=10") as {
    total_count: number;
    workflow_runs: ActiveRun[];
  };
  if (active.total_count > active.workflow_runs.length) return 1;
  for (const { id } of active.workflow_runs) {
    const batch = api(endpoint + "actions/runs/" + id + "/jobs?per_page=100") as {
      total_count: number;
      jobs: Worker[];
    };
    if (
      batch.total_count > batch.jobs.length ||
      batch.jobs.some(
        (job) =>
          !job.runner_id &&
          ["queued", "waiting", "pending", "requested"].includes(job.status) &&
          now - Date.parse(job.created_at) >= 120_000,
      )
    )
      return 1;
  }
  return 2;
}

export async function runTrain(
  args: string[],
  { git, combine }: ReturnType<typeof gitAt>,
  api: typeof github,
  collect = () => delay(60_000),
) {
  let generation = "";
  const submit = args[0] === "--submit";
  const mark = args[0] === "--ready";
  const publish = submit || mark || args[0] === "--publish";
  const options = publish ? args.slice(1) : args;
  const automatic = mark || (!submit && options[0] === "--auto");
  if (automatic && options.length !== 1) throw Error("Use --ready number@fullSHA or --auto.");
  const candidatePin = submit ? member(options.shift() ?? "", true) : undefined;
  const intake = automatic || options[0] === "--intake";
  const requests = automatic ? [] : members(intake ? options.slice(1) : options, publish);
  const origin = git("remote", "get-url", "origin");
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    origin,
  )?.[1];
  if (!repo || git("remote", "get-url", "--push", "origin") !== origin)
    throw Error("Use one GitHub origin for fetch and push.");
  const [owner, name] = repo.split("/");
  const endpoint = "repos/" + repo + "/";
  const previous = (branch: string) =>
    api(endpoint + "pulls?state=all&base=main&head=" + encodeURIComponent(owner + ":" + branch))[0];
  const pull = (number: number): Pull =>
    api("graphql", { query, variables: { owner, name, number } }).data.repository.pullRequest;
  const current = (request: Member) =>
    admit(repo, request, pull(request.number), !publish && !automatic, intake);
  const fetchBase = (group: Member[]) => {
    git(
      "fetch",
      "--no-tags",
      "origin",
      "refs/heads/main",
      ...group.map((m) => "refs/pull/" + m.number + "/head"),
    );
    const base = git("rev-parse", "FETCH_HEAD");
    if (intake) {
      git("fetch", "--no-tags", "origin", "refs/heads/merge-train/intake");
      git("merge-base", "--is-ancestor", "FETCH_HEAD", base);
    }
    return base;
  };
  function checkParents(group: Member[], head: string, base: string) {
    let parent = head;
    for (const member of group.toReversed()) {
      const [first, second, extra] = git("show", "-s", "--format=%P", parent).split(" ");
      if (!first || extra || second !== member.sha) throw Error("Unexpected train parents.");
      parent = first;
    }
    if (parent !== base) throw Error("Train base changed.");
  }
  if (candidatePin) {
    const { number, sha } = candidatePin;
    const branch = batchBranch(requests);
    if (requests.length > 5) throw Error("Oversized batch.");
    if (!protectedQueue(api(endpoint + "rules/branches/main")))
      throw Error("Required queue not confirmed.");
    const base = fetchBase(requests);
    git("fetch", "--no-tags", "origin", "refs/heads/" + branch);
    if (git("rev-parse", "FETCH_HEAD") !== sha) throw Error("Candidate moved.");
    checkParents(requests, sha, base);
    requests.forEach(current);
    const pr = pull(number);
    const privacy = pr.body
      .split(/^## Privacy review\s*$/m)[1]
      ?.split(/^## /m)[0]
      ?.trim();
    if (
      pr.number !== number ||
      !pr.id ||
      pr.headRefName !== branch ||
      pr.headRefOid !== sha ||
      pr.headRepository?.nameWithOwner !== repo ||
      pr.baseRefName !== "main" ||
      pr.state !== "OPEN" ||
      pr.isDraft ||
      pr.isInMergeQueue ||
      (pr.reviewDecision !== null && pr.reviewDecision !== "APPROVED") ||
      !privacy?.split(/\r?\n/).includes("- [x] " + reviewEvidence(sha))
    )
      throw Error("Expected a reviewed, ready batch.");
    const result = rollup(pr);
    const ready = green(result);
    if (!ready && result && result.state !== "PENDING" && result.state !== "EXPECTED")
      throw Error("Admission checks did not pass.");
    if (!ready && pr.autoMergeRequest)
      throw Error("Auto-merge already requested. Verify queue entry after admission.");
    const variables = { input: { pullRequestId: pr.id, expectedHeadOid: sha } };
    const response = api("graphql", {
      query: ready
        ? "mutation($input:EnqueuePullRequestInput!){enqueuePullRequest(input:$input){mergeQueueEntry{id}}}"
        : "mutation($input:EnablePullRequestAutoMergeInput!){enablePullRequestAutoMerge(input:$input){pullRequest{autoMergeRequest{enabledAt}}}}",
      variables,
    });
    if (
      response.errors ||
      !(ready
        ? response.data?.enqueuePullRequest?.mergeQueueEntry?.id
        : response.data?.enablePullRequestAutoMerge?.pullRequest?.autoMergeRequest?.enabledAt)
    )
      throw Error("Queue request not confirmed.");
    console.log(
      ready
        ? "Queue entry created. Verify the timeline."
        : "Auto-merge requested. Verify queue entry after admission.",
    );
    return 0;
  }
  const failedSteps = (run: number) => {
    const { jobs } = api(endpoint + "actions/runs/" + run + "/jobs?per_page=100") as {
      jobs: { name: string; steps?: { conclusion: string }[] }[];
    };
    return jobs.some(
      (job) =>
        job.name !== "merge-ready" && job.steps?.some((step) => step.conclusion === "failure"),
    );
  };
  const finished = new Set<string>();
  function available(batches: Map<string, string>) {
    for (const [ref, sha] of batches) {
      const prior = previous(ref.slice("refs/heads/".length));
      if (finished.has(sha) || (prior?.state === "closed" && prior.head.sha === sha))
        batches.delete(ref);
    }
    return capacity(api, endpoint) - batches.size;
  }
  const verify = async ({ group, head, base }: Candidate): Promise<Result> => {
    const pins = group.map((m) => m.number + "@" + m.sha);
    const tree = git("rev-parse", head + "^{tree}");
    console.log("Candidate", tree, ...pins);
    if (!publish) return "preview";
    group.forEach(current);
    const branch = batchBranch(group);
    const ref = "refs/heads/" + branch;
    // Resume only the same sequence of merges. Matching the final tree alone
    // could accept different contributors or a different main revision.
    const existing = git("ls-remote", "origin", ref);
    if (automatic && existing) throw Error("Candidate already exists. Inspect " + branch);
    if (existing) {
      git("fetch", "--no-tags", "origin", ref);
      head = git("rev-parse", "FETCH_HEAD");
      checkParents(group, head, base);
      if (git("rev-parse", head + "^{tree}") !== tree) throw Error("Train base or tree changed.");
    } else {
      if (!automatic) {
        const snapshot = readySources(git);
        if (available(snapshot.batches) <= 0) throw Error("Train full. Resume when a batch lands.");
        generation = snapshot.generation;
      }
      const marks = automatic ? group : [];
      if (automatic && git("ls-remote", "origin", "refs/heads/main").split("\t")[0] !== base)
        throw Error("Main moved. Select again.");
      git(
        "push",
        "--no-follow-tags",
        "--force-with-lease=" + ref + ":",
        "--atomic",
        "--force-with-lease=" + admission + ":" + generation,
        ...marks.map((m) => "--force-with-lease=" + readyRef(m.number) + ":" + m.sha),
        "origin",
        head + ":" + ref,
        head + ":" + admission,
        ...marks.map((m) => ":" + readyRef(m.number)),
      );
      generation = head;
    }
    const title = "chore: integrate " + group.map((m) => "#" + m.number).join(", ");
    const body = [
      "## Change",
      ...group.map((m) => "- #" + m.number + " at " + m.sha),
      "",
      "Base " + base + ". Combined tree " + tree + ".",
      "",
      "## Verification",
      ...(intake
        ? ["These drafts use combined Quality checks. Review each source against main."]
        : []),
      "Review the combined diff and every source pin. Request the queue immediately after review. Verify the merge group before landing.",
      "",
      "## Project context review",
      "Check interactions and contributor guidance across the source PRs.",
      "",
      "## Privacy review",
      "- [ ] " + reviewEvidence(head),
      "",
      "## Documentation review",
      "Verify the source PR documentation against the combined changes.",
    ].join("\n");
    const prior = existing ? previous(branch) : undefined;
    const { number } =
      prior ??
      api(endpoint + "pulls", {
        title,
        body,
        head: branch,
        base: "main",
        draft: true,
      });
    console.log("Draft https://github.com/" + repo + "/pull/" + number);
    if (automatic) {
      const candidate = pull(number);
      if (
        candidate.headRefName !== branch ||
        candidate.headRepository?.nameWithOwner !== repo ||
        candidate.headRefOid !== head ||
        candidate.baseRefName !== "main" ||
        candidate.state !== "OPEN" ||
        !candidate.isDraft
      )
        throw Error("Unexpected draft. Inspect #" + number);
      group.forEach(current);
      console.log(
        "After independent review and marking ready, submit with --submit",
        number + "@" + head,
        "--intake",
        ...pins,
      );
      return "draft";
    }
    for (let attempt = 0; attempt < 90; attempt++) {
      const candidate = pull(number);
      if (candidate.headRefName !== branch || candidate.headRepository?.nameWithOwner !== repo)
        throw Error("Unexpected draft branch.");
      const status = outcome(candidate, head, failedSteps);
      if (status === "waiting") {
        await delay(60_000);
        continue;
      }
      group.forEach(current);
      finished.add(head);
      console.log(
        "#" + number,
        status === "failed"
          ? "failed. Splitting for diagnosis."
          : "passed admission. Review and submit to the queue for verification.",
      );
      return status;
    }
    throw Error("Quality did not finish within 90 minutes. Inspect the draft.");
  };
  if (automatic) {
    const ownerPin = mark ? member(options[0]!, true) : undefined;
    if (ownerPin) {
      const pin = current(ownerPin);
      const { ready, claimed } = readySources(git);
      if (claimed.has(pin.number)) throw Error("Inspect the existing train for #" + pin.number);
      const ref = readyRef(pin.number);
      if (ready.get(pin.number) !== pin.sha) {
        git("fetch", "--no-tags", "origin", "refs/pull/" + pin.number + "/head");
        if (git("rev-parse", "FETCH_HEAD") !== pin.sha) throw Error("Source moved.");
        git(
          "push",
          "--no-follow-tags",
          "--force-with-lease=" + ref + ":" + (ready.get(pin.number) ?? ""),
          "origin",
          pin.sha + ":" + ref,
        );
      }
    }
    let snapshot = readySources(git);
    if (ownerPin && snapshot.ready.size < 5) {
      await collect();
      snapshot = readySources(git);
      if (snapshot.ready.size === 1 && snapshot.ready.get(ownerPin.number) === ownerPin.sha) {
        await collect();
        snapshot = readySources(git);
      }
    }
    generation = snapshot.generation;
    const { ready, claimed, batches } = snapshot;
    if (ownerPin && (claimed.has(ownerPin.number) || ready.get(ownerPin.number) !== ownerPin.sha)) {
      console.log("Mark already claimed, changed or withdrawn. Inspect #" + ownerPin.number);
      return 0;
    }
    for (const [number, sha] of [...ready].sort(([a], [b]) => a - b)) {
      if (claimed.has(number)) continue;
      const pr = pull(number);
      try {
        requests.push(admit(repo, { number, sha }, pr, false, true));
      } catch {
        console.log("Ineligible or stale mark #" + number);
      }
    }
    function separate(m: Member) {
      if (m.number !== ownerPin?.number) {
        console.log("Review separately #" + m.number);
        return;
      }
      current(m);
      const ref = readyRef(m.number);
      git(
        "push",
        "--no-follow-tags",
        "--force-with-lease=" + ref + ":" + m.sha,
        "origin",
        ":" + ref,
      );
      console.log(
        "No partner. Submit #" + m.number + " separately against main and verify Quality started.",
      );
    }
    if (requests.length < 2) {
      if (requests[0]) separate(requests[0]);
      else console.log("Waiting for two eligible intake drafts.");
      return 0;
    }
    // A concurrent push must reselect even if it consumed different marks.
    const capacity = available(batches);
    if (capacity <= 0) {
      console.log("Train full. Keep marks and run --publish --auto when a batch lands.");
      return 0;
    }
    const base = fetchBase(requests);
    const eligible = independent(git, base, requests, batches);
    if (
      ownerPin &&
      requests.some((m) => m.number === ownerPin.number) &&
      !eligible.some((m) => m.number === ownerPin.number)
    )
      separate(ownerPin);
    const limit = capacity * 5;
    const selected = eligible.slice(0, eligible.length === limit + 1 ? limit - 1 : limit);
    // Six sources fit in two drafts without stranding the last source.
    if (selected.length === 6) {
      await train(() => base, selected.splice(0, 4), combine, verify, separate);
    }
    return train(() => base, selected, combine, verify, separate);
  }
  return train(fetchBase, requests.map(current), combine, verify, (m) =>
    console.log("Review separately #" + m.number),
  );
}

if (import.meta.main)
  runTrain(process.argv.slice(2), gitAt(process.cwd()), github)
    .then((failures) => {
      if (failures) process.exitCode = 1;
    })
    .catch((error: Error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
