import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";

async function importHistory(page: Page, project: string) {
  await page.evaluate(async (root) => {
    const id = crypto.randomUUID();
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("tuki", 10);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore("threads", { keyPath: "id" });
        db.createObjectStore("entries", { keyPath: ["threadId", "position"] }).createIndex(
          "threadId",
          "threadId",
        );
        db.createObjectStore("usage", { keyPath: "id" }).createIndex("threadId", "threadId");
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(["threads", "entries"], "readwrite");
      tx.objectStore("threads").put({
        id,
        workspace: root,
        provider: "claude",
        title: "Before migration",
        updated: Date.now(),
        draft: "Old draft",
      });
      tx.objectStore("entries").put({
        threadId: id,
        type: "agent",
        position: 0,
        time: Date.now(),
        text: "From IndexedDB",
      });
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    localStorage.setItem("lastThread", id);
    localStorage.setItem("tuki.preferences", JSON.stringify({ state: { sendKey: "mod-enter" } }));
  }, project);
  await page.reload();
}

test("importing history from another project preserves the chosen conversation", async ({
  desktop: { page, root, prompt },
}) => {
  const selected = await page.evaluate(() => sessionStorage.getItem("lastThread"));
  await importHistory(page, join(root, "Removed project"));
  const imported = page
    .getByRole("navigation", { name: "Projects" })
    .getByText("Before migration", { exact: true });
  await expect(imported).toBeVisible();
  await expect(prompt()).toHaveValue("");
  expect(await page.evaluate(() => sessionStorage.getItem("lastThread"))).toBe(selected);
  await imported.click();
  await expect(page.getByText("From IndexedDB")).toHaveCount(1);
});

test("legacy desktop history is imported once and server edits survive a reload", async ({
  desktop: { page, workspace, prompt },
}) => {
  await importHistory(page, workspace);
  await expect(prompt()).toHaveValue("Old draft");
  await expect(page.getByText("From IndexedDB")).toHaveCount(1);
  await prompt().fill("Server draft");
  await prompt().press("Enter");
  await expect(prompt()).toHaveValue("Server draft\n");
  await page.evaluate(() => window.tuki.projects());
  await page.reload();
  await expect(prompt()).toHaveValue("Server draft\n");
  await expect(page.getByText("From IndexedDB")).toHaveCount(1);
});
