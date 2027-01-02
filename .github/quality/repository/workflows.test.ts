import { lostRunner } from "../recover-quality.ts";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { plan as qualityPlan } from "../plan.ts";
import { measure, mergeTimes, runnerTotals, stepTimes, verificationTimes } from "../ci-report.ts";
import { retirePull, retireQueue } from "../retire-queue.ts";
import {
  isParentMoonSetting,
  root,
  readYaml,
  type Step,
  type Job,
  type Workflow,
} from "./config.ts";

const candidate = "github.event_name == 'pull_request' || github.event_name == 'merge_group'";

test("Quality checks the proposed branch's sign-offs before planning", async () => {
  const { plan } = (await readYaml<Workflow>(".github/workflows/quality.yml")).jobs;
  const check = plan.steps.find((step) => step.run === "node .github/quality/signoff.ts");
  assert.ok(check);
  assert.equal(check.if, "github.event_name == 'pull_request'");
  assert.equal(check.env.BASE_SHA, "${{ github.event.pull_request.base.sha }}");
  assert.equal(check.env.HEAD_SHA, "${{ github.event.pull_request.head.sha }}");
  // The exemption for Dependabot must come from GitHub, never from commit metadata.
  assert.equal(check.env.PR_AUTHOR, "${{ github.event.pull_request.user.login }}");
  assert.ok(plan.steps.indexOf(check) < plan.steps.findIndex((step) => step.id === "plan"));
});

test("pull requests and merge groups run without a title job", async () => {
  type Triggers = string | string[] | Record<string, unknown>;
  for (const file of await readdir(new URL(".github/workflows/", root))) {
    if (!/\.ya?ml$/.test(file)) continue;
    const { on, jobs } = await readYaml<{ on: Triggers; jobs: Record<string, Job> }>(
      ".github/workflows/" + file,
    );
    const events = typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys(on);
    if (events.includes("pull_request") || events.includes("merge_group"))
      assert.ok(!Object.hasOwn(jobs, "title"), file);
  }
});

test("Quality jobs use GitHub-hosted runners", async () => {
  const { jobs } = await readYaml<Workflow>(".github/workflows/quality.yml");
  for (const name of [
    "plan",
    "repository",
    "sites",
    "verify",
    "coverage",
    "mutations",
    "merge-ready",
  ] as const)
    assert.equal(jobs[name]["runs-on"], "ubuntu-latest", name);
  for (const name of ["groups", "coverage-server", "coverage-ui", "mutation-cases"] as const)
    assert.equal(jobs[name]["runs-on"], "windows-2025", name);
});

test("CI configures the Moon registry, reuses pinned Node and retries only Node setup", async () => {
  for (const name of ["quality", "nightly", "docs", "website"]) {
    const { jobs } = await readYaml<Workflow>(".github/workflows/" + name + ".yml");
    for (const [job, { steps }] of Object.entries(jobs)) {
      const run = steps?.findIndex((step) => step.run?.includes("moon run"));
      if (run >= 0)
        assert.ok(
          steps.slice(0, run).some((step) => step.uses === "./.github/actions/setup-quality"),
          name + "/" + job,
        );
    }
  }
  const setup = await readYaml<{ runs: { steps: Step[] } }>(
    ".github/actions/setup-quality/action.yml",
  );
  const action = ".github/actions/setup-node";
  assert.equal(setup.runs.steps[0]?.uses, "./" + action);
  const commands = setup.runs.steps.flatMap((step) =>
    step.shell === "bash" ? (step.run?.trim().split("\n") ?? []) : [],
  );
  assert.ok(commands.includes('echo "MOON_TOOLCHAIN_FORCE_GLOBALS=node" >> "$GITHUB_ENV"'));
  assert.ok(commands.includes('echo "MOON_BUILTIN_REGISTRY_NAMESPACE=titon" >> "$GITHUB_ENV"'));
  assert.ok(commands.includes('echo "PROTO_BUILTIN_REGISTRY_NAMESPACE=titon" >> "$GITHUB_ENV"'));
  assert.equal(isParentMoonSetting("MOON_BUILTIN_REGISTRY_NAMESPACE"), false);
  assert.equal(isParentMoonSetting("MOON_HOME"), false);
  assert.equal(isParentMoonSetting("MOON_WORKSPACE_ROOT"), true);

  const { node } = await readYaml<{ node: { version: string } }>(".moon/toolchains.yml");
  const { runs } = await readYaml<{ runs: { steps: Step[] } }>(action + "/action.yml");
  const [first, retry] = runs.steps;
  assert.ok(first && retry);
  assert.equal(runs.steps.length, 2);
  assert.match(first.uses ?? "", /^actions\/setup-node@[a-f0-9]{40}$/);
  const install = {
    uses: first.uses,
    with: { "node-version": node.version, "package-manager-cache": false },
  };
  assert.deepEqual(first, { ...install, id: "node", "continue-on-error": true });
  assert.deepEqual(retry, { ...install, if: "steps.node.outcome == 'failure'" });
  assert.ok((await readYaml("moon.yml")).fileGroups.repository.includes(action + "/action.yml"));
});

