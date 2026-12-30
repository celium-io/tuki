// Agents own sign-in. Tuki product code must never handle provider credentials.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const product = [
  "apps/cli/src",
  "apps/server/src",
  "apps/desktop/src",
  "apps/web",
  "apps/mobile",
  "apps/push-relay",
  "libs/client/src",
  "libs/protocol/src",
];
const forbidden = [
  // Token and key variables read by agent programs.
  /\b(?:CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_API_KEY|OPENAI_API_KEY|CODEX_API_KEY)\b/,
  /\b(?:XAI_API_KEY|KIMI_API_KEY|KIMI_CODE_API_KEY|KIRO_API_KEY|PI_CODING_AGENT_AUTH_JSON)\b/,
  /\b(?:GEMINI_API_KEY|COPILOT_GITHUB_TOKEN|QWEN_API_KEY|CLINE_API_KEY|OPENCODE_API_KEY|KILO_API_KEY)\b/,
  // Credential stores written by agent programs.
  /\.credentials\.json|\b(?:auth|oauth_creds)\.json\b|\boauthAccount\b/,
  // Provider sign-in endpoints and key formats.
  /claude\.ai\/oauth|(?:console|platform)\.(?:anthropic|claude)\.com\/v1\/oauth|auth\.openai\.com|\bsk-ant-/,
];

test("credential patterns cover provider tokens, stores and sign-in endpoints", () => {
  const matches = (text: string) => forbidden.some((pattern) => pattern.test(text));
  for (const text of [
    "env.CLAUDE_CODE_OAUTH_TOKEN",
    'process.env["ANTHROPIC_API_KEY"]',
    "env.GEMINI_API_KEY",
    "env.COPILOT_GITHUB_TOKEN",
    "env.QWEN_API_KEY",
    "env.CLINE_API_KEY",
    "env.OPENCODE_API_KEY",
    "env.KILO_API_KEY",
    "oauth_creds.json",
    "env.XAI_API_KEY",
    "env.KIMI_CODE_API_KEY",
    "env.KIRO_API_KEY",
    "env.PI_CODING_AGENT_AUTH_JSON",
    "join(claude, '.credentials.json')",
    'codex_home.join("auth.json")',
    "config.oauthAccount",
    "https://claude.ai/oauth/authorize",
    "https://console.anthropic.com/v1/oauth/token",
    "https://platform.claude.com/v1/oauth/token",
    "https://auth.openai.com/oauth/token",
    "sk-ant-api03-example",
  ])
    assert.ok(matches(text), text);
  for (const text of [
    "Sign in to Claude Code or Codex.",
    "@agentclientprotocol/claude-agent-acp",
    "CLAUDE_CONFIG_DIR",
    "authMethods",
    "package.json",
  ])
    assert.ok(!matches(text), text);
});

// Reviewed lines that name a credential store only to keep it out of Tuki.
// Each entry is the exact trimmed line, so any other use in the file still fails.
const reviewed = [
  {
    file: "apps/server/src/runtime/unifier/skills.rs",
    line: '| "oauth_creds.json"',
    reason: "Refuses to share a skill containing an OAuth credential store.",
  },
  {
    file: "apps/server/src/runtime/unifier/skills.rs",
    line: '| "auth.json"',
    reason: "Refuses to share a skill folder that contains an agent's credential file.",
  },
];

// Split `git grep -nz` output into unreviewed locations and unused reviewed lines.
// Each reviewed line excuses one occurrence, so a copy elsewhere in the file still fails.
function audit(output: string, allowed = reviewed) {
  const unused = new Set(allowed);
  const found = [];
  for (const match of output.split("\n").filter(Boolean)) {
    const [file, line, text] = match.split("\0");
    assert.ok(file && line && text !== undefined, "Invalid grep result");
    const entry = [...unused].find((item) => item.file === file && item.line === text.trim());
    if (!entry || !unused.delete(entry)) found.push(file + ":" + line);
  }
  // Report locations only. Never include matching text.
  return { found, stale: [...unused].map((item) => item.file) };
}

test("each reviewed line excuses exactly one occurrence", () => {
  for (const entry of reviewed) {
    const { file, line } = entry;
    const check = (output: string) => audit(output, [entry]);
    const at = (n: number, text = "    " + line) => file + "\0" + n + "\0" + text + "\n";
    assert.deepEqual(check(at(57)), { found: [], stale: [] });
    assert.deepEqual(check(at(57) + at(90)), { found: [file + ":90"], stale: [] });
    assert.deepEqual(check(at(57, line + " // changed")), { found: [file + ":57"], stale: [file] });
    assert.deepEqual(check(""), { found: [], stale: [file] });
    assert.deepEqual(check("other.rs\0" + 3 + "\0" + line + "\n"), {
      found: ["other.rs:3"],
      stale: [file],
    });
  }
});

