import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { TestContext } from "node:test";
import { plan } from "./plan.ts";
import { isParentMoonSetting } from "./repository/config.ts";

export const e2e = ["verify-e2e-1", "verify-e2e-2", "verify-e2e-3", "verify-e2e-4", "verify-e2e-5"];
export const frontend = ["verify-static", "verify-storybook"];
export const clientShards = [
  "agent-tools context-unifier project-context",
  "accounts phones-workspace project-actions",
  "steering phones",
  "prompt checkpoints merge predictions",
  "delegation worktrees session-options",
  "hosts boards failures session-actions phrases",
  "workflows home reply-suggestions",
  "queue projects diff-comments github",
];
export const rustShards = [
  "status providers " + clientShards[0],
  "sessions",
  clientShards[1]!,
  "browser-security " + clientShards[2],
  ...clientShards.slice(3),
];
export const all = [
  "draft diagrams diff-progress scores whiteboard speech stories web-host watch " + rustShards[0],
  ...rustShards.slice(1),
];
export const full = {
  groups: ["verify-backend", ...frontend, "verify-node", "verify-integration", ...e2e],
  sites: ["docs", "website"],
  coverage: "both",
  mutations: all,
  licenses: true,
  full: true,
  reuse: false,
};

// These paths are created in the client cases and edited again in the server
// and missing-input cases. Seed them so Git still reports edits, not additions.
export const clientFiles = [
  ".agents/skills/tuki-client/SKILL.md",
  "apps/desktop/src/main/speech-models.test.ts",
  "apps/desktop/tests/browser/stream.spec.ts",
  "apps/desktop/tests/story-states.test.ts",
  "apps/desktop/tests/story-states.ts",
  "apps/mobile/main.ts",
  "apps/mobile/tests/integration/watch.test.ts",
  "apps/mobile/tests/mobile.test.ts",
  "apps/mobile/watch.test.ts",
  "apps/mobile/watch.ts",
  "apps/server/tests/integration/agents/provider-guard.test.ts",
  "apps/server/tests/integration/conversations/diff-comments.test.ts",
  "apps/server/tests/integration/conversations/manual-drafts.test.ts",
  "apps/server/tests/integration/conversations/prompt.test.ts",
  "apps/server/tests/integration/conversations/reply-suggestions.test.ts",
  "apps/server/tests/integration/conversations/stash.test.ts",
  "apps/server/tests/integration/conversations/thread-actions.test.ts",
  "apps/server/tests/integration/pairing/boards.test.ts",
  "apps/server/tests/integration/pairing/hosts.test.ts",
  "apps/server/tests/integration/pairing/phones-workspace.test.ts",
  "apps/server/tests/integration/pairing/phones.test.ts",
  "apps/server/tests/integration/workspace/workspace.test.ts",
  "apps/web/host.test.ts",
  "apps/web/host.ts",
  "apps/web/main.tsx",
  "apps/web/tests/integration/pairing.test.ts",
  "apps/web/tests/launcher.test.ts",
  "e2e/conversations/side-tabs.spec.ts",
  "e2e/conversations/transcript.spec.ts",
  "e2e/fixtures/phone-browser.ts",
  "e2e/pairing/phone.spec.ts",
  "libs/client/.storybook/preview.ts",
  "libs/client/src/automation/workflows/workflowDraft.test.ts",
  "libs/client/src/chat/codingScores.test.ts",
  "libs/client/src/chat/diagram.test.ts",
  "libs/client/src/chat/modelReleases.test.ts",
  "libs/client/src/chat/planComments.test.ts",
  "libs/client/src/model/activity.ts",
  "libs/client/src/model/state.ts",
  "libs/client/src/phone/phoneLink.ts",
  "libs/client/src/workspace/diffProgress.test.ts",
  "libs/testing/linked-hosts.ts",
  "libs/testing/phone-host.ts",
];

