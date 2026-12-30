import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { RepositoryAction, RepositoryInfo, GitOperation } from "@tuki/protocol";
import {
  useServer,
  applyGitAction,
  connect,
  createRpcProfile,
  primary,
  readWorkspace,
} from "@tuki/testing/workspace-rpc";
import type { Change, WorkspacePage } from "@tuki/client/shared/workspace";

useServer();

test("the socket rejects invalid workspace variants and terminal dimensions", async () => {
  const { root } = await primary.request({ type: "projects" });
  const id = crypto.randomUUID();
  for (const command of [
    { type: "resize", id, cols: 80, rows: 0 },
    { type: "resize", id, cols: 1001, rows: 24 },
    { type: "resize", id: "invalid", cols: 80, rows: 24 },
    { type: "resize", id, cols: Infinity, rows: 24 },
    { type: "exec", id },
  ]) {
    await assert.rejects(primary.requestRaw({ type: "terminal", command }), /Invalid/);
  }
  await assert.rejects(
    primary.requestRaw({ type: "query", root, query: { type: "delete", path: "file" } }),
    /Invalid workspace command/,
  );
  await assert.rejects(
    primary.requestRaw({ type: "git", root, action: { type: "push" } }),
    /Invalid workspace command/,
  );
  await primary.request({ type: "terminal", command: { type: "resize", id, cols: 120, rows: 30 } });
  await assert.rejects(
    primary.requestRaw({ type: "query", root, query: { type: "document", path: "bad\0path" } }),
  );
  assert.equal((await primary.request({ type: "projects" })).root, root);
});

function fixture(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "tuki-workspace-"));
  t.after(() => temp.remove());
  const root = join(temp.path, "project");
  mkdirSync(root);
  return root;
}

test("a viewer can be cleaned up after its socket has closed", { timeout: 15000 }, async () => {
  const viewer = await connect();
  await viewer.close();
  await viewer.close();
  assert.ok((await primary.request({ type: "projects" })).root);
});

test("the RPC profile uses the real temporary directory even through an alias", (t) => {
  const root = fixture(t);
  const target = join(root, "temp");
  const alias = join(root, "alias");
  mkdirSync(target);
  symlinkSync(target, alias, "junction");
  using profile = createRpcProfile(alias);
  assert.equal(dirname(profile.path), realpathSync.native(target));
});

test("RPC cleanup removes a profile briefly held open on Windows", async (t) => {
  const profile = createRpcProfile(fixture(t));
  // Windows keeps the working directory locked until this process exits.
  const holder = spawn(
    process.execPath,
    ["-e", "process.stdout.write('ready'); setTimeout(() => {}, 300)"],
    {
      cwd: profile.path,
      windowsHide: true,
    },
  );
  const closed = once(holder, "close");
  try {
    await once(holder.stdout, "data", { signal: AbortSignal.timeout(5000) });
    profile.remove();
    assert.equal(existsSync(profile.path), false);
    mkdirSync(profile.path);
    profile[Symbol.dispose]();
    assert.ok(existsSync(profile.path), "A second cleanup must leave a replacement alone");
  } finally {
    await closed;
  }
});

function createRepository(root: string) {
  const hooks = join(root, ".git", "disabled-test-hooks");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "core.hooksPath=" + hooks, ...args], {
      windowsHide: true,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main", "--template=");
  for (const [key, value] of Object.entries({
    "core.hooksPath": hooks,
    "core.autocrlf": "false",
    "commit.gpgSign": "false",
    "user.name": "Tuki",
    "user.email": "test@example.invalid",
  }))
    git("config", "--local", key, value);
  return git;
}

test("project paths respect Git ignores and exclude parents, junctions and deleted paths", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const project = join(root, "nested project");
  const outside = join(root, "other project");
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, ".gitignore"), "*.ignored\n");
  writeFileSync(join(outside, "private"), "private");
  writeFileSync(join(project, "src", "tracked.ts"), "code");
  writeFileSync(join(project, "removed"), "gone");
  git("add", "--", ".");
  unlinkSync(join(project, "removed"));
  writeFileSync(join(project, "src", "untracked file.ts"), "more code");
  writeFileSync(join(project, "src", "hidden.ignored"), "ignored");
  symlinkSync(outside, join(project, "external"), "junction");
  const query = { type: "paths" } as const;
  assert.deepEqual(await readWorkspace(project, query), {
    type: "paths",
    paths: ["src/tracked.ts", "src/untracked file.ts"],
    truncated: false,
  });
  mkdirSync(join(project, "only ignored"));
  writeFileSync(join(project, "only ignored", "private.ignored"), "ignored");
  assert.deepEqual((await readWorkspace(join(project, "only ignored"), query)).paths, []);
});

test("a project outside Git skips links, metadata and dependency and build directories", async (t) => {
  const root = fixture(t);
  for (const folder of [".git", ".cache", "node_modules", "dist", "target", "src"]) {
    mkdirSync(join(root, folder));
    writeFileSync(join(root, folder, "data.json"), "{}");
  }
  writeFileSync(join(root, "README.md"), "Project");
  symlinkSync(join(root, "src"), join(root, "link"), "junction");
  assert.deepEqual(await readWorkspace(root, { type: "paths" }), {
    type: "paths",
    paths: ["README.md", "src/data.json"],
    truncated: false,
  });
});

test("project paths report truncated Git listings without scanning arbitrary files", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  writeFileSync(join(root, "seed"), "content");
  const oid = git("hash-object", "-w", "seed").trim();
  writeFileSync(join(root, "zz-last.txt"), "last");
  git("add", "zz-last.txt");
  mkdirSync(join(root, ".git", "info"), { recursive: true });
  writeFileSync(join(root, ".git", "info", "exclude"), "zz-last-private.txt");
  writeFileSync(join(root, "zz-last-private.txt"), "ignored");
  const records = Array.from(
    { length: 10_001 },
    (_, index) => "100644 " + oid + "\t" + "x".repeat(215) + index + "\n",
  );
  execFileSync(
    "git",
    ["-C", root, "-c", "core.hooksPath=/dev/null", "update-index", "--index-info"],
    {
      windowsHide: true,
      input: records.join(""),
    },
  );
  assert.deepEqual(await readWorkspace(root, { type: "paths" }), {
    type: "paths",
    paths: ["seed"],
    truncated: true,
  });
  assert.deepEqual((await readWorkspace(root, { type: "paths", search: "zz-last" })).paths, [
    "zz-last.txt",
  ]);
});

