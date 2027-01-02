import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

test("GitHub in Changes reviews the patch, watches checks and confirms a single write", async ({
  desktop: { page, root, button, git },
}) => {
  git("remote", "add", "origin", "git@github.com:example/project.git");
  await button("Changes").click();
  await button("GitHub").click();
  const dialog = page.getByRole("dialog", { name: "GitHub" });
  await dialog.getByRole("button", { name: /Fix search/ }).click();
  await expect(dialog.locator("div.gh-description strong")).toHaveText("spaces");
  await expect(dialog.locator("div.gh-description code")).toHaveText("query()");
  await expect(dialog.locator("time").first()).toHaveAttribute(
    "datetime",
    "2026-12-10T01:02:03.000Z",
  );
  await expect(dialog.getByText("desktop · failure")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "desktop · failure" })).toHaveAttribute(
    "href",
    "https://github.com/example/project/actions/runs/100/job/1",
  );
  await expect(dialog.getByRole("region", { name: "Conversation" })).toContainText(
    /bob.*Tested locally.*alice.*approved.*LGTM/s,
  );
  await button("View diff").click();
  await expect(dialog.getByLabel("Pull request diff").locator('[data-sign="+"]')).toHaveText(
    "+return search(term);",
  );
  await expect(dialog.getByLabel("Pull request diff")).toContainText("+return search(term);");
  await button("Review merge").click();
  await expect(dialog.locator(".gh-merge")).toContainText("Fix search");
  await expect(dialog.locator(".gh-merge")).toContainText("desktop · failure");
  await expect(dialog.locator(".gh-merge")).toContainText("At least 2 unresolved discussions");
  await button("Back").click();
  await button("Watch checks").click();
  await expect(button("Stop watching")).toBeVisible();
  await dialog.getByLabel("Message", { exact: true }).fill("Please rerun");
  await button("Review message").click();
  await expect(dialog.getByRole("definition").filter({ hasText: "Please rerun" })).toBeVisible();
  await button("Back").click();
  await expect(dialog.getByRole("textbox", { name: "Message" })).toHaveValue("Please rerun");
  await button("Review message").click();
  await button("Post comment").click();
  await expect(dialog.getByText("GitHub accepted the action.")).toBeVisible();
  expect(JSON.parse(await readFile(join(root, "writes"), "utf8"))).toEqual({
    method: "POST",
    endpoint: "issues/12/comments",
    body: { body: "Please rerun" },
  });
  await button("Actions").click();
  await dialog.getByRole("button", { name: /#100 Build/ }).click();
  await button("Failed logs").click();
  await expect(dialog.locator("pre")).toContainText("desktop: missing results");
  await button("Linked").click();
  await expect(dialog.getByRole("button", { name: /Fix search/ })).toContainText("Watching");
  await button("Close GitHub").click();
  await button("Close thread sidebar").click();
  await button("Open thread sidebar").click();
  const details = page.getByRole("region", { name: "Thread details" });
  const linked = details.getByRole("button", { name: /Fix search/ });
  await expect(linked).toContainText("example/project");
  await expect(linked).toContainText("Watching");
  await linked.click();
  await expect(dialog.getByText("desktop · failure")).toBeVisible();
  await expect(button("Stop watching")).toBeVisible();
  await button("Close GitHub").click();
  git("remote", "set-url", "origin", "git@github.com:example/moved.git");
  await linked.click();
  await expect(dialog.getByRole("button", { name: /Fix search/ })).toBeDisabled();
  await expect(dialog.getByText("desktop · failure")).toHaveCount(0);
});

