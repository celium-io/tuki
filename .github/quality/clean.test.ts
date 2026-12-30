import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { moveAll, outputs, taskTemp } from "./clean.ts";
import { readYaml } from "./repository/config.ts";

const script = fileURLToPath(new URL("./clean.ts", import.meta.url));

function write(path: string, value = "x") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

// A real repository with two linked worktrees and its own temporary directory.
function fixture() {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "clean-"));
  const base = join(dir.path, "tmp");
  const repo = join(dir.path, "repo");
  mkdirSync(base);
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  write(join(repo, ".gitignore"), "/target/\n/coverage/\n.moon/cache/\nnode_modules/\n");
  write(join(repo, "source"), "committed");
  git("add", ".");
  git(
    ...["user.name=Example", "user.email=test@example.org", "commit.gpgsign=false"].flatMap(
      (value) => ["-c", value],
    ),
    "commit",
    "-qm",
    "fixture",
  );
  const [mine, other] = ["mine", "other"].map((name) => {
    git("worktree", "add", "-q", "-b", name, join(dir.path, name));
    return join(dir.path, name);
  }) as [string, string];
  function run(cwd: string, env: NodeJS.ProcessEnv = {}, ...args: string[]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        CARGO_TARGET_DIR: undefined,
        CARGO_LLVM_COV_TARGET_DIR: undefined,
        TUKI_TASK_TEMP_BASE: base,
        ...env,
      },
    });
    assert.ifError(result.error);
    return { ...result, output: result.stdout + result.stderr };
  }
  const temp = (cwd: string) => {
    const result = run(cwd, {}, "temp");
    assert.equal(result.status, 0, result.output);
    return result.stdout.trim();
  };
  return { dir, base, repo, mine, other, git, run, temp, [Symbol.dispose]: () => dir.remove() };
}

test("cleaning removes this worktree's output and keeps edits, dependencies and other worktrees", () => {
  using f = fixture();
  for (const root of [f.mine, f.other]) {
    write(join(root, "target/debug/tuki-server"));
    write(join(root, "target/llvm-cov-target/debug/tuki-server"));
    write(join(root, "coverage/rust.json"));
    write(join(root, "node_modules/package/index.js"));
    write(join(root, "source"), "edited");
    write(join(root, "untracked"));
    write(join(f.temp(root), "profile/tuki.sqlite3"));
  }
  assert.notEqual(f.temp(f.mine), f.temp(f.other));
  assert.equal(f.temp(f.mine), f.temp(f.mine), "Reuse the folder this worktree already owns");
  const temps = [f.temp(f.mine), f.temp(f.other)] as const;
  const result = f.run(f.mine);
  assert.equal(result.status, 0, result.output);
  for (const path of ["target", "coverage"]) {
    assert.ok(!existsSync(join(f.mine, path)), "Remove " + path);
    assert.ok(existsSync(join(f.other, path)), "Keep the other worktree's " + path);
  }
  assert.ok(!existsSync(temps[0]), "Remove this worktree's temporary folder");
  assert.ok(existsSync(join(temps[1], "profile/tuki.sqlite3")), "Keep the other temporary folder");
  assert.ok(existsSync(join(f.mine, "node_modules/package/index.js")));
  assert.equal(
    execFileSync("git", ["status", "--porcelain"], { cwd: f.mine, encoding: "utf8" }),
    " M source\n?? untracked\n",
  );
  assert.deepEqual(readdirSync(join(f.mine, ".moon/cache")), []);
  const again = f.run(f.mine);
  assert.equal(again.status, 0, again.output);
  assert.match(again.output, /Nothing to clean/);
});

