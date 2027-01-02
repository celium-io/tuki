import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer, reviewPeer } from "@tuki/testing/paths";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

function git(dir: string, ...args: string[]) {
  execFileSync("git", args, { cwd: dir, windowsHide: true });
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("all diffs keep a comment on its side and isolate two reviewers from the shared draft", async ({
  workspace,
  page,
}) => {
  const file = join(workspace.dir, "routes.txt");
  const trace = join(workspace.dir, ".git", "prompts.jsonl");
  git(workspace.dir, "init", "-q");
  await writeFile(join(workspace.dir, ".git", "info", "exclude"), "/profile/\n");
  await writeFile(file, "Home\nLake\n");
  await writeFile(join(workspace.dir, "guide.txt"), "Guide\n");
  git(workspace.dir, "add", "routes.txt", "guide.txt");
  await writeFile(file, "Home\nGarden\n");
  await workspace.open(peer, {
    TUKI_TEST_SIDE_TRACE: trace,
    TUKI_TEST_REVIEW_COMMAND: JSON.stringify([process.execPath, reviewPeer]),
  });
  await startAgent(page);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Unsent question");
  await page.keyboard.press("Control+Shift+g");
  await button(page, "View all diffs").click();
  const region = page.getByRole("region", { name: "All changes" });
  const first = region.getByRole("button", { name: "Comment on added line 2" }).first();
  await first.click();
  await page.getByRole("dialog").getByLabel("Comment").fill("Keep this name.");
  await button(page, "Add comment").click();
  for (const name of ["Split", "Wrap", "Hide whitespace"]) {
    await button(page, name).click();
    await expect(first).toHaveAttribute("aria-description", /1 comment/);
    await expect(first.locator("..")).toContainText("+Garden");
  }
  await button(page, "Review with agent").click();
  await expect(region.getByRole("checkbox", { name: /Test reviewer/ })).toBeVisible();
  await region.getByLabel("What to review").selectOption("lines");
  await region.getByLabel("Select routes.txt added line 2").first().check();
  await expect(region).toBeVisible();
  await region.getByRole("checkbox", { name: /Test reviewer/ }).check();
  await region.getByLabel("Project review instructions").fill("Check the destination.");
  await button(page, "Save instructions").click();
  await button(page, "Start review").click();
  const findings = region.locator(".dv-finding");
  await expect(findings).toHaveCount(2, { timeout: 30000 });
  await expect(findings.first()).toContainText("Test assistant");
  await expect(findings.last()).toContainText("Test reviewer");
  await findings.first().getByRole("button", { name: "Fix", exact: true }).click();
  const confirmation = region.locator(".dv-review");
  await expect(confirmation).toContainText("Test assistant found a missing check.");
  await expect(confirmation).not.toContainText("Test reviewer found");
  await expect(confirmation).not.toContainText("Unsent question");
  const preview = await confirmation.locator("p").last().innerText();
  await button(page, "Send fix request").click();
  await expect(region).toContainText("Sent the selected finding.");
  const prompts = async () =>
    (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).text);
  await expect.poll(prompts).toEqual([preview]);
  await expect(message).toHaveValue("Unsent question");
  await findings.first().getByRole("button", { name: "Fix", exact: true }).click();
  await expect(button(page, "Send fix request")).toBeVisible();
  await findings.first().getByRole("button", { name: "Dismiss" }).click();
  await expect(button(page, "Send fix request")).toHaveCount(0);
  await expect(findings).toHaveCount(1);
  await button(page, "Back to changes").click();
  const filter = page.getByRole("searchbox", { name: "Filter files" });
  await filter.fill("guide");
  await button(page, "View all diffs").click();
  await expect(region).toContainText("+Guide");
  await expect(region).not.toContainText("Outdated");
  await button(page, "Back to changes").click();
  await filter.clear();
  await button(page, "View all diffs").click();
  await expect(findings).toHaveCount(1);
  await button(page, "Review with agent").click();
  await expect(region.getByLabel("Project review instructions")).toHaveValue(
    "Check the destination.",
  );
  await button(page, "Review with agent").click();
  await findings.getByRole("button", { name: "Add to draft" }).click();
  await button(page, "Confirm add to draft").click();
  await expect(message).toHaveValue(/Unsent question[\s\S]*Test reviewer found/);
  await writeFile(file, "Home\nPark\n");
  await page
    .getByRole("region", { name: "Git changes" })
    .getByRole("button", { name: "Refresh", exact: true })
    .click();
  await expect(region).toContainText("Outdated");
  await expect(findings).toHaveCount(0);
  expect(await prompts()).toEqual([preview]);
});

test("300 changed files and a 20,000-line lockfile keep the mounted diff bounded", async ({
  workspace,
  page,
}, info) => {
  test.setTimeout(120000);
  git(workspace.dir, "init", "-q");
  git(workspace.dir, "config", "core.autocrlf", "false");
  await writeFile(join(workspace.dir, ".git", "info", "exclude"), "/profile/\n");
  await Promise.all(
    Array.from({ length: 299 }, (_, i) =>
      writeFile(join(workspace.dir, "route-" + i + ".txt"), "Route " + i + "\n"),
    ),
  );
  await writeFile(
    join(workspace.dir, "dependencies.lock"),
    Array.from({ length: 20000 }, (_, i) => '    "fixture-' + i + '": "1.0.0"\n').join(""),
  );
  git(workspace.dir, "add", "--", "*.txt", "dependencies.lock");
  await workspace.open(peer);
  await startAgent(page);
  await page.keyboard.press("Control+Shift+g");
  await button(page, "View all diffs").click();
  const review = page.getByRole("region", { name: "All changes" });
  const viewport = review.getByRole("region", { name: "Changed lines" });
  await expect(viewport).toContainText("fixture-0", { timeout: 30000 });
  await expect(button(page, "Files (300)")).toBeVisible();
  const metrics = await viewport.evaluate(async (el) => {
    const times: number[] = [];
    let previous = performance.now(),
      maxRows = 0;
    for (let i = 0; i < 60; i++) {
      el.scrollTop += 120;
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      times.push(now - previous);
      previous = now;
      maxRows = Math.max(maxRows, el.querySelectorAll(".dv-line").length);
    }
    times.sort((a, b) => a - b);
    return { maxRows, median: times[30], p95: times[56], worst: times[59] };
  });
  await info.attach("scroll timing", {
    contentType: "application/json",
    body: JSON.stringify(metrics),
  });
  expect(metrics.maxRows).toBeGreaterThan(0);
  expect(metrics.maxRows).toBeLessThan(150);
  await button(page, "Files (300)").click();
  await review.getByRole("button", { name: /route-99.txt/ }).click();
  await expect(viewport).toContainText("Route 99");
  await button(page, "Collapse all").click();
  await expect(viewport.locator(".dv-line")).toHaveCount(0);
});