test("file reads stay within the selected root including through directory junctions", async (t) => {
  const root = fixture(t);
  const read = (path: string) => readWorkspace(root, { type: "document", path });
  const outside = join(root, "..", "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "hidden.txt"), "private");
  symlinkSync(outside, join(root, "link"), "junction");
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git", "config"), "private");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "index.html"), "<h1>Hi</h1>");
  for (const path of [
    "../outside/hidden.txt",
    join(outside, "hidden.txt"),
    "link/hidden.txt",
    ".git/config",
  ]) {
    await assert.rejects(read(path), /inside the project/);
  }
  const listing: Extract<WorkspacePage, { type: "files" }> = await readWorkspace(root, {
    type: "files",
    path: "",
  });
  assert.deepEqual(
    listing.entries.map((entry) => entry.name),
    ["src", "index.html"],
  );
  assert.deepEqual(await read(join(root, "index.html")), {
    type: "document",
    path: "index.html",
    text: "<h1>Hi</h1>",
  });
  const follow = (path: string) =>
    readWorkspace(root, { type: "document", path, allowFolder: true });
  for (const path of ["", root]) {
    await assert.rejects(read(path), /Unknown file request/);
    assert.deepEqual(await follow(path), listing);
  }
  writeFileSync(join(root, "large"), Buffer.alloc(2 * 1024 * 1024 + 1));
  writeFileSync(join(root, "bin"), Buffer.from([0, 1, 2]));
  await assert.rejects(read("large"), /2 MiB/);
  await assert.rejects(read("bin"), /Binary/);
  await assert.rejects(read("src"), /regular file/);
  writeFileSync(join(root, "src", "map.txt"), "Survey");
  for (const path of ["src", "src/", join(root, "src")])
    assert.deepEqual(await follow(path), {
      type: "files",
      path: "src",
      entries: [{ name: "map.txt", directory: false }],
    });
  for (const path of [".git", "link", "../outside", join(outside, "hidden.txt")])
    await assert.rejects(follow(path), /inside the project/);
});

test("Git handles unborn HEAD, staged and unstaged edits, deletions, and nested project roots", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const project = join(root, "sub project");
  mkdirSync(project);
  writeFileSync(join(root, "other.txt"), "out of scope\n");
  const path = "file [1].txt";
  const file = join(project, path);
  const changes = () => readWorkspace(project, { type: "changes" });
  const document = (revision: Change["revision"]) =>
    readWorkspace(project, { type: "document", path, revision });
  writeFileSync(file, "first\n");
  assert.deepEqual((await changes()).changes, [{ path, revision: "untracked", status: "?" }]);
  assert.equal((await document("untracked")).text, "first\n");
  git("add", "--", "sub project");
  writeFileSync(file, "second\n");
  assert.deepEqual((await changes()).changes, [
    { path, revision: "staged", status: "A" },
    { path, revision: "working", status: "M" },
  ]);
  assert.match((await document("staged")).text, /\+first/);
  assert.match((await document("working")).text, /-first\n\+second/);
  const version = (revision: Change["revision"]) =>
    readWorkspace(project, { type: "diffVersion", path, revision });
  git("symbolic-ref", "HEAD", "refs/heads/initial");
  const working = await document("working");
  const staged = await document("staged");
  git("symbolic-ref", "HEAD", "refs/heads/another-unborn");
  assert.notEqual((await version("working")).version, working.version);
  git("symbolic-ref", "HEAD", "refs/heads/initial");
  assert.match(working.version ?? "", /^[0-9a-f]{64}$/, "open diff has a version");
  assert.deepEqual(await version("working"), {
    type: "diffVersion",
    path,
    version: working.version,
  });
  await assert.rejects(version("untracked"));
  await assert.rejects(
    readWorkspace(project, {
      type: "diffVersion",
      path: "../other.txt",
      revision: "working",
    }),
    /inside the project/,
  );
  writeFileSync(file, "third!\n");
  assert.notEqual((await version("working")).version, working.version);
  assert.equal((await version("staged")).version, staged.version);
  writeFileSync(file, "first\n");
  assert.equal((await version("working")).version, "");
  writeFileSync(file, "second\n");
  git("commit", "-qm", "Fixture");
  const original = await document("working");
  git("switch", "-qc", "alternate");
  const alternate = await document("working");
  assert.equal(alternate.text, original.text);
  assert.notEqual(alternate.version, original.version);
  git("add", "other.txt");
  git("commit", "-qm", "Add neighbor");
  assert.equal((await version("working")).version, alternate.version);
  git("switch", "-q", "--detach");
  const detached = await document("working");
  git("switch", "-q", "--detach", "HEAD^");
  const previous = await document("working");
  assert.equal(detached.text, previous.text);
  assert.notEqual(detached.version, previous.version);
  git("rm", "-qf", "--", "sub project/" + path);
  // Removing the last tracked file also removes its empty parent directory.
  mkdirSync(project, { recursive: true });
  assert.deepEqual((await changes()).changes, [{ path, revision: "staged", status: "D" }]);
  assert.match((await document("staged")).text, /-first/);
  await assert.rejects(
    readWorkspace(project, {
      type: "document",
      path: "../other.txt",
      revision: "working",
    }),
    /inside the project/,
  );
});

async function stageVersion(root: string, path: string) {
  const page = await readWorkspace(root, { type: "changes", staging: true });
  return page.changes.find((row) => row.path === path && row.revision !== "staged")?.version ?? "";
}

async function stageFile(root: string, path: string) {
  return applyGitAction(root, {
    type: "stage",
    path,
    version: await stageVersion(root, path),
  });
}

async function stageAll(root: string, paths: string[]) {
  const page = await readWorkspace(root, { type: "changes", staging: true });
  return applyGitAction(root, {
    type: "stageAll",
    paths,
    versions: page.changes.flatMap((row) => (row.version ? [row.version] : [])),
  });
}

test("stage and unstage use one literal path, leaving the working tree intact on unborn and existing HEAD", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const path = "-file [1].txt";
  const file = join(root, path);
  const run = (type: "stage" | "unstage") =>
    type === "stage" ? stageFile(root, path) : applyGitAction(root, { type, path });
  const status = (): Promise<Extract<WorkspacePage, { type: "changes" }>> =>
    readWorkspace(root, { type: "changes" });
  writeFileSync(file, "first\n");
  writeFileSync(join(root, "-file 1.txt"), "separate\n");
  await run("stage");
  assert.equal(git("diff", "--cached", "--name-only", "-z"), path + "\0");
  writeFileSync(file, "second\n");
  await run("unstage");
  assert.equal(git("ls-files"), "");
  assert.equal(readFileSync(file, "utf8"), "second\n");
  await run("stage");
  const { snapshot } = await status();
  assert.ok(snapshot);
  for (const action of [
    { type: "stage", path: "", version: "" },
    { type: "commit", message: "  ", snapshot },
    { type: "commit", message: "x\0y", snapshot },
    { type: "commit", message: "safe", snapshot: "" },
  ]) {
    await assert.rejects(primary.requestRaw({ type: "git", root, action }), /changed|refresh/i);
    assert.equal((await status()).snapshot, snapshot);
  }
  writeFileSync(file, "third\n");
  await applyGitAction(root, {
    type: "commit",
    snapshot,
    message: "  -m literal\n\nNew project  ",
  });
  assert.equal(git("show", "HEAD:" + path), "second\n");
  assert.equal(git("log", "-1", "--format=%B").trim(), "-m literal\n\nNew project");
  assert.equal(git("ls-files", "-z"), path + "\0");
  assert.equal(readFileSync(file, "utf8"), "third\n");
  await run("stage");
  await run("unstage");
  assert.equal(git("diff", "--cached"), "");
  assert.equal(readFileSync(file, "utf8"), "third\n");
  unlinkSync(file);
  await run("stage");
  assert.equal((await status()).changes.find((c) => c.path === path)?.status, "D");
  await run("unstage");
  assert.equal(git("diff", "--cached"), "");
  assert.equal((await status()).changes.find((c) => c.path === path)?.revision, "working");
});

test("commits reject hidden staged paths, changed staged blobs, and changed branches", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const project = join(root, "nested");
  mkdirSync(project);
  const path = "inside";
  const status = () => readWorkspace(project, { type: "changes" });
  const commit = (snapshot: string) =>
    applyGitAction(project, { type: "commit", snapshot, message: "Reviewed" });
  writeFileSync(join(project, path), "A");
  await stageFile(project, path);
  const first = await status();
  assert.ok(first.snapshot);
  assert.match(first.snapshot, /^[a-f0-9]{64}$/);
  writeFileSync(join(project, path), "B");
  git("add", "--", "nested/inside");
  await assert.rejects(commit(first.snapshot), /changed/);
  const second = await status();
  assert.ok(second.snapshot);
  git("symbolic-ref", "HEAD", "refs/heads/new-branch");
  await assert.rejects(commit(second.snapshot), /changed/);
  writeFileSync(join(root, "outside"), "secret");
  git("add", "--", "outside");
  const hidden = await status();
  assert.equal(hidden.snapshot, undefined);
  assert.match(hidden.blocked ?? "", /hidden/);
  await assert.rejects(commit(second.snapshot), /hidden/);
  await assert.rejects(
    applyGitAction(project, { type: "unstage", path: "../outside" }),
    /inside the project/,
  );
  assert.equal(git("branch", "--list"), "");
  assert.equal(git("ls-files", "-z"), "nested/inside\0outside\0");
});