test("a live process keeps every folder until it exits", async () => {
  using f = fixture();
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    await once(child, "spawn");
    const temp = f.temp(f.mine);
    write(join(f.mine, "target/debug/tuki-server"));
    for (const [path, value] of [
      [join(f.mine, "target/mutations/.tuki-mutation-lock"), String(child.pid)],
      [join(f.mine, "target/check/a/b/c/running.json"), JSON.stringify({ pid: child.pid })],
      [join(temp, "tuki-e2e-a/.profile/running.json"), JSON.stringify({ pid: child.pid })],
      [join(temp, "running.json"), "{"],
    ] as const) {
      write(path, value);
      const result = f.run(f.mine);
      assert.equal(result.status, 1, path);
      assert.ok(result.output.includes(path), result.output);
      assert.ok(existsSync(join(f.mine, "target/debug/tuki-server")), "Keep output for " + path);
      assert.ok(existsSync(temp), "Keep the profile for " + path);
      rmSync(path);
    }
    write(join(f.mine, "target/mutations/.tuki-mutation-lock"), String(child.pid));
  } finally {
    const exit = once(child, "exit");
    child.kill();
    await exit;
  }
  const result = f.run(f.mine);
  assert.equal(result.status, 0, result.output);
  assert.ok(!existsSync(join(f.mine, "target")), "A dead owner must not block cleanup");
});

test(
  "a running program keeps every folder",
  { skip: process.platform === "darwin" && "macOS allows writes to a running program" },
  async () => {
    using f = fixture();
    write(join(f.mine, "coverage/rust.json"));
    const temp = f.temp(f.mine);
    for (const folder of [join(f.mine, "target/debug"), join(temp, "build")]) {
      const program = join(folder, process.platform === "win32" ? "server.exe" : "server");
      mkdirSync(folder, { recursive: true });
      copyFileSync(process.execPath, program);
      const child = spawn(program, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      try {
        await once(child, "spawn");
        const result = f.run(f.mine);
        assert.equal(result.status, 1, result.output);
        assert.ok(result.output.includes(program + " is in use"), result.output);
        assert.ok(existsSync(program), "Keep the running program");
        assert.ok(existsSync(join(f.mine, "coverage/rust.json")), "Keep the other folders");
      } finally {
        const exit = once(child, "exit");
        child.kill();
        await exit;
      }
      rmSync(program, { maxRetries: 8, retryDelay: 150 });
    }
    assert.equal(f.run(f.mine).status, 0);
  },
);

test(
  "an open file restores the folders already moved",
  { skip: process.platform !== "win32" && "Only Windows refuses to move open files" },
  () => {
    using f = fixture();
    const temp = f.temp(f.mine);
    write(join(f.mine, "target/debug/one"));
    write(join(f.mine, "coverage/rust.json"));
    for (const file of [join(f.mine, "coverage/rust.json"), join(temp, "profile/tuki.sqlite3")]) {
      write(file);
      const handle = openSync(file, "r");
      try {
        const result = f.run(f.mine);
        assert.equal(result.status, 1, result.output);
        assert.match(result.output, /is in use\. Nothing was removed/);
        assert.ok(existsSync(join(f.mine, "target/debug/one")), "Restore the first folder");
        assert.ok(existsSync(file));
        assert.deepEqual(readdirSync(join(f.mine, ".moon/cache")), []);
      } finally {
        closeSync(handle);
      }
    }
    assert.equal(f.run(f.mine).status, 0);
    assert.ok(!existsSync(temp));
  },
);

test("cleaning never follows a link or deletes tracked files", () => {
  using f = fixture();
  const outside = join(f.dir.path, "outside");
  write(join(outside, "keep"));
  symlinkSync(outside, join(f.mine, "target"), "junction");
  const linked = f.run(f.mine);
  assert.equal(linked.status, 1);
  assert.match(linked.output, /target is a link/);
  assert.ok(existsSync(join(outside, "keep")));
  rmSync(join(f.mine, "target"));
  for (const folder of [join(f.mine, "target/packages"), join(f.temp(f.mine), "project")]) {
    mkdirSync(folder, { recursive: true });
    symlinkSync(outside, join(folder, "linked"), "junction");
  }
  const nested = f.run(f.mine);
  assert.equal(nested.status, 0, nested.output);
  assert.ok(existsSync(join(outside, "keep")), "Remove a nested link without its contents");

  write(join(f.mine, "coverage/notes"));
  execFileSync("git", ["add", "-f", "coverage/notes"], { cwd: f.mine, stdio: "pipe" });
  const tracked = f.run(f.mine);
  assert.equal(tracked.status, 1);
  assert.match(tracked.output, /tracked files/);
  assert.ok(existsSync(join(f.mine, "coverage/notes")));
});

test("a linked Moon cache cannot expose another checkout's interrupted cleanup", () => {
  using f = fixture();
  const cache = join(f.other, ".moon/cache");
  const edit = join(cache, "removing-ABC123/0/notes");
  write(edit, "another checkout");
  mkdirSync(join(f.mine, ".moon"));
  symlinkSync(cache, join(f.mine, ".moon/cache"), "junction");
  write(join(f.mine, "target/debug/one"));
  const result = f.run(f.mine);
  assert.ok(existsSync(edit), "Keep the linked cache's files");
  assert.equal(result.status, 1, result.output);
  assert.ok(existsSync(join(f.mine, "target/debug/one")));
});

test("recovery protects tracked files, ordinary cache entries and newly unignored work", () => {
  using f = fixture();
  const cache = join(f.mine, ".moon/cache");
  const tracked = join(cache, "removing-ABC123/notes");
  write(tracked);
  execFileSync("git", ["add", "-f", tracked], { cwd: f.mine, stdio: "pipe" });
  write(join(f.mine, "target/debug/one"));
  assert.equal(f.run(f.mine).status, 1, "Refuse a tracked recovery file");
  assert.ok(existsSync(tracked));
  assert.ok(existsSync(join(f.mine, "target/debug/one")));
  const notes = join(f.other, "coverage/notes");
  write(notes);
  write(join(f.other, ".gitignore"), ".moon/cache/\n");
  assert.equal(f.run(f.other).status, 1, "Refuse unignored files");
  assert.ok(existsSync(notes));
  write(join(f.other, ".gitignore"), "/coverage/\n.moon/cache/\n");
  const unrelated = join(f.other, ".moon/cache/removing-backups/keep");
  write(unrelated);
  assert.equal(f.run(f.other).status, 0);
  assert.ok(existsSync(unrelated), "Only retry cleanup's own staging directories");
});

test("a temporary base inside a Git checkout cannot expose tracked work", () => {
  using f = fixture();
  for (const parent of [f.repo, f.other]) {
    const base = join(parent, "scratch");
    mkdirSync(base);
    const env = { TUKI_TASK_TEMP_BASE: base };
    const temp = join(base, basename(f.temp(f.mine)));
    write(join(temp, ".tuki-worktree"), f.mine);
    const notes = join(temp, "notes");
    write(notes);
    execFileSync("git", ["add", notes], { cwd: parent, stdio: "pipe" });
    const result = f.run(f.mine, env);
    assert.ok(existsSync(notes), "Keep tracked work in the temporary base");
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /outside Git/);
    assert.equal(f.run(f.other, env, "temp").status, 1);
    assert.deepEqual(readdirSync(base), [basename(temp)]);
  }
});

