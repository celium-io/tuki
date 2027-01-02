import assert from "node:assert/strict";
import { copyFileSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { localMutations, localPlan, packageAffected, plan } from "./plan.ts";
import {
  clientFiles,
  e2e,
  clientShards,
  rustShards,
  all,
  full,
  docs,
  ui,
  node,
  browser,
  shell,
  mobile,
  workspace,
  frontend,
  planner,
} from "./plan-fixture.ts";

test("relay upgrades check the standalone install and fail closed without pairing inputs", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "relay-plan-"));
  const { file, commit, initial } = workspace(repo.path);
  const manifest = "apps/push-relay/package.json";
  copyFileSync(new URL("../../" + manifest, import.meta.url), file(manifest));
  const upgrade = commit();
  assert.deepEqual(plan(initial, upgrade, repo.path), plan());
  assert.equal(packageAffected(initial, upgrade, repo.path), false);
  const config = file("apps/server/moon.yml");
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace("/apps/push-relay/relay.ts", "missing.ts"),
  );
  const missing = commit();
  writeFileSync(file("apps/push-relay/relay.ts"), "export {}");
  assert.deepEqual(plan(missing, commit(), repo.path), plan());
});

test("documentation tooling and contributor guidance keep their checks in mixed PRs", (t) => {
  t.mock.property(process, "env", { ...process.env, TUKI_MOBILE_PUSH: "1", TUKI_COVERAGE: "1" });
  using repo = mkdtempDisposableSync(join(tmpdir(), "docs-plan-"));
  const { git, file, commit, initial } = workspace(repo.path);
  let base = initial;
  function change(...paths: string[]) {
    git("update-ref", "refs/remotes/origin/main", base);
    for (const path of paths) writeFileSync(file(path), "change after " + base + "\n");
    const head = commit();
    const result = plan(base, head, repo.path);
    base = head;
    return result;
  }
  const scripts = ".agents/skills/tuki-docs/scripts/";
  const preview = ".github/quality/site-preview.ts";
  const capture = scripts + "capture.ts";
  const staticOnly = {
    groups: [{ name: "verify-static", targets: "root:format root:lint root:typecheck" }],
    sites: [],
    coverage: "none",
    mutations: [],
    full: false,
    licenses: false,
    reuse: true,
  };
  for (const name of ["capture", "capture-apex", "capture-workspace", "compose-workspace"])
    assert.deepEqual(change(scripts + name + ".ts"), staticOnly);
  const sites = ["docs", "website"];
  for (const site of sites)
    assert.deepEqual(change("apps/" + site + "/tests/preview.ts"), {
      ...staticOnly,
      sites: [site],
    });
  assert.deepEqual(change("apps/docs/tests/visuals.ts"), { ...staticOnly, sites: ["docs"] });
  assert.deepEqual(change(preview), { ...staticOnly, sites, coverage: "server" });
  for (const path of [
    ".agents/skills/tuki-anti-patterns/SKILL.md",
    ".agents/skills/tuki-anti-patterns/references/design.md",
    "AGENTS.md",
    "CLAUDE.md",
    "CONTRIBUTING.md",
    "CODE_OF_CONDUCT.md",
    "SECURITY.md",
    "GOVERNANCE.md",
    ".github/pull_request_template.md",
    ".github/ISSUE_TEMPLATE/config.yml",
    ".github/ISSUE_TEMPLATE/bug.yml",
    ".github/ISSUE_TEMPLATE/feature.yml",
  ])
    assert.deepEqual(change(path), { ...staticOnly, groups: [], coverage: "server" }, path);
  const mixed = change(
    capture,
    preview,
    "AGENTS.md",
    ".github/ISSUE_TEMPLATE/config.yml",
    "apps/desktop/tests/story-states.ts",
    "libs/client/src/app/App.tsx",
    "apps/docs/public/images/example.png",
  );
  assert.deepEqual(localPlan(repo.path), mixed);
  assert.deepEqual(
    { ...mixed, groups: mixed.groups.map((group) => group.name) },
    {
      ...staticOnly,
      groups: [...frontend, "verify-node", ...e2e],
      sites,
      coverage: "both",
      mutations: ["stories"],
    },
  );
  for (const path of [
    scripts + "unknown.ts",
    ".agents/skills/tuki-anti-patterns/references/unknown.ts",
    "apps/docs/tests/unknown.ts",
    "OTHER.md",
    ".github/ISSUE_TEMPLATE/unknown.yml",
    "tsconfig.base.json",
  ])
    assert.deepEqual(change(capture, path), plan());
  const config = file("apps/website/moon.yml");
  writeFileSync(config, readFileSync(config, "utf8").replace("/" + preview, "/missing.ts"));
  base = commit();
  assert.deepEqual(change(preview), plan());
  writeFileSync(config, readFileSync(config, "utf8").replace("tests/**/*.ts", "missing.ts"));
  base = commit();
  assert.deepEqual(change("apps/website/tests/preview.ts"), plan());
  const root = file("moon.yml");
  writeFileSync(
    root,
    readFileSync(root, "utf8")
      .replace(scripts + '*.ts"', 'missing.ts"')
      .replace("CONTRIBUTING.md", "missing.md"),
  );
  base = commit();
  assert.deepEqual(change(capture), plan());
  assert.deepEqual(change("CONTRIBUTING.md"), plan());
  assert.deepEqual(change("CONTRIBUTING.md", ".github/ISSUE_TEMPLATE/bug.yml"), plan());
  writeFileSync(
    root,
    readFileSync(root, "utf8").replace(".github/ISSUE_TEMPLATE/*.yml", "missing.yml"),
  );
  base = commit();
  assert.deepEqual(change(".github/ISSUE_TEMPLATE/bug.yml"), plan());
  assert.deepEqual(change(".github/ISSUE_TEMPLATE/bug.yml", "AGENTS.md"), plan());
});

