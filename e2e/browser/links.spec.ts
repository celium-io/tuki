import { expect } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "../fixtures/scripted-workspace.ts";
import { runShellCommand } from "../fixtures/desktop.ts";
import { peer } from "@tuki/testing/paths";
import type { Native } from "@tuki/client/shared/view";

test("Ctrl+Enter completes a site name once in the browser address field", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  for (const page of [desktop, web]) {
    const destinations: string[] = [];
    await page.routeWebSocket(/\/browser\?/, (viewer) => {
      const server = viewer.connectToServer();
      viewer.onMessage((message) => {
        const { command } = JSON.parse(String(message));
        if (command.type === "navigate" || (command.type === "open" && command.url))
          destinations.push(command.url);
        else server.send(message);
      });
    });
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await page.keyboard.press("Control+t");
    const address = page.getByLabel("Browser address");
    await address.fill("example");
    await address.press("Control+Enter");
    await expect.poll(() => destinations).toEqual(["https://www.example.com/"]);
    await address.fill("example");
    await address.press("Enter");
    await expect.poll(() => destinations).toEqual(["https://www.example.com/", "https://example/"]);
  }
});

test("the browser address field rejects search text and opens a bare port locally", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  let loads = 0;
  const site = createServer((req, res) => {
    if (req.url === "/") loads++;
    res.end("<title>Local trail</title>");
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  try {
    const port = (site.address() as AddressInfo).port;
    for (const page of [desktop, web]) {
      await page.keyboard.press("Control+t");
      const address = page.getByLabel("Browser address");
      await address.fill("weather tomorrow");
      await address.press("Enter");
      await expect(address).toHaveJSProperty(
        "validationMessage",
        "Enter an HTTP or HTTPS address, for example localhost:3000.",
      );
      const previous = loads;
      await address.fill(String(port));
      await address.press("Enter");
      await expect(address).toHaveValue("http://localhost:" + port + "/");
      await expect.poll(() => loads).toBeGreaterThan(previous);
    }
  } finally {
    site.close();
  }
});

test("links use the saved browser and right-click overrides it once", async ({
  workspace,
  page: web,
}) => {
  const site = createServer((_req, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<title>Trail map</title>");
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const url = "http://127.0.0.1:" + (site.address() as AddressInfo).port + "/map?q=blue#lake";
  try {
    const desktop = await workspace.open(peer);
    const opened = await workspace.application.evaluateHandle(({ shell }) => {
      const calls: string[] = [];
      shell.openExternal = async (url) => {
        calls.push(url);
      };
      return calls;
    });
    for (const bad of [
      "file:///tmp/report",
      "javascript:alert(1)",
      "https://user@example.org",
      "https://",
    ]) {
      await expect(
        desktop.evaluate(
          (value) => (window as typeof window & { desktop: Native }).desktop.openExternal(value),
          bad,
        ),
      ).rejects.toThrow(/valid HTTP or HTTPS/);
    }
    expect(await opened.jsonValue()).toEqual([]);
    const id = crypto.randomUUID();
    await desktop.evaluate(
      async ({ id, dir, url }) => {
        const thread = {
          id,
          workspace: dir,
          title: "Trail guide",
          updated: Date.now(),
          provider: "claude",
        };
        const entries = [
          { type: "user", text: "Check " + url + "." },
          {
            type: "agent",
            text: "[Map](" + url + ") and [file](guide.md) [bad](javascript:alert)",
          },
        ].map((entry, position) => ({ ...entry, time: thread.updated, position, threadId: id }));
        await window.tuki.remote.request({
          type: "importThread",
          data: { thread, entries, usage: [] },
        });
      },
      { id, url, dir: workspace.dir },
    );
    for (const page of [desktop, web]) {
      await page.evaluate(
        (threadId) =>
          window.tuki.remote.request({
            type: "thread",
            threadId,
            action: { type: "selectThread" },
          }),
        id,
      );
      await expect(page.getByRole("link", { name: "bad" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "file" })).toBeVisible();
    }
    const map = desktop.getByRole("link", { name: "Map", exact: true });
    await web.setViewportSize({ width: 390, height: 844 });
    await map.click();
    await expect(desktop.getByLabel("Browser address")).toHaveValue(url);
    await expect(desktop.getByRole("button", { name: "Trail map", exact: true })).toBeVisible();
    await expect(web.getByLabel("Browser address")).toHaveCount(0);
    await expect(web.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await web.keyboard.press("Control+Shift+b");
    await expect(web.getByLabel("Browser address")).toHaveValue(url);
    await web.getByRole("button", { name: "Hide browser" }).click();
    await web.setViewportSize({ width: 1280, height: 720 });
    await desktop.getByRole("button", { name: "Hide browser" }).click();
    await map.click({ button: "right" });
    await desktop.getByRole("menuitem", { name: "Open in external browser" }).click();
    await expect.poll(() => opened.jsonValue()).toEqual([url]);
    await desktop.keyboard.press("Control+Comma");
    const setting = desktop.getByRole("group", { name: "Open web links in" });
    const sidebar = setting.getByRole("button", { name: "Sidebar browser" });
    const external = setting.getByRole("button", { name: "External browser" });
    await expect(sidebar).toHaveAttribute("aria-pressed", "true");
    await external.click();
    await expect(sidebar).toHaveAttribute("aria-pressed", "false");
    await web.keyboard.press("Control+Comma");
    await expect(
      web.getByRole("button", { name: "External browser", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await web.keyboard.press("Escape");
    await desktop.keyboard.press("Escape");
    await desktop.reload();
    await desktop.getByRole("link", { name: url }).click();
    await expect.poll(() => opened.jsonValue()).toEqual([url, url]);
    await desktop.keyboard.press("Control+Backquote");
    const address = "https://example.org/trails";
    await runShellCommand(desktop, "echo " + address);
    const output = desktop
      .locator(".xterm-rows > div")
      .filter({ hasText: /^https:\/\/example\.org\/trails\s*$/ })
      .last();
    await expect(output).toBeVisible();
    // xterm handles input on the screen overlay above the text rows.
    const row = (await output.boundingBox())!;
    await desktop.mouse.move(row.x + 30, row.y + row.height / 2);
    await expect(desktop.locator(".xterm-cursor-pointer")).toBeVisible();
    await desktop.mouse.click(row.x + 30, row.y + row.height / 2, { button: "right" });
    await desktop.getByRole("menuitem", { name: "Open in external browser" }).click();
    await expect.poll(() => opened.jsonValue()).toEqual([url, url, address]);
    await desktop.getByRole("button", { name: "Close terminal panel" }).click();
    await map.click({ button: "right" });
    await desktop.getByRole("menuitem", { name: "Open in sidebar browser" }).click();
    await expect(desktop.getByLabel("Browser address")).toHaveValue(url);
    const popup = web.waitForEvent("popup");
    await web.getByRole("link", { name: "Map", exact: true }).click();
    const tab = await popup;
    await expect(tab).toHaveURL(url);
    expect(await tab.evaluate(() => window.opener === null)).toBe(true);
    await tab.close();
    await web.evaluate(() => window.tuki.remote.request({ type: "resetPreferences" }));
    await desktop.keyboard.press("Control+Comma");
    await expect(sidebar).toHaveAttribute("aria-pressed", "true");
    await expect(external).toHaveAttribute("aria-pressed", "false");
  } finally {
    site.close();
    site.closeAllConnections();
  }
});
