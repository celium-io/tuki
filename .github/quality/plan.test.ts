import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mutationSuites } from "./mutations.ts";
import { hostedPlan, plan } from "./plan.ts";
import { shouldPublish } from "./nightly.ts";
import {
  e2e,
  frontend,
  clientShards,
  rustShards,
  full,
  docs,
  ui,
  node,
  browser,
  shell,
  mobileTest,
  mobile,
  workspace,
  planner,
} from "./plan-fixture.ts";

test("nightlies compare the entire package against the last published preview", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "nightly-plan-"));
  const { git, file, commit, initial } = workspace(repo.path);
  const release = (target: string, day: number) => ({
    draft: false,
    prerelease: true,
    tag_name: "v0.1.0-nightly.20260101." + day,
    published_at: new Date(day * 86400000).toISOString(),
    target_commitish: target,
  });
  const build = (base: string, head: string) =>
    shouldPublish(
      head,
      () =>
        JSON.stringify([
          [release(initial, 1), { ...release(head, 3), draft: true }],
          [release(base, 2)],
        ]),
      repo.path,
    );
  const change = (path: string) => {
    writeFileSync(file(path), "change\n");
    return commit();
  };
  const app = change("apps/web/main.tsx");
  const docs = change("apps/docs/src/content/docs/nightly.mdx");
  assert.equal(build(app, docs), false, "a guide alone needs no installers");
  assert.equal(build(initial, docs), true, "an unpublished web change still needs a build");
  assert.equal(build("f".repeat(40), docs), true, "missing history");
  assert.equal(build("main", docs), true, "ambiguous release target");
  change("apps/server/src/runtime/conversations/profile/tests.rs");
  change("apps/server/src/storage/sqlite/profile/tests.rs");
  const rustTests = change("apps/server/src/runtime/conversations/task/tests.rs");
  assert.equal(build(docs, rustTests), false, "Rust test module inside the source tree");
  const contributing = change("CONTRIBUTING.md");
  assert.equal(build(rustTests, contributing), false, "contributor documentation");
  const development = change("DEVELOPMENT.md");
  assert.equal(build(contributing, development), false, "development guide");
  const design = change(".agents/skills/tuki-design/SKILL.md");
  assert.equal(build(development, design), false, "shared design guidance");
  const moon = change(".agents/skills/tuki-moon/SKILL.md");
  assert.equal(build(design, moon), false, "shared Moon guidance");
  const quality = change(".agents/skills/tuki-quality/SKILL.md");
  assert.equal(build(moon, quality), false, "shared quality guidance");
  for (const path of [
    "apps/docs/tests/preview.ts",
    "apps/docs/tests/visuals.ts",
    "apps/website/tests/preview.ts",
    ".github/quality/site-preview.ts",
    "apps/website/src/pages/index.astro",
    ".github/ISSUE_TEMPLATE/config.yml",
    ".agents/skills/tuki-anti-patterns/SKILL.md",
    ".agents/skills/tuki-anti-patterns/references/design.md",
    ".agents/skills/tuki-client/SKILL.md",
    "apps/mobile/README.md",
    "libs/packaging/README.md",
    "apps/mobile/tests/mobile.test.ts",
    "apps/mobile/main.ts",
    "apps/mobile/android/app/build.gradle",
    "apps/mobile/ios/App/App/App.swift",
    "apps/push-relay/relay.ts",
    "apps/push-relay/relay.test.ts",
    "apps/push-relay/tests/deployment.test.ts",
    "apps/push-relay/tests/receiver.ts",
    "apps/push-relay/package-lock.json",
    "apps/push-relay/README.md",
    "apps/server/src/runtime/viewers/phones/tests.rs",
    "apps/server/src/runtime/viewers/phones/devices/tests.rs",
    "README.md",
    "libs/client/src/automation/workflows/workflowDraft.test.ts",
    "libs/client/src/chat/planComments.test.ts",
    "libs/client/src/chat/diagram.test.ts",
    "libs/client/src/contexts/Contexts.stories.tsx",
    "libs/client/.storybook/preview.ts",
    "libs/client/.storybook/workspace.tsx",
    "libs/client/.storybook/storybook.lock",
    ".github/quality/plan.test.ts",
    ".github/quality/plan-server.test.ts",
    ".github/quality/repository/moon.test.ts",
    ".github/quality/repository/config.ts",
    "apps/cli/src/agents/tests.rs",
    "libs/testing/npm-packages.json",
    "apps/cli/src/service/tests.rs",
    "apps/cli/src/update/tests.rs",
    "apps/cli/tests/arguments.rs",
    "apps/cli/tests/journey.ts",
    "apps/desktop/packaging/smoke.ts",
    "apps/desktop/tests/browser/stream.spec.ts",
    "apps/desktop/tests/story-states.ts",
    "apps/desktop/tests/story-states.test.ts",
    "apps/web/tests/launcher.test.ts",
    "apps/web/host.test.ts",
    "e2e/conversations/references.spec.ts",
    "apps/server/tests/integration/conversations/prompt.test.ts",
    "libs/testing/peers/agent.ts",
    "e2e/playwright.config.ts",
    "libs/testing/peers/prompt.ts",
  ])
    change(path);
  assert.equal(
    build(app, git("rev-parse", "HEAD")),
    false,
    "no desktop inputs in the docs, site, mobile shell, standalone relay or tests",
  );
  for (const path of [
    "apps/desktop/src/main/index.ts",
    "apps/web/host.ts",
    "apps/web/start.ts",
    "libs/client/src/app/App.tsx",
    "apps/server/src/main.rs",
    "apps/server/src/browser/documents.rs",
    "apps/server/src/browser/dialogs.rs",
    "apps/server/src/browser/socket.rs",
    "apps/server/src/browser/mod.rs",
    "apps/server/src/runtime/viewers/phones/devices.rs",
    "apps/server/src/new-module/tests.rs",
    "libs/protocol/src/workspace.rs",
    ".github/quality/repository/unknown.ts",
    "pnpm-lock.yaml",
    "apps/desktop/packaging/build.ts",
    "apps/cli/src/main.rs",
    "apps/cli/package.ts",
    "libs/packaging/index.ts",
    "apps/desktop/tests/package.json",
    "unknown/input",
  ]) {
    const base = git("rev-parse", "HEAD");
    assert.equal(build(base, change(path)), true, path);
  }
  const before = git("rev-parse", "HEAD");
  git("mv", "apps/web/main.tsx", file("apps/docs/src/removed.tsx"));
  assert.equal(build(before, commit()), true, "moving source into docs removes a package input");
  git("mv", "apps/docs/src/removed.tsx", "apps/web/main.tsx");
  assert.equal(build(before, commit()), false, "reverted changes leave the same tree");

  // A guide becomes a shipping input if a future package starts bundling it.
  const config = file("apps/desktop/moon.yml");
  const guide = "apps/docs/src/content/docs/bundled.mdx";
  const yaml = readFileSync(config, "utf8");
  writeFileSync(config, yaml.replace('"packaging/build.ts"', '"/' + guide + '"'));
  const bundled = commit();
  assert.equal(build(bundled, change(guide)), true, "Moon package inputs override the skip");
  writeFileSync(config, "tasks: [");
  assert.equal(build(app, docs), true, "a broken task graph cannot justify skipping");
});

