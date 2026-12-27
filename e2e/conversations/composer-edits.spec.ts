import { expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const prompt = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("Enter ranks command and skill names ahead of descriptions", async ({ workspace }) => {
  const page = await workspace.open(peer, { TUKI_TEST_COMPLETIONS: "1" });
  const input = prompt(page);
  await input.fill("hello");
  await input.press("Enter");
  await expect(page.getByText("Received: hello")).toBeVisible();
  await input.fill("/compact");
  await expect(page.getByRole("option")).toHaveCount(4);
  expect(await page.getByRole("option").allTextContents()).toEqual([
    "/compactexact",
    "/compact-allprefix",
    "/precompactcontains",
    "/handoffcompact context",
  ]);
  for (const command of ["/compact", "$explain"]) {
    await input.fill(command);
    await input.press("Enter");
    expect(await input.inputValue()).toBe(command + " ");
    await input.press("Enter");
    await expect(page.getByText("Received: " + command)).toBeVisible();
  }
});

for (const text of ["fix #7", "cost $5", "ask @missing-file"]) {
  test("Enter sends literal " + text + " once", async ({ workspace }) => {
    const page = await workspace.open(peer);
    const input = prompt(page);
    await input.fill(text);
    await expect(page.locator(".slash")).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.press("Enter");
    await expect(page.getByText("Received: " + text, { exact: true })).toBeVisible({
      timeout: 5000,
    });
    await expect(page.locator(".message.user")).toHaveCount(1);
    await expect(input).toHaveValue("");
  });
}

test("Undo groups continuous typing", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const input = prompt(page);
  await input.pressSequentially("alpha beta gamma");
  await input.press("ControlOrMeta+z");
  expect(await input.inputValue()).toBe("");
});

for (const action of ["Reuse prompt", "Quote", "file"]) {
  test("Undo restores the draft after " + action, async ({ workspace, page: web }) => {
    const page = await workspace.open(peer);
    await writeFile(join(workspace.dir, "orchid.txt"), "sample");
    const input = prompt(page);
    await input.fill("hello");
    await input.press("Enter");
    await expect(page.getByText("Received: hello")).toBeVisible();
    const draft = action === "file" ? "my draft @orch" : "my draft";
    await input.pressSequentially(draft);
    if (action === "file") {
      await page.getByRole("option", { name: /orchid.txt/ }).click();
    } else {
      if (action === "Quote") {
        await expect(page.locator(".message.agent .prose p")).toHaveText("Received: hello");
        await page
          .locator(".message.agent .prose p")
          .evaluate((el) => window.getSelection()!.selectAllChildren(el));
      } else await page.locator(".message.user").hover();
      await page.getByRole("button", { name: action, exact: true }).click();
    }
    const changed = await input.inputValue();
    expect(changed).toContain(action === "file" ? "orchid.txt" : "hello");
    await input.press("ControlOrMeta+z");
    expect(await input.inputValue()).toBe(draft);
    await expect(prompt(web)).toHaveValue(draft);
  });
}