test("a temporary folder with a copied marker is left alone", () => {
  using f = fixture();
  const copy = join(f.base, "tuki-task-copy");
  write(join(copy, ".tuki-worktree"), f.mine);
  write(join(copy, "notes"));
  assert.equal(f.run(f.mine).status, 0);
  assert.ok(existsSync(join(copy, "notes")), "Keep the unrelated copy");
});

test("the mutation runner keeps its source copy in the marked folder", () => {
  using f = fixture();
  const root = join(f.mine, "apps/web");
  write(join(root, "node_modules/example/index.cjs"), "module.exports = 'loaded'");
  write(join(root, "host.ts"), 'page.replace("<html ", \'<html data-paired="true" \')');
  const record = join(f.mine, "record");
  // Observe the real baseline's working directory before a deliberate failure.
  write(
    join(root, "host.test.ts"),
    `
    import { writeFileSync } from "node:fs";
    import example from "example/index.cjs";
    writeFileSync(process.env.RECORD, JSON.stringify([process.cwd(), example]));
    throw Error("stop after recording the copy");
  `,
  );
  const runner = fileURLToPath(new URL("./run-mutations.ts", import.meta.url));
  const result = spawnSync(process.execPath, [runner, "web-host"], {
    cwd: f.mine,
    encoding: "utf8",
    env: {
      ...process.env,
      NODE_TEST_CONTEXT: undefined,
      RECORD: record,
      TUKI_TASK_TEMP_BASE: f.base,
    },
  });
  assert.match(result.stdout + result.stderr, /stop after recording the copy/);
  const [copy, value] = JSON.parse(readFileSync(record, "utf8"));
  assert.equal(value, "loaded");
  assert.equal(dirname(dirname(copy)), f.temp(f.mine), "Keep mutation copies in the task folder");
  assert.ok(!existsSync(copy));
  assert.ok(existsSync(join(root, "node_modules/example/index.cjs")));
});

