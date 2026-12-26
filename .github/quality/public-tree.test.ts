import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const localFiles = [
  /^[^/]+\.html?$/i,
  /(?:^|\/)(?:IDEAS|GAPS|AGENTS\.override|CLAUDE\.local)\.md$/i,
  /(?:^|\/)\.claude\/(?:settings\.local\.json$|projects\/)/i,
  /(?:^|\/)\.codex\/(?:auth\.json$|config\.toml$|history\.jsonl$|memories(?:_v2)?\/|sessions\/)/i,
  /(?:^|\/)\.env(?:\.(?!example$).*)?$/i,
  /\.(?:zip|pem|key|p12|pfx|tuki)$/i,
  /(?:^|\/)(?:id_rsa|id_ed25519|credentials\.json|secrets\.json)$/i,
  /(?:^|\/)(?:running|web|agents|workflow-keys|acp-proxy-chains)\.json$/i,
  /(?:^|\/)(?:\.tuki\/|(?:tuki|phones)\.sqlite3(?:-.*)?$)/i,
];

function isLocalFile(path: string) {
  return localFiles.some((pattern) => pattern.test(path));
}

test("local notes, settings and profiles stay out of the Git index", () => {
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  }).split("\0");
  assert.ok(files.includes("README.md"), "Expected the repository root");
  assert.deepEqual(files.filter(isLocalFile), []);
});

const home =
  /(?:\b[a-z]:[\\/]+users[\\/]+|(?:file:\/\/|(?<![\w./]))\/(?:users|home)\/)(?!(?:demo|example)(?:[\\/"']|$))[\w.-]+/i;
const key = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;

test("only exact sample accounts are allowed in home paths", () => {
  for (const base of ["C:/Users/", "C:\\Users\\", "/Users/", "/home/", "file:///home/"]) {
    assert.match(base + "demo-user/file", home);
    assert.match(base + "demo user/file", home);
    assert.match(base + "example.name/file", home);
    assert.doesNotMatch(base + "demo/file", home);
    assert.doesNotMatch(base + "example", home);
  }
});

test("staged text contains no personal home paths or private keys", () => {
  // Only return filenames. Never include matching lines in a failure report.
  const result = spawnSync(
    "git",
    ["grep", "--cached", "-IlizP", "-e", home.source, "-e", key.source, "--"],
    { cwd: root, encoding: "utf8" },
  );
  assert.ifError(result.error);
  assert.equal(
    result.status,
    1,
    result.stderr || "Review private content in " + result.stdout.split("\0").join(" "),
  );
});

test("local file rules distinguish private files from shared project assets", () => {
  for (const path of [
    "IDEAS.md",
    "GAPS.md",
    "design.html",
    "assets.zip",
    "app/AGENTS.override.md",
    ".claude/settings.local.json",
    ".codex/auth.json",
    ".codex/memories/MEMORY.md",
    ".codex/memories_v2/extensions/ad_hoc/notes/fact.md",
    ".env",
    "app/.env.local",
    "signing.key",
    "profile/running.json",
    "profile/web.json",
    "profile/workflow-keys.json",
    "profile/tuki.sqlite3-wal",
    "profile/phones.sqlite3-wal",
    "backup.tuki",
  ]) {
    assert.ok(isLocalFile(path), path);
  }
  for (const path of [
    "apps/desktop/src/renderer/index.html",
    "apps/web/index.html",
    "apps/docs/src/content/docs/index.mdx",
    ".agents/skills/tuki-docs/SKILL.md",
    "app/.env.example",
    "AGENTS.md",
  ]) {
    assert.ok(!isLocalFile(path), path);
  }
});