test("staging refuses folders and stale rows, and Git lock failures are actionable", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.txt"), "a");
  const stage = (path: string) => stageFile(root, path);
  await assert.rejects(stage("."), /Refresh/);
  await assert.rejects(stage("src"), /contains changed files/);
  await assert.rejects(stage("src/missing"), /Refresh/);
  const lock = join(root, ".git", "index.lock");
  writeFileSync(lock, "");
  await assert.rejects(stage("src/a.txt"), /index is locked/);
  unlinkSync(lock);
  assert.equal(git("ls-files"), "");
  await stage("src/a.txt");
  await assert.rejects(stage("src/a.txt"), /Refresh/);
});

test("unresolved entries retain all index stages and cannot be committed from the panel", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const path = "conflict.txt";
  const file = join(root, path);
  writeFileSync(file, "ours\n");
  const ours = git("hash-object", "-w", path).trim();
  writeFileSync(file, "theirs\n");
  const theirs = git("hash-object", "-w", path).trim();
  execFileSync(
    "git",
    ["-C", root, "-c", "core.hooksPath=/dev/null", "update-index", "--index-info"],
    {
      windowsHide: true,
      input: "100644 " + ours + " 2\t" + path + "\n100644 " + theirs + " 3\t" + path + "\n",
    },
  );
  const before = git("ls-files", "-u");
  const page = await readWorkspace(root, { type: "changes" });
  assert.match(page.blocked ?? "", /Review conflicts in Repository/);
  assert.equal(page.snapshot, undefined);
  for (const type of ["stage", "unstage"] as const) {
    await assert.rejects(
      type === "stage" ? stageFile(root, path) : applyGitAction(root, { type, path }),
      /Review this conflict/,
    );
  }
  assert.equal(git("ls-files", "-u"), before);
});

function repository(root: string, viewer = primary) {
  const send = <A extends RepositoryAction>(action: A) =>
    viewer.request({ type: "repository", root, action });
  const inspect = (): Promise<RepositoryInfo> => send({ type: "inspect" });
  return {
    send,
    inspect,
    preview: (path: string) => send({ type: "conflictPreview", path }),
    async update(operation: GitOperation, state?: RepositoryInfo) {
      const { snapshot } = state ?? (await inspect());
      return send({ type: "update", snapshot, operation });
    },
  };
}

test("Git publishes and fetches a reviewed branch, clones into a new folder and protects stale remotes", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const bare = join(root, "..", "local remote");
  const parent = join(root, "..", "clones");
  mkdirSync(parent);
  git("init", "--bare", "-b", "main", bare);
  writeFileSync(join(root, "a.txt"), "content");
  git("add", "a.txt");
  git("commit", "-qm", "Initial");
  const repo = repository(root);
  await assert.rejects(repo.inspect(), /Open this folder/);
  await primary.request({ type: "addRoot", root });
  await repo.update({ type: "addRemote", name: "origin", url: bare });
  const before = await repo.inspect();
  assert.equal(before.branch, "main");
  assert.deepEqual(before.branches, ["main"]);
  assert.equal(before.remotes[0]?.name, "origin");
  await repo.update({ type: "push", remote: "origin" }, before);
  assert.equal(git("--git-dir=" + bare, "rev-parse", "main"), git("rev-parse", "HEAD"));
  assert.equal(git("rev-parse", "--abbrev-ref", "@{upstream}").trim(), "origin/main");
  await primary.request({ type: "addRoot", root: parent });
  const clone: RepositoryAction = { type: "clone", url: bare, folder: "new checkout" };
  const checkout = await repository(parent).send(clone);
  assert.equal(checkout, join(parent, clone.folder));
  assert.equal(readFileSync(join(checkout, "a.txt"), "utf8"), "content");
  await assert.rejects(repository(parent).send(clone), /new folder/);
  await primary.request({ type: "addRoot", root: checkout });
  const copy = repository(checkout);
  git("commit", "--allow-empty", "-qm", "Advance remote");
  await repo.update({ type: "push", remote: "origin" });
  await assert.rejects(copy.update({ type: "push", remote: "origin" }), /remote.*ahead/i);
  assert.equal(git("--git-dir=" + bare, "rev-parse", "main"), git("rev-parse", "HEAD"));
  await repo.update({
    type: "createBranch",
    name: "feature/start",
    from: "HEAD",
  });
  await repo.update({ type: "push", remote: "origin" });
  await copy.update({ type: "fetch", remote: "origin" });
  const fetched = await copy.inspect();
  assert.equal(fetched.behind, 1);
  assert.equal(fetched.ahead, 0);
  const draft = join(checkout, "draft");
  writeFileSync(draft, "unfinished");
  await assert.rejects(copy.update({ type: "pull", remote: "origin" }), /Commit local/);
  assert.equal(readFileSync(draft, "utf8"), "unfinished");
  unlinkSync(draft);
  for (const flag of ["assume-unchanged", "skip-worktree"]) {
    const file = join(checkout, "a.txt");
    git("-C", checkout, "update-index", "--" + flag, "a.txt");
    writeFileSync(file, "hidden");
    assert.equal(git("-C", checkout, "status", "--porcelain"), "");
    const page = await readWorkspace(checkout, { type: "changes" });
    await assert.rejects(copy.update({ type: "pull", remote: "origin" }), /index/i);
    assert.match(page.blocked ?? "", /index/i);
    assert.equal(readFileSync(file, "utf8"), "hidden");
    assert.equal((await copy.inspect()).behind, 1);
    writeFileSync(file, "content");
    git("-C", checkout, "update-index", "--no-" + flag, "a.txt");
  }
  // Change the index after the initial review, while the local remote serves the fetch.
  git(
    "-C",
    checkout,
    "config",
    "remote.origin.uploadpack",
    "git update-index --assume-unchanged a.txt && git upload-pack",
  );
  await assert.rejects(copy.update({ type: "pull", remote: "origin" }), /index/i);
  assert.equal(git("-C", checkout, "ls-files", "-v").trim(), "h a.txt");
  assert.equal((await copy.inspect()).behind, 1);
  git("-C", checkout, "config", "--unset", "remote.origin.uploadpack");
  git("-C", checkout, "update-index", "--no-assume-unchanged", "a.txt");
  await copy.update({ type: "pull", remote: "origin" });
  assert.equal(git("-C", checkout, "rev-parse", "HEAD"), git("rev-parse", "HEAD"));
  git(
    "-C",
    checkout,
    "-c",
    "user.name=Example",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "-c",
    "core.hooksPath=disabled",
    "commit",
    "--allow-empty",
    "-qm",
    "Local",
  );
  const local = git("-C", checkout, "rev-parse", "HEAD");
  git("switch", "main");
  git("commit", "--allow-empty", "-qm", "New upstream");
  await repo.update({ type: "push", remote: "origin" });
  await assert.rejects(copy.update({ type: "pull", remote: "origin" }), /fast-forward/);
  assert.equal(git("-C", checkout, "rev-parse", "HEAD"), local);
  assert.ok((await copy.inspect()).tracking.includes("origin/feature/start"));
  await copy.update({ type: "createBranch", name: "example", from: "origin/feature/start" });
  assert.equal((await copy.inspect()).branch, "example");
  const second = repository(root, await connect());
  const stale = await second.inspect();
  await repo.update({ type: "setRemote", name: "origin", url: checkout });
  await assert.rejects(second.update({ type: "push", remote: "origin" }, stale), /changed/);
  await assert.rejects(second.update({ type: "removeRemote", name: "origin" }, stale), /changed/);
  await repo.update({ type: "removeRemote", name: "origin" });
  assert.deepEqual((await repo.inspect()).remotes, []);
});

