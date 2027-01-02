import { expect } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { resizeWorkspaceWindow } from "../fixtures/desktop-window.ts";
import { test } from "../fixtures/scripted-workspace.ts";

async function previewFile(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Open HTML", exact: true }).click();
  await page.getByRole("button", { name: /^Offline preview/ }).click();
}

for (const client of ["desktop", "web"]) {
  test(
    client + " middle-click closes file and browser tabs and protects unsaved HTML",
    async ({ workspace, page }) => {
      for (const name of ["Fern", "Rose"])
        writeFileSync(join(workspace.dir, name + ".html"), "<h1>" + name + "</h1>");
      const desktop = await workspace.open(
        peer,
        client === "web" ? { TUKI_BROWSER_HOST: "headless" } : {},
      );
      const p = client === "web" ? page : desktop;
      const button = (name: string) => p.getByRole("button", { name, exact: true });
      await button("Files").click();
      await p.getByTitle("Fern.html", { exact: true }).click();
      await previewFile(p);
      await expect(p.locator(".panel-tab[data-page]")).toHaveText("Fern.html");
      await p.getByRole("tab", { name: "Files" }).click();
      await button("Browse files").click();
      await p.getByTitle("Rose.html", { exact: true }).click();
      const fern = button("File tab Fern.html");
      const rose = button("File tab Rose.html");
      await fern.click({ button: "middle" });
      await expect(fern).toHaveCount(0);
      await expect(rose).toHaveAttribute("aria-pressed", "true");
      await previewFile(p);
      const pages = p.locator(".panel-tab[data-page]");
      await expect(pages).toHaveCount(2);
      await button("HTML source").click();
      const source = p.getByRole("textbox", { name: "HTML source" });
      await expect(source).toHaveValue("<h1>Rose</h1>");
      await source.fill("Unsaved rose");
      await pages.first().click({ button: "middle" });
      await expect(pages).toHaveCount(1);
      await expect(source).toHaveValue("Unsaved rose");
      await expect(source).toBeFocused();
      await pages.click({ button: "middle" });
      await button("Keep editing").click();
      await expect(source).toHaveValue("Unsaved rose");
      await pages.click({ button: "middle" });
      await button("Discard changes").click();
      await expect(pages).toHaveCount(0);
      await expect(p.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
      await rose.click({ button: "middle" });
      await expect(rose).toHaveCount(0);
      await expect(p.getByTitle("Rose.html", { exact: true })).toBeVisible();
    },
  );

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
      const resize = (width: number) =>
        p === desktop
          ? resizeWorkspaceWindow(workspace.application, p, width, 800)
          : page.setViewportSize({ width, height: 800 });
      await resize(1280);
      const click = (name: string) => p.getByRole("button", { name, exact: true }).click();
      await click("Files");
      await p.getByTitle(file, { exact: true }).click();
      await previewFile(p);
      const tabs = p.locator(".panel-tab[data-page]");
      await expect(tabs).toHaveCount(1);
      await click("Files");
      await previewFile(p);
      await expect(p.locator(".bp-stage")).toBeVisible();
      await expect(tabs).toHaveCount(1);
      for (let i = 2; i <= 5; i++) {
        writeFileSync(path, html + "<p>Edition " + i + "</p>");
        await click("Files");
        await expect(p.getByLabel("File contents", { exact: true })).toContainText("Edition " + i);
        await previewFile(p);
        await expect(tabs).toHaveCount(i);
      }
      const active = p.locator(".panel-tab[data-page][aria-selected=true]");
      await expect(active).toHaveAccessibleName(/5/);
      await click("Save before");
      await expect(p.getByRole("button", { name: "Compare with current" })).toBeEnabled();
      for (const width of [1280, 1024]) {
        await resize(width);
        await expect
          .poll(() =>
            active.evaluate((el) => {
              const tab = el.getBoundingClientRect(),
                strip = el.closest(".panel-tabs")!.getBoundingClientRect();
              return tab.left >= strip.left - 1 && tab.right <= strip.right + 1;
            }),
          )
          .toBe(true);
      }
      writeFileSync(path, html);
      await click("Files");
      await previewFile(p);
      await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
      await expect(tabs).toHaveCount(5);
      await tabs.last().click();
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
      await previewFile(p);
      await click("Save before");
      await expect(p.getByRole("button", { name: "Compare with current" })).toBeEnabled();
      await click("Files");
      await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeCloseTo(1700, 0);
      await click("Browser");
      await expect(p.getByRole("button", { name: "Compare with current" })).toBeEnabled();
      expect(await p.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
        /Seedling 200|iVBORw0KGgo/,
      );
      writeFileSync(path, body.replaceAll("Seedling", "Flower"));
      let restored = page;
      if (client === "desktop") {
        await expect
          .poll(() =>
            p.evaluate(() => {
              const key = sessionStorage.getItem("lastThread")!;
              return JSON.parse(localStorage.getItem("panelTabs") ?? "{}")[key]?.active;
            }),
          )
          .toBe("browser");
        await p.evaluate(() => {
          const key = sessionStorage.getItem("lastThread")!;
          const layouts = JSON.parse(localStorage.getItem("panelTabs")!);
          layouts[key].tabs.push("terminal");
          localStorage.setItem("panelTabs", JSON.stringify(layouts));
        });
        await workspace.application.evaluate(({ session }) =>
          session.defaultSession.flushStorageData(),
        );
        await workspace.close();
        restored = await workspace.open(peer);
      } else {
        await page.reload();
      }
      await expect(
        restored.getByRole("tab", { name: client === "desktop" ? "New page" : /spring.html/ }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(restored.locator(".tuki-browser")).toBeVisible();
      if (client === "desktop") {
        await expect(restored.getByRole("tab", { name: "Terminal" })).toHaveCount(0);
        await expect(restored.locator(".panel-tab[data-page]")).toHaveCount(0);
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
        .toBeCloseTo(1700, 0);
      await expect(restored.getByLabel("File contents", { exact: true })).toContainText("Flower");
      await previewFile(restored);
      await expect(restored.locator(".panel-tab[data-page]")).toHaveCount(
        client === "desktop" ? 1 : 2,
      );
      await restored.getByRole("button", { name: "Save before" }).click();
      await expect(restored.getByRole("button", { name: "Compare with current" })).toBeEnabled();
      await restored
        .getByRole("button", { name: /Close .*spring.html tab/ })
        .last()
        .click();
      await expect(restored.locator(".panel-tab[data-page]")).toHaveCount(
        client === "desktop" ? 0 : 1,
      );
      if (client === "desktop") await previewFile(restored);
      await expect(restored.getByRole("button", { name: "Save before" })).toBeEnabled();
    },
  );
}

test("desktop keeps the current conversation when limiting saved layouts", async ({
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await desktop.getByRole("button", { name: "Files", exact: true }).click();
  await expect(desktop.locator(".ws-panel")).toBeVisible();
  const selected = await desktop.evaluate(() => {
    const id = sessionStorage.getItem("lastThread")!;
    const layouts: Record<string, unknown> = { [id]: { tabs: ["files"], active: "files" } };
    for (let i = 0; i < 100; i++) layouts["older-" + i] = { tabs: ["details"] };
    sessionStorage.setItem("panelTabs", JSON.stringify(layouts));
    return id;
  });
  await desktop.reload();
  await expect(desktop.locator(".ws-panel")).toBeVisible();
  await desktop.getByRole("button", { name: "Browser", exact: true }).click();
  await expect(desktop.locator(".tuki-browser")).toBeVisible();
  const layouts = await desktop.evaluate(() => JSON.parse(localStorage.getItem("panelTabs")!));
  expect(Object.keys(layouts)).toHaveLength(100);
  expect(layouts[selected]?.active).toBe("browser");
  await workspace.close();
  const restored = await workspace.open(peer);
  await expect(restored.locator(".tuki-browser")).toBeVisible();
});

test("a reload keeps the Terminal tab inactive until it is requested", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await expect(page.locator(".ws-panel")).toBeVisible();
  await page.evaluate(() => {
    const id = sessionStorage.getItem("lastThread")!;
    sessionStorage.setItem(
      "panelTabs",
      JSON.stringify({ [id]: { tabs: ["files", "terminal"], active: "terminal" } }),
    );
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Open thread sidebar" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Terminal" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
});
