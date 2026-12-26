import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

function workspace(cwd: string) {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Example",
        "-c",
        "user.email=dev@example.org",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  git("init", "-q", "-b", "main");
  function commit(message: string, ...options: string[]) {
    git("commit", "-q", "--allow-empty", "-m", message, ...options);
    return git("rev-parse", "HEAD");
  }
  function check(base: string, head: string, expected: number, author = "contributor") {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("signoff.ts", import.meta.url))],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          BASE_SHA: base,
          HEAD_SHA: head,
          PR_AUTHOR: author,
        },
      },
    );
    assert.equal(result.status, expected, result.stderr);
    assert.doesNotMatch(result.stderr, /example\.org/);
    return result.stderr;
  }
  return { commit, check };
}

test("check each proposed commit against its own author and final trailers", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "signoff-"));
  const { commit, check } = workspace(repo.path);
  const base = commit("Existing history");
  const signed = commit("Change", "-s");
  check(base, signed, 0);
  const wrong = commit("Wrong\n\nSigned-off-by: Other <dev@example.org>");
  const next = commit("Signed", "-s");
  assert.match(check(signed, next, 1), new RegExp(wrong.slice(0, 7)));
  check(wrong, next, 0);
  const quoted = commit("Example\n\nSigned-off-by: Example <dev@example.org>\n\nMore text");
  assert.match(check(next, quoted, 1), /sign-off/i);
  check(base, "", 1);
  check(base, base, 1);
});

test("only Dependabot's own commits in its own pull requests skip the sign-off", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "signoff-"));
  const { commit, check } = workspace(repo.path);
  const bot = "--author=dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>";
  const base = commit("Existing history");
  const update = commit("Bump example from 1.0.0 to 1.0.1", bot);
  check(base, update, 0, "dependabot[bot]");
  check(base, update, 1, "contributor"); // A forged author still needs a sign-off.
  const fix = commit("Adjust the update");
  assert.match(check(base, fix, 1, "dependabot[bot]"), new RegExp(fix.slice(0, 7)));
  const signed = commit("Adjust the update", "-s");
  check(fix, signed, 0, "dependabot[bot]");
  const lookalike = commit("Bump", "--author=dependabot[bot] <dev@example.org>");
  check(signed, lookalike, 1, "dependabot[bot]");
});