test("a build folder outside the worktree is reported and kept", () => {
  using f = fixture();
  const outside = join(f.dir.path, "build");
  write(join(outside, "debug/tuki-server"));
  for (const key of ["CARGO_TARGET_DIR", "CARGO_LLVM_COV_TARGET_DIR"]) {
    const result = f.run(f.mine, { [key]: outside });
    assert.equal(result.status, 0, result.output);
    assert.ok(result.output.includes("Kept " + outside), result.output);
    assert.ok(existsSync(join(outside, "debug/tuki-server")));
  }
  assert.doesNotMatch(f.run(f.mine, { CARGO_TARGET_DIR: "target/custom" }).output, /Kept/);
});

test("leftovers from removed worktrees go, and folders without proof of ownership stay", () => {
  using f = fixture();
  const gone = f.temp(f.other);
  write(join(gone, "profile/tuki.sqlite3"));
  f.git("worktree", "remove", "--force", f.other);
  const offline = join(f.base, "tuki-task-offline");
  write(join(offline, ".tuki-worktree"), join(f.dir.path, "missing-drive", "worktree"));
  const unmounted = join(f.base, "tuki-task-unmounted");
  mkdirSync(join(f.dir.path, "mount"));
  write(join(unmounted, ".tuki-worktree"), join(f.dir.path, "mount", "worktree"));
  const relative = join(f.base, "tuki-task-relative");
  write(join(relative, ".tuki-worktree"), "missing");
  const unreadable = join(f.base, "tuki-task-unreadable");
  mkdirSync(join(unreadable, ".tuki-worktree"), { recursive: true });
  const unmarked = join(f.base, "tuki-task-unmarked");
  write(join(unmarked, "file"));
  const unrelated = join(f.base, "tuki-rpc-other");
  write(join(unrelated, "file"));
  const live = gone + ".removing-2";
  write(join(live, ".tuki-worktree"), f.other);
  write(join(live, ".profile/running.json"), JSON.stringify({ pid: process.pid }));
  const result = f.run(f.mine);
  assert.equal(result.status, 0, result.output);
  assert.ok(!existsSync(gone), "Remove a leftover whose worktree is gone");
  assert.ok(existsSync(offline), "An unreachable parent does not prove removal");
  assert.ok(existsSync(unmounted), "An empty mount point does not prove removal");
  for (const folder of [offline, unmounted])
    assert.ok(result.output.includes("Kept " + folder), "Report " + folder);
  assert.ok(existsSync(relative));
  assert.ok(existsSync(unreadable));
  assert.ok(existsSync(unmarked));
  assert.ok(existsSync(unrelated));
  assert.ok(existsSync(live), "Keep a leftover that a process still uses");
});