test("review a linked branch and reject stale merges, aborts and completions", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const path = join(root, "count.txt");
  // Keep guard.txt beyond the first 16 KiB of the index listing.
  for (let i = 0; i < 260; i++) writeFileSync(join(root, "entry-" + i), "file");
  writeFileSync(join(root, "guard.txt"), "untouched");
  writeFileSync(path, "one\n");
  git("add", ".");
  git("commit", "-qm", "Start");
  const topic = join(dirname(root), "topic");
  git("worktree", "add", "-qb", "fruit", topic);
  writeFileSync(join(topic, "count.txt"), "two\n");
  git("-C", topic, "commit", "-qam", "Two");
  await primary.request({ type: "addRoot", root });
  const repo = repository(root),
    other = repository(root, await connect());
  const source = "refs/heads/fruit";
  const state = await other.inspect();
  const history = {
    type: "history",
    snapshot: state.snapshot,
    incoming: true,
    source,
    skip: 0,
    path: "count.txt",
  } as const;
  const result = await repo.send(history);
  const commit = result.commits[0]!;
  assert.equal(commit.subject, "Two");
  assert.equal(commit.author, "Tuki");
  assert.ok(Number.isFinite(Date.parse(commit.date)));
  assert.equal((await repo.send({ ...history, commit: commit.id })).patch, result.patch);
  await assert.rejects(repo.send({ ...history, commit: "--help" }), /Select a commit/);
  assert.deepEqual(result.files, ["count.txt"]);
  assert.match(result.patch!, /\+two/);
  await assert.rejects(repo.send({ ...history, source: "--help" }));
  const merge = { type: "merge", source } as const;
  writeFileSync(path, "three\n");
  await assert.rejects(repo.update(merge), /Commit/);
  git("commit", "-qam", "Three");
  await assert.rejects(other.update(merge, state), /changed/);
  assert.equal(readFileSync(path, "utf8"), "three\n");
  const before = git("rev-parse", "HEAD");
  await assert.rejects(repo.update(merge), /conflict/i);
  const conflict = await other.inspect();
  assert.deepEqual(
    conflict.merge?.conflicts.map((f) => f.path),
    ["count.txt"],
  );
  await assert.rejects(repo.update({ type: "completeMerge" }), /resolve/i);
  git("update-index", "--skip-worktree", "guard.txt");
  await assert.rejects(other.update({ type: "abortMerge" }, conflict), /changed/);
  assert.equal((await repo.inspect()).merge?.canAbort, false);
  git("update-index", "--no-skip-worktree", "guard.txt");
  await other.update({ type: "abortMerge" }, conflict);
  assert.equal(git("rev-parse", "HEAD"), before);
  assert.equal(git("status", "--porcelain"), "");
  await assert.rejects(repo.update(merge), /conflict/i);
  const old = await other.inspect();
  writeFileSync(path, "four\n");
  await assert.rejects(other.update({ type: "abortMerge" }, old), /changed/);
  assert.equal(readFileSync(path, "utf8"), "four\n");
  git("add", ".");
  const reviewed = await other.inspect();
  writeFileSync(path, "five\n");
  git("add", ".");
  await assert.rejects(other.update({ type: "completeMerge" }, reviewed), /changed/);
  await repo.update({ type: "completeMerge" });
  assert.equal(git("rev-parse", "HEAD^2"), git("rev-parse", "fruit"));
  assert.equal((await other.inspect()).merge, undefined);
  assert.equal(readFileSync(path, "utf8"), "five\n");
});

test("branch operations reject stale checkouts, dirty files, unmerged deletions and option injection", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  git("commit", "--allow-empty", "-qm", "Initial");
  await primary.request({ type: "addRoot", root });
  const repo = repository(root);
  const second = repository(root, await connect());
  const stale = await second.inspect();
  const create: GitOperation = { type: "createBranch", name: "topic", from: "HEAD" };
  const races = await Promise.allSettled([
    repo.update(create, stale),
    second.update(create, stale),
  ]);
  assert.equal(races.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(races.find((r) => r.status === "rejected")!.reason.message, /changed/);
  await repo.update({ type: "renameBranch", name: "renamed" });
  writeFileSync(join(root, "keep"), "local");
  await assert.rejects(repo.update({ type: "switchBranch", name: "main" }), /changes/);
  assert.equal(readFileSync(join(root, "keep"), "utf8"), "local");
  git("add", "keep");
  git("commit", "-qm", "local change");
  await repo.update({ type: "switchBranch", name: "main" });
  await assert.rejects(repo.update({ type: "deleteBranch", name: "renamed" }), /merged/);
  mkdirSync(join(root, ".git", "info"), { recursive: true });
  writeFileSync(join(root, ".git", "info", "exclude"), "keep\n");
  writeFileSync(join(root, "keep"), "ignored local data");
  await assert.rejects(repo.update({ type: "switchBranch", name: "renamed" }), /Cannot switch/);
  assert.equal(readFileSync(join(root, "keep"), "utf8"), "ignored local data");
  unlinkSync(join(root, "keep"));
  git("merge", "--ff-only", "renamed");
  await repo.update({ type: "deleteBranch", name: "renamed" });
  assert.deepEqual((await repo.inspect()).branches, ["main"]);
  for (const name of ["-f", "HEAD", "@{-1}", "new\nname"]) {
    await assert.rejects(repo.update({ ...create, name }), /branch name/);
  }
  for (const url of [
    "ext::wrong",
    "--help",
    "https://me:secret@example.org/a",
    "https://example.org/a?token=x",
  ]) {
    await assert.rejects(repo.update({ type: "addRemote", name: "bad", url }), /address/);
  }
  for (const folder of ["../outside", ".git", "a/b", "a\\b", "x:stream"]) {
    await assert.rejects(repo.send({ type: "clone", url: root, folder }), /folder/);
  }
  git("remote", "add", "private", "https://user:secret@example.org/a");
  assert.doesNotMatch(JSON.stringify(await repo.inspect()), /secret/);
  await assert.rejects(repo.update({ type: "push", remote: "private" }), /address/);
  git("config", "--add", "remote.private.pushurl", root);
  git("config", "--add", "remote.private.pushurl", join(root, "other"));
  assert.equal((await repo.inspect()).remotes[0]?.push, null);
  await assert.rejects(repo.update({ type: "push", remote: "private" }), /address/);
  assert.equal(git("branch", "--show-current").trim(), "main");
  writeFileSync(join(root, "# branch.head other"), "filename");
  git("add", "# branch.head other");
  git("commit", "-qm", "A filename resembling a status header");
  git("mv", "# branch.head other", "renamed");
  assert.equal((await repo.inspect()).branch, "main");
});