test("Moon selects shared and server checks and falls back on missing inputs", (t) => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "quality-server-plan-"));
  const fixture = planner(t, repo.path, clientFiles);
  const { git, file, commit, change, selection } = fixture;

  const reviewPeer = selection("libs/testing/peers/review.ts");
  assert.ok(
    reviewPeer.groups.some((group) => group.targets.includes("server:integration-workspace")),
  );
  for (const name of e2e) assert.ok(reviewPeer.groups.some((group) => group.name === name));
  const rpc = ["workspace-rpc", "server", "viewer", "threads", "workspace"];
  for (const name of [...rpc, "paths", "server-environment", "peers/agent", "peers/github"]) {
    const result = selection("libs/testing/" + name + ".ts");
    const web = name === "paths" || name === "server-environment";
    const browserFixture = !rpc.includes(name) || name === "server" || name === "viewer";
    assert.deepEqual(
      { ...result, groups: result.groups.map((group) => group.name) },
      {
        ...node,
        groups: [...node.groups, "verify-integration", ...(browserFixture ? e2e : [])],
        mutations: clientShards,
      },
      name,
    );
    assert.equal(
      result.groups.find((group) => group.name === "verify-node")?.targets,
      [
        ...(web ? ["web:test-startup"] : []),
        ...(web || rpc.includes(name) ? ["cli:test-startup"] : []),
        "desktop:test-startup",
        ...(name === "viewer" || name === "threads" ? ["testing:test-resume"] : []),
        ...(name === "server-environment" ? ["testing:test-resume", "e2e:test-resume"] : []),
        "web:integration mobile:integration server:integration-agents server:integration-pairing server:integration-workflows",
      ].join(" "),
      name,
    );
    assert.equal(
      result.groups.some(({ targets }) => targets.split(" ").includes("web:typecheck")),
      web || rpc.includes(name),
      name,
    );
  }
  assert.deepEqual(change("e2e/fixtures/browser-flow.ts"), browser);
  assert.deepEqual(change("e2e/fixtures/phone-browser.ts"), browser);
  for (const name of ["audio", "dictation", "live-preview", "speech-engine", "speech-models"]) {
    assert.deepEqual(
      change("apps/desktop/src/main/" + name + ".ts"),
      { ...shell, mutations: ["speech"] },
      name,
    );
  }
  assert.deepEqual(change("apps/desktop/tests/new-helper.ts"), full);
  assert.deepEqual(change("e2e/fixtures/new-helper.ts"), full);
  assert.deepEqual(change("libs/testing/peers/account.ts"), full);
  for (const name of ["dictationKey", "spokenWords", "tidySpeech"])
    assert.deepEqual(change("libs/client/src/chat/" + name + ".ts"), {
      ...ui,
      mutations: ["speech"],
    });
  assert.deepEqual(change("libs/client/src/workspace/diffProgress.ts"), {
    ...ui,
    mutations: ["diff-progress"],
  });
  for (const name of ["codingScores", "modelChoices", "publicCatalog"])
    assert.deepEqual(change("libs/client/src/chat/" + name + ".ts"), {
      ...ui,
      mutations: ["scores"],
    });
  assert.deepEqual(change("libs/client/src/automation/workflows/workflowDraft.ts"), {
    ...ui,
    mutations: ["draft"],
  });
  for (const name of ["shapes", "shared", "sketches"])
    assert.deepEqual(change("libs/client/src/whiteboard/" + name + ".ts"), {
      ...ui,
      mutations: ["whiteboard"],
    });
  assert.deepEqual(change("libs/client/src/platform/session.ts").mutations, [
    "draft whiteboard watch",
  ]);
  assert.deepEqual(change("libs/client/src/chat/diagram.ts"), {
    ...ui,
    mutations: ["diagrams"],
  });
  assert.deepEqual(change("libs/client/src/chat/planComments.ts"), {
    ...ui,
    mutations: ["draft"],
  });
  for (const file of [
    "run-mutations",
    "mutations",
    "mutation-target",
    "mutation-case",
    "mutations/watch",
  ])
    assert.deepEqual(change(".github/quality/" + file + ".ts"), {
      ...node,
      groups: file === "mutation-target" ? ["verify-backend", "verify-static"] : ["verify-static"],
      mutations: all,
    });
  assert.deepEqual(
    change(".github/quality/run-mutations.ts", "libs/client/src/chat/planComments.ts"),
    { ...ui, mutations: all },
  );
  assert.deepEqual(change(".github/quality/mutations/unknown.json"), full);
  const backend = {
    ...ui,
    groups: ["verify-backend", "verify-node", "verify-integration", ...e2e],
    coverage: "server",
    mutations: rustShards,
  };
  assert.deepEqual(change("apps/server/src/main.rs"), backend);
  for (const file of ["documents.rs", "dialogs.rs", "events.rs", "socket.rs", "mod.rs"]) {
    assert.deepEqual(change("apps/server/src/browser/" + file).mutations, ["browser-security"]);
  }
  assert.deepEqual(change("apps/server/src/session/commands.rs"), backend);
  assert.deepEqual(change("apps/server/src/runtime/projects/worktrees.rs"), backend);
  assert.deepEqual(change("apps/server/src/runtime/projects/removal.rs").mutations, [
    "delegation worktrees",
    "projects",
  ]);
  assert.deepEqual(change("apps/server/src/standalone.rs"), backend);
  const serverTs = {
    ...backend,
    groups: ["verify-backend", "verify-static", "verify-node", "verify-integration", ...e2e],
  };
  for (const fixture of ["account", "display", "question"])
    assert.deepEqual(change("e2e/fixtures/" + fixture + ".ts"), browser);
  for (const [peer, mutations] of Object.entries({
    prompt: ["prompt", "failures"],
    failures: ["failures"],
    predictions: ["predictions"],
    steering: ["steering"],
    suggestions: ["prompt"],
  })) {
    const result = selection("libs/testing/peers/" + peer + ".ts");
    assert.deepEqual(
      { ...result, groups: result.groups.map((group) => group.name) },
      { ...shell, mutations },
      peer,
    );
    assert.equal(
      result.groups.find((group) => group.name === "verify-node")?.targets,
      (peer === "prompt" ? "cli:test-startup " : "") + "server:integration-conversations",
      peer,
    );
  }
  assert.deepEqual(change("libs/testing/peers/own-suggestions.ts"), {
    ...node,
    groups: [...node.groups, "verify-integration"],
    mutations: ["predictions", "delegation", "projects"],
  });
  for (const [path, groups, checks] of [
    [
      "apps/server/src/browser/page.ts",
      serverTs.groups,
      "server:typecheck server:format-ts server:lint-ts",
    ],
    [
      "apps/server/tests/agent.ts",
      ["verify-backend", "verify-static"],
      "server:typecheck server:format-ts server:lint-ts",
    ],
    [
      "libs/testing/peers/capabilities.ts",
      serverTs.groups,
      "desktop:typecheck testing:format testing:lint testing:typecheck",
    ],
  ] as const) {
    const result = selection(path);
    assert.deepEqual(
      { ...result, groups: result.groups.map((group) => group.name) },
      { ...serverTs, groups },
      path,
    );
    assert.equal(
      result.groups.find((group) => group.name === "verify-static")?.targets,
      checks,
      path,
    );
  }
  for (const path of ["libs/testing/peers/prompt.ts", "apps/server/src/runtime/viewers/admin.rs"]) {
    const result = selection(path);
    assert.equal(result.full, false, path);
    assert.ok(
      result.groups.some(({ targets }) => targets.split(" ").includes("cli:test-startup")),
      path,
    );
  }
  for (const file of [
    "runtime/conversations/queue.rs",
    "runtime/conversations/queue/attachments.rs",
    "runtime/conversations/queue/dispatch.rs",
    "runtime/conversations/queue/drafts.rs",
    "runtime/conversations/queue/recovery.rs",
    "runtime/conversations/queue/review.rs",
    "runtime/conversations/queue/submit.rs",
    "runtime/conversations/queue/suggestions.rs",
    "runtime/conversations/mod.rs",
    "runtime/conversations/events.rs",
    "runtime/agents/agent_tools.rs",
    "runtime/viewers/commands.rs",
    "runtime/viewers/connection.rs",
    "agent/setup.rs",
    "agent/preview.rs",
    "runtime/preferences.rs",
  ])
    assert.deepEqual(change("apps/server/src/" + file), backend, file);
  assert.deepEqual(change("apps/server/src/runtime/conversations/suggestions.rs").mutations, [
    "reply-suggestions",
  ]);
  assert.deepEqual(change("apps/server/tests/integration/conversations/stash.test.ts").mutations, [
    "queue",
  ]);
  for (const suite of ["manual-drafts", "thread-actions"]) {
    assert.deepEqual(
      change(`apps/server/tests/integration/conversations/${suite}.test.ts`).mutations,
      ["delegation"],
    );
  }
  assert.deepEqual(change("apps/server/src/runtime/conversations/new_thread.rs").mutations, [
    "agent-tools",
    "delegation",
    "home",
    "projects",
  ]);
  for (const file of ["task/graph.rs", "work.rs"]) {
    assert.deepEqual(change("apps/server/src/runtime/conversations/" + file).mutations, [
      "delegation",
    ]);
  }
  assert.deepEqual(change("libs/testing/peers/session-options.ts").mutations, [
    "delegation session-options",
    "session-actions",
    "workflows",
  ]);
  assert.deepEqual(change("apps/server/src/runtime/conversations/next_model.rs").mutations, [
    "prompt",
    "delegation session-options",
  ]);
  for (const file of [
    "runtime/conversations/quota.rs",
    "runtime/conversations/profile.rs",
    "runtime/conversations/profile/page.rs",
    "storage/sqlite/profile.rs",
  ])
    assert.deepEqual(change("apps/server/src/" + file).mutations, ["prompt"]);
  assert.deepEqual(change("apps/server/src/agent/work.rs").mutations, ["status", "prompt"]);
  assert.deepEqual(change("apps/server/src/agent/steering.rs").mutations, ["steering"]);
  assert.deepEqual(change("apps/server/src/suggestions.rs"), {
    ...backend,
    mutations: ["prompt"],
  });
  assert.deepEqual(change("apps/server/src/runtime/automation/workflows/run.rs"), {
    ...backend,
    mutations: ["workflows"],
  });
  assert.deepEqual(change("apps/server/src/runtime/boards.rs").mutations, [
    "agent-tools",
    "boards",
  ]);
  assert.deepEqual(change("apps/server/tests/integration/pairing/boards.test.ts").mutations, [
    "boards",
  ]);
  assert.deepEqual(change("apps/server/src/runtime/viewers/phones/devices/web_push.rs"), {
    ...backend,
    mutations: ["phones-workspace"],
  });
  assert.deepEqual(change("apps/server/src/runtime/viewers/phones/devices.rs"), {
    ...backend,
    mutations: ["phones-workspace", "phones", "hosts"],
  });
  assert.deepEqual(change("apps/server/src/runtime/viewers/hosts/outgoing.rs"), {
    ...backend,
    mutations: ["hosts"],
  });
  assert.deepEqual(change("apps/server/src/runtime/viewers/hosts/relay.rs"), {
    ...backend,
    mutations: ["hosts"],
  });
  assert.deepEqual(change("apps/server/src/runtime/workspace/document.rs"), {
    ...backend,
    mutations: ["phones-workspace", "checkpoints"],
  });
  assert.deepEqual(change("apps/server/src/runtime/workspace/checkpoints.rs").mutations, [
    "checkpoints",
  ]);
  for (const path of [
    "apps/server/src/runtime/workspace/repository.rs",
    "apps/server/src/runtime/workspace/repository/conflicts.rs",
    "apps/server/src/runtime/workspace/repository/resolution.rs",
    "apps/server/src/runtime/workspace/staging.rs",
    "apps/server/tests/integration/workspace/workspace.test.ts",
  ])
    assert.deepEqual(change(path).mutations, ["merge"]);
  for (const module of ["draft", "lines", "read", "reviews", "search", "trends", "write"])
    assert.deepEqual(change(`apps/server/src/runtime/workspace/github/${module}.rs`).mutations, [
      "github",
    ]);
  assert.deepEqual(change("apps/server/tests/websocket/providers.rs").mutations, ["providers"]);
  assert.deepEqual(change("apps/server/tests/browser.rs").mutations, []);
  // From here on, local planning inspects the index and commits must include
  // edits outside the named paths, including the uncommitted file below.
  fixture.syncIndex();
  git("update-ref", "refs/remotes/origin/main", fixture.base);
  const combination = change(
    "apps/server/tests/integration/conversations/prompt.test.ts",
    "apps/desktop/src/main/speech-models.test.ts",
    "apps/server/src/runtime/viewers/phones/devices.rs",
    "libs/testing/phone-host.ts",
  );
  assert.deepEqual(combination.mutations, [
    "speech",
    "phones-workspace",
    "steering phones",
    "prompt",
    "hosts boards phrases",
    "home reply-suggestions",
    "diff-comments",
  ]);
  assert.deepEqual(localMutations(repo.path), combination.mutations);
  const local = localPlan(repo.path);
  assert.deepEqual({ ...local, groups: local.groups.map((group) => group.name) }, combination);
  writeFileSync(file("uncommitted.txt"), "unknown");
  assert.deepEqual(localMutations(repo.path), all);
  assert.equal(localPlan(repo.path).full, true);
  assert.deepEqual(change("apps/web/main.tsx"), full);
  assert.deepEqual(change("apps/web/main.tsx"), shell);
  assert.deepEqual(change("apps/desktop/src/index.ts", "apps/docs/src/content/docs/index.mdx"), {
    ...shell,
    sites: ["docs"],
  });
  git("mv", "apps/server/src/main.rs", "apps/docs/src/content/docs/moved.mdx");
  const beforeMove = fixture.base;
  const moved = plan(beforeMove, commit(), repo.path);
  const fallback = { ...full, groups: moved.groups };
  assert.deepEqual(
    moved.groups.map((group) => group.name),
    full.groups,
  );
  assert.deepEqual(
    moved.groups.map((group) => group.targets),
    [
      "root:verify-backend",
      "server:typecheck server:format-ts server:lint-ts cli:format-ts cli:lint-ts cli:typecheck client:format client:lint client:typecheck web:format web:lint web:typecheck desktop:format desktop:lint desktop:typecheck e2e:format e2e:lint e2e:typecheck testing:format testing:lint testing:typecheck packaging:format packaging:lint packaging:typecheck root:format root:lint root:typecheck push-relay:format push-relay:lint push-relay:typecheck mobile:format mobile:lint mobile:typecheck mobile:build",
      "desktop:test-storybook",
      "client:test web:test web:test-startup cli:test-startup desktop:test desktop:test-startup push-relay:test push-relay:test-deployment mobile:test testing:test e2e:test web:integration mobile:integration server:integration-agents server:integration-pairing server:integration-workflows",
      "server:integration-conversations server:integration-projects server:integration-workspace",
      "e2e:run -- --shard=1/5",
      "e2e:run -- --shard=2/5",
      "e2e:run -- --shard=3/5",
      "e2e:run -- --shard=4/5",
      "e2e:run -- --shard=5/5",
    ],
  );
  assert.deepEqual(moved, fallback);

  // Break edges in the base configuration, then change each input on its own.
  const cli = file("apps/cli/moon.yml");
  const cliYaml = readFileSync(cli, "utf8");
  const cliInputs = [
    "libs/testing/server-environment.ts",
    "libs/testing/peers/prompt.ts",
    "libs/testing/paths.ts",
  ];
  writeFileSync(
    cli,
    cliInputs.reduce((text, path) => text.replace(path, "missing.ts"), cliYaml),
  );
  commit();
  for (const path of cliInputs) assert.deepEqual(change(path), full, path);
  writeFileSync(cli, cliYaml);
  const config = file("moon.yml");
  const yaml = readFileSync(config, "utf8");
  writeFileSync(
    config,
    yaml.replace("{projects,snapshots,state,transcript}", "{projects,snapshots,transcript}"),
  );
  commit();
  assert.deepEqual(change("libs/client/src/model/state.ts"), full);
  const missing = [
    ".agents/skills/tuki-client/SKILL.md",
    "e2e/conversations/transcript.spec.ts",
    "e2e/conversations/side-tabs.spec.ts",
    "libs/testing/phone-host.ts",
    "libs/testing/linked-hosts.ts",
    "apps/server/tests/integration/pairing/hosts.test.ts",
    "apps/server/tests/integration/pairing/boards.test.ts",
    "apps/server/tests/integration/conversations/diff-comments.test.ts",
    "apps/server/tests/integration/conversations/reply-suggestions.test.ts",
    "apps/server/tests/integration/pairing/phones.test.ts",
    "apps/mobile/watch.ts",
    "apps/mobile/watch.test.ts",
    "apps/mobile/status.ts",
    "apps/server/tests/integration/pairing/phones-workspace.test.ts",
    "apps/server/tests/integration/workspace/workspace.test.ts",
    "libs/client/src/automation/workflows/workflowDraft.test.ts",
    "libs/client/src/chat/codingScores.test.ts",
    "libs/client/src/workspace/diffProgress.test.ts",
    "apps/desktop/tests/story-states.ts",
    "libs/client/src/chat/planComments.test.ts",
    "libs/client/src/chat/diagram.test.ts",
    "apps/desktop/tests/story-states.test.ts",
    "apps/desktop/src/main/speech-models.ts",
    "apps/desktop/src/main/speech-models.test.ts",
    "apps/web/host.ts",
    "apps/web/host.test.ts",
  ];
  writeFileSync(
    config,
    missing.reduce((text, path) => text.replaceAll(path, "missing.ts"), yaml),
  );
  commit();
  for (const path of missing) assert.deepEqual(change(path), full, path);
  assert.deepEqual(change("apps/docs/src/content/docs/another.mdx"), docs);

  t.mock.property(process, "env", {
    ...process.env,
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    TUKI_TEST_INSTALLER: "1",
  });
  const suiteInputs = [
    ["apps/desktop", "/libs/testing/peers/prompt.ts", "libs/testing/peers/prompt.ts"],
    [
      "apps/cli",
      "/libs/testing/{workspace-rpc,server,viewer,threads,workspace}.ts",
      "libs/testing/viewer.ts",
    ],
    ["apps/web", "tests/integration/*.test.ts", "apps/web/tests/integration/pairing.test.ts"],
    ["apps/mobile", "tests/integration/*.test.ts", "apps/mobile/tests/integration/watch.test.ts"],
    [
      "apps/server",
      "src/runtime/viewers/phones/devices.rs",
      "apps/server/src/runtime/viewers/phones/devices.rs",
    ],
    [
      "apps/server",
      "tests/integration/agents/*.test.ts",
      "apps/server/tests/integration/agents/provider-guard.test.ts",
    ],
    ["e2e", "**/*.spec.ts", "e2e/pairing/phone.spec.ts"],
    ["e2e", "/libs/testing/linked-hosts.ts", "libs/testing/linked-hosts.ts"],
    ["e2e", "/libs/testing/phone-host.ts", "libs/testing/phone-host.ts"],
    ["e2e", "/apps/desktop/tests/**/*.spec.ts", "apps/desktop/tests/browser/stream.spec.ts"],
    ["libs/client", "src/**/*", "libs/client/src/chat/modelReleases.test.ts"],
    ["apps/server", "src/**/*.ts", "apps/server/src/browser/page.ts"],
    ["apps/server", "**/*.ts", "apps/server/tests/agent.ts"],
    ["apps/web", "tests/launcher.test.ts", "apps/web/tests/launcher.test.ts"],
    ["apps/web", "host.test.ts", "apps/web/host.test.ts"],
    ["apps/web", "/libs/testing/paths.ts", "libs/testing/paths.ts"],
    ["apps/web", "/libs/testing/server-environment.ts", "libs/testing/server-environment.ts"],
  ] as const;
  for (const [owner, input] of suiteInputs) {
    const path = file(owner + "/moon.yml");
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes('"' + input + '"'), input);
    writeFileSync(path, text.replace('"' + input + '"', '"missing.ts"'));
  }
  commit();
  for (const [, , path] of suiteInputs) assert.deepEqual(change(path), full, path);
  assert.deepEqual(change("e2e/fixtures/browser-flow.ts"), browser);

  const app = file("apps/mobile/moon.yml");
  const mobileYaml = readFileSync(app, "utf8");
  writeFileSync(app, mobileYaml.replaceAll('"tests/**/*.ts"', '"missing.ts"'));
  commit();
  assert.deepEqual(change("apps/mobile/tests/mobile.test.ts"), full);
  writeFileSync(app, mobileYaml.replace("/libs/client/src/**/*", "/missing/**/*"));
  commit();
  assert.deepEqual(change("libs/client/src/phone/phone.ts"), full);
  writeFileSync(app, mobileYaml.replace("/libs/client/src/phone/phoneLink.ts", "/missing.ts"));
  commit();
  assert.deepEqual(change("libs/client/src/phone/phoneLink.ts"), full);
  writeFileSync(app, mobileYaml.replaceAll("/libs/client/src/model/**/*", "/missing.ts"));
  commit();
  assert.deepEqual(change("libs/client/src/model/activity.ts"), full);
  writeFileSync(app, mobileYaml.replaceAll("/platform/{agentRegistry,session}.ts", "/missing.ts"));
  commit();
  assert.deepEqual(change("libs/client/src/platform/session.ts"), full);
  assert.deepEqual(selection("apps/mobile/main.ts"), mobile);

  const client = file("libs/client/moon.yml");
  const clientYaml = readFileSync(client, "utf8");
  writeFileSync(client, clientYaml.replaceAll(".storybook/**/*", "missing/**/*"));
  commit();
  assert.deepEqual(change("libs/client/.storybook/preview.ts"), full);

  for (const path of [
    ".github/actions/setup-node/action.yml",
    ".github/actions/setup-quality/action.yml",
    ".github/workflows/quality.yml",
    ".github/quality/site-performance.ts",
    "pnpm-lock.yaml",
    "rust-toolchain.toml",
    "apps/web/.prettierignore",
    "apps/mobile/package.json",
    "apps/mobile/tsconfig.json",
    "apps/mobile/moon.yml",
    "libs/client/.oxlintrc.json",
    "apps/server/Cargo.toml",
    "apps/server/build.rs",
    ".agents/skills/tuki-docs/scripts/new-preview.ts",
    "apps/website/package.json",
    "apps/website/tsconfig.json",
    "apps/website/moon.yml",
    "apps/docs/package.json",
    "apps/docs/tsconfig.json",
    "apps/docs/moon.yml",
    "new-project/file.ts",
  ]) {
    assert.deepEqual(
      change(path, "apps/docs/src/content/docs/extra-" + fixture.base + ".mdx"),
      full,
      path,
    );
  }
  assert.deepEqual(change("libs/protocol/src/workspace.rs"), {
    ...full,
    reuse: true,
  });
  assert.deepEqual(change("libs/protocol/src/workspace.rs", "libs/client/.oxlintrc.json"), full);
  fixture.checkSharedEdits();
  assert.deepEqual(plan(fixture.base, fixture.base, repo.path), fallback);
  assert.deepEqual(plan(undefined, fixture.base, repo.path), fallback);
  assert.deepEqual(plan("f".repeat(40), fixture.base, repo.path), fallback);
});