test("a worktree inside a folder to be removed keeps its edits", () => {
  using f = fixture();
  write(join(f.mine, "target/debug/one"));
  const temp = f.temp(f.mine);
  for (const [index, nested] of [
    join(temp, "package-check"),
    join(f.mine, "target/package-check"),
    join(f.mine, "coverage"),
  ].entries()) {
    f.git("worktree", "add", "-q", "-b", "nested-" + index, nested);
    write(join(nested, "source"), "edited");
    const result = f.run(f.mine);
    assert.equal(result.status, 1, result.output);
    assert.ok(result.output.includes(nested), result.output);
    assert.equal(readFileSync(join(nested, "source"), "utf8"), "edited");
    assert.ok(existsSync(join(f.mine, "target/debug/one")));
    f.git("worktree", "remove", "--force", nested);
  }
  const orphan = f.temp(f.other);
  const nested = join(orphan, "package-check");
  f.git("worktree", "add", "-q", "-b", "nested-orphan", nested);
  f.git("worktree", "remove", "--force", f.other);
  assert.equal(f.run(f.mine).status, 0);
  assert.ok(existsSync(join(nested, "source")), "Keep a worktree in another leftover");
});

test("a shell using one checkout's folder never nests another checkout inside it", () => {
  using f = fixture();
  const mine = f.temp(f.mine);
  const other = f.run(f.other, { TUKI_TASK_TEMP_BASE: mine }, "temp").stdout.trim();
  assert.equal(other, f.temp(f.other));
  assert.equal(dirname(other), f.base);
  // A shell can also use a subfolder that has no marker of its own.
  const base = join(mine, "tmp");
  mkdirSync(base);
  const nested = f.run(f.other, { TUKI_TASK_TEMP_BASE: base }, "temp").stdout.trim();
  assert.equal(dirname(nested), base);
  const refused = f.run(f.mine);
  assert.equal(refused.status, 1, refused.output);
  assert.ok(refused.output.includes(f.other), refused.output);
  assert.ok(existsSync(nested));
  assert.equal(f.run(f.other, { TUKI_TASK_TEMP_BASE: base }).status, 0);
  assert.equal(f.run(f.mine).status, 0);
  assert.ok(existsSync(other));
});

test("simultaneous callers share one marked folder", async () => {
  using f = fixture();
  const results = await Promise.all(
    Array.from({ length: 8 }, async () => {
      const child = spawn(process.execPath, [script, "temp"], {
        cwd: f.mine,
        env: { ...process.env, TUKI_TASK_TEMP_BASE: f.base },
        stdio: ["ignore", "pipe", "inherit"],
      });
      const [output] = await Promise.all([text(child.stdout), once(child, "exit")]);
      return [child.exitCode, output.trim()];
    }),
  );
  const [first] = results;
  assert.equal(first![0], 0);
  for (const result of results) assert.deepEqual(result, first);
  assert.deepEqual(readdirSync(f.base), [basename(first![1] as string)]);
});

test("an unfinished record blocks cleanup only while it could still be written", () => {
  using f = fixture();
  const file = join(f.temp(f.mine), "profile/running.json");
  write(file, "{");
  assert.equal(f.run(f.mine).status, 1);
  const old = new Date(Date.now() - 120_000);
  utimesSync(file, old, old);
  assert.equal(f.run(f.mine).status, 0, "A crashed writer must not block cleanup forever");
});

test(
  "a leftover with an open file stays complete",
  { skip: process.platform !== "win32" && "Only Windows refuses to move open files" },
  () => {
    using f = fixture();
    const gone = f.temp(f.other);
    for (const name of ["a", "b", "c"]) write(join(gone, name, "file"));
    f.git("worktree", "remove", "--force", f.other);
    const handle = openSync(join(gone, "b/file"), "r");
    try {
      const result = f.run(f.mine);
      assert.equal(result.status, 0, result.output);
      assert.ok(result.output.includes("Kept " + gone), result.output);
      for (const name of ["a", "b", "c"]) assert.ok(existsSync(join(gone, name, "file")), name);
    } finally {
      closeSync(handle);
    }
    f.run(f.mine);
    assert.ok(!existsSync(gone));
  },
);

