import { expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const editor = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("a signed-out agent keeps the message until someone signs in and resumes", async ({
  page: web,
  workspace,
}) => {
  const log = join(workspace.dir, "failures.jsonl");
  const mode = (value: string) => writeFile(log + ".mode", value);
  const prompts = async () =>
    (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
  await mode("signin");
  const desktop = await workspace.open("failures.ts", { FAILURES_LOG: log });
  await editor(desktop).fill("Check the trail map");
  await editor(desktop).press("Enter");
  const signIn = button(desktop, "Sign in to Claude Code");
  await expect(signIn).toBeVisible();
  await expect(web.getByRole("alert")).toContainText("needs you to sign in");
  for (const viewer of [desktop, web])
    await expect(viewer.getByText(/needs you to sign in/)).toHaveCount(1);
  await expect(desktop.getByText("Check the trail map").last()).toBeVisible();
  expect(await prompts()).toBe(0);

  await web
    .locator(".shortcuts")
    .getByRole("button", { name: /^New thread/ })
    .click();
  const failed = web.locator(".thread-name").filter({ has: web.getByLabel("Turn failed") });
  await expect(failed).toBeVisible();
  await failed.click();
  await expect(web.getByRole("alert")).toContainText("needs you to sign in");
  await signIn.click();
  const dialog = desktop.getByRole("dialog");
  await expect(dialog.getByText("unauthenticated", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Resume queue" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Test account", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Resume queue" })).toBeVisible();
  // Signing in clears the warning for every viewer and sends nothing.
  await expect(web.getByRole("alert")).toHaveCount(0);
  expect(await prompts()).toBe(0);
  await dialog.getByRole("button", { name: "Resume queue" }).click();
  for (const viewer of [desktop, web])
    await expect(viewer.getByText("Answer", { exact: true })).toBeVisible();
  expect(await prompts()).toBe(1);

  await expect(failed).toHaveCount(0);
  await web
    .locator(".shortcuts")
    .getByRole("button", { name: /^New thread/ })
    .click();
  await expect(web.locator(".center .crumb strong")).toHaveText("New thread");
  await mode("crash");
  await editor(desktop).fill("Rename the trails");
  await editor(desktop).press("Enter");
  await expect(failed).toBeVisible();
  await failed.click();
  for (const viewer of [desktop, web])
    await expect(
      viewer.getByText(/stopped unexpectedly before it finished.*Check Changes before/),
    ).toBeVisible();
  await mode("ok");
  await editor(desktop).fill("Check the result");
  await editor(desktop).press("Enter");
  await expect(web.getByText("Answer", { exact: true })).toHaveCount(2);
  await expect(failed).toHaveCount(0);
});

test("signing in cannot resume an edit hidden behind the account dialog", async ({
  page,
  workspace,
}) => {
  const log = join(workspace.dir, "failures.jsonl");
  await writeFile(log + ".mode", "signin");
  const desktop = await workspace.open("failures.ts", { FAILURES_LOG: log });
  await editor(desktop).fill("Check the trail map");
  await editor(desktop).press("Enter");
  await button(desktop, "Sign in to Claude Code").click();
  const dialog = desktop.getByRole("dialog");
  await button(desktop, "Test account").click();
  await expect(dialog.getByRole("button", { name: "Resume queue" })).toBeVisible();
  await page.getByLabel(/^Edit queued prompt/).click();
  await page.getByLabel("Queued message", { exact: true }).fill("Check the river map");
  await button(page, "Save edit").click();
  await expect(dialog.getByRole("alert")).toContainText("The queue changed");
  await expect(dialog.getByRole("button", { name: "Resume queue" })).toHaveCount(0);
  await button(desktop, "Close").click();
  await expect(desktop.getByText("Check the river map", { exact: true })).toBeVisible();
  await button(desktop, "Resume queue").click();
  await expect(page.getByText("Answer", { exact: true })).toBeVisible();
  const prompts = (await readFile(log, "utf8")).trim().split("\n");
  expect(prompts.map((line) => JSON.parse(line).prompt[0].text)).toEqual(["Check the river map"]);
});

for (const mode of ["signin-prompt", "signin-partial"])
  test("one sign-in warning after " + mode, async ({ workspace, page: web }) => {
    const log = join(workspace.dir, "failures.jsonl");
    await writeFile(log + ".mode", mode);
    const desktop = await workspace.open("failures.ts", { FAILURES_LOG: log });
    await editor(desktop).fill("Check the trail map");
    await editor(desktop).press("Enter");
    for (const viewer of [desktop, web]) {
      await expect(viewer.getByRole("alert")).toContainText("needs you to sign in");
      await expect(viewer.getByText(/needs you to sign in/)).toHaveCount(1);
      if (mode === "signin-prompt") {
        await expect(viewer.getByText(/first in the paused queue/)).toBeVisible();
      } else {
        await expect(viewer.getByText("Partial answer")).toBeVisible();
        const result = viewer.getByRole("region", { name: "Work summary" });
        await expect(result).toContainText("Partial work");
        await expect(result).toContainText("1 file reported");
      }
    }
    if (mode === "signin-partial")
      expect(await readFile(join(workspace.dir, "trail.txt"), "utf8")).toBe("Lake");
  });

test("an archived conversation offers Restore and keeps its draft", async ({
  page: web,
  workspace,
}) => {
  const log = join(workspace.dir, "failures.jsonl");
  const desktop = await workspace.open("failures.ts", { FAILURES_LOG: log });
  await editor(desktop).fill("Check the trail map");
  await editor(desktop).press("Enter");
  await expect(web.getByText("Answer", { exact: true })).toBeVisible();
  await editor(desktop).fill("Finish the summary");
  await expect(editor(web)).toHaveValue("Finish the summary");

  await button(desktop, "Thread menu").click();
  await desktop.getByRole("menuitem", { name: "Archive", exact: true }).click();
  const confirm = desktop.getByRole("dialog").getByRole("button", { name: "Archive", exact: true });
  await confirm.click();
  await expect(button(web, "Restore conversation")).toBeVisible();
  await expect(web.getByText("Your unsent message is saved with it.")).toBeVisible();
  await expect(editor(web)).toHaveCount(0);
  await button(web, "Restore conversation").click();
  await expect(editor(web)).toHaveValue("Finish the summary");
  await editor(web).press("Enter");
  await expect(web.getByText("Answer", { exact: true })).toHaveCount(2);
});