test("review and commit only staged changes in a new repository", async ({
  desktop: { page, button, git },
}) => {
  await button("Changes").click();
  await button("Stage index.html").click();
  await button("Unstage index.html").click();
  await button("Stage index.html").click();
  const message = page.getByRole("textbox", { name: "Commit message" });
  await message.fill("Add the welcome page");
  await button("Commit staged").click();
  await button("Cancel").click();
  expect(git("diff", "--cached", "--name-only")).toBe("index.html");
  await button("Commit staged").click();
  await button("Confirm commit").click();
  await expect(page.getByText("Created local commit.")).toBeVisible();
  expect(git("log", "-1", "--format=%s")).toBe("Add the welcome page");
  expect(git("status", "--porcelain")).toBe("");
  const original = git("branch", "--show-current");
  await button("Repository").click();
  await button("Branches").click();
  await page.getByLabel("New branch name").fill("review/topic");
  await button("Create and switch").click();
  await expect(button("Confirm create branch")).toBeVisible();
  expect(git("branch", "--show-current")).toBe(original);
  await button("Confirm create branch").click();
  await expect(
    page.getByLabel("Git changes").getByText("review/topic", { exact: true }),
  ).toBeVisible();
  expect(git("branch", "--show-current")).toBe("review/topic");
});

test("review and merge a linked checkout, then fetch without closing Sync", async ({
  desktop: { page, button, workspace, root, git, threadAction },
}) => {
  git("add", ".");
  git("commit", "-qm", "First page");
  const branch = git("branch", "--show-current");
  const bare = join(root, "mirror.git");
  git("init", "--bare", "-q", bare);
  git("remote", "add", "origin", bare);
  git("remote", "add", "mirror", bare);
  git("push", "-qu", "mirror", branch);
  const linked = join(root, "linked");
  git("worktree", "add", "-qb", "topic", linked);
  await writeFile(join(linked, "notes.txt"), "See the lake");
  git("-C", linked, "add", ".");
  git("-C", linked, "commit", "-qm", "Add notes");
  await threadAction("Git worktrees");
  await button("Review merge").click();
  const dialog = page.getByRole("dialog", { name: "Git repository" });
  await expect(dialog.getByText(/Add notes/)).toBeVisible();
  await dialog.getByRole("button", { name: "notes.txt" }).click();
  await expect(dialog.locator("pre")).toContainText("+See the lake");
  await button("Merge into " + branch).click();
  await expect(button("Confirm merge")).toBeEnabled();
  expect(git("rev-parse", "HEAD")).not.toBe(git("rev-parse", "topic"));
  await button("Confirm merge").click();
  await expect(dialog).toBeHidden();
  expect(await readFile(join(workspace, "notes.txt"), "utf8")).toBe("See the lake");
  expect(git("rev-parse", "HEAD")).toBe(git("rev-parse", "topic"));
  await page.getByRole("dialog").getByRole("button", { name: /Close/ }).click();
  await button("Changes").click();
  await button("Repository").click();
  await dialog.getByRole("combobox", { name: "Remote" }).selectOption("mirror");
  await button("Fetch").click();
  await expect(dialog.getByText("Fetched remote branches.")).toBeVisible();
  await expect(button("Pull")).toBeEnabled();
  await button("History").click();
  await expect(dialog.getByText(/Add notes/)).toBeVisible();
});

test("hundreds of new files stay grouped and a viewed file counts after refresh", async ({
  desktop: { page, button, workspace },
}) => {
  await mkdir(join(workspace, "routes"));
  await Promise.all(
    Array.from({ length: 400 }, (_, i) => writeFile(join(workspace, "routes", i + ".txt"), "Park")),
  );
  await button("Changes").click();
  const panel = page.getByRole("region", { name: "Git changes" });
  const group = panel.getByRole("button", { name: /routes\/.*400/ });
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByText("0/401 reviewed")).toBeVisible();
  const file = panel.getByRole("button", { name: "? 0.txt", exact: true });
  await expect(file).toBeVisible();
  const rows = await panel.locator(".ws-change").count();
  expect(rows).toBeLessThan(80);
  await group.click();
  await expect(file).toHaveCount(0);
  await group.click();
  await file.click();
  await expect(panel.locator(".ws-title")).toHaveText("Untracked / routes/0.txt");
  await panel.getByLabel("Viewed").click();
  await expect(panel.getByLabel("Viewed")).toBeChecked();
  await expect(panel.getByText("1/401 reviewed")).toBeVisible();
  await button("Go back").click();
  await button("Refresh").click();
  await expect(panel.getByText("1/401 reviewed")).toBeVisible();
  await writeFile(join(workspace, "routes", "0.txt"), "Lake");
  await button("Refresh").click();
  await expect(panel.getByText("0/401 reviewed")).toBeVisible();
});

