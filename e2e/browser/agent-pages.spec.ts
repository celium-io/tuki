import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

async function localPage(check: (url: string, loads: string[]) => Promise<void>) {
  const loads: string[] = [];
  const site = createServer((request, response) => {
    loads.push(request.url!);
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<title>Walking trails</title><p>Blue trail</p>");
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  try {
    await check("http://127.0.0.1:" + (site.address() as AddressInfo).port + "/map", loads);
  } finally {
    site.close();
    site.closeAllConnections();
  }
}

async function send(page: Page, text: string) {
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill(text);
  await prompt.press("Enter");
}

for (const mode of ["native", "headless"]) {
  test(`Stop releases a pending ${mode} browser wait and keeps the agent connected`, async ({
    workspace,
  }) => {
    const desktop = await workspace.open(peer, { TUKI_BROWSER_HOST: mode });
    await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
    const control = desktop.getByLabel("Browser control for this session");
    await control.click();
    await expect(control).toBeChecked();
    await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
    await localPage(async (url) => {
      await send(desktop, "wait on page " + url);
      await expect(desktop.getByText("Waiting for the page", { exact: true })).toBeVisible();
      await desktop.keyboard.press("Control+Shift+b");
      await expect(desktop.getByRole("tab", { name: /Walking trails/ })).toBeVisible();
      await desktop.getByRole("button", { name: "History", exact: true }).click();
      await expect(desktop.getByText("No browsing history")).toBeVisible();
      await expect(desktop.getByRole("button", { name: "Reopen closed tab" })).toBeDisabled();
      await desktop.getByRole("button", { name: "History", exact: true }).click();
      const stop = desktop.getByRole("button", { name: "Stop", exact: true });
      await stop.click();
      await expect(stop).toBeHidden({ timeout: 4000 });
      await send(desktop, "check interrupted page");
      await expect(desktop.getByText("Same session and page")).toBeVisible();
    });
  });
}

test("the first agent tab leaves an empty panel draft alone", async ({ workspace }) => {
  const desktop = await workspace.open(peer);
  await desktop.keyboard.press("Control+Shift+b");
  const address = desktop.getByLabel("Browser address");
  await address.fill("localhost:1234/draft");
  await send(desktop, "visual");
  await expect(desktop.getByRole("tab", { name: "Build report", exact: true })).toBeVisible();
  await expect(address).toHaveValue("localhost:1234/draft");
});

for (const viewer of ["desktop", "web"]) {
  test(`visual links in ${viewer} keep edits and require a separate click to open`, async ({
    workspace,
    page: web,
  }) => {
    const desktop = await workspace.open(peer);
    const page = viewer === "web" ? web : desktop;
    await localPage(async (url, loads) => {
      await send(desktop, "linked visual " + url);
      const card = page.locator(".inline-visual");
      const frame = card.frameLocator('iframe[title="Trail preview"]');
      const note = frame.getByLabel("Note");
      await note.fill("Keep this");
      await frame.getByText("Map").click();
      await expect(note).toHaveValue("Keep this");
      await frame.getByText("Local file").click();
      await expect(note).toHaveValue("Keep this");
      await frame.getByText("Trail").click();
      await expect(note).toHaveValue("Keep this");
      const link = card.getByRole("link", { name: url, exact: true });
      await expect(link).toBeVisible();
      await expect(page.getByLabel("Browser address")).toHaveCount(0);
      expect(loads).toEqual([]);
      await link.click();
      await expect(page.getByLabel("Browser address")).toHaveValue(url);
      await expect.poll(() => loads.includes("/map")).toBe(true);
      await expect(note).toHaveValue("Keep this");
    });
  });
}
