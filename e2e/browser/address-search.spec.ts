import { expect } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("the address bar only submits the search after Enter", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const requests: string[] = [];
  await page.routeWebSocket(/\/browser\?/, (viewer) => {
    const server = viewer.connectToServer();
    viewer.onMessage((message) => {
      const { id, command } = JSON.parse(message.toString());
      if (command.url) {
        requests.push(command.url);
        viewer.send(JSON.stringify({ type: "reply", id, error: "Test navigation stopped" }));
      } else server.send(message);
    });
  });
  await page.reload();
  await page.getByRole("button", { name: "Browser", exact: true }).click();
  const bar = page.getByRole("combobox", { name: "Browser address" });
  await bar.fill("garden trails");
  expect(requests).toEqual([]);
  await bar.press("Enter");
  await expect.poll(() => requests).toEqual(["https://duckduckgo.com/?q=garden+trails"]);
  await expect(bar).toHaveValue("garden trails");
});

test("address suggestions stay local, Escape preserves typing and Clear removes matches", async ({
  workspace,
}) => {
  await using site = createServer((_, res) => res.end("<title>Herbs</title>"));
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const address = site.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const url = "http://127.0.0.1:" + address.port + "/basil";
  const page = await workspace.open(peer);
  const visiblePage = () =>
    workspace.application.evaluate(({ BrowserWindow, WebContentsView }) => {
      const children = BrowserWindow.getAllWindows()[0]!.contentView.children;
      const view = children.find((child) => child.getVisible());
      if (view instanceof WebContentsView) return view.webContents.getURL();
    });
  await page.keyboard.press("Control+t");
  const bar = page.getByRole("combobox", { name: "Browser address" });
  await bar.fill(url);
  await bar.press("Enter");
  await expect(page.getByRole("tab", { name: /Herbs/ })).toBeVisible();
  await expect.poll(visiblePage).toBe(url);
  await bar.fill("basil");
  const option = page.getByRole("option", { name: url });
  await expect(option).toBeVisible();
  await bar.press("ArrowDown");
  await expect(option).toHaveAttribute("aria-selected", "true");
  await bar.press("Escape");
  await expect(bar).toHaveValue("basil");
  await expect(option).toHaveCount(0);
  await expect.poll(visiblePage).toBe(url);
  await bar.fill("basi");
  await expect(option).toBeVisible();
  await bar.press("ArrowDown");
  await bar.press("Enter");
  await expect(bar).toHaveValue(url);
  await expect.poll(visiblePage).toBe(url);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: "Clear browsing history" }).click();
  await expect(page.getByText("No browsing history")).toBeVisible();
  await bar.fill("basil");
  await expect(bar).toHaveAttribute("aria-expanded", "false");
});
