import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import type { GithubAction, PublishPlan } from "@tuki/protocol";
import { primary, request, restartAfter, useServer } from "@tuki/testing/workspace-rpc";

useServer();
let root: string;
let threadId: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true }).trim();
const file = (name: string) => join(root, name);
const github = <A extends GithubAction>(action: A) =>
  request({ type: "github", threadId, repo: "example/project", action });
const links = async () => (await github({ type: "project" })).links;
beforeEach(async () => {
  if (root) return;
  await restartAfter(0, { githubChecksPass: true });
  root = (await request({ type: "projects" })).root;
  threadId = primary.views[0].selected;
  git("init", "-q", "-b", "topic");
  git("config", "user.name", "Example");
  git("config", "user.email", "example@example.org");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", file("hooks"));
  git("remote", "add", "origin", "git@github.com:example/project.git");
  // Even if the hook guard regresses, a test must never contact the remote.
  git("config", "core.sshCommand", "false");
  mkdirSync(file(".github"));
  writeFileSync(file(".github/pull_request_template.md"), "## Change");
  git("add", ".github");
  git("commit", "-qm", "Add template");
  mkdirSync(file("hooks"));
  writeFileSync(file("hooks/pre-commit"), "#!/bin/sh\necho 'review before sending' >&2\nexit 1\n", {
    mode: 0o755,
  });
  writeFileSync(file("garden.txt"), "Orchard");
  git("add", "garden.txt");
});

async function prepare() {
  const before = git("rev-parse", "HEAD");
  const page = await request({ type: "query", root, query: { type: "changes" } });
  assert.ok(page.snapshot);
  const review = await request({ type: "reviewPublish", threadId, snapshot: page.snapshot });
  assert.equal(review.branch, "topic");
  assert.equal(review.head, before);
  const plan: PublishPlan = {
    review,
    message: "Plant trees",
    title: "Update garden",
    body: "## Change\nPlant trees",
    base: "main",
    draft: true,
    start: { step: "commit" },
  };
  const publish = (start: PublishPlan["start"]) =>
    request({ type: "publish", threadId, plan: { ...plan, start } });
  return { before, plan, publish };
}

test("one review rejects an invented retry and a failed hook stops publishing", async () => {
  const { before, plan, publish } = await prepare();
  await assert.rejects(publish({ step: "push", head: before }), /cannot be retried/);
  await assert.rejects(publish(plan.start), /review before sending/i);
  assert.equal(git("rev-parse", "HEAD"), before);
  assert.equal(git("diff", "--cached", "--name-only"), "garden.txt");
  assert.ok(!existsSync(file("writes")) || !readFileSync(file("writes"), "utf8"));
  git("remote", "set-url", "--push", "origin", "git@github.com:example/other.git");
  await assert.rejects(publish(plan.start), /destination/);
  git("remote", "set-url", "--push", "origin", "git@github.com:example/project.git");
});

test("retry pushes the reviewed commit exactly once and resumes at pull creation", async () => {
  rmSync(file("pull-closed"), { force: true });
  rmSync(file("hooks/pre-commit"));
  git("init", "-q", "--bare", "remote.git");
  const { before, plan, publish } = await prepare();
  const commit = await publish(plan.start);
  assert.equal(commit.state, "stopped");
  assert.equal(commit.next.step, "push");
  const head = git("rev-parse", "HEAD");
  assert.equal(git("rev-parse", "HEAD^"), before);
  assert.equal(git("log", "-1", "--format=%s"), plan.message);
  // Ignore the SSH arguments and connect Git directly to a disposable local receiver.
  writeFileSync(file("hooks/local-ssh"), "#!/bin/sh\nexec git receive-pack ./remote.git\n");
  git("config", "core.sshCommand", "sh hooks/local-ssh");
  git("config", "ssh.variant", "simple");
  git("remote", "set-url", "--push", "origin", "git@github.com:example/other.git");
  await assert.rejects(publish(commit.next), /destination/);
  git("remote", "set-url", "--push", "origin", "git@github.com:example/project.git");
  const push = await publish(commit.next);
  assert.equal(push.state, "stopped");
  assert.equal(push.next.step, "pull", push.error);
  assert.equal(git("--git-dir=remote.git", "rev-parse", "refs/heads/topic"), head);
  await assert.rejects(publish(commit.next), /cannot be retried/);
  writeFileSync(file("head"), head);
  git("config", "core.sshCommand", "false");
  assert.deepEqual(await publish(push.next), { state: "opened", number: 12 });
  await assert.rejects(publish(push.next), /cannot be retried/);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal((await links())[0]?.id, "12");
});
