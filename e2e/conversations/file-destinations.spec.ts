import { expect, type Page } from "@playwright/test";
import { basename, join } from "node:path";
import { readFile } from "node:fs/promises";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
async function attach(page: Page, ...names: string[]) {
  await page.locator('input[type="file"]').setInputFiles(
    names.map((name) => ({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("private fixture"),
    })),
  );
  for (const name of names) await expect(button(page, "Remove attachment, " + name)).toBeVisible();
}
async function send(page: Page, text: string) {
  await message(page).fill(text);
  await message(page).press("Enter");
  await expect(page.getByText("Received: " + text, { exact: true })).toBeVisible();
  await expect(message(page)).toHaveValue("");
}

test("file sharing and manual tasks distinguish two identical titles and reject a stale selection", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const newThread = button(desktop, "New thread in " + basename(workspace.dir));
  for (const draft of ["First draft", "Second draft"]) {
    await send(desktop, "Monthly review");
    await message(desktop).fill(draft);
    if (draft === "First draft") await expect(message(web)).toHaveValue(draft);
    await newThread.click();
    await expect(message(desktop)).toHaveValue("");
  }
  await message(desktop).fill("Source draft");
  await attach(desktop, "May.txt", "June.txt");
  const choose = async () => {
    await button(desktop, "Attach").click();
    await desktop.getByRole("menuitem", { name: "Share files" }).click();
    const select = desktop.getByLabel("Destination thread");
    const choices = select.locator("option");
    await expect(choices.nth(1)).toContainText("Second draft");
    await expect(choices.nth(2)).toContainText("First draft");
    await select.selectOption({ index: 2 });
    await expect(desktop.locator(".share-panel [role=status]")).toContainText("First draft");
  };
  await choose();
  await button(desktop, "Copy to draft").click();
  for (const file of ["May.txt", "June.txt"])
    await expect(button(web, "Remove attachment, " + file)).toBeVisible();
  await expect(message(web)).toHaveValue("First draft");
  await choose();
  await desktop.getByLabel("Message with files").fill("Check notes");
  await button(desktop, "Send copy").click();
  await expect(web.locator(".message.user .bubble").last()).toHaveText(
    "[May.txt] [June.txt] Check notes",
  );
  await expect(message(web)).toHaveValue("First draft");
  await expect(message(desktop)).toHaveValue("Source draft");
  await expect(web.getByRole("button", { name: /^Remove attachment,/ })).toHaveCount(2);
  await desktop
    .getByRole("button", { name: /Project activity in / })
    .first()
    .click();
  await button(desktop, "Task").click();
  const dialog = desktop.getByRole("dialog", { name: "Add task" });
  const owner = dialog.getByRole("combobox");
  const selected = owner.locator("option").filter({ hasText: "First draft" });
  await owner.selectOption({ label: await selected.innerText() });
  await dialog.getByLabel("Task title").fill("Review totals");
  await button(web, "Thread menu").click();
  await web.getByRole("menuitem", { name: "Archive", exact: true }).click();
  const archive = web.getByRole("dialog").getByRole("button", { name: "Archive", exact: true });
  await archive.click();
  await expect(dialog.getByRole("alert")).toContainText("destination changed");
  await expect(button(desktop, "Create task")).toBeDisabled();
  await expect(dialog.getByLabel("Task title")).toHaveValue("Review totals");
  await owner.selectOption({ label: "Monthly review" });
  await button(desktop, "Create task").click();
  await expect(desktop.locator(".pa-node").filter({ hasText: "Review totals" })).toBeVisible();
});

