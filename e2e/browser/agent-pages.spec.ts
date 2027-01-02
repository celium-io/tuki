import { once } from "node:events";
import { basename, join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

async function localPage(check: (url: string, loads: string[]) => Promise<void>) {
  const loads: string[] = [];
  const site = createServer((request, response) => {
    loads.push(request.url!);
    if (request.url === "/trail") {
      response.writeHead(200, { "Content-Disposition": "attachment; filename=trail.txt" });
      response.end("blue path");
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end('<title>Walking trails</title><p>Blue trail</p><a href="/trail">Map</a>');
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

test("agent download requires approval and only writes a fresh project file", async ({
  workspace,
}) => {
  const page = await workspace.open(peer, { TUKI_BROWSER_HOST: "headless" });
  await page.getByRole("button", { name: "Open thread sidebar" }).click();
  const control = page.getByLabel("Browser control for this session");
  if (!(await control.isChecked())) await control.click();
  await localPage(async (url, loads) => {
    await send(page, "review site " + url);
    await expect(page.getByText("Agent tab opened", { exact: true })).toBeVisible();
    await send(page, "download trail");
    const prompt = page.getByRole("group", { name: "Site permission" });
    await expect(prompt).toContainText(
      "download from " + new URL(url).origin + " to a new project file",
    );
    expect(loads).not.toContain("/trail");
    await prompt.getByRole("button", { name: "Decline" }).click();
    await expect(prompt).toHaveCount(0);
    await expect(page.locator(".message.agent").last()).toContainText(
      /declined|denied|not approved/i,
    );
    expect(loads).not.toContain("/trail");
    await send(page, "download trail");
    await prompt.getByRole("button", { name: "Allow once" }).click();
    await expect(page.getByText(/Saved trail download-/)).toBeVisible();
    const files = readdirSync(workspace.dir).filter((f) => f.endsWith(".download"));
    expect(files).toHaveLength(1);
    const path = join(workspace.dir, files[0]!);
    expect(readFileSync(path, "utf8")).toBe("blue path");
    if (process.platform === "win32")
      expect(readFileSync(path + ":Zone.Identifier", "utf8")).toContain("ZoneId=3");
    expect(loads.filter((p) => p === "/trail")).toHaveLength(1);
  });
});

test("revoking a site in a second viewer blocks the next read of the same tab", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer, { TUKI_BROWSER_HOST: "headless" });
  await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
  const control = desktop.getByLabel("Browser control for this session");
  if (!(await control.isChecked())) await control.click();
  await expect(control).toBeChecked();
  await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
  await localPage(async (url, loads) => {
    const address = url.replace("127.0.0.1", "trails.localhost");
    await send(desktop, "review site " + address);
    const prompt = desktop.getByRole("group", { name: "Site permission" });
    await expect(prompt).toContainText(new URL(address).origin);
    expect(loads).toEqual([]);
    await prompt.getByRole("button", { name: "Always allow in this project" }).click();
    await expect(desktop.getByText("Agent tab opened", { exact: true })).toBeVisible();
    expect(loads).toContain("/map");
    await page
      .getByRole("button", { name: "Project actions for " + basename(workspace.dir) })
      .click();
    await page.getByRole("menuitem", { name: "Project settings", exact: true }).click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    const revoke = page.getByRole("button", { name: /Revoke .*trails\.localhost/ });
    await revoke.click();
    await expect(revoke).toHaveCount(0);
    await send(desktop, "read reviewed site");
    await expect(desktop.getByText(/Site access expired or was revoked/)).toBeVisible();
  });
});

for (const mode of ["native", "headless"]) {
  test(`review each ${mode} agent redirect and frame before sending it`, async ({ workspace }) => {
    const desktop = await workspace.open(peer, { TUKI_BROWSER_HOST: mode });
    await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
    const control = desktop.getByLabel("Browser control for this session");
    if (!(await control.isChecked())) await control.click();
    await expect(control).toBeChecked();
    await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
    const site = createServer((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, {
          Location: "https://redirect.example.invalid:8443/page?token=hidden",
        });
        response.end();
      } else {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end(
          '<iframe src="https://frame.example.invalid:8443/page?token=hidden"></iframe>',
        );
      }
    });
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    try {
      for (const path of ["redirect", "frame"]) {
        await send(
          desktop,
          `review site http://127.0.0.1:${(site.address() as AddressInfo).port}/${path}`,
        );
        const approval = desktop.getByRole("group", { name: "Site permission" });
        await expect(approval).toContainText(`https://${path}.example.invalid:8443`);
        await expect(approval).not.toContainText("hidden");
        await approval.getByRole("button", { name: "Decline" }).click();
        await expect(approval).toHaveCount(0);
        await expect(desktop.getByText("Agent web access blocked", { exact: true })).toHaveCount(
          path === "redirect" ? 1 : 2,
        );
        await expect(desktop.getByRole("button", { name: "Stop", exact: true })).toBeHidden();
      }
    } finally {
      site.close();
      site.closeAllConnections();
    }
  });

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
