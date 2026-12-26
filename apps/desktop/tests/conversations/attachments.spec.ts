import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

test("share files from the composer without replacing either draft", async ({
  desktop: { page, button, prompt, send },
}) => {
  await send("Destination");
  await expect(page.getByText("Received: Destination")).toBeVisible();
  await prompt().fill("destination draft");
  await button("New thread in workspace").click();
  await expect(prompt()).toHaveValue("");
  await prompt().fill("source draft");
  await page
    .locator('input[type="file"]')
    .setInputFiles([{ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("hello") }]);
  await expect(button("Remove attachment, note.txt")).toBeVisible();
  await expect(button("Share files")).toHaveCount(0);
  const chooseThread = async () => {
    await expect(page.getByRole("group", { name: "Share files" })).toHaveCount(0);
    await button("Attach").click();
    await page.getByRole("menuitem", { name: "Share files", exact: true }).click();
    await page
      .getByLabel("Destination thread")
      .selectOption({ label: "Destination (Claude Code)" });
  };
  await chooseThread();
  await button("Copy to draft").click();
  await chooseThread();
  await page.getByLabel("Message with files").fill("context test");
  await button("Send copy").click();
  await expect(page.getByRole("group", { name: "Share files" })).toHaveCount(0);
  await expect(button("Remove attachment, note.txt")).toBeVisible();
  await expect(prompt()).toHaveValue("source draft");
  await page
    .getByRole("navigation", { name: "Projects" })
    .getByText("Destination", { exact: true })
    .click();
  await expect(page.getByText("Blocks text,resource")).toBeVisible();
  await expect(prompt()).toHaveValue("destination draft");
  await expect(button("Remove attachment, note.txt")).toBeVisible();
});

test("search the transcript and follow file links across editor tabs", async ({
  desktop: { page, workspace, button, prompt, send },
}) => {
  await writeFile(join(workspace, "notes.md"), "Project notes");
  await send("file link");
  const link = page.getByRole("link", { name: "Open the page" });
  await expect(link).toBeVisible();
  await send("remember this detail");
  await expect(page.getByText("Received: remember this detail")).toBeVisible();
  await page.keyboard.press("Control+f");
  const search = page.getByRole("searchbox", { name: "Find in thread" });
  await search.fill("remember");
  await expect(page.locator(".thread-find output")).toHaveText("1 of 2");
  await expect(page.locator('[data-search-match="true"]')).toHaveClass(/user/);
  await search.press("Enter");
  await expect(page.locator('[data-search-match="true"]')).toHaveClass(/agent/);
  await search.fill("Not a match");
  await expect(page.locator(".thread-find output")).toHaveText("No matches");
  await search.press("Escape");
  await expect(prompt()).toBeFocused();
  await link.click();
  const index = button("File tab index.html");
  await expect(index).toHaveAttribute("aria-pressed", "true");
  await button("Browse files").click();
  await page.getByTitle("notes.md", { exact: true }).click();
  await expect(button("File tab notes.md")).toHaveAttribute("aria-pressed", "true");
  await link.click();
  await expect(index).toHaveAttribute("aria-pressed", "true");
  await button("Close panel").click();
  await button("Files").click();
  await expect(index).toHaveAttribute("aria-pressed", "true");
  await button("Close file index.html").click();
  await expect(page.locator(".cm-content")).toContainText("Project notes");
});
