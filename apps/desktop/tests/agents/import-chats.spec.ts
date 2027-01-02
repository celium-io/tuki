import { expect } from "@playwright/test";
import { writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../../../../e2e/fixtures/scripted-workspace.ts";

test.use({ localViewer: false, separateProject: true });

test("cancel a multi-agent import, reopen setup and retry without changing the draft", async ({
  workspace,
}, info) => {
  const page = await workspace.open("chat-import.ts");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("Keep this draft");
  const open = async () => {
    await page.keyboard.press("Control+Comma");
    await button("Get started").click();
    await page.getByLabel("Agent account", { exact: true }).selectOption("claude");
    await button("Find chats").click();
  };
  await open();
  const select = page.getByRole("checkbox", { name: "Select all (100)" });
  await select.check();
  await page.getByLabel("Agent account", { exact: true }).selectOption("codex");
  await button("Find chats").click();
  const other = page.getByRole("group", { name: /^Codex ·/ });
  await other.getByRole("checkbox", { name: "Garden 0", exact: true }).check();
  await expect(button("Import selected (101)")).toBeEnabled();
  const hold = join(workspace.dir, "hold-import");
  const reads = async () =>
    (await readFile(join(workspace.dir, "reads.txt"), "utf8").catch(() => "")).trim().split("\n");
  await writeFile(hold, "");
  await button("Import selected (101)").click();
  await expect.poll(reads).toEqual(["chat-0"]);
  await button("Cancel import").click();
  await rm(hold);
  await expect(page.getByText("Stopped. 1 of 101 saved")).toBeVisible();
  await expect.poll(reads).toEqual(["chat-0"]);
  await button("Back to chat").click();
  await expect(draft).toHaveValue("Keep this draft");
  await open();
  await expect(page.getByRole("checkbox", { name: /Garden 0 .*Already in Tuki/ })).toBeDisabled();
  await page.getByRole("checkbox", { name: "Garden 1", exact: true }).check();
  await page.getByLabel("Agent account", { exact: true }).selectOption("codex");
  await button("Find chats").click();
  await other.getByRole("checkbox", { name: "Garden 0", exact: true }).check();
  await button("Import selected (2)").click();
  await expect(page.getByText("2 of 2 saved")).toBeVisible();
  await expect.poll(reads).toEqual(["chat-0", "chat-1", "chat-0"]);
  const capture = async (name: string) => {
    const panel = page.locator(".settings-window");
    await expect.poll(() => panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.screenshot({
      path: info.outputPath(name + ".png"),
      mask: [page.locator(".setup-project, .import-chats legend, #import-project")],
    });
  };
  await capture("import");
  await page.setViewportSize({ width: 320, height: 760 });
  await page.getByText("2 of 2 saved").scrollIntoViewIfNeeded();
  await capture("narrow");
  await button("Back to chat").click();
  await expect(draft).toHaveValue("Keep this draft");
});