test(
  "output that could not be restored survives the next refused cleanup",
  { skip: process.platform !== "win32" && "Only Windows refuses to move open files" },
  () => {
    using f = fixture();
    const cache = join(f.mine, ".moon/cache");
    write(join(cache, "removing-ABC123/0/debug/one"));
    write(join(f.mine, "target/debug/two"));
    write(join(f.mine, "coverage/rust.json"));
    for (const file of ["coverage/rust.json", ".moon/cache/removing-ABC123/0/debug/one"]) {
      const handle = openSync(join(f.mine, file), "r");
      try {
        const result = f.run(f.mine);
        assert.equal(result.status, 1, result.output);
        assert.match(result.output, /Nothing was removed/);
        assert.ok(existsSync(join(cache, "removing-ABC123/0/debug/one")), file);
        assert.ok(existsSync(join(f.mine, "target/debug/two")), file);
      } finally {
        closeSync(handle);
      }
    }
    assert.equal(f.run(f.mine).status, 0);
    assert.deepEqual(readdirSync(cache), []);
  },
);

test("a folder that cannot return after a refused move is kept and named", () => {
  using f = fixture();
  const from = join(f.mine, "target");
  const to = join(f.mine, "aside");
  write(join(from, "one"));
  // Stand in for a build that recreates its folder before the second move fails.
  const moves = [[from, to] as [string, string]];
  Object.defineProperty(moves, 1, {
    enumerable: true,
    get: () => {
      write(join(from, "two"));
      return [join(f.mine, "missing"), join(f.mine, "other")];
    },
  });
  assert.throws(
    () => moveAll(moves),
    (error: Error) => {
      assert.ok(error.message.includes(from + " is at " + to), error.message);
      assert.doesNotMatch(error.message, /Nothing was removed/);
      return true;
    },
  );
  assert.ok(existsSync(join(to, "one")));
  assert.ok(existsSync(join(from, "two")));
});

test(
  "a removal that fails midway keeps the marker for the next run",
  { skip: (process.platform === "win32" || process.getuid?.() === 0) && "Needs Unix permissions" },
  () => {
    using f = fixture();
    const gone = f.temp(f.other);
    write(join(gone, "locked/file"));
    f.git("worktree", "remove", "--force", f.other);
    chmodSync(join(gone, "locked"), 0o500);
    assert.equal(f.run(f.mine).status, 0);
    assert.ok(f.run(f.mine).output.includes("Kept " + gone + ".removing-"));
    const [left, ...rest] = readdirSync(f.base);
    assert.ok(left, "Keep what could not be removed");
    assert.deepEqual(rest, []);
    assert.ok(existsSync(join(f.base, left, ".tuki-worktree")));
    chmodSync(join(f.base, left, "locked"), 0o700);
    assert.equal(f.run(f.mine).status, 0);
    assert.deepEqual(readdirSync(f.base), []);
  },
);

test("an interrupted cleanup finishes on the next run", () => {
  using f = fixture();
  const temp = f.temp(f.mine);
  write(join(temp, "file"));
  renameSync(temp, temp + ".removing-1");
  write(join(f.mine, "target/debug/one"));
  mkdirSync(join(f.mine, ".moon/cache/removing-ABC123"), { recursive: true });
  renameSync(join(f.mine, "target"), join(f.mine, ".moon/cache/removing-ABC123/0"));
  const result = f.run(f.mine);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(readdirSync(join(f.mine, ".moon/cache")), []);
  assert.deepEqual(readdirSync(f.base), []);
  const leftover = join(f.mine, ".moon/cache/removing-X1Y2Z3");
  write(join(leftover, "0/debug/one"));
  const retry = f.run(f.mine);
  assert.equal(retry.status, 0, retry.output);
  assert.ok(!existsSync(leftover));
  assert.ok(retry.output.includes("Removed " + leftover), retry.output);
});

test("cleaning works while its own folder is the temporary directory", () => {
  using f = fixture();
  const temp = f.temp(f.mine);
  const env = { TUKI_TASK_TEMP_BASE: temp, TEMP: temp, TMP: temp, TMPDIR: temp };
  assert.equal(f.run(f.mine, env, "temp").stdout.trim(), temp, "Never nest the folder");
  write(join(temp, "profile/tuki.sqlite3"));
  const result = f.run(f.mine, env);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(readdirSync(f.base), []);
});