test("product code never handles provider credentials", () => {
  const args = ["grep", "--cached", "-InzP"];
  for (const pattern of forbidden) args.push("-e", pattern.source);
  const result = spawnSync("git", [...args, "--", ...product], { cwd: root, encoding: "utf8" });
  assert.ifError(result.error);
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  const { found, stale } = audit(result.stdout);
  assert.deepEqual(found, [], "Review credential handling in " + found.join(", "));
  assert.deepEqual(stale, [], "Remove stale reviewed lines");
});

test("the repository rules keep provider sign-in with the agent", async () => {
  const rules = await readFile(new URL("AGENTS.md", root), "utf8");
  const section = rules.split("## Agent accounts and provider terms")[1]?.split("\n## ")[0];
  assert.ok(section, "AGENTS.md lacks the provider terms section");
  assert.match(section, /own ACP auth methods or its own terminal login/);
  assert.match(section, /Never read, store, log, snapshot or replay provider credentials/);
  assert.match(section, /provider-terms\.test\.ts/);
  assert.match(section, /reviewed ACP Registry icons only to identify agents inside Tuki/);
  assert.match(section, /neutral agent icon/);
});

// Only the in-app icon component uses the reviewed ACP snapshot.
const iconDirectory = "libs/client/src/agents/registryIcons/";
const brandPackages = /^(?:@lobehub\/icons|simple-icons|@icons-pack\/|react-icons$)/;
const brandFiles =
  /(?:^|[/._-])(?:anthropic|claude|openai|chatgpt|codex|gemini|copilot|cursor|grok|antigravity|kiro|githubcopilot|muse|opencode|pi(?=[._-]))[^/]*\.(?:svg|png|ico|webp)$/i;

function unreviewedImage(path: string) {
  if (path.startsWith(iconDirectory))
    return !/^[a-z0-9][a-z0-9-]{0,79}\.svg$/.test(path.slice(iconDirectory.length));
  return brandFiles.test(path);
}

test("only the reviewed ACP Registry snapshot is bundled for agent identification", async () => {
  const directory = new URL(iconDirectory, root);
  const snapshot = createHash("sha256");
  for (const name of (await readdir(directory)).sort()) {
    assert.ok(!unreviewedImage(iconDirectory + name), name);
    snapshot.update(name).update(await readFile(new URL(name, directory)));
  }
  // Review the files against the upstream revision linked in libs/client/README.md.
  assert.equal(
    snapshot.digest("hex"),
    "80caf4bafd79dd5f7405d1948ebea0c76aa47586fe3f4efa57af8a1ad383b55d",
  );
});

test("brand checks match logo packages and image names only", () => {
  for (const name of [
    "@lobehub/icons-static-svg",
    "simple-icons",
    "@icons-pack/react-simple-icons",
    "react-icons",
  ])
    assert.ok(brandPackages.test(name), name);
  for (const name of ["lucide-react", "@agentclientprotocol/claude-agent-acp", "react-icons-extra"])
    assert.ok(!brandPackages.test(name), name);
  for (const path of [
    "libs/client/src/claude-color.svg",
    "apps/docs/public/images/openai.png",
    "assets/codex_mark.webp",
    "assets/pi.svg",
    "assets/muse-color.svg",
    "assets/opencode.svg",
    "assets/githubcopilot.svg",
    "apps/website/public/claude-acp.svg",
    iconDirectory + "codex-acp.png",
    iconDirectory + "extra/claude-acp.svg",
  ])
    assert.ok(unreviewedImage(path), path);
  for (const path of [
    iconDirectory + "claude-acp.svg",
    iconDirectory + "codex-acp.svg",
    "apps/docs/public/images/account.png",
    "assets/picture.png",
    "apps/docs/agents/claude-code.mdx",
    "libs/client/src/icon.svg",
  ])
    assert.ok(!unreviewedImage(path), path);
});

test("launchers never install agent adapters by default", async () => {
  for (const app of ["desktop", "web"]) {
    const pkg = JSON.parse(await readFile(new URL("apps/" + app + "/package.json", root), "utf8"));
    for (const name of [
      "@agentclientprotocol/claude-agent-acp",
      "@agentclientprotocol/codex-acp",
    ]) {
      assert.equal(
        pkg.dependencies?.[name] ?? pkg.devDependencies?.[name],
        undefined,
        app + " " + name,
      );
    }
  }
});

test("provider images stay in the ACP snapshot and logo packages stay out", async () => {
  const files = spawnSync("git", ["ls-files", "-z", "--", "apps", "libs", "tests"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.ifError(files.error);
  assert.equal(files.status, 0, files.stderr);
  const tracked = files.stdout.split("\0").filter(Boolean);
  assert.deepEqual(tracked.filter(unreviewedImage), []);
  for (const manifest of tracked.filter((path) =>
    /^(?:(?:apps|libs)\/[^/]+|tests)\/package\.json$/.test(path),
  )) {
    const json = JSON.parse(await readFile(new URL(manifest, root), "utf8"));
    const names = Object.keys({
      ...json.dependencies,
      ...json.devDependencies,
      ...json.optionalDependencies,
      ...json.peerDependencies,
    });
    assert.deepEqual(
      names.filter((name) => brandPackages.test(name)),
      [],
      manifest,
    );
  }
});