test("Git errors explain identity, locks and hooks without exposing credentials", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  writeFileSync(join(root, "a"), "draft");
  git("add", "a");
  const { snapshot } = await readWorkspace(root, { type: "changes" });
  assert.ok(snapshot);
  const commit = () => applyGitAction(root, { type: "commit", message: "test", snapshot });
  writeFileSync(join(root, ".git", "index.lock"), "");
  await assert.rejects(commit(), /index is locked/);
  unlinkSync(join(root, ".git", "index.lock"));
  git("config", "user.name", "");
  await assert.rejects(commit(), /user.email/);
  git("config", "user.name", "Demo");
  const hooks = join(root, ".git", "disabled-test-hooks");
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, "pre-commit"),
    "#!/bin/sh\necho 'Run checks first' >&2\necho 'orchard@1.0.0 lint' >&2\necho 'https://private:secret@example.invalid' >&2\necho 'Authorization: Bearer fixture-only' >&2\n" +
      "echo preparing-checks\n".repeat(1200) +
      "printf '\\033[31m   orchard@1.0.1 check\\033[0m\\n' >&2\n" +
      "echo 'count.ts:8:4 expected ===' >&2\nexit 1\n",
    { mode: 0o755 },
  );
  await assert.rejects(
    commit(),
    (e: Error) =>
      /Run checks first/.test(e.message) &&
      /orchard@1.0.0 lint/.test(e.message) &&
      /orchard@1.0.1 check/.test(e.message) &&
      /count.ts:8:4 expected ===/.test(e.message) &&
      !/private:|secret|fixture-only/.test(e.message),
  );
  assert.equal(git("ls-files").trim(), "a");
});
test("Git keeps uncommitted files on a new branch and commits Unicode messages and reviewed submodule pointers", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  git("commit", "--allow-empty", "-qm", "start");
  const head = git("rev-parse", "HEAD").trim();
  writeFileSync(join(root, "a"), "draft");
  await primary.request({ type: "addRoot", root });
  await repository(root).update({
    type: "createBranch",
    name: "topic",
    from: "HEAD",
  });
  assert.equal(git("branch", "--show-current").trim(), "topic");
  assert.equal(readFileSync(join(root, "a"), "utf8"), "draft");
  git("update-index", "--add", "--cacheinfo", "160000," + head + ",library");
  const page = await readWorkspace(root, { type: "changes" });
  assert.ok(page.snapshot);
  assert.ok(page.changes.some((x) => x.revision === "staged" && x.path === "library"));
  assert.match(
    (
      await readWorkspace(root, {
        type: "document",
        path: "library",
        revision: "staged",
      })
    ).text,
    /Subproject commit/,
  );
  const message = "ב".repeat(4100);
  await applyGitAction(root, {
    type: "commit",
    snapshot: page.snapshot,
    message,
  });
  assert.equal(git("log", "-1", "--format=%s").trim(), message);
  assert.equal(git("rev-parse", "HEAD:library").trim(), head);
});
test("Changes compares staged and working images and encoded text without writing the files", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const versions = (n: number) => [
    Buffer.concat([png, Buffer.from([n])]),
    Buffer.from("\ufeffTree " + n, "utf16le"),
    Buffer.from("caf\xe9 " + n, "latin1"),
  ];
  const names = ["badge.png", "wide.txt", "plain.txt"];
  const write = (n: number) =>
    versions(n).forEach((v, i) => writeFileSync(join(root, names[i]!), v));
  write(1);
  git("add", ".");
  git("commit", "-qm", "Base");
  write(2);
  git("add", ".");
  write(3);
  await primary.request({ type: "addRoot", root });
  for (const revision of ["staged", "working"] as const) {
    const n = revision === "staged" ? 1 : 2;
    for (const [i, path] of names.entries()) {
      const doc = await readWorkspace(root, { type: "document", path, revision });
      const value = (id: number) =>
        i === 0
          ? "data:image/png;base64," + versions(id)[0]!.toString("base64")
          : i === 1
            ? "Tree " + id
            : "caf\u00e9 " + id;
      assert.equal(doc.comparison?.before, value(n));
      assert.equal(doc.comparison.after, value(n + 1));
      assert.equal(
        (await readWorkspace(root, { type: "diffVersion", path, revision })).version,
        doc.version,
      );
      assert.deepEqual(readFileSync(join(root, path)), versions(3)[i]);
    }
  }
  const path = "new.txt";
  writeFileSync(join(root, path), "red");
  const query = { path, revision: "untracked" } as const;
  const first = await readWorkspace(root, { ...query, type: "document" });
  assert.ok(first.version);
  writeFileSync(join(root, path), "blue");
  assert.notEqual(
    first.version,
    (await readWorkspace(root, { ...query, type: "diffVersion" })).version,
  );
});
test("non UTF-8 files and patches are clearly read-only", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  writeFileSync(join(root, "a"), "ok");
  git("add", "a");
  writeFileSync(join(root, "a"), Buffer.from([233, 10]));
  for (const revision of [undefined, "working"] as const) {
    const page = await readWorkspace(root, {
      type: "document",
      path: "a",
      revision,
    });
    assert.match(page.warning ?? "", /UTF-8/);
  }
});
test("a plain folder can initialize Git and retry a failed clone", async (t) => {
  const root = fixture(t);
  await assert.rejects(readWorkspace(root, { type: "changes" }), /not a Git repository/);
  const repo = repository(root);
  const clone = {
    type: "clone",
    url: join(root, "absent"),
    folder: "copy",
  } as const;
  await assert.rejects(repo.send(clone), /Clone failed/);
  assert.equal(existsSync(join(root, "copy")), false);
  await repo.send({ type: "initialize" });
  assert.ok(existsSync(join(root, ".git")));
  await assert.rejects(repo.send({ type: "initialize" }), /already/);
});
test("Git and document paths use host filename rules", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  const read = (path: string) => readWorkspace(root, { type: "document", path });
  if (process.platform === "win32") {
    await assert.rejects(read("a:stream"), /a:stream/);
    for (const path of ["C:drive", "a:stream", "a\\b", "\\\\server\\file"]) {
      await assert.rejects(
        applyGitAction(root, { type: "stage", path, version: "" }),
        /inside the project/,
      );
    }
    return;
  }
  const paths = [":(glob)*", "a", "file:part", "file\\part"];
  for (const path of paths) {
    writeFileSync(join(root, path), path);
    for (const name of [path, join(root, path)]) {
      const doc = await read(name);
      assert.equal(doc.path, path);
      assert.equal(doc.text, path);
    }
  }
  await stageFile(root, paths[0]!);
  assert.equal(git("ls-files", "-z"), paths[0] + "\0");
  await stageAll(root, paths.slice(1));
  assert.equal(git("ls-files", "-z"), paths.join("\0") + "\0");
  await applyGitAction(root, { type: "unstageAll", paths });
  assert.equal(git("ls-files"), "");
});
test("staging checks the actual index blobs before publishing any of a reviewed batch", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const write = (path: string, value: string) => writeFileSync(join(root, path), value);
  write("tracked", "original");
  write("neighbor", "first");
  git("add", "tracked", "neighbor");
  git("commit", "-qm", "Original");
  write("neighbor", "keep staged");
  git("add", "neighbor");
  write("tracked", "version A");
  write("new", "version A");
  const before = git("ls-files", "--stage");
  const review = async () => {
    const page = await readWorkspace(root, { type: "changes", staging: true });
    const rows = page.changes.filter((row) => row.revision !== "staged");
    return {
      type: "stageAll" as const,
      paths: rows.map((row) => row.path),
      versions: rows.map((row) => row.version!),
    };
  };
  const batch = await review();
  assert.deepEqual(batch.paths, ["tracked", "new"]);
  for (const path of batch.paths) {
    const version = batch.versions[batch.paths.indexOf(path)]!;
    write(path, "version B");
    await assert.rejects(applyGitAction(root, { type: "stage", path, version }), /review/i);
    await assert.rejects(applyGitAction(root, batch), /review/i);
    assert.equal(git("ls-files", "--stage"), before);
    assert.equal(readFileSync(join(root, path), "utf8"), "version B");
    write(path, "version A");
  }
  await assert.rejects(
    applyGitAction(root, { ...batch, versions: batch.versions.slice(1) }),
    /review/i,
  );
  await assert.rejects(
    primary.requestRaw({
      type: "git",
      root,
      action: { type: "stage", path: "new" },
    }),
    /Invalid/,
  );
  assert.equal(git("ls-files", "--stage"), before);
  // A clean filter can produce a different blob during add even with identical paths and bytes.
  mkdirSync(join(root, ".git", "info"), { recursive: true });
  write(".git/info/attributes", "new filter=review\n");
  git(
    "config",
    "filter.review.clean",
    'case "$GIT_INDEX_FILE" in *tuki-index-*) echo unexpected ;; *) cat ;; esac',
  );
  git("config", "filter.review.required", "true");
  await assert.rejects(
    applyGitAction(root, batch),
    /review/i,
    "Reject a different blob produced while staging",
  );
  assert.equal(git("ls-files", "--stage"), before);
  assert.equal(existsSync(join(root, ".git", "index.lock")), false);
  git("config", "filter.review.clean", "cat");
  write("new", "version B");
  await applyGitAction(root, await review());
  const { snapshot } = await readWorkspace(root, { type: "changes" });
  assert.ok(snapshot);
  write("new", "version C");
  await applyGitAction(root, {
    type: "commit",
    message: "Reviewed files",
    snapshot,
  });
  assert.equal(git("show", "HEAD:new"), "version B");
  assert.equal(git("show", "HEAD:tracked"), "version A");
  assert.equal(git("show", "HEAD:neighbor"), "keep staged");
  assert.equal(readFileSync(join(root, "new"), "utf8"), "version C");
});