test("main includes intervening unverified pushes and rejects an unrelated baseline", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "main-plan-"));
  const { file, commit, git, initial } = workspace(repo.path);
  writeFileSync(file("apps/cli/src/host.rs"), "first");
  const cancelled = commit();
  writeFileSync(file("apps/docs/src/content/docs/guides/backups.mdx"), "second");
  const head = commit();
  assert.deepEqual(plan(cancelled, head, repo.path).groups, []);
  const cumulative = plan(initial, head, repo.path);
  assert.deepEqual(
    cumulative.groups.map((group) => group.name),
    ["verify-backend", "verify-node"],
  );
  assert.deepEqual(cumulative.sites, ["docs"]);
  git("switch", "-qc", "other", initial);
  writeFileSync(file("apps/cli/src/host.rs"), "different");
  const unrelated = commit();
  assert.deepEqual(plan(unrelated, head, repo.path), plan());
  assert.deepEqual(plan(undefined, head, repo.path), plan());
});

test("dependency and policy changes keep both license checks", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "license-plan-"));
  const { file, commit, initial } = workspace(repo.path);
  let base = initial;
  for (const path of [
    "deny.toml",
    "Cargo.lock",
    "apps/desktop/package.json",
    "pnpm-lock.yaml",
    ".github/quality/licenses.ts",
    "apps/mobile/android/package.json",
  ]) {
    writeFileSync(file(path), "{}\n");
    const head = commit();
    assert.deepEqual(plan(base, head, repo.path), plan(), path);
    base = head;
  }
});

