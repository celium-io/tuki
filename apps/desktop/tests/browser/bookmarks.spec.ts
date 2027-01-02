import { expect } from "@playwright/test";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "../../../../e2e/fixtures/desktop.ts";

async function listen(site: Server) {
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  return "http://127.0.0.1:" + (site.address() as AddressInfo).port;
}

test("desktop bookmarks retain a private page, cached icon and session without sharing Browser tabs", async ({
  desktop: d,
}) => {
  let loads = 0;
  await using site = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.setHeader("Set-Cookie", "visits=yes; Max-Age=86400; Path=/");
    loads++;
    res.end(`<title>Bulletin</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='8' fill='orange'/%3E%3C/svg%3E">
     <a href="/next">Next</a><input><script>document.title=localStorage.getItem('visit') || 'Bulletin'; localStorage.setItem('visit','Returning');</script>`);
  });
  const url = await listen(site);
  await using redirect = createServer((_req, res) => {
    res.writeHead(302, { Location: url + "/" });
    res.end();
  });
  const saved = await listen(redirect);
  const { button } = d;
  const inspect = () =>
    d.app.evaluate(({ BrowserWindow, WebContentsView }) => {
      const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((view) =>
        view.getVisible(),
      );
      if (!(child instanceof WebContentsView)) return null;
      const page = child.webContents;
      return {
        url: page.getURL(),
        title: page.getTitle(),
        debugger: page.debugger.isAttached(),
        id: page.id,
      };
    });
  const open = async (name: string) => {
    await button("Bookmarks").click();
    await button("Add bookmark").click();
    await d.page.getByLabel("Website address").fill(saved);
    await d.page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await d.page.getByLabel("Pin to sidebar").check();
    await button("Save and open").click();
    await expect
      .poll(inspect)
      .toMatchObject({ url: url + "/", title: "Bulletin", debugger: false });
  };
  await d.prompt().fill("Keep my draft");
  await open("News");
  await expect(button("News").locator("img")).toBeVisible();
  const first = await inspect();
  await d.app.evaluate(({ webContents }, id) => {
    const page = webContents.fromId(id)!;
    return page.executeJavaScript("document.querySelector('a').click()", true);
  }, first!.id);
  await expect.poll(inspect).toMatchObject({ url: url + "/next" });
  await expect(button("Back")).toBeEnabled();
  await button("Back").click();
  await expect.poll(inspect).toMatchObject({ url: url + "/" });
  await button("Forward").click();
  await expect.poll(inspect).toMatchObject({ url: url + "/next" });
  await button("Back to chat").click();
  await expect(d.prompt()).toHaveValue("Keep my draft");
  await expect.poll(inspect).toBeNull();
  await d.page.keyboard.press("Control+Shift+o");
  await expect.poll(inspect).toMatchObject({ id: first!.id, url: url + "/next" });
  await d.app.evaluate(({ webContents }, id) => {
    const page = webContents.fromId(id)!;
    page.focus();
    page.sendInputEvent({ type: "keyDown", keyCode: "O", modifiers: ["control", "shift"] });
  }, first!.id);
  await expect(d.prompt()).toHaveValue("Keep my draft");
  await button("News").click();
  await expect.poll(inspect).toMatchObject({ id: first!.id });
  await button("Bookmarks").click();
  await expect.poll(inspect).toBeNull();
  await button("Close bookmarks").click();
  await expect.poll(inspect).toMatchObject({ id: first!.id });
  await d.app.evaluate(
    ({ webContents }, id) =>
      webContents
        .fromId(id)!
        .executeJavaScript("history.replaceState({}, '', '/' + 'x'.repeat(17000))"),
    first!.id,
  );
  await expect.poll(async () => (await inspect())?.url.length ?? 0).toBeGreaterThan(16384);
  await button("Back to chat").click();
  await button("News").click();
  await expect(d.page.getByRole("group", { name: "Bookmark controls" })).toContainText(url);
  await button("Go to saved address").click();
  await expect.poll(inspect).toMatchObject({ url: url + "/" });
  await d.page.setViewportSize({ width: 790, height: 565 });
  await expect(button("Back to chat")).toBeInViewport();
  await expect(button("Open in external browser")).toBeInViewport();
  await d.page.setViewportSize({ width: 1200, height: 760 });
  await open("Second");
  await button("Bookmarks").click();
  await button("Unpin Second").click();
  await button("Pin Second").click();
  await button("Move Second up").click();
  await button("Edit Second").click();
  await d.page.getByRole("textbox", { name: "Name", exact: true }).fill("Morning");
  await button("Save changes").click();
  await button("Close bookmarks").click();
  await open("Third");
  await open("Fourth");
  await expect
    .poll(() =>
      d.app.evaluate(
        ({ BrowserWindow, webContents }, id) => ({
          count: BrowserWindow.getAllWindows()[0]!.contentView.children.length,
          evicted: !webContents.fromId(id),
        }),
        first!.id,
      ),
    )
    .toEqual({ count: 3, evicted: true });
  const count = loads;
  await d.relaunch();
  await expect(button("News").locator("img")).toBeVisible();
  await expect(
    d.page.getByRole("group", { name: "Pinned bookmarks" }).getByRole("button").first(),
  ).toHaveAccessibleName("Morning");
  expect(loads).toBe(count);
  await button("News").click();
  await expect.poll(inspect).toMatchObject({ title: "Returning", debugger: false });
  await button("Bookmarks").click();
  const removed = await d.page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("tuki.bookmarks")!).find(
        (item: { name: string }) => item.name === "News",
      ).id as string,
  );
  await button("Remove News").click();
  await button("Cancel").click();
  const visits = () =>
    d.app.evaluate(
      async ({ session }, id) =>
        (await session.fromPartition("persist:bookmark-" + id).cookies.get({ name: "visits" }))
          .length,
      removed,
    );
  expect(await visits()).toBe(1);
  await button("Remove News").click();
  await button("Remove bookmark").click();
  await expect(button("Open News")).toHaveCount(0);
  await button("Close bookmarks").click();
  await expect(d.prompt()).toHaveValue("Keep my draft");
  await expect(button("Morning")).toBeVisible();
  await button("Morning").click();
  await expect.poll(inspect).toMatchObject({ title: "Returning" });
  await expect(button("News")).toHaveCount(0);
  expect(await visits()).toBe(0);
});

