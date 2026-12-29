import { expect } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

for (const client of ["desktop", "web"]) {
  test(
    client + " returns to the same preview and keeps the entire selected tab in view",
    async ({ workspace, page }) => {
      const file = "spring-checklist.html";
      const path = join(workspace.dir, file);
      const html = "<h1>Spring checklist</h1>";
      writeFileSync(path, html);
      const desktop = await workspace.open(
        peer,
        client === "web" ? { TUKI_BROWSER_HOST: "headless" } : {},
      );
      const p = client === "web" ? page : desktop;
      await p.setViewportSize({ width: 1280, height: 800 });
      const click = (name: string) => p.getByRole("button", { name, exact: true }).click();
      await click("Files");
      await p.getByTitle(file, { exact: true }).click();
      await click("Preview HTML");
      const tabs = p.locator(".bp-tab");
      await expect(tabs).toHaveCount(1);
      await click("Files");
      await click("Preview HTML");
      await expect(p.locator(".bp-stage")).toBeVisible();
      await expect(tabs).toHaveCount(1);
      for (let i = 2; i <= 5; i++) {
        writeFileSync(path, html + "<p>Edition " + i + "</p>");
        await click("Files");
        await expect(p.getByLabel("File contents", { exact: true })).toContainText("Edition " + i);
        await click("Preview HTML");
        await expect(tabs).toHaveCount(i);
      }
      const active = tabs.locator('[aria-current="page"]');
      await expect(active).toHaveAccessibleName(/5/);
      await click("Save before");
      await expect(p.getByRole("button", { name: "Compare with current" })).toBeEnabled();
      for (const width of [1280, 1024]) {
        await p.setViewportSize({ width, height: 800 });
        await expect
          .poll(() =>
            p.locator(".bp-tab[data-active=true]").evaluate((el) => {
              const tab = el.getBoundingClientRect(),
                strip = el.parentElement!.getBoundingClientRect();
              return tab.left >= strip.left - 1 && tab.right <= strip.right + 1;
            }),
          )
          .toBe(true);
      }
      await click("HTML source");
      await expect(p.getByRole("textbox", { name: "HTML source" })).toHaveValue(
        html + "<p>Edition 5</p>",
      );
    },
  );

  test(
    client + " restores file locations without replaying HTML or persisting a comparison",
    async ({ workspace, page }) => {
      const file = "spring.html";
      const path = join(workspace.dir, file);
      const body = Array.from({ length: 300 }, (_, i) => "<p>Seedling " + i + "</p>").join("\n");
      writeFileSync(path, body);
      const desktop = await workspace.open(
        peer,
        client === "web" ? { TUKI_BROWSER_HOST: "headless" } : {},
      );
      const p = client === "web" ? page : desktop;
      const click = (name: string) => p.getByRole("button", { name, exact: true }).click();
      const draft = "Remember the garden";
      await p.getByRole("textbox", { name: "Message", exact: true }).fill(draft);
      await expect(
        (p === page ? desktop : page).getByRole("textbox", { name: "Message", exact: true }),
      ).toHaveValue(draft);
      await click("Files");
      await p.getByTitle(file, { exact: true }).click();
      const scroll = p.locator(".ws-editor .cm-scroller");
      await scroll.evaluate((el) => (el.scrollTop = 1700));
      await click("Preview HTML");
      await click("Save before");
      await expect(p.getByRole("button", { name: "Compare with current" })).toBeEnabled();
      await click("Files");
      await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(1500);
      await click("Browser");
      await expect(p.getByRole("button", { name: "Compare with current" })).toBeEnabled();
      expect(await p.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
        /Seedling 200|iVBORw0KGgo/,
      );
      writeFileSync(path, body.replaceAll("Seedling", "Flower"));
      if (client === "desktop") {
        await workspace.close();
        await workspace.open(peer);
      } else await page.reload();
      const restored = client === "desktop" ? await workspace.application.firstWindow() : page;
      await expect(restored.getByRole("tab", { name: "Browser" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(restored.locator(".bp-tabs")).toBeVisible();
      if (client === "desktop") {
        await expect(restored.locator(".bp-tab")).toHaveCount(0);
        await restored.getByRole("button", { name: "Review spring.html in Files" }).click();
      } else {
        await expect(restored.getByRole("button", { name: "Save before" })).toBeEnabled();
        await restored.getByRole("tab", { name: "Files" }).click();
      }
      await expect(restored.getByRole("button", { name: "File tab " + file })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect
        .poll(() => restored.locator(".ws-editor .cm-scroller").evaluate((el) => el.scrollTop))
        .toBeGreaterThan(1500);
      await expect(restored.getByLabel("File contents", { exact: true })).toContainText("Flower");
    },
  );
}