test("a diverged pull can be reviewed, aborted and completed after resolution", async ({
  desktop: { page, button, workspace, root, git, prompt },
}) => {
  git("add", ".");
  git("commit", "-qm", "First page");
  const branch = git("branch", "--show-current");
  const bare = join(root, "mirror.git");
  git("init", "--bare", "-q", bare);
  git("remote", "add", "origin", bare);
  git("push", "-qu", "origin", branch);
  git("switch", "-qc", "other");
  const file = join(workspace, "index.html");
  await writeFile(file, "Lake");
  git("commit", "-qam", "Remote page");
  git("push", "-q", "origin", "HEAD:" + branch);
  git("switch", "-q", branch);
  await writeFile(file, "Garden");
  git("commit", "-qam", "Local page");
  await button("Changes").click();
  await button("Repository").click();
  await button("Pull").click();
  await button("Confirm pull").click();
  const dialog = page.getByRole("dialog", { name: "Git repository" });
  const start = async () => {
    await button("Review incoming changes").click();
    await expect(dialog.getByText(/Remote page/)).toBeVisible();
    await button("Merge into " + branch).click();
    await button("Confirm merge").click();
    await expect(dialog.getByText("index.html", { exact: true })).toBeVisible();
  };
  await start();
  await button("Abort merge").click();
  await button("Confirm abort merge").click();
  await expect(dialog).toBeHidden();
  expect(await readFile(file, "utf8")).toBe("Garden");
  await button("Repository").click();
  await start();
  await button("Ask agent to resolve").click();
  await expect(prompt()).toHaveValue(/Resolve the conflicts/);
  await writeFile(file, "Garden and lake");
  git("add", "index.html");
  await button("Repository").click();
  await button("Complete merge").click();
  await button("Confirm complete merge").click();
  await expect(dialog).toBeHidden();
  expect(git("rev-parse", "HEAD^2")).toBe(git("rev-parse", "other"));
  expect(git("status", "--porcelain")).toBe("");
});

test("a hook failure keeps the last diagnostic and drafts a repair without sending", async ({
  desktop: { root, page, button, prompt },
}) => {
  const hooks = join(root, "disabled");
  await mkdir(hooks, { recursive: true });
  await writeFile(
    join(hooks, "pre-commit"),
    "#!/bin/sh\necho 'orchard@1.0.0 lint'\n" +
      "echo running\n".repeat(1800) +
      "echo 'password=fixture-value'\necho 'tree.js:9 expected ==='\nexit 1\n",
    { mode: 0o755 },
  );
  await button("Changes").click();
  await button("Stage index.html").click();
  await page.getByLabel("Commit message").fill("Add home page");
  await button("Commit staged").click();
  await button("Confirm commit").click();
  await page.getByText("Show output").click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("orchard@1.0.0 lint");
  await expect(alert).toContainText("tree.js:9");
  await expect(alert).not.toContainText("fixture-value");
  await button("Ask agent to fix").click();
  await expect(prompt()).toHaveValue(/tree.js:9/);
  await expect(prompt()).not.toHaveValue(/fixture-value/);
  await expect(page.getByLabel("Commit message")).toHaveValue("Add home page");
});
test("Changes warns when the index hides a local edit", async ({
  desktop: { page, workspace, button, git },
}) => {
  git("add", "index.html");
  git("commit", "-qm", "Welcome");
  git("update-index", "--assume-unchanged", "index.html");
  await writeFile(join(workspace, "index.html"), "hidden edit");
  expect(git("status", "--porcelain")).toBe("");
  await button("Changes").click();
  const panel = page.getByRole("region", { name: "Git changes" });
  await expect(panel.getByText(/Git index/)).toBeVisible();
  await expect(panel.getByText("No local changes.")).toHaveCount(0);
  git("update-index", "--no-assume-unchanged", "index.html");
  await button("Refresh").click();
  await expect(button("Stage index.html")).toBeVisible();
});

