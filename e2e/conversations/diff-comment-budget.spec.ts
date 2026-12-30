import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

for (const client of ["Electron", "web"]) {
  test(
    client + " keeps the entire diff comment until it fits the shared draft",
    async ({ workspace, page: web }) => {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: workspace.dir, windowsHide: true });
      const route = join(workspace.dir, "routes.txt");
      git("init", "-q");
      await writeFile(route, "Home\nLake\nTrail\n");
      git("add", "routes.txt");
      await writeFile(route, "Home\nGarden\nTrail\n");
      const desktop = await workspace.open(peer);
      const [page, other] = client === "Electron" ? [desktop, web] : [web, desktop];
      await startAgent(page);
      await page.keyboard.press("Control+Shift+g");
      const panel = page.getByRole("region", { name: "Git changes" });
      await panel.getByRole("button", { name: /M routes.txt/ }).click();
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const note = page.getByRole("textbox", { name: "Comment", exact: true });
      await button("Comment on added line 2").click();
      await note.focus();
      const pasted = "A".repeat(32000) + " KEEP THE NORTH TURN";
      await page.keyboard.insertText(pasted);
      await expect(note).toHaveValue(pasted);
      await expect(note).toHaveCSS("font-kerning", "none");
      const alert = page.getByRole("dialog").getByRole("alert");
      const header = "routes.txt:2 (working, added)\n> +Garden\n";
      await expect(alert).toContainText(header.length + 20 + " bytes over");
      await expect(button("Add comment")).toBeDisabled();
      await note.press("Control+Enter");
      await expect(note).toHaveValue(pasted);
      await note.fill("Keep the turn.");
      await button("Add comment").click();

      await button("Comment on removed line 2").click();
      await note.fill("Keep this alias.");
      await button("Add comment").click();
      await button("Review comments (2)").click();
      await button("Edit comment 1 on routes.txt added line 2").click();
      const neighbor = "\n\nroutes.txt:2 (working, removed)\n> -Lake\nKeep this alias.";
      const text = "🌿".repeat(7900);
      const exact = text + "a".repeat(32000 - Buffer.byteLength(header + text + neighbor));
      await note.fill(exact);
      await note.press("End");
      await note.pressSequentially("x");
      await expect(alert).toContainText("1 byte over");
      await expect(button("Save comment")).toBeDisabled();
      await note.press("Backspace");
      await expect(button("Save comment")).toBeEnabled();
      await message(other).fill("山");
      await expect(alert).toContainText("5 bytes over");
      await expect(button("Save comment")).toBeDisabled();
      const corrected = exact.slice(0, -5);
      await note.fill(corrected);
      await note.press("Meta+Enter");
      const append = button("Add to draft");
      await expect(append).toBeEnabled();
      await message(other).fill("山!");
      await expect(alert).toContainText("1 byte over");
      await expect(append).toBeDisabled();
      await message(other).fill("山");
      await expect(append).toBeEnabled();
      await append.click();
      for (const viewer of [page, other]) {
        await expect(message(viewer)).toHaveValue("山\n\n" + header + corrected + neighbor);
        await expect(viewer.locator(".message.user")).toHaveCount(0);
      }
      await expect(button("Review comments (2)")).toHaveCount(0);
    },
  );
}