test("a deletion cannot remove an index entry replaced after review", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const path = "route.txt";
  const file = join(root, path);
  writeFileSync(file, "old");
  git("add", path);
  git("commit", "-qm", "Start");
  unlinkSync(file);
  const doc = await readWorkspace(root, {
    type: "document",
    path,
    revision: "working",
  });
  assert.ok(doc.stageVersion);
  writeFileSync(file, "another edit");
  git("add", path);
  unlinkSync(file);
  await assert.rejects(
    applyGitAction(root, { type: "stage", path, version: doc.stageVersion }),
    /review/i,
  );
  assert.equal(git("show", ":" + path), "another edit");
  await stageFile(root, path);
  assert.equal(git("ls-files"), "");
});

test("bulk index actions refuse changed lists and keep working files", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  const paths = ["a", "b"];
  for (const path of paths) writeFileSync(join(root, path), path);
  await assert.rejects(stageAll(root, ["a"]), /changed/);
  assert.equal(git("ls-files"), "");
  await stageAll(root, paths);
  assert.equal(git("ls-files"), "a\nb\n");
  await applyGitAction(root, { type: "unstageAll", paths });
  assert.equal(git("ls-files"), "");
  assert.equal(readFileSync(join(root, "a"), "utf8"), "a");
});
test("cancel only the initiating socket's pending commit", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  writeFileSync(join(root, "a"), "draft");
  git("add", "a");
  const { snapshot } = await readWorkspace(root, { type: "changes" });
  assert.ok(snapshot);
  const hooks = join(root, ".git", "disabled-test-hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho waiting > started\nsleep 8\nexit 1\n", {
    mode: 0o755,
  });
  const job = crypto.randomUUID();
  const pending = applyGitAction(root, {
    type: "commit",
    message: "slow",
    snapshot,
    job,
  }).catch((e: Error) => e.message);
  await t.waitFor(() => assert.ok(existsSync(join(root, "started"))), {
    timeout: 5000,
  });
  const cancel = { type: "cancelGit", job } as const;
  await assert.rejects((await connect()).request(cancel), /no longer running/);
  await assert.rejects(applyGitAction(root, { type: "unstage", path: "a" }), /Wait for Git/);
  await primary.request(cancel);
  assert.match(String(await pending), /cancelled/i);
  assert.equal(git("ls-files").trim(), "a");
});

test("file mutations require a current review and refuse overwrite and traversal", async (t) => {
  const root = fixture(t);
  await primary.request({ type: "addRoot", root });
  const act = (action: object) => primary.requestRaw({ type: "file", root, action });
  mkdirSync(join(root, "a", "b"), { recursive: true });
  await act({ type: "create", path: "a/b/test.txt" });
  assert.ok(existsSync(join(root, "a", "b", "test.txt")));
  await act({ type: "create", path: "plan.txt" });
  assert.equal(readFileSync(join(root, "plan.txt"), "utf8"), "");
  await assert.rejects(act({ type: "create", path: "../escape" }), /inside/);
  await assert.rejects(act({ type: "create", path: ".git/config" }), /inside/);
  const path = "plan.txt",
    version = await act({ type: "review", path });
  writeFileSync(join(root, path), "work");
  await assert.rejects(act({ type: "delete", path, version }), /changed/);
  const fresh = await act({ type: "review", path });
  writeFileSync(join(root, "existing"), "neighbor");
  await assert.rejects(act({ type: "rename", path, version: fresh, to: "existing" }), /exists/);
  await act({ type: "rename", path, version: fresh, to: "new.txt" });
  assert.equal(readFileSync(join(root, "existing"), "utf8"), "neighbor");
  assert.equal(readFileSync(join(root, "new.txt"), "utf8"), "work");
  await act({ type: "createFolder", path: "notes" });
  await assert.rejects(act({ type: "createFolder", path: "../bad" }));
  const rename = async (path: string, to: string) =>
    act({ type: "rename", path, to, version: await act({ type: "review", path }) });
  writeFileSync(join(root, "plan.md"), "first");
  if (!existsSync(join(root, "PLAN.md"))) {
    writeFileSync(join(root, "PLAN.md"), "second");
    await assert.rejects(rename("plan.md", "PLAN.md"), /exists/);
    assert.equal(readFileSync(join(root, "PLAN.md"), "utf8"), "second");
  }
  await rename("new.txt", "New.txt");
  assert.ok(readdirSync(root).includes("New.txt"));
  await rename("New.txt", "notes/New.txt");
  assert.equal(readFileSync(join(root, "notes", "New.txt"), "utf8"), "work");
  assert.ok(!existsSync(join(root, "New.txt")));
  assert.equal(existsSync(join(root, path)), false);
});

test("discard checks working and staged copies again and can restore a deleted file", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const path = "manual/guide";
  mkdirSync(join(root, "manual"));
  const file = join(root, path);
  const review = async () => {
    const { version } = (await primary.request({
      type: "git",
      root,
      action: { type: "reviewDiscard", path },
    })) as { version: string };
    return { type: "discard", path, version } as const;
  };
  await primary.request({ type: "addRoot", root });
  writeFileSync(file, "first");
  const untracked = await review();
  writeFileSync(file, "staged");
  await assert.rejects(applyGitAction(root, untracked), /changed/);
  git("add", path);
  writeFileSync(file, "working");
  const working = await review();
  writeFileSync(file, "replacement");
  git("add", path);
  writeFileSync(file, "working");
  await assert.rejects(applyGitAction(root, working), /changed/);
  assert.equal(readFileSync(file, "utf8"), "working");
  unlinkSync(file);
  rmdirSync(join(root, "manual"));
  await applyGitAction(root, await review());
  assert.equal(readFileSync(file, "utf8"), "replacement");
  assert.equal(git("show", ":manual/guide"), "replacement");
});

test("push shows a redacted pre-push failure and can stop a running hook", async (t) => {
  const root = fixture(t);
  const git = createRepository(root);
  const bare = join(root, "..", "remote");
  git("init", "--bare", "-b", "main", bare);
  git("commit", "--allow-empty", "-qm", "First");
  git("remote", "add", "origin", bare);
  await primary.request({ type: "addRoot", root });
  const repo = repository(root);
  const hooks = join(root, ".git", "disabled-test-hooks");
  mkdirSync(hooks);
  const hook = join(hooks, "pre-push");
  writeFileSync(
    hook,
    "#!/bin/sh\necho 'Run local checks' >&2\necho 'https://secret@example.invalid' >&2\nexit 1\n",
    { mode: 0o755 },
  );
  const push = (job: string) => repo.update({ type: "push", remote: "origin", job });
  await assert.rejects(
    push(crypto.randomUUID()),
    (error: Error) => /Run local checks/.test(error.message) && !error.message.includes("secret"),
  );
  writeFileSync(hook, "#!/bin/sh\necho waiting > pushing\nsleep 12\nexit 1\n");
  const job = crypto.randomUUID();
  const pending = push(job).catch((e: Error) => e.message);
  await t.waitFor(() => assert.ok(existsSync(join(root, "pushing"))), { timeout: 5000 });
  await primary.request({ type: "cancelGit", job });
  assert.match(String(await pending), /cancelled/);
  assert.equal(git("--git-dir=" + bare, "branch", "--list"), "");
});

