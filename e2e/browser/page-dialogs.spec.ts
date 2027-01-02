import { expect, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

for (const mode of ["desktop", "headless"]) {
  for (const scenario of ["messages", "unsaved changes"]) {
    test(`${mode} lets a person answer page ${scenario} without blocking chat`, async ({
      workspace,
      page: web,
    }) => {
      const observed: string[] = [];
      const site = createServer((req, res) => {
        const path = req.url!;
        observed.push(path);
        res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
        res.end(
          path === "/next"
            ? "<title>Destination</title>"
            : `
          <title>Workshop</title><body style="background:#187435">
          <script>
          if (location.pathname === "/messages") {
            alert("Check the order.");
            const agreed = confirm("Continue?");
            const value = prompt("Your name", "Guest");
            fetch("/reply/" + agreed + "/" + value);
          } else if (location.pathname === "/again") {
            for (let i = 0; i < 6; i++) alert("Another message");
          } else {
            onclick = () => {
              onbeforeunload = e => { e.preventDefault(); e.returnValue = ""; };
              fetch("/edited");
            };
          }
          </script>`,
        );
      });
      site.listen(0, "127.0.0.1");
      await once(site, "listening");
      const origin = "http://127.0.0.1:" + (site.address() as AddressInfo).port;
      try {
        const desktop = await workspace.open(peer, { TUKI_BROWSER_HOST: mode });
        const page = mode === "desktop" ? desktop : web;
        const visit = async (path: string) => {
          const field = page.getByLabel("Browser address");
          await field.fill(origin + path);
          await field.press("Enter");
        };
        const dialog = page.getByRole("dialog", { name: "Website message" });
        const answer = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
        const chat = (p: Page) => p.getByRole("textbox", { name: "Message", exact: true });
        if (scenario === "messages") {
          await chat(page).fill("Check the order");
          await chat(page).press("Enter");
          await expect(page.locator(".message.agent").last()).toContainText(
            "Received: Check the order",
          );
          await page.getByRole("button", { name: "New thread in No Project" }).click();
          await expect(page.locator(".crumb strong")).toHaveText("New thread");
        }
        await page.keyboard.press("Control+t");
        if (scenario === "messages") {
          await visit("/messages");
          await expect(dialog).toContainText(origin);
          await expect(dialog).toContainText("Check the order.");
          await chat(page).fill("Keep this draft");
          await page.keyboard.down("Control");
          await page.keyboard.press("Tab");
          await expect(page.getByRole("status", { name: "Recent threads" })).toContainText(
            "Check the order",
          );
          await page.keyboard.press("Escape");
          await page.keyboard.up("Control");
          await expect(dialog).toContainText("Check the order.");
          const other = page === desktop ? web : desktop;
          await other.keyboard.press("Control+Shift+b");
          const second = other.getByRole("dialog", { name: "Website message" });
          await expect(second).toContainText("Check the order.");
          await second.getByRole("button", { name: "OK" }).click();
          await expect(dialog).toContainText("Continue?");
          await answer("Cancel");
          await expect(dialog).toContainText("Your name");
          const input = dialog.getByRole("textbox");
          await expect(input).toHaveValue("Guest");
          await input.fill("Rowan");
          await answer("OK");
          await expect.poll(() => observed).toContain("/reply/false/Rowan");
          await expect(chat(page)).toHaveValue("Keep this draft");
          await expect(second).toHaveCount(0);
          await visit("/again");
          await expect(dialog).toContainText("Another message");
          await page.locator(".panel-tab-close button").click();
          await expect(page.getByRole("tab")).toHaveCount(0);
          await expect(chat(page)).toHaveValue("Keep this draft");
        } else {
          await visit("/edit");
          await expect(page.getByRole("tab", { name: "Workshop", exact: true })).toBeVisible();
          if (page === desktop) {
            await workspace.application.evaluate(({ BrowserWindow, WebContentsView }) => {
              const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
                c.getVisible(),
              );
              if (!(view instanceof WebContentsView)) throw Error("No visible page");
              for (const type of ["mouseDown", "mouseUp"] as const)
                view.webContents.sendInputEvent({
                  type,
                  x: 50,
                  y: 50,
                  button: "left",
                  clickCount: 1,
                });
            });
          } else {
            const canvas = web.locator(".bp-stream canvas");
            await expect
              .poll(() =>
                canvas.evaluate(
                  (el: HTMLCanvasElement) =>
                    el.getContext("2d")!.getImageData(50, 50, 1, 1).data[1],
                ),
              )
              .toBeGreaterThan(85);
            await canvas.click({ delay: 100, position: { x: 50, y: 50 } });
          }
          await expect.poll(() => observed).toContain("/edited");
          await page.getByRole("button", { name: "Reload", exact: true }).click();
          await expect(dialog).toContainText("Unsaved changes");
          await answer("Stay");
          await expect(dialog).toHaveCount(0);
          await visit("/next");
          await expect(dialog).toContainText("Unsaved changes");
          await answer("Stay");
          await expect(dialog).toHaveCount(0);
          await expect(page.getByText("Page unavailable")).toHaveCount(0);
          await expect(page.getByLabel("Browser address")).toHaveValue(origin + "/edit");
          await page.getByRole("button", { name: "Close Workshop tab", exact: true }).click();
          await expect(dialog).toContainText("Unsaved changes");
          await answer("Stay");
          await expect(dialog).toHaveCount(0);
          const history = page.getByRole("button", { name: "History", exact: true });
          await history.click();
          await expect(page.getByRole("button", { name: origin + "/edit" })).toBeVisible();
          await expect(page.getByRole("button", { name: "Reopen closed tab" })).toBeDisabled();
          await history.click();
          await page
            .getByRole("tab", { name: "Workshop", exact: true })
            .click({ button: "middle" });
          await expect(dialog).toContainText("Unsaved changes");
          await answer("Stay");
          await expect(dialog).toHaveCount(0);
          await expect(page.getByLabel("Browser address")).toHaveValue(origin + "/edit");
          await visit("/next");
          await expect(dialog).toContainText("Unsaved changes");
          await answer("Leave");
          await expect(page.getByRole("tab", { name: "Destination", exact: true })).toBeVisible();
          expect(observed.filter((p) => p === "/edit")).toHaveLength(1);
          expect(observed.filter((p) => p === "/next")).toHaveLength(1);
          await page.getByRole("button", { name: "Close Destination tab", exact: true }).click();
          await expect(page.getByRole("tab", { name: "Destination", exact: true })).toHaveCount(0);
        }
      } finally {
        site.close();
        site.closeAllConnections();
      }
    });
  }
}