test("Moon selects the required checks from the actual PR diff", (t) => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "quality-plan-"));
  const fixture = planner(t, repo.path);
  const { selection, change } = fixture;
  const cliSelection = { ...docs, sites: [], coverage: "server" };
  assert.deepEqual(change("apps/cli/src/host.rs"), {
    ...cliSelection,
    groups: ["verify-backend", "verify-node"],
  });
  assert.deepEqual(change("apps/cli/tests/arguments.rs"), {
    ...cliSelection,
    groups: ["verify-backend"],
  });
  for (const file of ["host.test.ts", "journey.ts", "package.test.ts"])
    assert.deepEqual(change("apps/cli/tests/" + file), {
      ...cliSelection,
      groups: ["verify-static", "verify-node"],
    });
  assert.deepEqual(change("apps/cli/tests/unknown.ts"), full);
  assert.deepEqual(change("apps/docs/src/content/docs/guides/backups.mdx"), docs);
  const site = { ...docs, sites: ["website"] };
  assert.deepEqual(change("apps/docs/src/styles/home.css", "apps/website/src/pages/index.astro"), {
    ...docs,
    sites: ["docs", "website"],
  });
  assert.deepEqual(change("apps/website/src/pages/index.astro"), site);
  assert.deepEqual(change("apps/website/public/_headers", "apps/website/wrangler.jsonc"), site);
  assert.deepEqual(change("apps/docs/public/images/workspace-review.png"), docs);
  assert.deepEqual(change("apps/website/src/assets/apex.png"), site);
  assert.deepEqual(change("libs/client/src/parrot/parrot.ts").sites, []);
  assert.deepEqual(change("libs/client/src/parrot/parrot-scene.css").sites, []);
  assert.deepEqual(
    change("apps/docs/sidebar.ts", "apps/docs/src/content/docs/guides/another.mdx"),
    { ...docs, groups: ["verify-static"], coverage: "server" },
  );
  assert.deepEqual(change("apps/docs/moved.ts"), {
    ...docs,
    groups: ["verify-static"],
    coverage: "server",
  });
  assert.deepEqual(change("apps/docs/csp.ts", "apps/docs/public/_headers"), docs);
  assert.deepEqual(change("apps/docs/astro.config.ts", "apps/docs/wrangler.jsonc"), docs);
  for (const path of ["agents/tools.mdx", "guides/workflows.mdx"]) {
    assert.deepEqual(change("apps/docs/src/content/docs/" + path), {
      ...docs,
      groups: ["verify-node"],
      coverage: "server",
    });
  }
  const stories = { ...ui, groups: frontend, coverage: "ui" };
  for (const file of ["main.ts", "index.html", "mobile.css", "native.ts"])
    assert.deepEqual(selection("apps/mobile/" + file), mobile, file);
  assert.deepEqual(selection("apps/mobile/tests/mobile.test.ts"), {
    ...mobile,
    groups: [
      {
        name: "verify-static",
        targets: "mobile:format mobile:lint mobile:typecheck",
      },
      mobileTest,
    ],
  });
  for (const file of ["android/app/src/main/AndroidManifest.xml", "ios/App/App/Info.plist"])
    assert.deepEqual(selection("apps/mobile/" + file), {
      ...mobile,
      groups: [mobileTest],
    });
  for (const [path, owner, task] of [
    ["apps/desktop/src/main/registry.test.ts", "desktop", "desktop:test"],
    ["apps/desktop/src/main/launcher.test.ts", "desktop", "desktop:test"],
    ["apps/desktop/src/renderer/startup.test.ts", "desktop", "desktop:test"],
    ["apps/desktop/tests/packaged-startup.test.ts", "desktop", "desktop:test-startup"],
    ["apps/desktop/tests/backup-ipc.test.ts", "desktop", "desktop:test-startup"],
    ["apps/web/tests/launcher.test.ts", "web", "web:test-startup"],
    ["apps/web/host.test.ts", "web", "web:test"],
    ["libs/client/src/platform/browser.test.ts", "client", "client:test"],
    ["libs/client/src/chat/modelReleases.test.ts", "client", "client:test"],
    [
      "apps/server/tests/integration/agents/provider-guard.test.ts",
      "server",
      "server:integration-agents",
    ],
    ["apps/web/tests/integration/pairing.test.ts", "web", "web:integration"],
    ["apps/mobile/tests/integration/watch.test.ts", "mobile", "mobile:integration"],
    ["libs/testing/server-environment.test.ts", "testing", "testing:test-resume"],
    ["e2e/fixtures/launch-settings.test.ts", "e2e", "e2e:test-resume"],
  ] as const) {
    assert.deepEqual(
      selection(path),
      {
        ...node,
        mutations: path === "apps/web/host.test.ts" ? ["web-host"] : [],
        groups: [
          {
            name: "verify-static",
            targets:
              owner === "server"
                ? "server:typecheck server:format-ts server:lint-ts"
                : owner + ":format " + owner + ":lint " + owner + ":typecheck",
          },
          { name: "verify-node", targets: task },
        ],
      },
      path,
    );
  }
  assert.deepEqual(change("apps/desktop/tests/browser/stream.spec.ts"), browser);
  assert.deepEqual(change("e2e/fixtures/desktop.ts"), browser);
  assert.deepEqual(change("e2e/conversations/references.spec.ts"), browser);
  assert.deepEqual(change("e2e/pairing/phone.spec.ts"), browser);
  assert.deepEqual(change("e2e/pairing/phone-background.spec.ts"), browser);
  const sharedSpec = "e2e/pairing/phone.spec.ts";
  const desktopSpec = "apps/desktop/tests/browser/stream.spec.ts";
  for (const [paths, filter] of [
    [[sharedSpec], " --project=shared"],
    [[desktopSpec], " --project=desktop"],
    [[desktopSpec, sharedSpec], ""],
    [[sharedSpec, "e2e/fixtures/desktop.ts"], ""],
    [[desktopSpec, "apps/web/main.tsx"], ""],
  ] as const) {
    const before = fixture.base;
    const ordinary = selection(...paths);
    for (const count of [5, 7] as const) {
      const selected = count === 5 ? ordinary : plan(before, fixture.base, repo.path, count);
      assert.deepEqual(
        selected.groups
          .filter(({ name }) => name.startsWith("verify-e2e-"))
          .map(({ targets }) => targets),
        Array.from(
          { length: count },
          (_, i) => "e2e:run -- --shard=" + (i + 1) + "/" + count + filter,
        ),
      );
    }
  }
  for (const name of ["transcript", "side-tabs"])
    assert.deepEqual(change("e2e/conversations/" + name + ".spec.ts"), {
      ...browser,
      coverage: "server",
    });
  assert.deepEqual(change("e2e/playwright.config.ts"), shell);
  assert.deepEqual(change("e2e/run.ts"), shell);
  // Boundary tests and documentation captures import these files into the root program.
  for (const file of ["run", "fixtures/scripted-workspace", "fixtures/phone-browser"])
    assert.match(
      selection("e2e/" + file + ".ts").groups.find(({ name }) => name === "verify-static")!.targets,
      /e2e:typecheck.*root:typecheck/,
    );
  const guidance = { ...docs, sites: [], coverage: "server" };
  const tooling = { ...guidance, groups: ["verify-static"] };
  const skill = ".agents/skills/tuki-client/SKILL.md";
  const boundary = ".github/quality/boundaries.test.ts";
  assert.deepEqual(change(skill), guidance);
  assert.deepEqual(change(".agents/skills/tuki-moon/SKILL.md"), guidance);
  assert.deepEqual(change(boundary), tooling);
  assert.deepEqual(change(".github/quality/repository/moon.test.ts"), tooling);
  assert.deepEqual(selection(skill, boundary).groups, [
    { name: "verify-static", targets: "root:format root:lint root:typecheck" },
  ]);
  assert.deepEqual(change(skill, boundary, "apps/mobile/watch.ts"), {
    ...node,
    mutations: ["watch"],
  });
  assert.deepEqual(change(skill, ".github/quality/unknown.test.ts"), full);
  assert.deepEqual(change(".agents/skills/tuki-unknown/SKILL.md", boundary), full);
  assert.deepEqual(change("apps/server/tests/integration/pairing/remote.test.ts"), node);
  assert.deepEqual(change("apps/server/tests/integration/pairing/phone-history.test.ts"), node);
  assert.deepEqual(change("apps/mobile/watch.ts"), {
    ...node,
    mutations: ["watch"],
  });
  assert.deepEqual(change("apps/mobile/watch.test.ts"), {
    ...mobile,
    groups: ["verify-static", "verify-node"],
    mutations: ["watch"],
  });
  assert.deepEqual(change("apps/server/tests/integration/pairing/phone-push.test.ts"), node);
  assert.deepEqual(change("libs/testing/phone-host.ts"), {
    ...node,
    groups: [...node.groups, "verify-integration", ...e2e],
    mutations: [
      "phones-workspace",
      "steering phones",
      "hosts boards phrases",
      "home reply-suggestions",
      "diff-comments",
    ],
  });
  assert.deepEqual(change("libs/testing/linked-hosts.ts"), {
    ...shell,
    mutations: ["hosts boards"],
  });
  assert.deepEqual(change("e2e/pairing/hosts.spec.ts"), browser);
  const relay = { ...node, coverage: "none" };
  assert.deepEqual(change("apps/push-relay/relay.test.ts"), relay);
  assert.deepEqual(change("apps/push-relay/tests/deployment.test.ts"), relay);
  assert.deepEqual(change("apps/push-relay/tests/receiver.ts"), node);
  assert.deepEqual(change("apps/push-relay/package-lock.json"), {
    ...relay,
    licenses: true,
    groups: ["verify-node"],
  });
  assert.deepEqual(selection("apps/push-relay/relay.ts").groups, [
    { name: "verify-static", targets: "push-relay:format push-relay:lint push-relay:typecheck" },
    {
      name: "verify-node",
      targets: "push-relay:test push-relay:test-deployment server:integration-pairing",
    },
  ]);
  assert.deepEqual(change("apps/push-relay/relay.ts", "apps/mobile/watch.ts"), {
    ...node,
    mutations: ["watch"],
  });
  assert.deepEqual(change("apps/push-relay/unknown.ts"), full);
  assert.deepEqual(change("apps/web/public/manifest.webmanifest"), shell);
  assert.deepEqual(change("apps/web/public/sw.js"), shell);
  assert.deepEqual(change("apps/web/public/icon-192.png"), shell);
  for (const file of ["host.ts", "start.ts", "phone.ts", "main.tsx"]) {
    const web = selection("apps/web/" + file);
    assert.deepEqual(
      { ...web, groups: web.groups.map((group) => group.name) },
      file === "host.ts" ? { ...shell, mutations: ["web-host"] } : shell,
      file,
    );
    const targets = web.groups.flatMap(({ targets }) => targets.split(" "));
    for (const task of [
      "web:test-startup",
      "cli:test-startup",
      "desktop:test-startup",
      "web:integration",
      "e2e:run",
    ])
      assert.ok(targets.includes(task), file + " must select " + task);
    if (file === "host.ts") {
      assert.ok(targets.includes("web:test"));
      assert.ok(targets.includes("e2e:typecheck"));
    }
  }
  const launcher = selection("apps/desktop/src/main/launcher.ts");
  assert.deepEqual({ ...launcher, groups: launcher.groups.map((group) => group.name) }, shell);
  assert.equal(
    launcher.groups.find((group) => group.name === "verify-node")?.targets,
    "desktop:test desktop:test-startup",
  );
  assert.deepEqual(change("e2e/fixtures/scripted-workspace.ts"), browser);
  assert.deepEqual(change("apps/desktop/tests/stories.ts"), stories);
  assert.deepEqual(change("apps/desktop/tests/story-coverage.ts"), {
    ...ui,
    groups: [...frontend, "verify-node"],
  });
  assert.deepEqual(change("apps/desktop/tests/story-states.ts"), {
    ...ui,
    groups: [...frontend, "verify-node"],
    mutations: ["stories"],
  });
  assert.deepEqual(change("apps/desktop/tests/story-states.test.ts"), {
    ...node,
    mutations: ["stories"],
  });
  assert.deepEqual(change("apps/desktop/tests/story-coverage.test.ts"), node);
  for (const file of ["main.ts", "preview.ts", "manager.ts", "workspace.tsx", "storybook.lock"])
    assert.deepEqual(selection("libs/client/.storybook/" + file), {
      ...stories,
      groups: [
        {
          name: "verify-static",
          targets: "client:format client:lint client:typecheck",
        },
        { name: "verify-storybook", targets: "desktop:test-storybook" },
      ],
    });
  assert.deepEqual(change("libs/client/src/contexts/Contexts.stories.tsx"), ui);
  assert.deepEqual(change("libs/client/src/browser/BrowserPanel.stories.tsx"), ui);
  assert.deepEqual(change("apps/desktop/tests/report-ui.ts"), {
    ...stories,
    groups: ["verify-static"],
  });
  assert.deepEqual(
    change(
      "README.md",
      "apps/desktop/README.md",
      "apps/mobile/README.md",
      "apps/push-relay/README.md",
      "e2e/README.md",
    ),
    {
      ...docs,
      sites: [],
    },
  );
  assert.deepEqual(change("DEVELOPMENT.md"), { ...docs, sites: [] });
  assert.deepEqual(change("README.md", "e2e/conversations/references.spec.ts"), browser);
  assert.deepEqual(change("libs/client/src/chat/Message.tsx"), ui);
  for (const name of ["attention", "automationHistory", "chatLabels", "home"])
    assert.deepEqual(change("libs/client/src/model/" + name + ".ts"), {
      ...ui,
      mutations: ["whiteboard"],
    });
  for (const name of ["activity", "model"])
    assert.deepEqual(change("libs/client/src/model/" + name + ".ts"), {
      ...ui,
      mutations: ["whiteboard watch"],
    });
  for (const name of ["projects", "snapshots", "state", "transcript"])
    assert.deepEqual(change("libs/client/src/model/" + name + ".ts"), {
      ...ui,
      mutations: ["watch"],
    });
  assert.deepEqual(change("libs/client/src/platform/agentRegistry.ts").mutations, ["watch"]);
  assert.deepEqual(
    change(
      "libs/client/src/model/state.ts",
      "apps/server/tests/integration/conversations/phrases.test.ts",
    ).mutations,
    ["watch", "phrases"],
  );
  const phone = selection("libs/client/src/phone/phoneLink.ts");
  assert.equal(phone.full, false);
  assert.deepEqual(
    phone.groups
      .flatMap(({ targets }) => targets.split(" "))
      .filter((t) => t.startsWith("mobile:")),
    ["mobile:typecheck", "mobile:build", "mobile:test"],
  );
  assert.deepEqual(change("apps/server/tests/integration/projects/project-actions.test.ts"), {
    ...node,
    mutations: ["project-actions"],
  });
  assert.deepEqual(change("apps/server/src/runtime/workspace/terminal.rs").mutations, rustShards);
  assert.deepEqual(
    change("apps/server/src/runtime/projects/project_actions/verification.rs").mutations,
    ["project-actions"],
  );
  for (const file of [
    "build.ts",
    "installer.nsh",
    "upgrade-deb.sh",
    "speech-notices/NOTICES.txt",
  ]) {
    assert.deepEqual(change("apps/desktop/packaging/" + file), full, file);
  }
  assert.deepEqual(change("apps/desktop/packaging/smoke.ts"), {
    ...docs,
    groups: ["verify-static"],
    sites: [],
  });
  assert.deepEqual(change("apps/desktop/tests/visuals.ts"), {
    ...ui,
    groups: [...frontend, "verify-node"],
  });
  for (const image of [
    "session-setup.png",
    "darwin/session-setup.png",
    "linux/session-setup.png",
  ]) {
    assert.deepEqual(change("apps/desktop/tests/visuals/" + image), {
      ...ui,
      groups: [...frontend, "verify-node"],
    });
  }
  for (const name of ["dictation", "live-preview", "speech-engine", "speech-models"]) {
    assert.deepEqual(
      change("apps/desktop/src/main/" + name + ".test.ts"),
      { ...node, mutations: ["speech"] },
      name,
    );
  }
  for (const name of ["dictationKey", "spokenWords", "tidySpeech"])
    assert.deepEqual(change("libs/client/src/chat/" + name + ".test.ts"), {
      ...node,
      mutations: ["speech"],
    });
  assert.deepEqual(change("libs/client/src/workspace/diffProgress.test.ts"), {
    ...node,
    mutations: ["diff-progress"],
  });
  assert.deepEqual(change("libs/client/src/chat/codingScores.test.ts"), {
    ...node,
    mutations: ["scores"],
  });
  assert.deepEqual(change("libs/client/src/automation/workflows/workflowDraft.test.ts"), {
    ...node,
    mutations: ["draft"],
  });
  for (const name of ["shared", "sketches"])
    assert.deepEqual(change("libs/client/src/whiteboard/" + name + ".test.ts"), {
      ...node,
      mutations: ["whiteboard"],
    });
  assert.deepEqual(change("libs/client/src/chat/diagram.test.ts"), {
    ...node,
    mutations: ["diagrams"],
  });
  assert.deepEqual(change("libs/client/src/chat/planComments.test.ts"), {
    ...node,
    mutations: ["draft"],
  });
  for (const name of clientShards.join(" ").split(" ")) {
    const specs = new Set(mutationSuites.find((s) => s.name === name)!.client!.map((c) => c.spec));
    for (const spec of specs) assert.deepEqual(change(spec), { ...node, mutations: [name] }, spec);
  }
  for (const [file, mutations] of [
    ["conversations/prompt-recovery.test.ts", ["prompt"]],
    ["conversations/prompt-rewind.test.ts", ["prompt"]],
    ["conversations/prompt-harness.ts", ["prompt", "failures"]],
    ["workflows/schedules.test.ts", ["workflows"]],
    ["workflows/capacity.test.ts", ["workflows"]],
    ["workflows/workflow-actions.test.ts", ["workflows"]],
  ] as const) {
    assert.deepEqual(change("apps/server/tests/integration/" + file), { ...node, mutations }, file);
  }
  fixture.syncIndex();
  fixture.checkSharedEdits();
});