test("complete merge checks the reviewed index and never silently accepts markers", async (t) => {
  const root = fixture(t),
    git = createRepository(root),
    file = join(root, "garden.txt");
  writeFileSync(file, "Base\n");
  git("add", ".");
  git("commit", "-qm", "Base");
  git("switch", "-qc", "feature");
  writeFileSync(file, "Lake\n");
  git("commit", "-qam", "Lake");
  git("switch", "-q", "main");
  writeFileSync(file, "Tree\n");
  git("commit", "-qam", "Tree");
  await primary.request({ type: "addRoot", root });
  const repo = repository(root),
    other = repository(root, await connect());
  const merge = { type: "merge", source: "refs/heads/feature" } as const;
  const before = git("rev-parse", "HEAD");
  await assert.rejects(repo.update(merge), /conflict/i);
  git("add", "garden.txt");
  await assert.rejects(
    repo.update({ type: "completeMerge" }),
    /marker/,
    "Reject staged conflict markers without explicit review",
  );
  assert.equal(git("rev-parse", "HEAD"), before);
  const staged = await other.inspect();
  assert.deepEqual(staged.merge?.markers, ["garden.txt"]);
  assert.equal(staged.merge?.canAbort, true);
  writeFileSync(file, "Resolved\n");
  assert.deepEqual((await repo.inspect()).merge?.markers, ["garden.txt"]);
  await assert.rejects(other.update({ type: "abortMerge" }, staged), /changed/);
  git("add", "garden.txt");
  await assert.rejects(
    repo.update({ type: "completeMerge", allowMarkers: true }, staged),
    /changed/,
  );
  assert.equal((await repo.inspect()).merge?.canAbort, false);
  await repo.update({ type: "completeMerge" });
  assert.equal(git("log", "-1", "--format=%B").trim(), "Merge branch 'feature'");
  assert.equal(git("show", "HEAD:garden.txt"), "Resolved\n");
  git("reset", "--hard", before.trim());
  await assert.rejects(repo.update(merge), /conflict/i);
  git("add", "garden.txt");
  const reviewed = await repo.inspect();
  await other.update({ type: "completeMerge", allowMarkers: true }, reviewed);
  assert.match(git("show", "HEAD:garden.txt"), /^<<<<<<< HEAD/m);
});

test("a hook may reject an untouched automatic merge without trapping the checkout", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  git("commit", "--allow-empty", "-qm", "Base");
  git("switch", "-qc", "topic");
  writeFileSync(join(root, "new.txt"), "new\n");
  git("add", ".");
  git("commit", "-qm", "Topic");
  git("switch", "-q", "main");
  git("commit", "--allow-empty", "-qm", "Main");
  const hooks = join(root, ".git", "disabled-test-hooks");
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, "pre-merge-commit"),
    "#!/bin/sh\necho 'Review required' >&2\nexit 1\n",
    { mode: 0o755 },
  );
  await primary.request({ type: "addRoot", root });
  const repo = repository(root);
  await assert.rejects(
    repo.update({ type: "merge", source: "refs/heads/topic" }),
    /Review required/,
  );
  const state = await repo.inspect();
  assert.equal(state.merge?.canAbort, true);
  await repo.update({ type: "abortMerge" }, state);
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(existsSync(join(root, "new.txt")), false);
});

test("conflict resolution protects newer edits and stages only the selected file", async (t) => {
  const root = fixture(t),
    git = createRepository(root),
    file = join(root, "garden.txt");
  const binary = join(root, "map.bin"),
    gate = join(root, "gate.txt"),
    bank = join(root, "water", "bank.txt"),
    pond = join(root, "water", "pond.txt");
  mkdirSync(join(root, "water"));
  for (const name of [file, gate, bank, pond]) writeFileSync(name, "Base\n");
  writeFileSync(binary, Buffer.from([0, 1]));
  git("add", ".");
  git("commit", "-qm", "Base");
  git("switch", "-qc", "topic");
  writeFileSync(file, "Lake\n");
  writeFileSync(binary, Buffer.from([0, 2]));
  writeFileSync(pond, "Incoming");
  writeFileSync(bank, "Incoming bank");
  git("rm", "-q", "gate.txt");
  git("commit", "-qam", "Lake");
  git("switch", "-q", "main");
  writeFileSync(file, "Trees\n");
  writeFileSync(binary, Buffer.from([0, 3]));
  writeFileSync(gate, "Current");
  git("rm", "-q", "water/pond.txt", "water/bank.txt");
  git("commit", "-qam", "Trees");
  await primary.request({ type: "addRoot", root });
  const repo = repository(root),
    other = repository(root, await connect());
  await assert.rejects(repo.update({ type: "merge", source: "refs/heads/topic" }), /conflict/i);
  const snapshot = await other.inspect();
  assert.deepEqual(
    snapshot.merge?.conflicts.map((f) => [f.path, f.code, f.binary]),
    [
      ["garden.txt", "UU", false],
      ["gate.txt", "UD", false],
      ["map.bin", "UU", true],
      ["water/bank.txt", "DU", false],
      ["water/pond.txt", "DU", false],
    ],
  );
  const resolve = async (path: string, choice: "current" | "working" | "incoming") => {
    const { review } = await other.preview(path);
    return repo.update({ type: "resolveConflict", path, choice, review });
  };
  const path = "garden.txt";
  const stage = { type: "resolveConflict", path, choice: "working" } as const;
  const original = await other.preview(path);
  writeFileSync(file, "Reviewed\n");
  await assert.rejects(
    other.update({ ...stage, choice: "incoming", review: original.review }, snapshot),
    /changed/,
  );
  const list = await repo.inspect();
  const entries = git("ls-files", "--stage");
  writeFileSync(file, "Temporary scratch\n");
  const preview = await other.preview(path);
  assert.deepEqual(
    [preview.current, preview.incoming, preview.working],
    ["Trees\n", "Lake\n", "Temporary scratch\n"],
  );
  writeFileSync(file, "Reviewed\n");
  for (const choice of ["working", "incoming", "current"] as const) {
    await assert.rejects(
      repo.update({ ...stage, choice, review: preview.review }, list),
      /changed/,
      "Reject a preview of different saved bytes",
    );
    assert.equal(readFileSync(file, "utf8"), "Reviewed\n");
    assert.equal(git("ls-files", "--stage"), entries);
  }
  await assert.rejects(
    primary.requestRaw({
      type: "repository",
      root,
      action: { type: "update", snapshot: list.snapshot, operation: stage },
    }),
    /Invalid workspace command/,
  );
  await assert.rejects(repo.update({ ...stage, review: "" }, list), /changed/);
  const deletion = await other.preview("gate.txt");
  assert.equal(deletion.incoming, null);
  writeFileSync(gate, "Newer");
  await assert.rejects(
    repo.update({ ...stage, path: "gate.txt", choice: "incoming", review: deletion.review }),
    /changed/,
  );
  assert.equal(readFileSync(gate, "utf8"), "Newer");
  const locked = join(root, ".git", "index.lock");
  writeFileSync(locked, "occupied");
  await assert.rejects(resolve(path, "incoming"), /locked/);
  assert.equal(readFileSync(locked, "utf8"), "occupied");
  unlinkSync(locked);
  assert.equal(readFileSync(file, "utf8"), "Reviewed\n");
  assert.equal(git("ls-files", "--stage"), entries);
  await resolve(path, "working");
  assert.equal(git("show", ":garden.txt"), "Reviewed\n");
  assert.deepEqual(
    (await other.inspect()).merge?.conflicts.map((f) => f.path),
    ["gate.txt", "map.bin", "water/bank.txt", "water/pond.txt"],
  );
  await assert.rejects(
    repo.update({ ...stage, path: "../outside", review: preview.review }),
    /conflict/,
  );
  await resolve("map.bin", "incoming");
  assert.deepEqual(readFileSync(binary), Buffer.from([0, 2]));
  await resolve("gate.txt", "incoming");
  assert.equal(existsSync(gate), false);
  unlinkSync(bank);
  unlinkSync(pond);
  rmdirSync(join(root, "water"));
  await resolve("water/bank.txt", "current");
  assert.equal(existsSync(join(root, "water")), false);
  assert.equal(git("ls-files", "--stage", "water/bank.txt"), "");
  assert.equal((await repo.preview("water/pond.txt")).working, null);
  await resolve("water/pond.txt", "incoming");
  assert.equal(readFileSync(pond, "utf8"), "Incoming");
  await other.update({ type: "completeMerge" });
  assert.equal(git("status", "--short"), "");
  assert.equal(git("show", "HEAD:garden.txt"), "Reviewed\n");
});