test("quality jobs own their checks and install only the tools they use", async () => {
  const rules = await readFile(new URL("AGENTS.md", root), "utf8");
  assert.match(rules, /Moon tasks.*matrix/i);
  assert.match(rules, /shared step list/i);

  const workflow = await readYaml<Workflow>(".github/workflows/quality.yml");
  const { plan, groups, coverage, repository } = workflow.jobs;
  const mutations = workflow.jobs["mutation-cases"];
  const gate = workflow.jobs.mutations;
  assert.deepEqual(workflow.on.release.types, ["published"]);
  assert.equal(workflow.on.schedule.length, 1);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  const server = workflow.jobs["coverage-server"];
  const ui = workflow.jobs["coverage-ui"];
  for (const worker of [groups, server]) {
    const cache = worker.steps.find((step) => step.uses?.startsWith("Swatinem/rust-cache@"));
    assert.match(String(cache?.with["save-if"]), /github.event_name == 'push'/);
  }

  // Editing the description or title must leave the current Quality run alone.
  assert.deepEqual(workflow.on.pull_request, { branches: ["main"] });
  assert.deepEqual(workflow.on.merge_group, { branches: ["main"], types: ["checks_requested"] });
  assert.equal(workflow.env.MOON_CONCURRENCY, "1", "Isolate timed suites on each runner");
  for (const output of ["groups", "sites", "coverage", "mutations", "reuse", "licenses"])
    assert.equal(plan.outputs[output], "${{ steps.plan.outputs." + output + " }}");
  assert.equal(plan.steps[0]!.with["fetch-depth"], 0);
  assert.equal(
    plan.steps.at(-3)!.if,
    "github.event_name == 'pull_request' && github.base_ref == 'main'",
  );
  assert.match(plan.steps.at(-3)!.run!, /rules\/branches\/main.*--paginate/);
  assert.match(
    plan.steps.at(-3)!.run!,
    /env -u GH_TOKEN node .github\/quality\/queue-protection.ts/,
  );
  assert.equal(plan.steps.at(-1)!.env.QUEUE_REQUIRED, "${{ steps.protection.outputs.queue }}");
  assert.equal(plan.outputs.stage, "${{ steps.plan.outputs.stage }}");
  assert.equal(workflow.env.NPM_CONFIG_FETCH_RETRIES, "1");
  assert.equal(workflow.env.CARGO_NET_RETRY, "1");
  const baseline = plan.steps.at(-2)!;
  assert.equal(baseline.id, "baseline");
  assert.equal(baseline.if, "github.event_name == 'push'");
  assert.deepEqual(plan.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(baseline.env, { GH_TOKEN: "${{ github.token }}" });
  assert.match(
    baseline.run!,
    /quality\.yml\/runs\?branch=main&event=push&status=success&per_page=1/,
  );
  assert.ok(baseline.run!.includes('[[ "$base" =~ ^[0-9a-f]{40}$ ]]'));
  assert.ok(baseline.run!.includes('echo "sha=$base" >> "$GITHUB_OUTPUT"'));
  assert.equal(
    plan.steps.at(-1)!.env.BASE_SHA,
    "${{ github.event.merge_group.base_sha || github.event.pull_request.base.sha || steps.baseline.outputs.sha }}",
  );
  assert.equal(plan.steps.at(-1)!.run, "node .github/quality/plan.ts");
  assert.ok(repository.steps.some((step) => step.run === "moon run root:test-repository --force"));
  for (const pkg of ["js-yaml", "oxlint"])
    assert.ok(repository.steps.some((step) => step.run?.includes(`--filter 'tuki>${pkg}'`)));
  assert.ok(repository.steps.some((step) => step.run === "moon run root:test-quality --force"));
  const sites = workflow.jobs.sites;
  assert.equal(sites.needs, "plan");
  assert.ok(
    sites.steps.some(
      (step) =>
        step.run?.includes("--filter tuki --filter '@tuki/docs' --filter '@tuki/website'") &&
        step.run.includes("--ignore-scripts"),
    ),
  );
  assert.equal(sites.if, "needs.plan.outputs.sites != '[]'");
  // A failure on the first site must not hide the result for the second.
  assert.deepEqual(
    sites.steps
      .filter((step) => step.run?.startsWith("moon run"))
      .map((step) => [step.run, step.if]),
    [
      ["moon run docs:performance --force", "contains(fromJSON(needs.plan.outputs.sites), 'docs')"],
      [
        "moon run website:performance --force",
        "${{ !cancelled() && contains(fromJSON(needs.plan.outputs.sites), 'website') }}",
      ],
    ],
  );
  const reports = sites.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
  assert.ok(reports);
  assert.equal(reports.if, "${{ !cancelled() }}");
  assert.equal(reports.with["if-no-files-found"], "error");
  assert.equal(reports.with["include-hidden-files"], true);
  assert.equal(reports.with.path, "test-results/lighthouse/*/*/.lighthouseci/lhr-*");
  assert.equal(reports.with.name, "lighthouse");
  const { tasks } = await readYaml("moon.yml");
  assert.match(tasks["test-quality"]!.command, /site-performance\.test\.ts/);
  assert.match(tasks["test-quality"]!.command, /site-preview\.test\.ts/);
  assert.equal(tasks["install-site-browser"]!.options.runInCI, "only");
  assert.match(tasks["install-site-browser"]!.command, /cli\.js install --with-deps chromium/);
  for (const site of ["docs", "website"]) {
    const checks = (await readYaml("apps/" + site + "/moon.yml")).tasks;
    const preview = checks["preview-check"]!;
    const task = checks.performance;
    assert.ok(task);
    const command = "node apps/" + site + "/tests/preview.ts" + (site === "docs" ? " --built" : "");
    assert.equal(preview.command, command);
    assert.equal(task.command, command + " --lighthouse");
    assert.deepEqual(preview.inputs, task.inputs);
    assert.deepEqual(
      task.deps,
      site === "docs"
        ? ["~:validate", "root:install-site-browser"]
        : ["~:check", "~:build", "root:install-site-browser"],
    );
    assert.ok(task.inputs.includes("/.github/quality/site-performance.ts"));
    assert.ok(task.inputs.includes("/.github/quality/site-preview.ts"));
    assert.ok(task.inputs.includes("tests/**/*.ts"));
  }
  for (const [job, command, scope] of [
    [groups, "moon run ${{ matrix.targets }}"],
    [server, "moon run root:coverage-server --force", "server"],
    [ui, "moon run desktop:coverage-ui --force", "ui"],
    [mutations, "moon run root:mutations --force -- ${{ matrix.cases }}"],
  ] as const) {
    assert.equal(job.needs, "plan", command + " must run independently");
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    assert.ok(checkout);
    assert.equal(checkout.with["fetch-depth"], 0);
    const commands = job.steps.filter((step) => step.run?.startsWith("moon run"));
    assert.equal(commands.length, scope || job === groups ? 2 : 1);
    if (job === groups) {
      const [checks, units] = commands;
      assert.equal(
        checks!.env.MOON_CONCURRENCY,
        "${{ matrix.name == 'verify-static' && '3' || '1' }}",
      );
      assert.equal(units!.if, "needs.plan.outputs.stage == 'admission'");
      assert.equal(units!.run, "moon run ${{ matrix.units }} --force");
      assert.equal(units!.shell, "bash");
      assert.deepEqual(units!.env, checks!.env);
    }
    assert.ok(commands[0]);
    assert.equal(commands[0].run, command);
    if (scope) assert.equal(commands[1], job.steps.at(-2));
    assert.equal(commands[0].if, undefined);
    // PowerShell strips `--` before the npm moon shim, turning passthrough arguments into targets.
    if (job === groups || command.includes(" -- "))
      assert.equal(commands[0].shell, "bash", command + " must keep its passthrough arguments");
    for (const key of ["TEMP", "TMP"])
      assert.equal(commands[0].env?.[key], "${{ runner.temp }}", command + " " + key);
  }
  const setup = await readYaml<{ runs: { steps: Step[] } }>(
    ".github/actions/setup-quality/action.yml",
  );
  assert.ok(setup.runs.steps.every((step) => step.if === undefined));
  assert.doesNotMatch(JSON.stringify(setup.runs.steps), /pnpm install|llvm|upload-artifact|rustup/);
  assert.doesNotMatch(
    JSON.stringify(workflow.jobs),
    /github\.job|continue-on-error|playwright install/,
  );
  const install = (step: Step) => step.uses === "./.github/actions/install-workspace";
  const workspace = await readYaml<{ runs: { steps: Step[] } }>(
    ".github/actions/install-workspace/action.yml",
  );
  const [full, filtered] = workspace.runs.steps.slice(-2);
  assert.equal(full?.if, "inputs.include-sites == 'true'");
  assert.equal(full?.run, "pnpm install --frozen-lockfile");
  assert.equal(filtered?.if, "inputs.include-sites != 'true'");
  assert.equal(
    filtered?.run,
    "pnpm --filter '!@tuki/docs' --filter '!@tuki/website' install --frozen-lockfile",
  );
  for (const job of [groups, server, ui])
    assert.equal(
      job.steps.find((step) => step.run?.startsWith("moon run"))!.env.MOON_SKIP_INSTALL_DEPS,
      "javascript",
    );
  const cache = workspace.runs.steps.find((step) => step.uses?.startsWith("actions/cache@"));
  assert.ok(cache);
  assert.equal(cache.with.path, "${{ steps.store.outputs.path }}");
  assert.match(cache.with.key, /pnpm-lock/);
  const artifact = (step: Step) => step.uses?.startsWith("actions/upload-artifact@");
  assert.equal(
    groups.steps.find(install)!.if,
    "startsWith(matrix.name, 'verify-backend') == false",
  );
  const [visuals, journeys, ...others] = groups.steps.filter(artifact);
  assert.equal(visuals!.if, "${{ !cancelled() && matrix.name == 'verify-storybook' }}");
  assert.equal(journeys!.if, "failure() && !cancelled() && startsWith(matrix.name, 'verify-e2e-')");
  assert.equal(journeys!.with.path, "e2e/test-results/");
  assert.deepEqual(others, []);
  assert.doesNotMatch(JSON.stringify([groups, ui, coverage]), /llvm/);
  assert.ok(server.steps.some((step) => step.with?.tool?.startsWith("cargo-llvm-cov@")));
  for (const producer of [server, ui]) {
    const scope = producer === server ? "server" : "ui";
    assert.equal(
      producer.if,
      "needs.plan.outputs.coverage == '" + scope + "' || needs.plan.outputs.coverage == 'both'",
    );
    assert.ok(producer.steps.some(install));
    const upload = producer.steps.find(artifact);
    assert.ok(upload);
    assert.equal(upload.with["if-no-files-found"], "error");
    const report = producer.steps.at(-2);
    assert.ok(report);
    assert.ok(producer.steps.indexOf(upload) < producer.steps.indexOf(report));
    assert.equal(report.run, "moon run root:coverage-report --force -- " + scope);
    assert.equal(report.if, candidate);
    assert.equal(report.shell, "bash");
    const download = coverage.steps.find(
      (step) =>
        step.uses?.startsWith("actions/download-artifact@") && step.with.name === upload.with.name,
    );
    assert.ok(download);
    assert.equal(download.if, producer.if);
    assert.equal(download.with.path, producer === ui ? "coverage/ui" : "coverage");
  }
  assert.deepEqual(coverage.needs, ["plan", "coverage-server", "coverage-ui"]);
  assert.equal(
    coverage.if,
    "${{ (!cancelled() || failure()) && needs.plan.outputs.coverage != 'none' }}",
  );
  const script = coverage.steps[0]?.run;
  assert.ok(script);
  for (const [scope, expected] of [
    ["server", "success/skipped"],
    ["ui", "skipped/success"],
    ["both", "success/success"],
  ])
    assert.ok(script.includes(scope + ') test "$SERVER/$UI" = ' + expected));
  assert.ok(script.includes("*) exit 1"));
  assert.equal(
    coverage.steps.at(-1)!.run,
    "moon run root:coverage-report --force -- ${{ needs.plan.outputs.coverage }}",
  );
  assert.doesNotMatch(JSON.stringify(mutations), /llvm|pnpm install|upload-artifact/);
  assert.equal(mutations.if, "needs.plan.outputs.mutations != '[]'");
  assert.equal(mutations.strategy.matrix.cases, "${{ fromJSON(needs.plan.outputs.mutations) }}");
  assert.deepEqual(gate.needs, ["plan", "mutation-cases"]);
  assert.equal(
    gate.if?.trim(),
    "(!cancelled() || failure()) && needs.plan.outputs.mutations != '[]' && (needs.mutation-cases.result != 'success' || github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')",
  );
  assert.equal(gate.steps[0]!.env.RESULT, "${{ needs.mutation-cases.result }}");
  assert.equal(gate.steps[0]!.run, 'test "$PLAN/$RESULT" = success/success');
  const driver = mutations.steps.findIndex(
    (step) => step.run === "moon run root:mutations --force -- ${{ matrix.cases }}",
  );
  const dependencies = mutations.steps.findIndex((step) =>
    step.run?.endsWith(
      [
        "pnpm --filter '@tuki/server-integration'",
        "--filter '@tuki/client>react' --filter '@tuki/client>zod' --filter '@tuki/client>zustand'",
        "--filter '@tuki/desktop>zod'",
        "--filter '@tuki/mobile>@tuki/client' --filter '@tuki/mobile>@tuki/protocol'",
        "--filter '@tuki/testing>@modelcontextprotocol/client' --filter '@tuki/testing>ws'",
        "install --frozen-lockfile --ignore-scripts --fail-if-no-match",
      ].join(" "),
    ),
  );
  assert.ok(
    dependencies >= 0 && dependencies < driver,
    "Install the dependencies of each mutation workspace before running its tests",
  );
  assert.equal(mutations.steps[driver]!.env.MOON_SKIP_INSTALL_DEPS, "javascript");
  const rustCache = mutations.steps.findIndex((step) =>
    step.uses?.startsWith("Swatinem/rust-cache@"),
  );
  assert.ok(rustCache >= 0 && rustCache < driver);
  assert.equal(mutations.steps[driver]!.env.CARGO_INCREMENTAL, "1");
  assert.equal(workflow.env.CARGO_INCREMENTAL, undefined);
});

test("Verify requires every scheduled group and the repository checks", async () => {
  const { groups, verify } = (await readYaml<Workflow>(".github/workflows/quality.yml")).jobs;
  const { tasks } = await readYaml("moon.yml");
  assert.equal(groups.if, "needs.plan.outputs.groups != '[]'");
  assert.equal(groups.strategy.matrix.include, "${{ fromJSON(needs.plan.outputs.groups) }}");
  assert.deepEqual(tasks.verify!.deps, [
    "~:verify-backend",
    "~:verify-frontend",
    "~:verify-integration",
    "server:typecheck",
    "docs:validate",
    "website:check",
    "website:build",
    "~:test-repository",
    "~:test-quality",
    "~:licenses-rust",
    "~:licenses-js",
  ]);
  const scheduled = qualityPlan().groups.flatMap(({ targets }) =>
    targets.split(" -- ")[0]!.split(" "),
  );
  const serverIntegration = (await readYaml("apps/server/moon.yml")).tasks.integration!;
  const expected = [
    "root:verify-backend",
    "server:typecheck",
    ...tasks["verify-frontend"]!.deps,
    ...tasks["verify-integration"]!.deps.flatMap((task) =>
      task === "server:integration"
        ? serverIntegration.deps.map((area) => area.replace("~:", "server:"))
        : [task],
    ),
  ];
  assert.deepEqual(
    new Set(scheduled),
    new Set(expected),
    "Full CI must cover the local verification tasks",
  );
  assert.deepEqual(tasks["verify-backend"]!.deps, ["~:backend-lint", "~:backend-tests"]);
  for (const project of ["cli", "protocol", "server"]) {
    assert.ok(tasks["backend-tests"]!.deps.includes(project + ":test"));
    for (const task of ["format", "lint"])
      assert.ok(tasks["backend-lint"]!.deps.includes(project + ":" + task));
  }
  const relay = (await readYaml("apps/push-relay/moon.yml")).tasks;
  assert.equal(relay.start!.command, "node relay.ts");
  assert.equal(relay.start!.preset, "server");
  assert.ok(tasks["licenses-js"]!.inputs.includes("apps/push-relay/package-lock.json"));
  for (const input of ["relay.ts", "package.json", "package-lock.json"])
    assert.ok(relay["test-deployment"]!.inputs.includes(input));
  assert.deepEqual(scheduled.filter((task) => task.startsWith("push-relay:")).sort(), [
    "push-relay:format",
    "push-relay:lint",
    "push-relay:test",
    "push-relay:test-deployment",
    "push-relay:typecheck",
  ]);
  assert.ok(tasks["verify-integration"]!.deps.includes("e2e:run"));
  assert.ok(tasks["verify-integration"]!.deps.includes("cli:test-startup"));
  assert.deepEqual(scheduled.filter((task) => task.startsWith("mobile:")).sort(), [
    "mobile:build",
    "mobile:format",
    "mobile:integration",
    "mobile:lint",
    "mobile:test",
    "mobile:typecheck",
  ]);
  const mobile = (await readYaml("apps/mobile/moon.yml")).tasks;
  assert.equal(mobile.test?.command, "node --test *.test.ts tests/*.test.ts");
  for (const platform of ["android", "ios"])
    assert.equal(mobile[platform]!.options.runInCI, false, platform + " builds stay local");
  const desktop = (await readYaml("apps/desktop/moon.yml")).tasks;
  const shared = (await readYaml("e2e/moon.yml")).tasks;
  const pairing = (await readYaml("apps/server/moon.yml")).tasks["integration-pairing"]!;
  for (const file of ["relay.ts", "tests/receiver.ts"]) {
    assert.ok(pairing.inputs.includes("/apps/push-relay/" + file));
    assert.ok(tasks["coverage-server"]!.inputs.includes("apps/push-relay/" + file));
  }
  assert.ok(tasks["coverage-server"]!.deps.includes("web:build"));
  assert.ok(shared.run!.deps.includes("desktop:install-chromium"));
  assert.equal(desktop["install-chromium"]!.options.runInCI, "only");
  assert.equal(desktop["install-chromium"]!.command, "playwright install chromium --only-shell");
  assert.deepEqual(verify.needs, [
    "plan",
    "repository",
    "licenses",
    "groups",
    "sites",
    "mutation-cases",
  ]);
  assert.equal(verify.if, "${{ !cancelled() || failure() }}");
  assert.equal(verify.steps[0]!.if, undefined);
  assert.deepEqual(verify.steps[0]!.env, {
    PLAN: "${{ needs.plan.result }}",
    REPOSITORY: "${{ needs.repository.result }}",
    EXPECTED_LICENSES: "${{ needs.plan.outputs.licenses == 'false' && 'skipped' || 'success' }}",
    LICENSES: "${{ needs.licenses.result }}",
    EXPECTED_MUTATIONS: "${{ needs.plan.outputs.mutations == '[]' && 'skipped' || 'success' }}",
    MUTATIONS: "${{ needs.mutation-cases.result }}",
    EXPECTED: "${{ needs.plan.outputs.groups == '[]' && 'skipped' || 'success' }}",
    RESULT: "${{ needs.groups.result }}",
    EXPECTED_SITES: "${{ needs.plan.outputs.sites == '[]' && 'skipped' || 'success' }}",
    SITES: "${{ needs.sites.result }}",
  });
  assert.deepEqual(verify.steps[0]?.run?.trim().split("\n"), [
    'test "$PLAN" = success',
    'test "$REPOSITORY" = success',
    'test "$LICENSES" = "$EXPECTED_LICENSES"',
    'test "$MUTATIONS" = "$EXPECTED_MUTATIONS"',
    'test "$RESULT" = "$EXPECTED"',
    'test "$SITES" = "$EXPECTED_SITES"',
  ]);
});

test("merge-ready rejects missing, failed or cancelled checks and allows only planned skips", async () => {
  const { jobs } = await readYaml<Workflow>(".github/workflows/quality.yml");
  const ready = jobs["merge-ready"];
  const runGate = new Function("github", "always", "cancelled", "return " + ready.if);
  for (const event_name of [
    "push",
    "pull_request",
    "merge_group",
    "schedule",
    "workflow_dispatch",
    "release",
  ]) {
    for (const cancelled of [true, false]) {
      assert.equal(
        runGate(
          { event_name },
          () => true,
          () => cancelled,
        ),
        event_name !== "push" || !cancelled,
        event_name,
      );
    }
  }
  assert.deepEqual(ready.needs, ["plan", "verify", "coverage", "mutations", "mutation-cases"]);
  const gate = ready.steps[0]!;
  assert.equal(gate.run, 'test "$READY" = true');
  assert.equal(gate.if, undefined);
  const expression = gate.env.READY!.match(/^\$\{\{ (.*) \}\}$/);
  assert.ok(expression);
  const gateResult = new Function("needs", "github", "return " + expression[1]);
  const evaluate = (needs: unknown, event_name = "merge_group", base_ref = "main") =>
    gateResult(needs, { event_name, base_ref });
  const success = { result: "success" };
  const skipped = { result: "skipped" };
  const outputs = { stage: "verification", coverage: "both", mutations: '["draft"]' };
  const checks = {
    plan: { ...success, outputs },
    verify: success,
    coverage: success,
    mutations: skipped,
    "mutation-cases": success,
  };
  assert.equal(evaluate(checks), true);
  assert.equal(evaluate({ ...checks, mutations: success }), true);
  for (const job of ready.needs) {
    for (const result of ["cancelled", "failure", "skipped"]) {
      if (job === "mutations" && result === "skipped") continue;
      assert.equal(evaluate({ ...checks, [job]: { result, outputs } }), false, job + " " + result);
    }
  }
  const none = {
    ...checks,
    plan: { ...success, outputs: { stage: "verification", coverage: "none", mutations: "[]" } },
    coverage: skipped,
    "mutation-cases": skipped,
  };
  assert.equal(evaluate(none), true);
  const admission = {
    ...none,
    plan: { ...success, outputs: { ...none.plan.outputs, stage: "admission" } },
  };
  assert.equal(evaluate(admission, "pull_request"), true);
  assert.equal(evaluate(admission, "pull_request", "other"), false);
  assert.equal(evaluate(admission), false);
  assert.equal(
    evaluate({ ...none, plan: { ...success, outputs: { coverage: "none", mutations: "[]" } } }),
    false,
  );
  assert.equal(evaluate({ ...checks, plan: none.plan }), false);
  assert.equal(
    evaluate({ ...checks, plan: { ...success, outputs: { coverage: "", mutations: "" } } }),
    false,
  );
});

test("dependency changes check Rust and production JavaScript licenses on both platforms", async () => {
  const { licenses } = (await readYaml<Workflow>(".github/workflows/quality.yml")).jobs;
  const { tasks } = await readYaml("moon.yml");
  const suites = tasks["test-quality"]!.command.split(" ");
  for (const name of ["plan", "signoff", "title", "nightly", "licenses", "boundaries"])
    assert.ok(suites.includes(".github/quality/" + name + ".test.ts"), name);
  assert.equal(licenses.if, "needs.plan.outputs.licenses == 'true'");
  assert.equal(tasks["licenses-rust"]!.command, "cargo deny --locked check licenses sources");
  assert.equal(tasks["licenses-js"]!.command, "node .github/quality/licenses.ts");
  assert.equal(licenses["runs-on"], "${{ matrix.os }}");
  assert.deepEqual(licenses.strategy.matrix.os, ["ubuntu-latest", "windows-2025"]);
  const runs = licenses.steps
    .slice(0, -1)
    .map((step) => step.run?.trim())
    .filter(Boolean);
  assert.ok(runs.at(-2)?.endsWith("pnpm install --frozen-lockfile --ignore-scripts --prod"));
  assert.equal(runs.at(-1), "moon run root:licenses-rust root:licenses-js --force");
  const deny = licenses.steps.find((step) => step.uses?.startsWith("taiki-e/install-action@"));
  assert.ok(deny?.with.tool);
  assert.match(deny.with.tool, /^cargo-deny@\d+\.\d+\.\d+$/);
  const policy = await readFile(new URL("deny.toml", root), "utf8");
  assert.match(policy, /unknown-registry = "deny"/);
  assert.match(policy, /unknown-git = "deny"/);
  assert.doesNotMatch(policy, /^\s*"(?:A?GPL|LGPL|SSPL|BUSL)/m);
});

test("Dependabot proposes weekly, grouped and delayed updates for every ecosystem", async () => {
  const { version, updates } = await readYaml<{
    version: number;
    updates: {
      "package-ecosystem": string;
      schedule: { interval: string; day: string };
      cooldown: { "default-days": number };
      "commit-message": { prefix: string; include: string };
      groups: Record<string, { patterns?: string[]; "update-types"?: string[] }>;
      directories?: string[];
    }[];
  }>(".github/dependabot.yml");
  assert.equal(version, 2);
  assert.deepEqual(updates.map((update) => update["package-ecosystem"]).sort(), [
    "cargo",
    "github-actions",
    "npm",
  ]);
  for (const update of updates) {
    assert.deepEqual(update.schedule, { interval: "weekly", day: "monday" });
    assert.deepEqual(update.cooldown, { "default-days": 3 });
    // Dependabot adds the colon, so its titles start with chore(deps).
    assert.deepEqual(update["commit-message"], { prefix: "chore", include: "scope" });
    const ecosystem = update["package-ecosystem"];
    assert.deepEqual(
      update.groups,
      ecosystem === "github-actions"
        ? { actions: { patterns: ["*"] } }
        : { [ecosystem]: { "update-types": ["minor", "patch"] } },
    );
  }
  assert.deepEqual(updates.find((u) => u["package-ecosystem"] === "npm")?.directories, [
    "/",
    "/apps/push-relay",
  ]);
  const actions = updates.find((update) => update["package-ecosystem"] === "github-actions");
  assert.ok(actions);
  assert.deepEqual(actions.directories, ["/", "/.github/actions/*"]);
});

test("runner time excludes never-started jobs and copied results on retry", () => {
  const job = {
    name: "verify",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:01:00Z",
    completed_at: "2026-01-01T00:01:05Z",
    runner_id: 1,
    steps: [{}],
  };
  assert.deepEqual(
    stepTimes({
      ...job,
      steps: [
        { ...job, name: "Restore cache" },
        { ...job, name: "Skipped cache", conclusion: "skipped" },
        { name: "Run tests", started_at: job.created_at, completed_at: job.started_at },
        {},
      ],
    }),
    { slowest: "Run tests", seconds: 60, cache: 5 },
  );
  assert.deepEqual(
    measure([
      job,
      { ...job, runner_id: null },
      { ...job, created_at: job.completed_at },
      { ...job, name: "coverage", steps: [] },
    ]),
    { runner: 5000, longest: 5000, worker: "verify", queue: 60000, gates: 60000 },
  );
});

test("cancelled main pushes distinguish zero runner time and sum before rounding", () => {
  const push = {
    event: "push",
    branch: "main",
    result: "cancelled",
    runner: 2000,
  };
  assert.deepEqual(
    runnerTotals([
      push,
      push,
      { ...push, runner: 0 },
      { ...push, event: "pull_request", runner: 60000 },
      { ...push, branch: "other", runner: 60000 },
      { ...push, result: "failure", runner: 60000 },
      { ...push, result: "success", runner: 60000 },
    ]),
    {
      total: 4.1,
      cancelled: 2.1,
      mainCancelled: 0.1,
      mainWithTime: 2,
      mainWithoutTime: 1,
    },
  );
});

test("same-repository PR closure runs cleanup from the trusted base without a policy exception", async () => {
  const { on, jobs } = await readYaml<{ on: unknown; jobs: { closed: Job } }>(
    ".github/workflows/retire-queue.yml",
  );
  assert.deepEqual(on, {
    delete: null,
    pull_request: { types: ["closed"], branches: ["main"] },
  });
  const job = jobs.closed;
  assert.equal(
    job.if,
    "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.sha != ''",
  );
  assert.deepEqual(job.permissions, {
    actions: "write",
    contents: "read",
    "pull-requests": "read",
  });
  assert.match(job.steps[0]!.uses!, /^actions\/checkout@[a-f0-9]{40}$/);
  assert.equal(job.steps[0]!.with.ref, "${{ github.event.pull_request.base.sha }}");
  assert.equal(job.steps[0]!.with["persist-credentials"], false);
  assert.equal(job.steps.at(-1)!.run, "node .github/quality/retire-queue.ts");
  assert.equal(job.steps.at(-1)!.env.PR_NUMBER, "${{ github.event.number }}");
  assert.equal(job.steps.at(-1)!.env.PR_SHA, "${{ github.event.pull_request.head.sha }}");
});

test("closed pulls retire only the exact obsolete Quality run and PR caches", async () => {
  const sha = "a".repeat(40);
  const repo = "demo/project";
  const pull = {
    state: "closed",
    head: { sha, ref: "work", repo: { full_name: repo } },
    base: { ref: "main" },
    created_at: "2026-01-01T00:00:00Z",
    closed_at: "2026-01-02T00:00:00Z",
  };
  const run = {
    id: 7,
    head_sha: sha,
    head_repository: pull.head.repo,
    head_branch: "work",
    created_at: pull.created_at,
    event: "pull_request",
    status: "in_progress",
    pull_requests: [],
  };
  async function calls(reopened = false, reused = false, race = false) {
    let reads = 0;
    const actions: string[] = [];
    await retirePull(
      42,
      sha,
      repo,
      (path, method) => {
        if (method !== "GET") {
          actions.push(method + " " + path);
          if (race && method === "DELETE") throw Error("already evicted");
          return "";
        }
        if (path.startsWith("actions/runs/"))
          return JSON.stringify({
            total_count: 2,
            jobs: [
              { name: "verify", status: "completed", conclusion: "cancelled" },
              { name: "merge-ready", status: "queued", conclusion: null },
            ],
          });
        if (path === "pulls/42")
          return JSON.stringify(++reads === 2 && reopened ? { ...pull, state: "open" } : pull);
        if (path.startsWith("pulls?")) return reused ? "[{}]" : "[]";
        if (path.startsWith("actions/caches?"))
          return JSON.stringify(
            race && actions.some((action) => action.startsWith("DELETE"))
              ? { actions_caches: [] }
              : {
                  actions_caches: [
                    { id: 2, ref: "refs/pull/42/merge" },
                    { id: 3, ref: "refs/heads/main" },
                  ],
                },
          );
        assert.equal(
          path,
          "actions/workflows/quality.yml/runs?event=pull_request&head_sha=" + sha + "&per_page=100",
        );
        return JSON.stringify({
          workflow_runs: [
            run,
            { ...run, event: "push" },
            { ...run, status: "completed" },
            { ...run, head_sha: "b".repeat(40) },
            { ...run, head_branch: "another" },
            { ...run, pull_requests: [{ number: 4 }] },
            { ...run, head_repository: { full_name: "fork/project" } },
            { ...run, created_at: "2026-01-03T00:00:00Z" },
          ],
        });
      },
      async () => {},
    );
    return actions;
  }
  assert.deepEqual(await calls(), [
    "POST actions/runs/7/cancel",
    "POST actions/runs/7/force-cancel",
    "DELETE actions/caches/2",
  ]);
  assert.deepEqual(await calls(false, false, true), await calls());
  assert.deepEqual(await calls(true), []);
  assert.deepEqual(await calls(false, true), ["DELETE actions/caches/2"]);
});

test("a delayed deletion cannot retire a requeued candidate or an unrelated run", async () => {
  const path = ".github/workflows/retire-queue.yml";
  const retire = await readYaml<{ permissions: object; jobs: { retire: Job } }>(path);
  assert.deepEqual(retire.permissions, {});
  const job = retire.jobs.retire;
  assert.equal(Object.hasOwn(retire, "concurrency"), false);
  assert.equal(Object.hasOwn(job, "concurrency"), false);
  assert.equal(
    job.if,
    "github.event.ref_type == 'branch' && startsWith(github.event.ref, 'gh-readonly-queue/main/')",
  );
  assert.deepEqual(job.permissions, { actions: "write", contents: "read" });
  assert.equal(job.steps[0]!.with.ref, undefined);
  assert.equal(job.steps[0]!.with["persist-credentials"], false);
  assert.equal(job.steps.at(-1)!.run, "node .github/quality/retire-queue.ts");
  assert.equal(job.steps.at(-1)!.env.DELETED_REF, "${{ github.event.ref }}");

  const ref = "gh-readonly-queue/main/pr-1-abc";
  const run = { id: 1, event: "merge_group", head_branch: ref, status: "in_progress" };
  const list =
    "GET actions/workflows/quality.yml/runs?event=merge_group&branch=" + encodeURIComponent(ref);
  const lookup = "GET git/matching-refs/heads/" + ref;
  async function requests(branch: string, refs: unknown) {
    const calls: string[] = [];
    await retireQueue(
      branch,
      (path, method) => {
        const call = method + " " + path;
        calls.push(call);
        if (call === list)
          return JSON.stringify({
            workflow_runs: [
              run,
              { ...run, id: 2, event: "push" },
              { ...run, id: 3, status: "completed" },
              { ...run, id: 4, head_branch: "gh-readonly-queue/main/pr-2-def" },
            ],
          });
        if (call === lookup) return JSON.stringify(refs);
        if (method === "GET") return '{"jobs":[],"total_count":0}';
        return "";
      },
      async () => {},
    );
    return calls;
  }
  assert.deepEqual(await requests("main", []), []);
  assert.deepEqual(await requests(ref + "/other", []), []);
  assert.deepEqual(await requests(ref, [{ ref: "refs/heads/" + ref }]), [list, lookup]);
  assert.deepEqual(await requests(ref, {}), [list, lookup]);
  assert.deepEqual(await requests(ref, []), [
    list,
    lookup,
    "POST actions/runs/1/cancel",
    "GET actions/runs/1/jobs?per_page=100",
  ]);
});

test("only a deleted candidate with a lone stranded merge gate gets forced cancellation", async () => {
  const ref = "gh-readonly-queue/main/pr-5-abc";
  const worker = { name: "plan", status: "completed", conclusion: "cancelled" };
  const gate = { name: "merge-ready", status: "queued", conclusion: null };
  for (const mode of [
    "stranded",
    "active",
    "worker",
    "success",
    "extra",
    "truncated",
    "requeued",
    "finished",
    "other",
  ]) {
    const writes: string[] = [];
    const jobs = [
      { ...worker, conclusion: mode === "success" ? "success" : "cancelled" },
      {
        ...gate,
        name: mode === "other" ? "verify" : gate.name,
        status: mode === "finished" ? "completed" : mode === "active" ? "in_progress" : "queued",
      },
    ];
    if (mode === "extra") jobs.push({ ...gate, name: "verify" });
    if (mode === "worker") jobs.push({ ...gate, name: "verify", status: "in_progress" });
    const api = (path: string, method: string) => {
      if (method === "POST") {
        writes.push(path);
        return "";
      }
      if (path.startsWith("actions/workflows/"))
        return JSON.stringify({
          workflow_runs: [{ id: 1, event: "merge_group", head_branch: ref, status: "queued" }],
        });
      if (path.startsWith("git/")) return mode === "requeued" && writes.length ? "[{}]" : "[]";
      assert.equal(path, "actions/runs/1/jobs?per_page=100");
      return JSON.stringify({ jobs, total_count: jobs.length + Number(mode === "truncated") });
    };
    await retireQueue(ref, api, async () => {});
    assert.deepEqual(
      writes,
      mode === "stranded"
        ? ["actions/runs/1/cancel", "actions/runs/1/force-cancel"]
        : ["actions/runs/1/cancel"],
      mode,
    );
  }
});

test("a completed queue run does not stop cleanup or hide a real cancellation failure", async () => {
  const ref = "gh-readonly-queue/main/pr-5-abc";
  const run = { event: "merge_group", head_branch: ref, status: "queued" };
  for (const status of ["completed", "in_progress"]) {
    const cancelled: string[] = [];
    function cleanup() {
      return retireQueue(
        ref,
        (path, method) => {
          if (path.startsWith("actions/workflows/"))
            return JSON.stringify({ workflow_runs: [1, 2, 3].map((id) => ({ ...run, id })) });
          if (path.startsWith("git/")) return "[]";
          if (path.includes("/jobs?"))
            return JSON.stringify({
              total_count: 2,
              jobs: [
                { name: "plan", status: "completed", conclusion: "cancelled" },
                { name: "merge-ready", status: "queued" },
              ],
            });
          if (method === "GET") {
            assert.ok(["actions/runs/1", "actions/runs/2"].includes(path));
            return JSON.stringify({ status });
          }
          if (path === "actions/runs/1/cancel") throw new Error("cancel failed");
          if (path === "actions/runs/2/force-cancel") throw new Error("force failed");
          cancelled.push(path);
          return "";
        },
        async () => {},
      );
    }
    if (status === "completed") await cleanup();
    else await assert.rejects(cleanup(), /cancel failed/);
    assert.deepEqual(cancelled, [
      "actions/runs/2/cancel",
      "actions/runs/3/cancel",
      "actions/runs/3/force-cancel",
    ]);
  }
});

test("main finishes active Quality work and keeps one pending push while PRs replace stale runs", async () => {
  const { concurrency } = await readYaml<Workflow>(".github/workflows/quality.yml");
  function resolve(event_name: string, author: string, ref: string) {
    // Whoever pushed or reran the commit must not move a Dependabot run out of its queue.
    const event =
      event_name === "pull_request" ? { pull_request: { user: { login: author } } } : {};
    const github = { event_name, event, actor: "demo", ref };
    // These expressions use only operators that mean the same in JavaScript.
    const evaluate = (text: unknown) => {
      const parts = String(text).split(/\$\{\{(.*?)\}\}/);
      const values = parts.map((part, i) =>
        i % 2 ? new Function("github", "return " + part)(github) : part,
      );
      return parts.length === 3 && !parts[0] && !parts[2] ? values[1] : values.join("");
    };
    return {
      group: evaluate(concurrency.group),
      cancel: evaluate(concurrency["cancel-in-progress"]),
      queue: evaluate(concurrency.queue),
    };
  }
  const bot = "dependabot[bot]";
  for (const [event, author, ref, expected] of [
    ["pull_request", "demo", "refs/pull/1/merge", ["refs/pull/1/merge", true, "single"]],
    ["push", "demo", "refs/heads/main", ["refs/heads/main", false, "single"]],
    [
      "merge_group",
      "demo",
      "refs/heads/gh-readonly-queue/main/pr-1-abc",
      ["refs/heads/gh-readonly-queue/main/pr-1-abc", true, "single"],
    ],
    ["release", "demo", "refs/tags/v1.0.0", ["refs/tags/v1.0.0", false, "single"]],
    ["schedule", "demo", "refs/heads/main", ["refs/heads/main", false, "single"]],
    ["workflow_dispatch", "demo", "refs/heads/main", ["refs/heads/main", false, "single"]],
    // GitHub rejects a longer queue that also cancels the current run.
    ["pull_request", bot, "refs/pull/2/merge", ["dependabot", false, "max"]],
    ["pull_request", bot, "refs/pull/3/merge", ["dependabot", false, "max"]],
  ] as const) {
    const [group, cancel, queue] = expected;
    assert.deepEqual(
      resolve(event, author, ref),
      { group: "quality-" + event + "-" + group, cancel, queue },
      event + " by " + author,
    );
  }
});

test("ordinary PR workers share slots by shard while queue builds and trusted trains run separately", async () => {
  const { jobs } = await readYaml<Workflow>(".github/workflows/quality.yml");
  const keys = new Set<string>();
  for (const name of [
    "groups",
    "mutation-cases",
    "licenses",
    "coverage-server",
    "coverage-ui",
    "repository",
    "sites",
  ] as const) {
    const job = jobs[name] as Job & { concurrency: { group: string; queue: string } };
    assert.deepEqual(Object.keys(job.concurrency).sort(), ["group", "queue"]);
    assert.equal(job.concurrency.queue, "max");
    function key(
      event_name: string,
      run_id: number,
      branch = "feature",
      repo = "demo/project",
      index = 0,
      login = "owner",
    ) {
      const github = {
        event_name,
        run_id,
        head_ref: branch,
        repository: "demo/project",
        event: { pull_request: { user: { login }, head: { repo: { full_name: repo } } } },
      };
      const expression = jobs.plan.outputs.pool!.slice(3, -2);
      const pool = new Function("github", "startsWith", "return " + expression)(
        github,
        (s: string, p: string) => s.startsWith(p),
      );
      return job.concurrency.group
        .replace("${{ needs.plan.outputs.pool }}", String(pool))
        .replace("${{ strategy.job-index }}", String(index));
    }
    const slot = key("pull_request", 1);
    assert.ok(!keys.has(slot));
    keys.add(slot);
    assert.equal(slot, key("pull_request", 2));
    assert.notEqual(slot, key("pull_request", 2, "feature", "demo/project", 0, "dependabot[bot]"));
    assert.equal(slot, key("pull_request", 3, "merge-train/example", "fork/project"));
    assert.notEqual(slot, key("pull_request", 4, "merge-train/example"));
    for (const event of ["merge_group", "push", "schedule", "release", "workflow_dispatch"]) {
      assert.notEqual(key(event, 1), key(event, 2));
      assert.notEqual(slot, key(event, 1));
    }
    if (job.strategy) assert.notEqual(slot, key("pull_request", 1, "feature", "demo/project", 1));
  }
  for (const name of ["plan", "verify", "coverage", "mutations", "merge-ready"] as const)
    assert.ok(!Object.hasOwn(jobs[name], "concurrency"));
});

test("main push matrices leave slots for the queue without throttling merge groups", async () => {
  const { jobs } = await readYaml<Workflow>(".github/workflows/quality.yml");
  for (const job of [jobs.groups, jobs["mutation-cases"]]) {
    assert.equal(job.strategy["max-parallel"], "${{ github.event_name == 'push' && 2 || 20 }}");
  }
});

test("workers stop failed PR and merge group runs while main and publication runs finish", async () => {
  const { jobs, permissions } = await readYaml<Workflow>(".github/workflows/quality.yml");
  assert.deepEqual(permissions, { contents: "read" });
  for (const matrix of [jobs.groups, jobs.licenses, jobs["mutation-cases"]]) {
    assert.equal(matrix.strategy["fail-fast"], "${{ " + candidate + " }}");
  }
  const workers = [
    "repository",
    "sites",
    "licenses",
    "groups",
    "coverage-server",
    "coverage-ui",
    "mutation-cases",
  ];
  for (const [name, job] of Object.entries(jobs)) {
    if (name === "nightly" || name === "plan") continue; // The gated reusable workflow is checked separately.
    if (!workers.includes(name)) {
      assert.equal(job.permissions, undefined, name + " must keep the read-only token");
      continue;
    }
    assert.deepEqual(job.permissions, { actions: "write", contents: "read" }, name);
    assert.deepEqual(
      job.steps.at(-1),
      {
        if: "failure() && !cancelled() && (" + candidate + ")",
        run: "gh run cancel ${{ github.run_id }}",
        env: { GH_TOKEN: "${{ github.token }}", GH_REPO: "${{ github.repository }}" },
      },
      name + " must stop the whole failed candidate run",
    );
  }
});

for (const [site, flag] of [
  ["website", "WEBSITE_AUTO_DEPLOY"],
  ["docs", "DOCS_AUTO_DEPLOY"],
]) {
  test(
    "only main deploys the " + site + ", and only the deploy step sees Cloudflare credentials",
    async () => {
      const workflow = await readYaml<Workflow>(".github/workflows/" + site + ".yml");
      assert.deepEqual(Object.keys(workflow.on).sort(), ["push", "workflow_dispatch"]);
      assert.deepEqual(workflow.on.push.branches, ["main"]);
      assert.deepEqual(workflow.permissions, { contents: "read" });
      assert.equal(workflow.concurrency["cancel-in-progress"], false);
      const { deploy } = workflow.jobs;
      assert.equal(
        deploy.if,
        "github.ref == 'refs/heads/main' && (github.event_name == 'workflow_dispatch' || vars." +
          flag +
          " == 'true')",
      );
      assert.equal(deploy["runs-on"], "ubuntu-latest");
      const checkout = deploy.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
      assert.ok(checkout);
      assert.equal(checkout.with["persist-credentials"], false);
      for (const step of deploy.steps.filter((step) => step.uses && !step.uses.startsWith("./")))
        assert.match(step.uses ?? "", /@[0-9a-f]{40}$/, step.uses + " must be pinned to a commit");

      const secret = (step: unknown) => JSON.stringify(step).includes("secrets.");
      const holders = deploy.steps.filter(secret);
      assert.equal(holders.length, 1, "Only one step may read secrets");
      assert.equal(holders[0], deploy.steps.at(-1), "Deploy last, after the checks pass");
      assert.match(holders[0]?.run ?? "", new RegExp("moon run " + site + ":deploy --force"));
      assert.ok(!secret(deploy.env ?? {}) && !secret(workflow.env ?? {}));
      const check = deploy.steps.findIndex(
        (step) => step.run === "moon run " + site + ":check --force",
      );
      assert.ok(check >= 0 && check < deploy.steps.length - 1, "Type-check before deploying");

      // Other apps, lockfile and workflow edits must never publish this site.
      assert.deepEqual(workflow.on.push.paths, [
        "apps/" + site + "/**",
        "!apps/" + site + "/tests/**",
      ]);
      const { fileGroups, tasks } = await readYaml("apps/" + site + "/moon.yml");
      assert.deepEqual(tasks.deploy!.deps, ["~:build"]);
      assert.ok(fileGroups.sources.includes("src/**/*"));
      const other = site === "docs" ? "website" : "docs";
      assert.doesNotMatch(JSON.stringify(fileGroups), new RegExp("apps/" + other));
    },
  );
}

test("both packagers ask Cargo for the same standalone server feature graph", async () => {
  const source = await readFile(new URL("libs/packaging/index.ts", root), "utf8");
  const release = source.slice(
    source.indexOf("export function release("),
    source.indexOf("const server = join(target"),
  );
  assert.match(
    release,
    /for \(const pkg of cli \? \["tuki-cli", "tuki-server"\] : \["tuki-server"\]\)/,
  );
  assert.match(release, /"--release", "--locked", "--target", host\.rust, "-p", pkg\]/);
  assert.equal(release.match(/"-p"/g)?.length, 1);
});

test("nightlies publish only green Quality runs on main, each under its own tag", async () => {
  type NightlyJob = Pick<Job, "name" | "needs" | "steps" | "permissions"> & { if: string };
  const workflow = await readYaml<{
    on: {
      workflow_call: { inputs: Record<string, unknown>; secrets: Record<string, unknown> };
      pull_request: { paths: string[] };
    };
    permissions: Record<string, string>;
    jobs: {
      plan: NightlyJob;
      package: NightlyJob & {
        strategy: { matrix: { include: { name: string; os: string }[] } };
      };
      publish: NightlyJob;
    };
  }>(".github/workflows/nightly.yml");
  assert.deepEqual(Object.keys(workflow.on).sort(), [
    "pull_request",
    "workflow_call",
    "workflow_dispatch",
  ]);
  assert.deepEqual(workflow.on.workflow_call.inputs, {
    publish: { type: "boolean", required: true },
  });
  const quality = await readYaml<{
    jobs: {
      nightly: Job & { uses: string; with: { publish: boolean }; secrets: Record<string, string> };
    };
  }>(".github/workflows/quality.yml");
  const nightly = quality.jobs.nightly;
  assert.deepEqual(nightly.needs, ["verify", "coverage", "mutations"]);
  assert.equal(nightly.uses, "./.github/workflows/nightly.yml");
  assert.deepEqual(nightly.with, { publish: true });
  assert.deepEqual(nightly.secrets, {
    TUKI_UPDATE_SIGNING_KEY: "${{ secrets.TUKI_UPDATE_SIGNING_KEY }}",
  });
  assert.deepEqual(workflow.on.workflow_call.secrets, {
    TUKI_UPDATE_SIGNING_KEY: { required: true },
  });
  assert.deepEqual(nightly.permissions, { contents: "write" });
  assert.equal(
    nightly.if?.trim(),
    "github.ref == 'refs/heads/main' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && vars.PAUSE_NIGHTLY != 'true'",
  );
  assert.deepEqual(workflow.permissions, { contents: "read" });
  for (const path of [
    "Cargo.lock",
    "**/Cargo.toml",
    ".github/quality/nightly.ts",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "apps/cli/package.ts",
    "apps/cli/tests/package.test.ts",
    "apps/cli/src/host.rs",
    "apps/cli/src/main.rs",
    "apps/cli/src/service.rs",
    "apps/cli/src/service/unix.rs",
    "apps/cli/src/service/windows.rs",
    "apps/cli/src/update.rs",
    "apps/desktop/packaging/**",
    "libs/packaging/*.ts",
    "apps/desktop/src/main/launcher.ts",
    "apps/desktop/src/main/updates.ts",
    "apps/web/host.ts",
  ])
    assert.ok(workflow.on.pull_request.paths.includes(path), path);
  const { plan, package: build, publish } = workflow.jobs;
  assert.equal(plan.name, "package-plan");
  for (const path of [
    ".github/quality/plan.ts",
    ".github/quality/title.ts",
    "apps/cli/**",
    ".github/actions/**",
  ])
    assert.ok(!workflow.on.pull_request.paths.includes(path), path);
  assert.equal(plan.if, undefined);
  assert.deepEqual(Object.keys(workflow.jobs).sort(), ["package", "plan", "publish"]);
  assert.equal(build.needs, "plan");
  const planning = plan.steps.at(-3);
  assert.ok(planning);
  assert.equal(planning.run, "node .github/quality/nightly.ts plan");
  assert.equal(planning.env.SHA, "${{ github.sha }}");
  assert.equal(planning.env.PUBLISH, "${{ inputs.publish }}");
  const [source, setup] = plan.steps;
  assert.ok(source && setup);
  assert.equal(source.with.ref, planning.env.SHA);
  assert.equal(source.with["fetch-depth"], 0, "Compare with the last published nightly");
  assert.equal(source.with["persist-credentials"], false);
  assert.equal(source.with["sparse-checkout"], undefined, "Moon needs the project graph");
  assert.equal(setup.uses, "./.github/actions/setup-quality");
  assert.equal(build.if, "needs.plan.outputs.publish == 'true' || !inputs.publish");

  assert.deepEqual(
    build.strategy.matrix.include.map(({ name, os }) => [name, os]),
    [
      ["windows-x64", "windows-2025"],
      ["mac-arm64", "macos-26"],
      ["linux-x64", "ubuntu-24.04"],
    ],
  );
  const smoke = build.steps.find((step) => step.run?.includes("desktop:test-package"));
  assert.ok(smoke);
  assert.match(smoke.run!, /moon run desktop:test-package cli:test-package --force$/);
  assert.equal(build.steps.filter((step) => step.run?.includes(":test-package")).length, 1);
  const install = build.steps.findIndex(
    (step) => step.uses === "./.github/actions/install-workspace",
  );
  const licenses = build.steps.findIndex(
    (step) => step.run === "moon run root:licenses-js --force",
  );
  assert.ok(install >= 0 && install < licenses && licenses < build.steps.indexOf(smoke));
  assert.deepEqual(build.steps[install]?.with, { "include-sites": "true" });
  assert.equal(smoke.env.TUKI_VERSION, "${{ needs.plan.outputs.version }}");
  assert.equal(smoke.env.TUKI_TEST_INSTALLER, "${{ runner.os == 'Windows' && '1' || '0' }}");
  const sourceArchive = plan.steps.at(-2);
  const upload = plan.steps.at(-1);
  assert.equal(sourceArchive?.run, "moon run desktop:ffmpeg-source --force");
  const sourceTask = (await readYaml("apps/desktop/moon.yml")).tasks["ffmpeg-source"]!;
  assert.equal(sourceTask.command, "node packaging/ffmpeg.ts");
  assert.deepEqual(sourceTask.toolchains, ["system"]);
  assert.equal(sourceTask.options.cache, false);
  assert.equal(sourceArchive?.if, "steps.plan.outputs.publish == 'true' || !inputs.publish");
  assert.equal(upload?.if, sourceArchive?.if);
  assert.match(upload?.uses ?? "", /^actions\/upload-artifact@/);
  assert.equal(upload?.with.name, "nightly-source");
  assert.equal(upload?.with.path, "apps/desktop/release/FFmpeg-source.tar.gz");
  assert.equal(upload?.with["if-no-files-found"], "error");
  assert.equal(build.steps.at(-1)?.with.name, "nightly-${{ matrix.name }}");
  assert.equal(publish.steps.at(-2)?.with.pattern, "nightly-*");
  const assets = build.steps.at(-2);
  assert.ok(assets);
  assert.equal(assets.run, "node .github/quality/nightly.ts assets");
  assert.equal(assets.env.VERSION, smoke.env.TUKI_VERSION);
  assert.equal(build.steps.at(-1)?.with.path, "${{ steps.assets.outputs.paths }}");
  const checkout = build.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  assert.ok(checkout);
  assert.equal(checkout.with.ref, planning.env.SHA);
  assert.equal(checkout.with["fetch-depth"], 0, "Moon must resolve main from a detached checkout");
  assert.equal(checkout.with["persist-credentials"], false);

  assert.deepEqual(publish.needs, ["plan", "package"]);
  assert.equal(
    publish.if,
    "inputs.publish && github.ref == 'refs/heads/main' && needs.plan.outputs.publish == 'true'",
  );
  assert.deepEqual(publish.permissions, { contents: "write" });
  assert.equal(build.permissions, undefined, "Only the publish job may write releases");
  assert.equal(plan.permissions, undefined);
  const release = publish.steps.at(-1);
  assert.ok(release);
  assert.equal(release.run, "node .github/quality/nightly.ts publish");
  assert.equal(release.env.SHA, planning.env.SHA);
  assert.equal(release.env.VERSION, smoke.env.TUKI_VERSION);
  assert.equal(publish.steps[0]!.with["persist-credentials"], false);
  assert.deepEqual(publish.steps[0]!.with["sparse-checkout"]?.trim().split("\n"), [
    ".github/quality",
    ".github/actions/setup-node",
    "apps/desktop/src/main",
  ]);
  assert.equal(publish.steps[1]?.uses, "./.github/actions/setup-node");
  assert.equal(
    publish.steps[0]!.with.ref,
    undefined,
    "Publish only with the default branch script",
  );
  assert.equal((publish as { environment?: string }).environment, "nightly-signing");
  assert.equal(release.env.TUKI_UPDATE_SIGNING_KEY, "${{ secrets.TUKI_UPDATE_SIGNING_KEY }}");
  assert.equal(JSON.stringify(workflow).match(/secrets\./g)?.length, 1);
  assert.doesNotMatch(JSON.stringify(workflow), /--clobber/);

  for (const job of Object.values(workflow.jobs))
    for (const step of job.steps.filter((step) => step.uses && !step.uses.startsWith("./")))
      assert.match(step.uses!, /@[0-9a-f]{40}$/, step.uses + " must be pinned to a commit");
});

test("only one confirmed hosted runner loss on the current revision can retry", async () => {
  const { jobs } = await readYaml<{ jobs: { recover: Job } }>(
    ".github/workflows/recover-quality.yml",
  );
  const job = jobs.recover;
  assert.equal(job.steps[0]!.with.ref, "${{ github.sha }}");
  assert.equal(job.steps[0]!.with["persist-credentials"], false);
  assert.deepEqual(job.permissions, {
    actions: "write",
    checks: "read",
    contents: "read",
    "pull-requests": "read",
  });
  assert.match(job.if!, /run_attempt == 1/);
  const repo = "demo/project",
    sha = "a".repeat(40);
  const run = {
    path: ".github/workflows/quality.yml",
    status: "completed",
    conclusion: "failure",
    run_attempt: 1,
    head_repository: { full_name: repo },
    head_sha: sha,
    head_branch: "topic",
    event: "pull_request",
    pull_requests: [{ number: 3 }],
  };
  const worker = {
    id: 8,
    name: "verify-node",
    conclusion: "failure",
    steps: [{ conclusion: "success" }],
    check_run_url: "https://api.github.com/repos/demo/project/check-runs/98",
  };
  const paths: Record<string, unknown> = {
    "actions/runs/1": run,
    "actions/runs/1/jobs?per_page=100": {
      total_count: 3,
      jobs: [
        worker,
        { name: "verify", conclusion: "failure" },
        { name: "verify-static", conclusion: "success" },
      ],
    },
    "check-runs/98/annotations?per_page=100": [
      {
        annotation_level: "failure",
        message: "The hosted runner lost communication with the server. Inspect connectivity.",
      },
    ],
    "pulls/3": {
      state: "open",
      head: { repo: run.head_repository, sha, ref: "topic" },
      base: { ref: "main" },
    },
  };
  const retry = () => lostRunner(1, repo, (path) => JSON.stringify(paths[path]));
  assert.equal(retry(), 8);
  for (const conclusion of ["failure", "timed_out", "cancelled"]) {
    worker.steps[0]!.conclusion = conclusion;
    assert.equal(retry(), undefined);
  }
  worker.steps[0]!.conclusion = "success";
  for (const change of [
    { run_attempt: 2 },
    { head_sha: "b".repeat(40) },
    { head_repository: { full_name: "fork/project" } },
    { status: "in_progress" },
    { path: "another.yml" },
  ]) {
    paths["actions/runs/1"] = { ...run, ...change };
    assert.equal(retry(), undefined);
  }
  paths["actions/runs/1"] = run;
  run.event = "merge_group";
  run.head_branch = "gh-readonly-queue/main/pr-3-abc";
  const ref = "git/matching-refs/heads/" + run.head_branch;
  paths[ref] = [];
  assert.equal(retry(), undefined);
  paths[ref] = [{ ref: "refs/heads/" + run.head_branch, object: { sha } }];
  assert.equal(retry(), 8);
  paths["check-runs/98/annotations?per_page=100"] = [
    { annotation_level: "failure", message: "Test timed out" },
  ];
  assert.equal(retry(), undefined);
});

test("merge latency counts drafts, slow outliers and exact deadline misses", () => {
  const merges = Array.from({ length: 50 }, (_, i) => ({
    createdAt: new Date(0).toISOString(),
    mergedAt: new Date((50 - i) * 60000).toISOString(),
  }));
  assert.deepEqual(mergeTimes(merges), { sample: 50, median: 25, p95: 48, under30: 29 });
  assert.throws(() => mergeTimes([{ createdAt: "invalid", mergedAt: "" }]), /timestamps/);
});

test("only successful merge groups count toward the 15 minute target before rounding", () => {
  const run = (seconds: number, conclusion = "success", event = "merge_group") => ({
    event,
    conclusion,
    created_at: new Date(0).toISOString(),
    updated_at: new Date(seconds * 1000).toISOString(),
  });
  assert.deepEqual(
    verificationTimes([
      run(900),
      run(899),
      run(1800),
      run(2, "failure"),
      run(1, "cancelled"),
      run(60, "success", "push"),
    ]),
    { sample: 3, median: 15, p95: 30, under15: 1, unsuccessful: 2 },
  );
});