test("cleaning runs only from a checkout root and rejects unknown arguments", () => {
  using f = fixture();
  write(join(f.mine, "target/debug/one"));
  mkdirSync(join(f.mine, "nested"));
  const nested = f.run(join(f.mine, "nested"));
  assert.equal(nested.status, 1);
  assert.match(nested.output, /root of a checkout/);
  const unknown = f.run(f.mine, {}, "--all");
  assert.equal(unknown.status, 1);
  assert.match(unknown.output, /Expected no argument or temp/);
  assert.ok(existsSync(join(f.mine, "target/debug/one")));
});

test("a temporary folder claimed by another checkout is refused", () => {
  using f = fixture();
  const temp = f.temp(f.mine);
  writeFileSync(join(temp, ".tuki-worktree"), f.other);
  for (const args of [[], ["temp"]]) {
    const result = f.run(f.mine, {}, ...args);
    assert.equal(result.status, 1);
    assert.match(result.output, /belongs to another checkout/);
  }
  assert.ok(existsSync(temp));
});

test("every listed output is ignored and temporary names stay short", async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  for (const file of globSync("{apps,libs}/*/moon.yml", { cwd: root })) {
    const { tasks } = await readYaml<{ tasks: Record<string, { outputs?: string[] }> }>(
      file.replaceAll("\\", "/"),
    );
    for (const output of Object.values(tasks).flatMap((task) => task.outputs ?? [])) {
      // Generated bindings are committed.
      if (output === "bindings/**/*") continue;
      const path = dirname(file).replaceAll("\\", "/") + "/" + output;
      assert.ok(outputs.includes(path), "Clean the declared output " + path);
    }
  }
  for (const path of outputs) {
    const result = spawnSync("git", ["check-ignore", "-q", "--no-index", path + "/file"], {
      cwd: root,
    });
    assert.equal(result.status, 0, path + " must stay ignored");
  }
  using base = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "clean-base-"));
  const temp = taskTemp(root, base.path);
  assert.match(basename(temp), /^tuki-task-[0-9a-f]{8}$/);
});

test("the mutation runner requires the intended assertion even when the log or cause quotes it", () => {
  using f = fixture();
  const root = join(f.mine, "libs/client/src/chat");
  const runner = fileURLToPath(new URL("./run-mutations.ts", import.meta.url));
  write(
    join(root, "diagram.ts"),
    "export const hidden = (entries) => !entries.at(-1)?.isIntersecting;",
  );
  const run = (body: string) => {
    write(
      join(root, "diagram.test.ts"),
      `
      import { test } from "node:test";
      import assert from "node:assert/strict";
      import { hidden } from "./diagram.ts";
      test("only visible diagrams reach a worker and cancelled rows cannot publish", { timeout: 100 }, async () => {
        if (!hidden([])) { ${body} }
      });
      `,
    );
    const result = spawnSync(process.execPath, [runner, "diagrams"], {
      cwd: f.mine,
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, TUKI_TASK_TEMP_BASE: f.base },
    });
    assert.match(result.stdout, /Baseline passed for src\/chat\/diagram.ts/);
    return result;
  };
  const message = "hidden rows must not start the renderer";
  const detected = run(`await assert.doesNotReject(Promise.reject(Error("No")), "${message}");`);
  assert.equal(detected.status, 0, detected.stderr);
  assert.match(detected.stdout, /Detected omitted/);
  for (const body of [
    "return;",
    `console.log("${message}"); assert.fail("unrelated failure");`,
    `await assert.doesNotReject(Promise.reject(Error("${message}")), "unrelated failure");`,
    `throw Error("${message}");`,
    "await new Promise(resolve => setTimeout(resolve, 250));",
  ]) {
    const result = run(body);
    assert.equal(result.status, 1, body);
    assert.doesNotMatch(result.stdout, /Detected omitted/);
    assert.match(result.stderr, /Expected only the mutation to trip the assertion/);
  }
});