export function workspace(root: string, tracked: string[] = []) {
  for (const key of Object.keys(process.env)) if (isParentMoonSetting(key)) delete process.env[key];
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Example",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  const file = (path: string) => {
    const dest = join(root, path);
    mkdirSync(dirname(dest), { recursive: true });
    return dest;
  };
  git("init", "-q", "-b", "main");
  const projects = [
    "apps/cli",
    "apps/desktop",
    "apps/docs",
    "apps/mobile",
    "apps/server",
    "apps/push-relay",
    "apps/web",
    "apps/website",
    "libs/client",
    "libs/packaging",
    "libs/protocol",
    "libs/testing",
    "e2e",
  ];
  for (const path of [
    ".gitignore",
    ".moon/workspace.yml",
    ".moon/tasks/quality.yml",
    ".moon/toolchains.yml",
    "moon.yml",
    ...projects.map((p) => p + "/moon.yml"),
  ]) {
    copyFileSync(new URL("../../" + path, import.meta.url), file(path));
  }
  for (const path of tracked) writeFileSync(file(path), "existing\n");
  const initial = commit();
  git("switch", "-qc", "feature");
  return { git, file, commit, initial };
}

export const docs = {
  groups: [],
  sites: ["docs"],
  coverage: "none",
  mutations: [],
  full: false,
  licenses: false,
  reuse: true,
};
export const ui = {
  groups: [...frontend, "verify-node", ...e2e],
  sites: [],
  coverage: "both",
  mutations: [],
  full: false,
  licenses: false,
  reuse: true,
};
export const node = {
  ...ui,
  groups: ["verify-static", "verify-node"],
  coverage: "server",
};
export const browser = {
  ...ui,
  groups: ["verify-static", ...e2e],
  coverage: "none",
};
export const shell = { ...node, groups: [...node.groups, ...e2e] };
export const mobileTest = { name: "verify-node", targets: "mobile:test" };
export const mobile = {
  ...browser,
  groups: [
    {
      name: "verify-static",
      targets: "mobile:format mobile:lint mobile:typecheck mobile:build",
    },
    mobileTest,
  ],
};

// Import just the named files and return the new commit ID in one Git process.
// These comparisons use commits and the files on disk, not the staging index.
function commitPaths(root: string, base: string, paths: string[], text: string) {
  const data = (value: string) => ["data " + Buffer.byteLength(value), value];
  const input = [
    "commit refs/heads/feature",
    "mark :1",
    "committer Example <test@example.org> now",
    ...data("fixture"),
    "from " + base,
    ...paths.flatMap((path) => ["M 100644 inline " + JSON.stringify(path), ...data(text)]),
    "",
    "get-mark :1",
    "done",
    "",
  ].join("\n");
  return execFileSync("git", ["fast-import", "--quiet", "--date-format=now"], {
    cwd: root,
    input,
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}

function useNativeGit(t: TestContext, git: (...args: string[]) => string) {
  // Git for Windows normally starts a wrapper for every Git call, including Moon's.
  const env = process.env;
  const path = env.PATH;
  if (process.platform === "win32" && path && !env.GIT_EXEC_PATH) {
    const dir = git("--exec-path");
    if (isAbsolute(dir) && !dir.includes(";") && existsSync(join(dir, "git.exe"))) {
      t.after(() => {
        env.PATH = path;
      });
      env.PATH = dir + ";" + path;
    }
  }
}

export function planner(t: TestContext, root: string, tracked: string[] = []) {
  const { git, file, commit: save, initial } = workspace(root, tracked);
  useNativeGit(t, git);
  let base = initial;
  let useIndex = false;
  const edits = new Set<string>();
  function commit() {
    base = save();
    return base;
  }
  function selection(...paths: string[]) {
    const text = "change after " + base + "\n";
    for (const path of paths) {
      edits.add(path);
      writeFileSync(file(path), text);
    }
    const head = useIndex ? save() : commitPaths(root, base, paths, text);
    const result = plan(base, head, root);
    base = head;
    return result;
  }
  function change(...paths: string[]) {
    const result = selection(...paths);
    return { ...result, groups: result.groups.map((group) => group.name) };
  }

  function syncIndex() {
    assert.equal(git("rev-parse", "HEAD"), base);
    git("read-tree", "HEAD");
    assert.equal(git("status", "--porcelain"), "");
    useIndex = true;
  }
  return {
    git,
    file,
    get base() {
      return base;
    },
    commit,
    selection,
    change,
    syncIndex,
    checkSharedEdits() {
      for (const path of clientFiles)
        assert.ok(edits.has(path), "Missing planner case for " + path);
    },
  };
}