test("bulk staging covers filtered files and a commit stays cancellable across panels", async ({
  desktop: { page, root, workspace, button, git },
}) => {
  await writeFile(join(workspace, "notes.txt"), "local");
  const hooks = join(root, "disabled");
  await mkdir(hooks, { recursive: true });
  await writeFile(
    join(hooks, "pre-commit"),
    "#!/bin/sh\necho waiting > running\nsleep 15\nexit 1\n",
    { mode: 0o755 },
  );
  await button("Changes").click();
  const panel = page.getByRole("region", { name: "Git changes" });
  const filter = panel.getByPlaceholder("Filter changes");
  await filter.fill("index");
  await button("Stage all (2)").click();
  await button("Unstage all (2)").waitFor();
  expect(git("ls-files")).toBe("index.html\nnotes.txt");
  await expect(filter).toHaveValue("index");
  await button("Unstage all (2)").click();
  await button("Stage all (2)").waitFor();
  expect(git("ls-files")).toBe("");
  await button("Stage index.html").click();
  const message = page.getByLabel("Commit message");
  await message.fill("Add greeting");
  await button("Commit staged").click();
  await button("Confirm commit").click();
  await expect
    .poll(() => readFile(join(workspace, "running"), "utf8").catch(() => ""))
    .toMatch(/waiting/);
  await button("Files").click();
  await button("Changes").click();
  await button("Cancel Git operation").click();
  await expect(button("Cancel Git operation")).toHaveCount(0);
  await expect(panel.getByRole("alert")).toContainText("Git cancelled.");
  await expect(message).toHaveValue("Add greeting");
  expect(git("ls-files")).toBe("index.html");

  await writeFile(
    join(hooks, "pre-commit"),
    '#!/bin/sh\necho ready > waiting\nn=0; while [ "$n" -lt 300 ]; do test -f release && exit 0; sleep .1; n=$((n+1)); done\nexit 1\n',
    { mode: 0o755 },
  );
  await button("Commit staged").click();
  await button("Confirm commit").click();
  await expect
    .poll(() => readFile(join(workspace, "waiting"), "utf8").catch(() => ""))
    .toMatch(/ready/);
  await button("Files").click();
  await button("Changes").click();
  await expect(button("Cancel Git operation")).toBeVisible();
  await writeFile(join(workspace, "release"), "");
  await expect(panel.getByText("Created local commit.")).toBeVisible();
  await expect(button("Unstage index.html")).toHaveCount(0);
  expect(git("log", "-1", "--format=%s")).toBe("Add greeting");
});

test("review from a linked checkout keeps the merge dialog through conflict and refresh", async ({
  desktop: { page, button, workspace, root, git, threadAction },
}) => {
  git("add", ".");
  git("config", "core.autocrlf", "false");
  git("commit", "-qm", "Original");
  const branch = git("branch", "--show-current");
  const linked = join(root, "topic");
  git("worktree", "add", "-qb", "topic", linked);
  await writeFile(join(linked, "index.html"), "Lake\n");
  git("-C", linked, "commit", "-qam", "Add lake");
  await writeFile(join(workspace, "index.html"), "Park\n");
  git("commit", "-qam", "Add park");
  await threadAction("Git worktrees");
  await button("Review merge").click();
  const dialog = page.getByRole("dialog", { name: "Git repository" });
  await button("Merge into " + branch).click();
  await button("Confirm merge").click();
  await expect(dialog.getByText("Both modified")).toBeVisible();
  await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
  await dialog.getByRole("button", { name: /index.html.*Both modified/ }).click();
  await expect(button("Keep incoming version")).toBeEnabled();
  await button("Abort merge").click();
  await button("Confirm abort merge").click();
  await expect(dialog).toBeHidden();
  expect(git("status", "--porcelain")).toBe("");
  expect(await readFile(join(workspace, "index.html"), "utf8")).toBe("Park\n");
});
