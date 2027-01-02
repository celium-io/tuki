import { expect, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

async function send(page: Page, text: string) {
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill(text);
  await input.press("Enter");
  await expect(page.locator(".composer .stop")).toBeVisible();
}
async function leave(page: Page, root: string) {
  await page.evaluate(
    (root) =>
      window.tuki.remote.request({
        type: "newThread",
        root,
        draft: "Another question",
        provider: "claude",
        parentId: null,
      }),
    root,
  );
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    "Another question",
  );
}
for (const text of ["delayed follow-up", "crash command"]) {
  test(
    "Unread follows a background " + text + " across viewers",
    async ({ workspace, page: web }) => {
      const page = await workspace.open(peer);
      const gate = join(workspace.dir, ".hold-follow-up");
      await writeFile(gate, "");
      await send(page, text);
      const row = page.locator(".thread-line[data-active=true]");
      await expect(row.locator(".spin")).toBeVisible();
      await expect(row).toContainText(text);
      if (text === "crash command") await expect(page.locator(".tool .spin")).toBeVisible();
      await expect(web.locator(".composer .stop")).toBeVisible();
      await leave(page, workspace.dir);
      await web.goto("about:blank");
      await rm(gate);
      const other = page.locator(".thread-line[data-active=false]").filter({ hasText: text });
      await expect(other.locator(".spin")).toHaveCount(0);
      await expect(other.getByLabel("Unread")).toBeVisible({ timeout: 5000 });
      await other.locator(".thread-name").click();
      await expect(row.getByLabel("Unread")).toHaveCount(0);
      if (text === "crash command")
        await expect(page.locator(".tool [aria-label=cancelled]")).toBeVisible();
      else await expect(page.getByText("Received: " + text)).toBeVisible();
    },
  );
}
test("Stop persists the cancelled state of an unfinished command", async ({ workspace }) => {
  let page = await workspace.open(peer);
  await send(page, "hold command");
  await expect(page.locator(".tool .spin")).toBeVisible();
  await page.locator(".composer .stop").click();
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
  await expect(page.locator(".tool [aria-label=cancelled]")).toBeVisible({ timeout: 3000 });
  await workspace.close();
  page = await workspace.open(peer);
  await expect(page.locator(".tool [aria-label=cancelled]")).toBeVisible();
});

for (const hidden of [false, true]) {
  test(
    "A second viewer counts only while visible, hidden = " + hidden,
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(peer);
      const gate = join(workspace.dir, ".hold-follow-up");
      await writeFile(gate, "");
      await send(desktop, "delayed follow-up");
      await expect(web.locator(".composer .stop")).toBeVisible();
      await leave(desktop, workspace.dir);
      const visibility = async (state: DocumentVisibilityState) =>
        web.evaluate((state) => {
          Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
          document.dispatchEvent(new Event("visibilitychange"));
          // Wait for a response on the same connection before releasing the agent.
          return window.tuki.remote.request({ type: "projects" });
        }, state);
      await visibility(hidden ? "hidden" : "visible");
      await rm(gate);
      await expect(web.getByText("Received: delayed follow-up")).toBeVisible();
      const row = desktop
        .locator(".thread-line[data-active=false]")
        .filter({ hasText: "delayed follow-up" });
      await expect(row).toBeVisible();
      await expect(row.locator(".spin")).toHaveCount(0);
      await expect(row.getByLabel("Unread")).toHaveCount(hidden ? 1 : 0);
      if (hidden) {
        await visibility("visible");
        await expect(row.getByLabel("Unread")).toHaveCount(0);
      }
    },
  );
}

test("A send that fails while connecting leaves an unread dot", async ({
  workspace,
  page: web,
}) => {
  const page = await workspace.open(peer);
  const gate = join(workspace.dir, ".fail-connect");
  await writeFile(gate, "");
  await send(page, "First question");
  await expect.poll(() => existsSync(join(workspace.dir, ".connecting"))).toBe(true);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
  await web.goto("about:blank");
  await leave(page, workspace.dir);
  const other = page.locator(".thread-line[data-active=false]");
  await expect(other.locator(".spin")).toBeVisible();
  await rm(gate);
  await expect(other.locator(".spin")).toHaveCount(0);
  await expect(other.getByLabel("Unread")).toBeVisible({ timeout: 4000 });
});