test("conflict preview refuses unavailable text and preserves edits made by a Git filter", async (t) => {
  const root = fixture(t),
    git = createRepository(root);
  const path = "garden.txt",
    file = join(root, path);
  writeFileSync(file, "Base\n");
  git("add", ".");
  git("commit", "-qm", "Base");
  git("switch", "-qc", "topic");
  writeFileSync(file, "Lake\n");
  git("commit", "-qam", "Lake");
  git("switch", "-q", "main");
  writeFileSync(file, "Park\n");
  git("commit", "-qam", "Park");
  assert.throws(() => git("merge", "topic"));
  await primary.request({ type: "addRoot", root });
  const repo = repository(root);
  const stages = git("ls-files", "--stage");
  writeFileSync(file, Buffer.from([67, 97, 102, 233, 10]));
  await assert.rejects(repo.preview(path), /non-UTF-8/);
  const query = { path, revision: "working" } as const;
  const page = await readWorkspace(root, { type: "document", ...query });
  assert.match(page.warning ?? "", /Non-UTF-8.*external tool/);
  assert.equal(page.text, "");
  assert.equal(page.version, "");
  assert.equal((await readWorkspace(root, { type: "diffVersion", ...query })).version, "");
  writeFileSync(file, "");
  assert.equal((await repo.preview(path)).working, "");
  writeFileSync(file, "Reviewed\n");
  mkdirSync(join(root, ".git", "info"), { recursive: true });
  writeFileSync(join(root, ".git", "info", "attributes"), "garden.txt filter=review\n");
  git(
    "config",
    "filter.review.smudge",
    "if test -f .git/index.lock; then printf 'Later edit' > garden.txt; fi; cat",
  );
  const { review } = await repo.preview(path);
  await assert.rejects(
    repo.update({ type: "resolveConflict", path, choice: "incoming", review }),
    /changed/,
  );
  assert.equal(readFileSync(file, "utf8"), "Later edit");
  assert.equal(git("ls-files", "--stage"), stages);
  assert.equal(existsSync(join(root, ".git", "index.lock")), false);
  git(
    "config",
    "filter.review.smudge",
    "if test -f .git/index.lock; then mv .git/index .git/aside 2>/dev/null; fi; cat",
  );
  const index = join(root, ".git", "index");
  const beforeMove = await repo.preview(path);
  await assert.rejects(
    repo.update({ type: "resolveConflict", path, choice: "incoming", review: beforeMove.review }),
  );
  assert.equal(existsSync(index), false, "Never recreate a missing conflict index");
  assert.equal(readFileSync(file, "utf8"), "Later edit");
  renameSync(join(root, ".git", "aside"), index);
  assert.equal(git("ls-files", "--stage"), stages);
  git("config", "filter.review.smudge", "cat");
  const beforeFilter = await repo.preview(path);
  git("config", "filter.review.smudge", "printf 'Different output'; cat");
  await assert.rejects(
    repo.update({ type: "resolveConflict", path, choice: "incoming", review: beforeFilter.review }),
    /changed/,
  );
  assert.equal(readFileSync(file, "utf8"), "Later edit");
  assert.equal(git("ls-files", "--stage"), stages);
  const project = fixture(t);
  await primary.request({ type: "addRoot", root: project });
  const threadId = (await connect()).views[0].selected;
  const viewer = await connect(threadId),
    peer = await connect(threadId);
  const scope = { threadId, root: project };
  const [tracked] = await viewer.request({ type: "trackRepository", ...scope, path: root });
  assert.ok(tracked);
  const target = { threadId, id: tracked.id };
  const command = { type: "repository", root, target } as const;
  git(
    "config",
    "filter.review.smudge",
    "if test -f .git/index.lock; then touch .git/reading; while ! test -f .git/continue; do sleep 0.1; done; fi; cat",
  );
  const snapshot = (await viewer.request({ ...command, action: { type: "inspect" } })).snapshot;
  const reviewed = await viewer.request({ ...command, action: { type: "conflictPreview", path } });
  const pending = viewer
    .request({
      ...command,
      action: {
        type: "update",
        snapshot,
        operation: { type: "resolveConflict", path, choice: "incoming", review: reviewed.review },
      },
    })
    .catch((error: Error) => error);
  try {
    await t.waitFor(() => assert.ok(existsSync(join(root, ".git", "reading"))), { timeout: 8000 });
    await peer.request({ type: "untrackRepository", ...scope, id: target.id });
  } finally {
    writeFileSync(join(root, ".git", "continue"), "");
  }
  assert.match(String(await pending), /tracked repository changed/i);
  assert.equal(readFileSync(file, "utf8"), "Later edit");
  assert.equal(git("ls-files", "--stage"), stages);
  git("config", "--unset", "filter.review.smudge");
  unlinkSync(file);
  const absent = await repo.preview(path);
  assert.equal(absent.working, null);
  await repo.update({ type: "resolveConflict", path, choice: "working", review: absent.review });
  assert.equal(git("ls-files", "--stage"), "");
  assert.equal(existsSync(file), false);
});

for (const operation of ["rebase", "cherryPick", "revert", "conflicts"] as const) {
  test("paused Git operation " + operation + " offers only valid recovery", async (t) => {
    const root = fixture(t),
      git = createRepository(root),
      file = join(root, "garden.txt");
    writeFileSync(file, "Base\n");
    git("add", ".");
    git("commit", "-qm", "Base");
    git("switch", "-qc", "topic");
    writeFileSync(file, "Lake\n");
    git("commit", "-qam", "Lake");
    git("switch", "-q", "main");
    if (operation === "revert") git("merge", "--ff-only", "topic");
    if (operation === "conflicts") {
      writeFileSync(file, "Stashed\n");
      git("stash", "push", "-qm", "Notes");
    }
    writeFileSync(file, "Trees\n");
    git("commit", "-qam", "Trees");
    const args = {
      rebase: ["rebase", "topic"],
      cherryPick: ["cherry-pick", "topic"],
      revert: ["revert", "--no-edit", "topic"],
      conflicts: ["stash", "apply"],
    };
    assert.throws(() => git(...args[operation]));
    await primary.request({ type: "addRoot", root });
    const repo = repository(root),
      state = await repo.inspect();
    assert.equal(state.merge?.operation, operation);
    const page = await readWorkspace(root, { type: "changes" });
    assert.match(
      page.blocked ?? "",
      {
        rebase: /git rebase/,
        cherryPick: /git cherry-pick/,
        revert: /git revert/,
        conflicts: /stash/,
      }[operation],
    );
    await assert.rejects(repo.update({ type: "abortMerge" }), /merge/i);
    await repo.update({
      type: "resolveConflict",
      choice: "current",
      path: "garden.txt",
      review: (await repo.preview("garden.txt")).review,
    });
    assert.equal(readFileSync(file, "utf8"), operation === "rebase" ? "Lake\n" : "Trees\n");
    assert.equal(git("ls-files", "-u"), "");
    await assert.rejects(repo.update({ type: "completeMerge" }), /merge/i);
  });
}
