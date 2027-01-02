import { expect, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

for (const client of ["desktop", "web"]) {
  test(
    client + " reviews a private pair and appends both PNGs to the shared draft",
    async ({ workspace, page: web }) => {
      let changed = false;
      const site = createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
        res.end(`<title>Checkout ${req.url === "/other" ? "other" : changed ? "updated" : "original"}</title>
      <style>body{margin:0;background:${changed ? "#2956a6" : "#116049"}}</style>`);
      });
      site.listen(0, "127.0.0.1");
      await once(site, "listening");
      const url = "http://127.0.0.1:" + (site.address() as AddressInfo).port + "/";
      try {
        const desktop = await workspace.open(
          peer,
          client === "web" ? { TUKI_BROWSER_HOST: "headless" } : {},
        );
        const [page, other] =
          client === "web" ? ([web, desktop] as const) : ([desktop, web] as const);
        const draft = "Keep the width fix and restore the original color.";
        const composer = (viewer: Page) =>
          viewer.getByRole("textbox", { name: "Message", exact: true });
        await composer(page).fill(draft);
        await expect(composer(other)).toHaveValue(draft);
        await page.keyboard.press("Control+t");
        const address = page.getByLabel("Browser address");
        await address.fill(url);
        await address.press("Enter");
        await expect(
          page.getByRole("tab", { name: "Checkout original", exact: true }),
        ).toBeVisible();
        await expect(other.getByLabel("Browser address")).toHaveCount(0);
        await expect(composer(other)).toBeVisible();
        await button(page, "Save before").click();
        const compare = button(page, "Compare with current");
        await expect(compare).toBeEnabled();
        for (const panel of ["Files", "Changes"]) {
          await button(page, panel).click();
          await expect(page.locator(".ws-panel")).toBeVisible();
          await page.getByRole("tab", { name: "Checkout original", exact: true }).click();
          await expect(compare).toBeEnabled();
        }
        // A second streamed viewer can take over the shared tab's viewport.
        // Save the first viewer's size before opening the other panel.
        await other.keyboard.press("Control+Shift+b");
        await expect(other.getByLabel("Browser address")).toHaveValue(url);
        await expect(button(other, "Save before")).toBeEnabled();
        await expect(page.locator(".attachment")).toHaveCount(0);
        await button(other, "Attach screenshot to draft").click();
        await expect(button(page, "Remove image, Pasted image")).toBeVisible();
        await expect(compare).toBeEnabled();
        const stage = page.locator(".bp-stage");
        const height = await stage.evaluate((node) => node.clientHeight);
        await button(page, "Use phone width").click();
        await compare.click();
        await expect(page.locator(".bp-error")).toContainText("scroll position");
        await expect(button(page, "Attach both")).toHaveCount(0);
        expect(await stage.evaluate((node) => node.clientHeight)).toBe(height);
        await button(page, "Use full width").click();
        if (client === "web") {
          // The toolbar can switch before the stream paints the restored viewport.
          // Navigating during that resize can stall the next screenshot.
          const canvas = page.locator(".bp-stream canvas");
          const width = await canvas.evaluate((node) =>
            Math.round(node.clientWidth * devicePixelRatio),
          );
          await expect(canvas).toHaveJSProperty("width", width);
        }
        await address.fill(url + "other");
        await address.press("Enter");
        await expect(page.getByRole("tab", { name: "Checkout other", exact: true })).toBeVisible();
        await expect(address).toHaveValue(url + "other");
        await compare.click();
        await expect(page.locator(".bp-error")).toContainText("scroll position");
        await expect(button(page, "Attach both")).toHaveCount(0);
        changed = true;
        await address.fill(url);
        await address.press("Enter");
        await expect(
          page.getByRole("tab", { name: "Checkout updated", exact: true }),
        ).toBeVisible();
        await compare.click();
        const attach = button(page, "Attach both");
        await expect(attach).toBeEnabled();
        await expect(button(other, "Attach both")).toHaveCount(0);
        await expect(page.locator(".attachment")).toHaveCount(1);
        const urls = await page
          .locator(".bp-pair img")
          .evaluateAll((images) => images.map((img) => img.getAttribute("src")));
        expect(urls).toHaveLength(2);
        expect(urls[0]).not.toEqual(urls[1]);
        const picture = button(page, "Preview Before screenshot");
        await picture.click();
        const viewer = page.getByRole("dialog", { name: "Before screenshot" });
        await expect(viewer.getByRole("img")).toHaveAttribute("src", urls[0]!);
        await viewer.getByRole("button", { name: "Next" }).click();
        await expect(
          page.getByRole("dialog", { name: "After screenshot" }).getByRole("img"),
        ).toHaveAttribute("src", urls[1]!);
        await page.keyboard.press("Escape");
        await expect(picture).toBeFocused();
        await expect(attach).toBeEnabled();
        await attach.click();
        for (const viewer of [page, other]) {
          await expect(viewer.locator(".attachment")).toHaveCount(3);
          await expect(composer(viewer)).toHaveValue(draft);
          await expect(button(viewer, "Remove image, Pasted image")).toBeVisible();
          for (const [index, name] of ["Before.png", "After.png"].entries()) {
            await expect(button(viewer, "Preview " + name).locator("img")).toHaveAttribute(
              "src",
              urls[index]!,
            );
          }
        }
        await button(page, "Discard before").click();
        await expect(button(page, "Save before")).toBeEnabled();
        await workspace.close();
        const reopened = await workspace.open(peer);
        await expect(composer(reopened)).toHaveValue(draft);
        await expect(reopened.locator(".attachment")).toHaveCount(3);
      } finally {
        site.close();
        site.closeAllConnections();
      }
    },
  );
}