test("delayed Windows dictation cannot replace a reused prompt or its Undo history", async ({
  workspace,
  page: web,
}) => {
  test.skip(process.platform !== "win32", "Local dictation is Windows only");
  const desktop = await workspace.open(peer);
  const finish = await workspace.application.evaluateHandle(({ BrowserWindow }) => {
    const { ipc } = BrowserWindow.getAllWindows()[0]!.webContents;
    const speech = Promise.withResolvers<string>();
    ipc.removeHandler("dictation:settings");
    ipc.removeHandler("dictation:start");
    ipc.handle("dictation:settings", () => ({ selected: "windows", models: [] }));
    ipc.handle("dictation:start", (event) => {
      event.sender.send("dictation:activity", { type: "level", value: 40 });
      return speech.promise;
    });
    return speech.resolve;
  });
  await send(desktop, "Compare reports");
  await message(desktop).fill("Original draft");
  await attach(desktop, "December.txt");
  await expect(message(web)).toHaveValue("Original draft");
  await button(desktop, "Dictate").click();
  await button(desktop, "Stop dictation").click();
  await desktop.locator(".message.user").hover();
  await button(desktop, "Reuse prompt").click();
  await button(desktop, "Replace text and keep files").click();
  await expect(message(desktop)).toHaveValue("Compare reports");
  await expect(message(web)).toHaveValue("Compare reports");
  await finish.evaluate((resolve) => resolve("Late words"));
  await expect(desktop.getByText("Late words", { exact: true })).toBeVisible();
  await expect(message(desktop)).toHaveValue("Compare reports");
  await expect(web.getByText("Late words")).toHaveCount(0);
  await button(desktop, "Discard").click();
  await message(desktop).press("ControlOrMeta+z");
  for (const page of [desktop, web]) {
    await expect(message(page)).toHaveValue("Original draft");
    await expect(button(page, "Remove attachment, December.txt")).toBeVisible();
    await expect(page.locator(".message.user")).toHaveCount(1);
  }
});

test.describe("document labels", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 780 } });
  test("Find visits filenames in order on desktop and paired touch, Markdown leaves bytes out, reuse preserves work", async ({
    workspace,
    context,
    page: web,
  }) => {
    const phone = await context.newPage();
    const { desktop, close } = await openPhone(workspace, phone);
    try {
      await attach(desktop, "May.txt", "June.txt");
      await send(desktop, "Compare these reports");
      await expect(phone.getByText("[June.txt]")).toBeVisible();
      for (const page of [desktop, phone]) {
        if (page === desktop) await page.keyboard.press("Control+f");
        else {
          await button(phone, "Thread options").tap();
          await button(phone, "Find in thread").tap();
        }
        const find = page.getByRole("searchbox", { name: "Find in thread" });
        await find.fill(".TXT");
        await expect(page.locator(".thread-find output")).toHaveText("1 of 2");
        const active = () =>
          page.evaluate(
            () => [...(CSS.highlights.get("thread-match") ?? [])][0]?.startContainer.textContent,
          );
        await expect.poll(active).toContain("May.txt");
        await button(page, "Next match").click();
        await expect.poll(active).toContain("June.txt");
        await find.fill("June.txt");
        await expect(page.locator(".thread-find output")).toHaveText("1 of 1");
        await button(page, "Close search").click();
      }
      const path = join(workspace.dir, "reports.md");
      await workspace.application.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, path);
      await button(desktop, "Thread menu").click();
      await desktop.getByRole("menuitem", { name: "Export Markdown" }).click();
      await expect
        .poll(() => readFile(path, "utf8").catch(() => ""))
        .toMatch(/May\.txt[^]*June\.txt/);
      const markdown = await readFile(path, "utf8");
      expect(markdown).not.toContain("private fixture");
      expect(markdown).not.toContain(Buffer.from("private fixture").toString("base64"));
      await message(desktop).fill("Save for later");
      await attach(desktop, "December.txt");
      const review = async () => {
        await desktop.locator(".message.user").hover();
        await button(desktop, "Reuse prompt").click();
      };
      await review();
      const dialog = desktop.getByRole("dialog", { name: "Reuse prompt text?" });
      await expect(dialog).toContainText("May.txt, June.txt");
      await expect(dialog).toContainText("December.txt");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(message(desktop)).toHaveValue("Save for later");
      await review();
      const confirm = button(desktop, "Replace text and keep files");
      await confirm.click();
      await expect(message(web)).toHaveValue("Compare these reports");
      await expect(message(desktop)).toHaveValue("Compare these reports");
      await message(desktop).press("ControlOrMeta+z");
      await expect(message(desktop)).toHaveValue("Save for later");
      await expect(message(web)).toHaveValue("Save for later");
      await review();
      await message(web).fill("Newer draft");
      await expect(confirm).toBeDisabled();
      await desktop.keyboard.press("Escape");
      await expect(message(desktop)).toHaveValue("Newer draft");
      await expect(button(web, "Remove attachment, December.txt")).toBeVisible();
      await expect(web.locator(".message.user")).toHaveCount(1);
    } finally {
      await phone.close();
      await close();
    }
  });
});