test("integration selection separates binary prerequisites from the affected areas", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "integration-plan-"));
  const { file, commit, initial } = workspace(repo.path);
  let base = initial;
  function selected(...paths: string[]) {
    for (const path of paths) writeFileSync(file(path), "change after " + base + "\n");
    const head = commit();
    const result = plan(base, head, repo.path);
    base = head;
    assert.equal(result.full, false, paths.join(", "));
    return result.groups
      .flatMap(({ targets }) => targets.split(" "))
      .filter((target) => target.includes(":integration"))
      .sort();
  }
  const agents = "server:integration-agents";
  const conversations = "server:integration-conversations";
  const pairing = "server:integration-pairing";
  const projects = "server:integration-projects";
  const workflows = "server:integration-workflows";
  const workspaceTests = "server:integration-workspace";
  const web = "web:integration";
  const mobile = "mobile:integration";
  const all = [mobile, agents, conversations, pairing, projects, workflows, workspaceTests, web];
  const queue = "apps/server/src/runtime/conversations/queue.rs";
  const run = "apps/server/src/runtime/automation/workflows/run.rs";
  assert.deepEqual(selected("libs/client/src/chat/Composer.tsx"), [web]);
  assert.deepEqual(selected("apps/server/tests/integration/conversations/queue.test.ts"), [
    conversations,
  ]);
  assert.deepEqual(selected("apps/web/tests/integration/pairing.test.ts"), [web]);
  assert.deepEqual(selected("apps/mobile/tests/integration/watch.test.ts"), [mobile]);
  assert.deepEqual(selected("apps/mobile/watch.ts"), [mobile]);
  assert.deepEqual(selected("libs/client/src/model/activity.ts"), [mobile, web]);
  assert.deepEqual(selected("libs/client/src/platform/agentRegistry.ts"), [mobile, web]);
  assert.deepEqual(selected("libs/testing/phone-host.ts"), [
    mobile,
    conversations,
    pairing,
    workspaceTests,
    web,
  ]);
  assert.deepEqual(selected("libs/testing/linked-hosts.ts"), [pairing]);
  const devices = "apps/server/src/runtime/viewers/phones/devices.rs";
  assert.deepEqual(selected(devices), [mobile, pairing, workspaceTests, web]);
  assert.deepEqual(selected(run, "apps/web/phone.ts"), [agents, workflows, workspaceTests, web]);
  assert.deepEqual(selected(queue), all);
  assert.deepEqual(selected("apps/server/src/runtime/conversations/queue/submit.rs"), all);
  assert.deepEqual(selected(run), [agents, workflows, workspaceTests]);
  assert.deepEqual(
    selected(devices, run, "apps/server/tests/integration/projects/github.test.ts"),
    [mobile, agents, pairing, projects, workflows, workspaceTests, web],
  );
  assert.deepEqual(selected(run, "apps/server/src/storage/sqlite.rs"), all);
  assert.deepEqual(selected("apps/server/src/new.rs"), all);
  assert.deepEqual(selected("libs/testing/workspace-rpc.ts"), all);
  assert.deepEqual(selected("libs/testing/peers/capabilities.ts"), all);
  assert.deepEqual(selected("libs/testing/peers/session-options.ts"), [
    agents,
    projects,
    workflows,
  ]);
  assert.deepEqual(selected("libs/testing/peers/own-suggestions.ts"), [conversations, projects]);
  assert.deepEqual(selected("libs/testing/peers/prompt.ts", devices), [
    mobile,
    conversations,
    pairing,
    workspaceTests,
    web,
  ]);
  assert.deepEqual(selected("libs/client/src/transport/transport.test.ts"), []);
});

