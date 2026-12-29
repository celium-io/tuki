import { type Page, expect } from "@playwright/test";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

const dialog = (page: Page) => page.getByRole("dialog", { name: "Agent sessions" });
const row = (page: Page, name: RegExp) =>
  dialog(page)
    .locator(".row")
    .filter({ has: page.getByRole("button", { name }) });
const saved = (page: Page) => row(page, /^Saved/);
const button = (page: Page, name: string) => saved(page).getByRole("button", { name, exact: true });

async function browse(page: Page) {
  await page.getByRole("button", { name: "Thread menu" }).click();
  await expect(page.getByRole("menuitem", { name: "Disconnect agent" })).toBeEnabled();
  await page.getByRole("menuitem", { name: "Browse agent sessions" }).click();
}

for (const version of ["v1", "v2"]) {
  test(`ACP ${version} cancels a session import and allows a retry`, async ({ workspace }) => {
    const log = join(workspace.dir, "import.jsonl");
    const page = await workspace.open("capabilities.ts", {
      TUKI_TEST_PROVIDER_ACP: version,
      TUKI_TEST_IMPORT_LOG: log,
    });
    await startAgent(page);
    await browse(page);
    await writeFile(log + ".hold", "");
    const history = page.getByText("Recovered transcript", { exact: true });
    try {
      await saved(page)
        .getByRole("button", { name: /^Saved/ })
        .click();
      await expect.poll(() => readFile(log, "utf8").catch(() => "")).toContain("session/resume");
      await page.getByRole("button", { name: "Cancel import" }).click();
      await expect(page.getByText("Session disconnected.", { exact: true })).toBeVisible();
      await expect(history).toHaveCount(0);
      await startAgent(page);
      // A resume-only agent reconnects normally. A replay agent still has a pending import.
      await expect(
        page.getByRole("button", {
          name: version === "v2" ? "Cancel import" : "Stop",
          exact: true,
        }),
      ).toBeVisible();
    } finally {
      await unlink(log + ".hold");
    }
    await expect(page.getByRole("button", { name: /^Select model,/ })).toHaveAccessibleName(
      "Select model, Claude Code, Resumed",
    );
    await expect(history).toHaveCount(version === "v2" ? 1 : 0);
    await expect(page.locator(".message-meta time")).toHaveCount(0);
  });

  for (const client of ["Electron", "web"]) {
    test(`ACP ${version} opens the selected saved session from ${client}`, async ({
      page: web,
      workspace,
    }) => {
      const log = join(workspace.dir, "import.jsonl");
      const desktop = await workspace.open("capabilities.ts", {
        TUKI_TEST_PROVIDER_ACP: version,
        TUKI_TEST_IMPORT_LOG: log,
      });
      const [page, observer] = client === "Electron" ? [desktop, web] : [web, desktop];
      await startAgent(desktop);
      await browse(page);
      const open = saved(page).getByRole("button", { name: /^Saved/ });
      await expect(open).toHaveAttribute(
        "title",
        version === "v1" ? "Resume without history" : "Load conversation",
      );
      await expect(dialog(observer)).toBeVisible();
      await writeFile(log + ".hold", "");
      await open.click();
      for (const viewer of [page, observer]) await expect(dialog(viewer)).toHaveCount(0);
      try {
        await expect(page.getByText("Importing conversation…", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Cancel import" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
        await expect(page.getByText("Recovered transcript", { exact: true })).toHaveCount(0);
      } finally {
        await unlink(log + ".hold");
      }
      const picker = (viewer: Page) => viewer.getByRole("button", { name: /^Select model,/ });
      await expect(picker(page)).toHaveAccessibleName("Select model, Claude Code, Resumed");
      await expect(picker(observer)).toHaveAccessibleName("Select model, Claude Code");
      const history = page.getByText("Recovered transcript", { exact: true });
      await expect(history).toHaveCount(version === "v2" ? 1 : 0);
      await expect(page.locator(".message-meta time")).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole("banner").getByText("Saved", { exact: true })).toBeVisible();
      await expect(history).toHaveCount(version === "v2" ? 1 : 0);
      await expect(page.locator(".message-meta time")).toHaveCount(0);
      await browse(observer);
      await expect(saved(observer)).toContainText("Already in Tuki");
      await saved(observer)
        .getByRole("button", { name: /^Saved/ })
        .click();
      await expect(observer.getByRole("banner").getByText("Saved", { exact: true })).toBeVisible();
      expect(JSON.parse(await readFile(log, "utf8"))).toEqual({
        version,
        method: "session/resume",
        sessionId: "previous",
        ...(version === "v2" ? { replayFrom: { type: "start" } } : {}),
      });
    });

    test(`ACP ${version} session changes survive a fresh agent list after deleting from ${client}`, async ({
      page: web,
      workspace,
    }) => {
      const log = join(workspace.dir, "sessions.jsonl");
      const desktop = await workspace.open("capabilities.ts", {
        TUKI_TEST_PROVIDER_ACP: version,
        TUKI_TEST_SESSION_LOG: log,
      });
      const viewers: [Page, Page] = client === "Electron" ? [desktop, web] : [web, desktop];
      const [first, second] = viewers;
      const writes = async () =>
        (await readFile(log, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      const expected = (method: string) => ({ version, method, params: { sessionId: "previous" } });
      type SessionState = "active" | "archived" | "deleted";
      async function check(state: SessionState) {
        for (const page of viewers) {
          const neighbor = row(page, /^Neighbor/);
          await expect(
            neighbor.getByRole("button", { name: "Archive on agent", exact: true }),
          ).toBeVisible();
          if (state === "deleted") await expect(saved(page)).toHaveCount(0);
          else
            await expect(
              button(page, state === "archived" ? "Unarchive on agent" : "Archive on agent"),
            ).toBeVisible();
        }
      }
      async function refresh(page: Page, state: SessionState) {
        await dialog(page).getByRole("button", { name: "Close" }).click();
        for (const viewer of viewers) await expect(dialog(viewer)).toHaveCount(0);
        await browse(page);
        await check(state);
      }

      await startAgent(desktop);
      await browse(first);
      await check("active");
      await button(first, "Archive on agent").click();
      await check("archived");
      await refresh(second, "archived");
      await button(second, "Unarchive on agent").click();
      await check("active");
      await refresh(first, "active");

      for (const page of viewers) {
        await button(page, "Delete").click();
        await expect(button(page, "Permanently delete from agent")).toBeVisible();
        await button(page, "Cancel").click();
        await expect(button(page, "Delete")).toBeVisible();
        await refresh(page, "active");
      }
      const changes = [expected("session/archive"), expected("session/unarchive")];
      expect(await writes()).toEqual(changes);
      await row(first, /^Neighbor/)
        .getByRole("button", { name: "Details" })
        .click();
      for (const page of viewers)
        await expect(dialog(page).locator("strong")).toHaveText("Neighbor");
      await button(first, "Delete").click();
      await button(first, "Permanently delete from agent").click();
      await check("deleted");
      for (const page of viewers)
        await expect(dialog(page).locator("strong")).toHaveText("Neighbor");
      await refresh(second, "deleted");
      expect(await writes()).toEqual([...changes, expected("session/delete")]);
    });
  }
}
