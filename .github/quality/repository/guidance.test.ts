import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { test } from "node:test";
import { types } from "../title.ts";
import { root, skills, readYaml } from "./config.ts";

test("Claude loads the repository's shared instructions", async () => {
  const instructions = await readFile(new URL("CLAUDE.md", root), "utf8");
  assert.match(instructions, /^@AGENTS\.md\s*$/m);
  assert.ok((await readFile(new URL("AGENTS.md", root), "utf8")).trim(), "Empty AGENTS.md");
});

test("the shared instructions require a dedicated worktree before edits", async () => {
  const rules = await readFile(new URL("AGENTS.md", root), "utf8");
  const start = rules.split(/^## Before editing\s*$/m)[1]?.split(/^## /m)[0];
  assert.ok(start, "Missing worktree check before editing");
  assert.match(start, /dedicated (?:Git )?worktree/i);
  assert.match(start, /git rev-parse --show-toplevel/);
  assert.match(start, /git worktree list/);
  assert.match(start, /worktree handoff/i);
});

test("builds stay in their worktree and finished tasks clean up", async () => {
  const read = (path: string) => readFile(new URL(path, root), "utf8");
  const rules = await read("AGENTS.md");
  const section = (name: string) =>
    rules.split(new RegExp("^## " + name + "\\s*$", "m"))[1]?.split(/^## /m)[0] ?? "";
  assert.match(section("Before editing"), /worktree’s own `target\/`/);
  assert.match(section("Before editing"), /clean\.ts temp/);
  assert.match(section("Completion review"), /moon run root:clean/);
  const guide = (await read("DEVELOPMENT.md")).split(/^### Clean up a worktree\s*$/m)[1];
  assert.match(guide?.split(/^### /m)[0] ?? "", /moon run root:clean/);
  const { tasks } = await readYaml("moon.yml");
  assert.equal(tasks.clean?.command, "node .github/quality/clean.ts");
  for (const name of ["clean", "test-quality"])
    for (const input of [".gitignore", "apps/**/.gitignore"])
      assert.ok(tasks[name]?.inputs.includes(input), name + " must read " + input);
  // Following these instructions once left build folders that no task owned.
  const guides = [
    ...skills,
    "AGENTS.md",
    "DEVELOPMENT.md",
    ...["cli", "desktop", "mobile", "server", "web"].map((app) => "apps/" + app + "/README.md"),
    "libs/testing/README.md",
    "e2e/README.md",
  ];
  for (const path of guides)
    assert.doesNotMatch(
      await read(path),
      /(?:\bset|\bpoint|isolated|matching)\s+`CARGO_TARGET_DIR`/i,
      path + " must not send builds outside the worktree",
    );
});

test("shared guidance and PRs require another review after fixes and integration", async () => {
  for (const path of ["AGENTS.md", ".github/pull_request_template.md"]) {
    const text = await readFile(new URL(path, root), "utf8");
    const review = text.split(/^## Completion review\s*$/m)[1]?.split(/^## /m)[0];
    assert.ok(review, path + " is missing the completion review");
    assert.match(review, /behavior, tests, documentation and verification/i, path);
    assert.match(review, /real caller/i, path);
    assert.match(review, /repeat the review/i, path);
    assert.match(
      review,
      /keep the task active while gaps, missing tests, reviews or required checks remain/i,
      path,
    );
    assert.match(review, /do not automatically settle the thread/i, path);
    assert.match(review, /decision or access needed/i, path);
  }
});

function hasGuideLink(text: string, from: string, to: string) {
  // Skip comments and code in place. Deleting them can join fragments into a link.
  const tokens =
    /<!--[\s\S]*?(?:-->|$)|```[\s\S]*?(?:```|$)|`[^`\n]*`|(?<!!)\[[^\]\n]+\]\(([^)\s]+)\)/g;
  const file = new URL(from, root);
  const target = new URL(to, root);
  for (const [, link] of text.matchAll(tokens)) {
    if (link && new URL(link, file).href === target.href) return true;
  }
  return false;
}

test("a guide link must take a reader to the right section from the referring file", () => {
  const links = (text: string) =>
    hasGuideLink(text, "apps/web/README.md", "DEVELOPMENT.md#storybook");
  const valid = "[Stories](../../DEVELOPMENT.md#storybook)";
  assert.ok(links(valid));
  assert.ok(!links("[Stories](DEVELOPMENT.md#storybook)"));
  assert.ok(!links("[Stories](../../DEVELOPMENT.md)"));
  assert.ok(!links("<!-- " + valid + " -->"));
  assert.ok(!links("`" + valid + "`"));
  assert.ok(!links("```md\n" + valid + "\n```"));
  assert.ok(!links("[Stories]<!-- note -->(../../DEVELOPMENT.md#storybook)"));
  assert.ok(links("[`Stories`](../../DEVELOPMENT.md#storybook)"));
});

test("the regression index and quality skill point to the tests behind the checks", async () => {
  const rules = await readFile(new URL("AGENTS.md", root), "utf8");
  const cases = rules.split(/^## Regression cases\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const menus = cases.match(/^\| Thread menus .*$/m)?.[0] ?? "";
  assert.ok(hasGuideLink(menus, "AGENTS.md", "apps/desktop/tests/conversations/threads.spec.ts"));
  assert.ok(hasGuideLink(menus, "AGENTS.md", "e2e/workflows/workflow-editor.spec.ts"));

  const path = ".agents/skills/tuki-quality/SKILL.md";
  const quality = await readFile(new URL(path, root), "utf8");
  const agents = quality.match(/^\| Scripted agents .*$/m)?.[0] ?? "";
  assert.ok(hasGuideLink(agents, path, "e2e/fixtures/display.ts"));
  assert.ok(hasGuideLink(agents, path, "libs/testing/peers/agent.ts"));
  for (const owner of ["server", "testing", "e2e"])
    assert.ok(agents.includes(owner + ":typecheck"));
});

test("contributors can navigate from the mutation gate to selection, cases and the procedure", async () => {
  const path = "DEVELOPMENT.md";
  const guide = await readFile(new URL(path, root), "utf8");
  const gate = guide.match(/^\| `mutations` \| .*$/m)?.[0];
  assert.ok(gate);
  for (const target of [
    ".github/quality/mutations.ts",
    ".github/quality/mutations",
    ".github/quality/run-mutations.ts",
    ".agents/skills/tuki-quality/SKILL.md#4-add-a-mutation-case",
  ])
    assert.ok(hasGuideLink(gate, path, target), "Missing mutation link to " + target);
  assert.match(gate, /baseline/i);
  assert.match(gate, /intended assertion/i);
  const skillPath = ".agents/skills/tuki-quality/SKILL.md";
  const skill = await readFile(new URL(skillPath, root), "utf8");
  const procedure = skill.split(/^## 4\. Add a mutation case\s*$/m)[1]?.split(/^## /m)[0];
  assert.ok(procedure);
  assert.ok(hasGuideLink(procedure, skillPath, ".github/quality/mutations"));
  assert.match(procedure, /moon run root:mutations --force -- <suite>/);
  assert.match(procedure, /moon run root:test-quality root:typecheck/);
});

test("shared UI guidance and PR reviews enforce built Storybook state coverage", async () => {
  const procedure = "DEVELOPMENT.md#storybook";
  for (const path of [
    "AGENTS.md",
    ".agents/skills/tuki-client/SKILL.md",
    ".agents/skills/tuki-design/SKILL.md",
    ".github/pull_request_template.md",
    "libs/client/README.md",
    "apps/desktop/README.md",
  ]) {
    const file = new URL(path, root);
    const text = await readFile(file, "utf8");
    if (path === ".github/pull_request_template.md") {
      assert.ok(text.includes("`" + procedure + "`"), "Keep the guide path portable in PR bodies");
    } else {
      assert.ok(
        hasGuideLink(text, path, procedure),
        path + " must link to the Storybook procedure",
      );
    }
  }
  const guide = (await readFile(new URL("DEVELOPMENT.md", root), "utf8"))
    .split(/^## Storybook\s*$/m)[1]
    ?.split(/^## /m)[0];
  assert.ok(guide);
  assert.match(guide, /private controls/i);
  assert.match(guide, /`play`.*assertion/i);
  assert.match(guide, /moon run desktop:test-storybook/);
  assert.match(guide, /default, loading, empty, error, disabled, success and confirmation/i);
  assert.match(guide, /story-states\.ts/);
  assert.match(guide, /320/);
  assert.match(guide, /accessibility/i);
  assert.match(guide, /visual/i);
  assert.match(guide, /omission/i);
});

test("the shared instructions and PR template require a documentation decision", async () => {
  for (const path of ["AGENTS.md", ".github/pull_request_template.md"]) {
    const text = await readFile(new URL(path, root), "utf8");
    const review = text.split(/^## Documentation review\s*$/m)[1]?.split(/^## /m)[0];
    assert.ok(review, path + " is missing the documentation review");
    assert.match(review, /apps\/docs/, path);
    assert.match(review, /same PR/i, path);
    assert.match(review, /new features/i, path);
    assert.match(review, /user-visible behavior/i, path);
    assert.match(review, /screenshots? or diagrams?/i, path);
    assert.match(review, /block (the )?merge/i, path);
    assert.match(review, /explain why/i, path);
    assert.ok(
      review.includes(".agents/skills/tuki-docs/SKILL.md"),
      path + " must point to the guide",
    );
  }
  const skill = await readFile(new URL(".agents/skills/tuki-docs/SKILL.md", root), "utf8");
  assert.match(skill, /people using Tuki/i);
  assert.match(skill, /stand on its own/i);
  assert.match(skill, /illustratedSections/);
  assert.match(skill, /closed disclosure/i);
  assert.match(skill, /new features/i);
});

test("contributors and reviewers retain the shared client budgets and record reusable lessons", async () => {
  const skill = ".agents/skills/tuki-client/SKILL.md";
  for (const path of ["AGENTS.md", ".github/pull_request_template.md"]) {
    const text = await readFile(new URL(path, root), "utf8");
    const performance = text.split(/^## Client performance\s*$/m)[1]?.split(/^## /m)[0];
    assert.ok(
      performance?.includes(skill),
      path + " must route client changes to the performance checks",
    );
    assert.match(performance!, /before and after/i, path);
    for (const budget of ["10,000", "100 ms", "60 Hz"])
      assert.ok(performance!.includes(budget), path + " omits the client target " + budget);
    const context = text.split(/^## Project context review\s*$/m)[1]?.split(/^## /m)[0];
    assert.ok(context, path + " must require a project context review");
    assert.match(context, /reusable lesson/i, path);
    assert.match(context, /same PR/i, path);
    assert.match(context, /regression test/i, path);
    assert.match(
      context,
      /anti-pattern/i,
      path + " must ask for a guard against fixed anti-patterns",
    );
    assert.match(context, /guard/i, path);
    if (path === "AGENTS.md")
      assert.ok(
        hasGuideLink(context, path, ".agents/skills/tuki-quality/SKILL.md"),
        "AGENTS.md must route fixed anti-patterns to the quality skill",
      );
  }
  const text = await readFile(new URL(skill, root), "utf8");
  for (const check of [
    "e2e/conversations/transcript.spec.ts",
    "e2e/conversations/side-tabs.spec.ts",
    "apps/server/tests/integration/pairing/phone-history.test.ts",
    "libs/client/src/transport/transport.test.ts",
  ]) {
    assert.ok(text.includes(check), "Missing performance check " + check);
    await access(new URL(check, root));
  }
  for (const path of skills) {
    const guidance = await readFile(new URL(path, root), "utf8");
    assert.ok(
      hasGuideLink(guidance, path, "AGENTS.md#project-context-review"),
      path + " omits the learning step",
    );
  }
});

test("contributors leave the full checks to GitHub Actions and require every gate", async () => {
  const { jobs } = await readYaml<{ jobs: Record<string, unknown> }>(
    ".github/workflows/quality.yml",
  );
  const sections = [
    ["AGENTS.md", /^## Before merging\s*$/m],
    [".github/pull_request_template.md", /^## Verification\s*$/m],
  ] as const;
  for (const [path, heading] of sections) {
    const text = await readFile(new URL(path, root), "utf8");
    const section = text.split(heading)[1]?.split(/^#{2,3} /m)[0];
    assert.ok(section, path + " is missing its merge checks");
    for (const gate of ["plan", "verify", "coverage", "mutations", "merge-ready"]) {
      assert.ok(jobs[gate], "Quality must report the " + gate + " gate");
      assert.ok(section.includes("`" + gate + "`"), path + " must require " + gate);
    }
    assert.ok(section.includes("`title`"), path + " must require the title check");
    // Requiring the full stages in every checkout exhausted one machine's memory.
    assert.doesNotMatch(
      section,
      /root:(?:check|verify|coverage|mutations)\b/,
      path + " must not demand full local runs before merging",
    );
  }
  const development = await readFile(new URL("DEVELOPMENT.md", root), "utf8");
  const checks = development.split(/^### Run the checks\s*$/m)[1]?.split(/^###? /m)[0] ?? "";
  assert.ok(hasGuideLink(checks, "DEVELOPMENT.md", "AGENTS.md#before-merging"));
  // Routine merges of main kept replacing runs that had almost finished.
  const rules = await readFile(new URL("AGENTS.md", root), "utf8");
  const merging = rules.split(sections[0][1])[1]?.split(/^## /m)[0] ?? "";
  assert.ok(hasGuideLink(merging, "AGENTS.md", "CONTRIBUTING.md#sign-off"));
  assert.ok(hasGuideLink(merging, "AGENTS.md", "CONTRIBUTING.md#ai-assistance"));
  assert.match(merging, /exact PR head/i);
  assert.match(merging, /skipped .*coverage.*plan explicitly/i);
  assert.match(merging, /skipped .*mutations.*successful selected shards confirmed by .verify./i);
  assert.match(merging, /do not push a merge of `main` only to catch up/i);
  assert.match(merging, /git merge-tree --write-tree/, "Review the combined tree locally");
  assert.match(merging, /integrate `main`, push and wait for new checks when/i);
  const skill = await readFile(new URL(".agents/skills/tuki-quality/SKILL.md", root), "utf8");
  const run = skill.split(/^## 2\. Run the gates\s*$/m)[1]?.split("```")[0];
  assert.match(run ?? "", /GitHub Actions runs the full stages/, "Lead with the hosted checks");
  assert.ok(
    hasGuideLink(run ?? "", ".agents/skills/tuki-quality/SKILL.md", "AGENTS.md#before-merging"),
  );
});

test("site budgets are part of contributor and agent review", async () => {
  for (const path of [
    "AGENTS.md",
    ".github/pull_request_template.md",
    ".agents/skills/tuki-docs/SKILL.md",
    "apps/docs/README.md",
    "apps/website/README.md",
    "DEVELOPMENT.md",
  ]) {
    const text = await readFile(new URL(path, root), "utf8");
    assert.match(text, /Lighthouse/i, path);
    assert.match(text, /budgets/i, path);
    const pointer = /DEVELOPMENT\.md#site-performance|budgets in DEVELOPMENT\.md/;
    if (path !== "DEVELOPMENT.md")
      assert.match(text, pointer, path + " should point to the budgets");
  }
});

test("contributors and reviewers check privacy before merging", async () => {
  for (const path of ["AGENTS.md", ".github/pull_request_template.md"]) {
    const text = await readFile(new URL(path, root), "utf8");
    const review = text.split(/^## Privacy review\s*$/m)[1]?.split(/^## /m)[0];
    assert.ok(review, path + " is missing its privacy review");
    assert.match(review, /independent reviewer/i, path);
    assert.match(review, /commit (identity|metadata)/i, path);
    assert.match(review, /screenshots/i, path);
    assert.match(review, /private context/i, path);
  }
});

test("contributors can look up every pull request title type", async () => {
  const guide = await readFile(new URL("CONTRIBUTING.md", root), "utf8");
  const section = guide.split(/^## Pull request title\s*$/m)[1]?.split(/^## /m)[0];
  assert.ok(section);
  const listed = [...section.matchAll(/^\| `([a-z]+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(listed.sort(), [...types].sort());
  for (const path of ["AGENTS.md", "DEVELOPMENT.md", ".github/pull_request_template.md"]) {
    const text = await readFile(new URL(path, root), "utf8");
    assert.match(text, /CONTRIBUTING\.md#pull-request-title/, path);
  }
});

test("contributors can find the license, reporting channels and issue forms", async () => {
  const read = (path: string) => readFile(new URL(path, root), "utf8");
  assert.match(await read("LICENSE"), /Apache License\s+Version 2\.0/);
  assert.match(await read("CONTRIBUTING.md"), /git commit -s/);
  assert.match(await read("SECURITY.md"), /Report a vulnerability/);
  assert.match(await read("CODE_OF_CONDUCT.md"), /mailto:conduct@tuki\.run/);
  const owners = (await read(".github/CODEOWNERS")).trim();
  assert.equal(owners, "* @yuvalb");
  assert.ok((await read("GOVERNANCE.md")).includes(owners.slice(2)));
  const forms = ".github/ISSUE_TEMPLATE/";
  const config = await readYaml<{
    blank_issues_enabled: boolean;
    contact_links: { url: string }[];
  }>(forms + "config.yml");
  assert.equal(config.blank_issues_enabled, false);
  assert.match(config.contact_links[0]!.url, /\/security\/advisories\/new$/);
  for (const file of ["bug.yml", "feature.yml"]) {
    const form = await readYaml<{ body: { type: string; validations?: { required: boolean } }[] }>(
      forms + file,
    );
    assert.ok(form.body.some((field) => field.type === "textarea" && field.validations?.required));
  }
});
