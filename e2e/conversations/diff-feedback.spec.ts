import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

for (const client of ["Electron", "web"]) {
  test(`${client} checks local diff comments before adding them to the shared draft`, async ({
    workspace,
    page: web,
  }) => {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: workspace.dir, windowsHide: true, encoding: "utf8" });
    const route = join(workspace.dir, "routes.txt");
    const guide = join(workspace.dir, "guide.txt");
    git("init", "-q");
    await writeFile(route, "Home\nLake\n");
    await writeFile(guide, "Park\n");
    git("add", "routes.txt", "guide.txt");
    await writeFile(route, "Home\nGarden\n");
    const held = Promise.withResolvers<() => void>();
    const edited = Promise.withResolvers<void>();
    if (client === "web") {
      // Stop the first write on the wire, after the last file check. The server
      // must reject it if the other viewer changes the shared draft first.
      await web.routeWebSocket("**/*", (socket) => {
        const server = socket.connectToServer();
        let intercepted = false;
        socket.onMessage((message) => {
          if (!intercepted && message.includes("Add directions.")) {
            intercepted = true;
            held.resolve(() => server.send(message));
          } else server.send(message);
        });
        server.onMessage((message) => {
          socket.send(message);
          if (message.includes("Also: ")) edited.resolve();
        });
      });
    }
    const desktop = await workspace.open(peer);
    const [page, other] = client === "Electron" ? [desktop, web] : [web, desktop];
    await startAgent(page);
    await message(page).fill("Check both paths.");
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: "outline.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Outline"),
    });
    const file = (target: Page) => button(target, "Remove attachment, outline.txt");
    await expect(file(other)).toBeVisible();
    await page.keyboard.press("Control+Shift+g");
    const panel = page.getByRole("region", { name: "Git changes" });
    const menu = panel.getByRole("button", { name: "File actions for guide.txt", exact: true });
    await menu.click();
    await expect(page.getByRole("menu").getByText("Working copy")).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Download", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await panel.getByRole("button", { name: /M routes.txt/ }).click();
    await expect(page.locator(".cm-lineNumbers")).toHaveText(/122$/);
    await expect(page.locator(".cm-line.tok-inserted")).toHaveText("+Garden");
    await expect(page.locator(".cm-line.tok-deleted")).toHaveText("-Lake");
    await expect(page.locator(".cm-content")).toHaveCSS("font-variant-ligatures", "none");
    const removed = button(page, "Comment on removed line 2");
    await removed.press("Enter");
    await button(page, "Cancel").click();
    await expect(removed).toBeFocused();
    await expect(button(page, "Review comments (1)")).toHaveCount(0);
    async function comment(line: string, text: string) {
      await button(page, "Comment on " + line).click();
      await page.getByRole("dialog").getByLabel("Comment").fill(text);
      await button(page, "Add comment").click();
    }
    const editor = page.locator(".cm-content");
    await expect(editor).not.toContainText("diff --git");
    await button(page, "Show Git headers").click();
    await expect(editor).toContainText("diff --git");
    await button(page, "Hide Git headers").click();
    await removed.click();
    const note = page.getByLabel("Comment", { exact: true });
    await note.fill("Keep it.");
    await note.press("Escape");
    await button(page, "Keep editing").click();
    await expect(note).toHaveValue("Keep it.");
    await note.press("Control+Enter");
    await expect(removed).toHaveAttribute("aria-description", "1 comment");
    const canLeave = () =>
      web.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    expect(await canLeave()).toBe(page !== web);
    await button(page, "Review comments (1)").click();
    await button(page, "Edit comment 1 on routes.txt removed line 2").click();
    await note.fill("Discard this edit.");
    await button(page, "Cancel").click();
    await button(page, "Discard changes").click();
    await expect(page.getByRole("dialog")).toContainText("Keep it.");
    await expect(button(page, "Edit comment 1 on routes.txt removed line 2")).toBeFocused();
    await button(page, "Edit comment 1 on routes.txt removed line 2").click();
    await note.fill("Keep the old route.");
    await note.press("Meta+Enter");
    await expect(page.getByRole("dialog")).toContainText("Keep the old route.");
    await button(page, "Back").click();
    await button(page, "Go back").click();
    await panel.getByText("guide.txt", { exact: true }).click();
    await comment("added line 1", "Add directions.");
    await button(page, "Review comments (2)").click();
    await writeFile(route, "Home\nMeadow\n");
    await message(other).press("End");
    await message(other).pressSequentially(" Updated.");
    await expect(page.locator("#prompt")).toHaveValue(/Updated\./);
    await button(page, "Add to draft").click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText("out of date");
    await expect(message(other)).not.toHaveValue(/Keep the old route/);
    await button(page, "Remove comment 1 on routes.txt removed line 2").click();
    await button(page, "Remove comment").click();
    await button(page, "Back").click();
    await button(page, "Go back").click();
    await panel.getByRole("button", { name: /M routes.txt/ }).click();
    await comment("removed line 2", "Check the alias.");
    await button(page, "Review comments (2)").click();
    if (page === web) {
      await button(web, "Add to draft").click();
      const release = await held.promise;
      await message(other).press("Home");
      await message(other).pressSequentially("Also: ");
      await edited.promise;
      release();
      await expect(button(web, "Checking…")).toHaveCount(0);
      const dialog = web.getByRole("dialog");
      expect(await dialog.count()).toBe(1);
      await expect(dialog.getByRole("alert")).toContainText("Check your draft");
      await expect(dialog.getByText("Add directions.")).toBeVisible();
      await expect(dialog.getByText("Check the alias.")).toBeVisible();
      expect(await canLeave()).toBe(false);
      await expect(message(other)).toHaveValue(/^Also: /);
      await expect(message(other)).not.toHaveValue(/Add directions/);
    }
    await button(page, "Add to draft").click();
    for (const target of [page, other]) {
      await expect(message(target)).toHaveValue(
        /Check both paths\.[\s\S]*Updated\.\n\nguide.txt:1 \(staged, added\)\n> \+Park\nAdd directions\.\n\nroutes.txt:2 \(working, removed\)\n> -Lake\nCheck the alias\./,
      );
      await expect(file(target)).toBeVisible();
      if (page === web) await expect(message(target)).toHaveValue(/^Also: /);
      await expect(target.locator(".message.user")).toHaveCount(0);
    }
    await expect(button(page, "Review comments (2)")).toHaveCount(0);
    expect(await canLeave()).toBe(true);
    await button(page, "Send message").click();
    await expect(other.locator(".message.user")).toHaveCount(1);
    await expect(
      other.locator(".message.agent").filter({ hasText: "Add directions." }),
    ).toContainText("Check the alias.");
    expect(git("show", ":routes.txt").trim()).toBe("Home\nLake");
  });
}