test("only a confirmed queue on a main PR defers verification", () => {
  const env = {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_BASE_REF: "main",
    QUEUE_REQUIRED: "true",
  };
  const admission = hostedPlan(env);
  assert.equal(admission.stage, "admission");
  assert.deepEqual(
    admission.groups.map((g) => g.name),
    ["verify-static"],
  );
  const staticChecks = plan(undefined, undefined).groups.find((g) => g.name === "verify-static")!;
  assert.deepEqual(admission.groups, [
    {
      ...staticChecks,
      units: "desktop:test client:test web:test mobile:test push-relay:test testing:test e2e:test",
    },
  ]);
  assert.equal(admission.licenses, true);
  assert.equal(admission.coverage, "none");
  assert.deepEqual(admission.mutations, []);
  for (const override of [
    { GITHUB_BASE_REF: "other" },
    { QUEUE_REQUIRED: "" },
    ...["push", "schedule", "workflow_dispatch", "release"].map((GITHUB_EVENT_NAME) => ({
      GITHUB_EVENT_NAME,
    })),
  ]) {
    const selected = hostedPlan({ ...env, ...override });
    const local = plan(undefined, undefined);
    assert.deepEqual(selected, {
      ...local,
      stage: "verification",
      groups: [
        { name: "verify-backend", targets: "root:backend-tests" },
        { name: "verify-backend-lint", targets: "root:backend-lint" },
        ...local.groups.slice(1),
      ],
    });
  }
});

test("merge groups run the full verification plan with seven journey shards", () => {
  const queue = hostedPlan({ GITHUB_EVENT_NAME: "merge_group", QUEUE_REQUIRED: "true" });
  const push = hostedPlan({ GITHUB_EVENT_NAME: "push" });
  const rest = push.groups.filter((g) => !g.name.startsWith("verify-e2e-"));
  assert.deepEqual(queue, {
    ...push,
    groups: [
      ...rest,
      ...Array.from({ length: 7 }, (_, i) => ({
        name: "verify-e2e-" + (i + 1),
        targets: "e2e:run -- --shard=" + (i + 1) + "/7",
      })),
    ],
  });
});