test("bookmark guests cannot open popups or reach the desktop bridge", async ({ desktop: d }) => {
  await using site = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<title>Calendar</title><script>window.open('/popup')</script>");
  });
  const url = await listen(site);
  await d.button("Bookmarks").click();
  await d.button("Add bookmark").click();
  const input = d.page.getByLabel("Website address");
  for (const bad of ["javascript:void(0)", "file:///notes", "https://reader@example.org/"]) {
    await input.fill(bad);
    await d.button("Save and open").click();
    await expect(d.page.getByRole("alert")).toContainText("Enter a web address");
  }
  await input.fill(url);
  await d.button("Save and open").click();
  await expect(d.page.getByRole("alert")).toContainText("blocked in Bookmarks");
  expect(
    await d.app.evaluate(async ({ BrowserWindow, WebContentsView }) => {
      const [view] = BrowserWindow.getAllWindows()[0]!.contentView.children;
      if (!(view instanceof WebContentsView)) throw Error("No guest");
      return {
        windows: BrowserWindow.getAllWindows().length,
        bridge: await view.webContents.executeJavaScript(
          "typeof window.desktop + '/' + typeof window.require",
        ),
        url: view.webContents.getURL(),
      };
    }),
  ).toEqual({ windows: 1, bridge: "undefined/undefined", url: url + "/" });
  await d.button("Open in external browser").click();
  await expect(d.page.getByRole("alert")).toContainText("complete that action");
  await d.page.locator(".thread-name").first().click();
  await expect(d.prompt()).toBeVisible();
  await d.page.keyboard.press("Control+t");
  await expect(d.page.getByLabel("Browser address")).toBeVisible();
  await expect(d.page.getByRole("tab", { name: "Calendar" })).toHaveCount(0);
});
