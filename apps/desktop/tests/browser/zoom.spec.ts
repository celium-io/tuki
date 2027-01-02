import { expect } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "../../../../e2e/fixtures/desktop.ts";

for (const scenario of ["reply", "list", "dismiss"] as const) {
  const name =
    scenario === "dismiss"
      ? "closing the panel while a new tab is pending keeps it closed"
      : `zoom controls survive a new tab with the ${scenario} first`;
  test(name, async ({ desktop: { page, button } }) => {
    let opening = false;
    let request: number | undefined;
    let next: string | undefined;
    const held: (() => void)[] = [];
    await page.routeWebSocket(/\/browser\?/, (viewer) => {
      const server = viewer.connectToServer();
      viewer.onMessage((message) => {
        const { id, command } = JSON.parse(message.toString());
        if (opening && command.type === "open") request = id;
        server.send(message);
      });
      server.onMessage((message) => {
        if (opening && request !== undefined && typeof message === "string") {
          const event = JSON.parse(message);
          const reply = event.type === "reply" && event.id === request;
          if (reply) next = event.value;
          const list = event.type === "state" && event.state.tabs.length === 2;
          if (scenario === "list" ? reply : list) {
            held.push(() => viewer.send(message));
            return;
          }
        }
        viewer.send(message);
      });
    });
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await using site = createServer((_, res) => res.end("<title>Bulletin</title>"));
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    await page.keyboard.press("Control+t");
    const address = page.getByLabel("Browser address");
    await address.fill(
      "http://127.0.0.1:" + (site.address() as import("node:net").AddressInfo).port,
    );
    await address.press("Enter");
    const original = page.getByRole("tab", { name: "Bulletin", exact: true });
    await expect(original).toHaveAttribute("aria-selected", "true");
    await button("Page zoom").click();
    const reset = page.getByTitle("Reset zoom");
    await expect(reset).toBeVisible();
    opening = true;
    await page.keyboard.press("Control+t");
    await expect.poll(() => !!next && held.length > 0).toBe(true);
    const blank = page.getByRole("tab", { name: "New page", exact: true });
    if (scenario !== "list") {
      await page.waitForFunction(
        (id) => sessionStorage.getItem("panelTabs")?.includes("page:" + id),
        next,
      );
    } else {
      await expect(blank).toHaveAttribute("aria-selected", "false");
    }
    await expect(original).toHaveAttribute("aria-selected", "true");
    await expect(reset).toBeVisible();
    if (scenario === "dismiss") {
      await button("Close panel").click();
      await expect(address).toHaveCount(0);
    }
    opening = false;
    for (const send of held) send();
    if (scenario === "dismiss") {
      await button("Browser").click();
      await expect(blank).toHaveAttribute("aria-selected", "true");
      return;
    }
    await expect(blank).toHaveAttribute("aria-selected", "true");
    await original.click();
    await expect(reset).toBeVisible();
  });
}

test("a saved zoom applies to new pages without changing another tab", async ({
  desktop: { page, button },
}) => {
  await using site = createServer((req, res) =>
    res.end(req.url === "/first" ? "<title>First garden</title>" : "<title>Next garden</title>"),
  );
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const origin = "http://127.0.0.1:" + (site.address() as import("node:net").AddressInfo).port;
  const address = page.getByLabel("Browser address");
  const reset = page.getByTitle("Reset zoom");
  async function open(path: string) {
    await page.keyboard.press("Control+t");
    await expect(address).toHaveValue("");
    await address.fill(origin + path);
    await address.press("Enter");
    await expect(button("Page zoom")).toBeVisible();
    if ((await button("Page zoom").getAttribute("aria-pressed")) !== "true")
      await button("Page zoom").click();
  }
  await open("/first");
  await button("Zoom in").click();
  await button("Make default").click();
  await expect(button("Default")).toBeDisabled();
  await reset.click();
  await expect(reset).toHaveText("100%");
  await open("/second");
  await expect(reset).toHaveText("110%");
  await page.getByRole("tab", { name: "First garden", exact: true }).click();
  await expect(reset).toHaveText("100%");
});

test("fit includes the clipped left edge and stays local to a tab", async ({
  desktop: { page, app, button },
}) => {
  const fixture = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    if (req.url === "/fluid") {
      res.end("<!doctype html><title>Fluid</title><main>Fits the available width</main>");
      return;
    }
    if (req.url === "/relative") {
      res.end(`<!doctype html><title>Relative margins</title>
        <body style="margin:0 15%"><div dir="rtl"><main style="width:1200px">News</main></div>`);
      return;
    }
    if (req.url === "/rtl") {
      res.end(`<!doctype html><title>Right aligned</title>
        <meta name="viewport" content="width=device-width">
        <body style="margin:0 96px"><div dir="rtl"><main style="width:360px">News</main></div>`);
      return;
    }
    res.end(`<!doctype html><title>${req.url === "/" ? "Bulletin" : "Weather"}</title>
      <meta name="viewport" content="width=1240">
      <style>body{margin:0;height:150vh;font:24px system-ui;background:#f6f6f1}
      aside{width:980px}main{width:1240px}header,nav{display:flex;justify-content:space-between;padding:20px 32px}
      header{font-size:40px;font-weight:bold;background:#15374b;color:white}
      nav{background:#c3e5d5}button{font:inherit}section{padding:32px}</style>
      <aside></aside><div dir="rtl"><main><header>Daily Bulletin <span>Weekend edition</span></header>
      <nav>Local <span>Travel</span><span>Science</span><span>Culture</span><span>Sport</span>
      <button onclick="document.title='Opened'">Weather</button></nav>
      <section>New walking trails open along the river</section></main></div>`);
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const origin = "http://127.0.0.1:" + (fixture.address() as import("node:net").AddressInfo).port;
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  async function open(path: string) {
    await page.keyboard.press("Control+t");
    const address = page.getByLabel("Browser address");
    await expect(address).toHaveValue("");
    await address.fill(origin + path);
    await address.press("Enter");
    await expect(button("Reload")).toBeEnabled();
  }
  const metrics = () =>
    app.evaluate(({ BrowserWindow, WebContentsView }) => {
      const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
        c.getVisible(),
      );
      if (!(child instanceof WebContentsView)) return;
      return child.webContents.executeJavaScript(
        "({title:document.title,width:innerWidth,left:document.querySelector('main')?.getBoundingClientRect().left})",
      );
    });
  try {
    await open("/");
    await expect(tab("Bulletin")).toHaveAttribute("aria-selected", "true");
    await expect.poll(async () => (await metrics())?.left).toBeLessThan(0);
    const width = (await metrics()).width;
    await button("Page zoom").click();
    await button("Fit to width").click();
    await expect.poll(async () => (await metrics())?.left).toBeGreaterThanOrEqual(0);
    await button("Save before").click();
    await button("Compare with current").click();
    await expect(button("Attach both")).toBeVisible();
    await button("Back to page").click();
    await button("Close zoom controls").click();
    await expect.poll(async () => (await metrics())?.left).toBeGreaterThanOrEqual(0);
    await button("Page zoom").click();
    await button("Use phone width").click();
    await expect.poll(async () => (await metrics())?.width).toBeLessThanOrEqual(390);
    await button("Use full width").click();
    await expect.poll(async () => (await metrics())?.left).toBeGreaterThanOrEqual(0);
    await button("Close zoom controls").click();
    await open("/weather");
    await expect(tab("Weather")).toHaveAttribute("aria-selected", "true");
    await expect.poll(async () => (await metrics())?.width).toBe(width);
    await tab("Bulletin").click();
    await expect(tab("Bulletin")).toHaveAttribute("aria-selected", "true");
    await expect.poll(async () => (await metrics())?.left).toBeGreaterThanOrEqual(0);
    await app.evaluate(async ({ BrowserWindow, WebContentsView }) => {
      const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
        c.getVisible(),
      );
      if (!(child instanceof WebContentsView)) throw new Error("No visible guest");
      const { width } = child.getBounds();
      const [x, y] = await child.webContents.executeJavaScript(
        "(() => {const r = document.querySelector('button').getBoundingClientRect(); return [(r.x+r.width/2)/innerWidth,(r.y+r.height/2)/innerWidth]})()",
      );
      for (const type of ["mouseDown", "mouseUp"] as const)
        child.webContents.sendInputEvent({
          type,
          x: Math.round(x * width),
          y: Math.round(y * width),
          button: "left",
          clickCount: 1,
        });
    });
    await expect.poll(async () => (await metrics())?.title).toBe("Opened");
    await button("Page zoom").click();
    await expect(button("Fit to width")).toHaveAttribute("aria-pressed", "true");
    await page.getByTitle("Reset zoom").click();
    await expect.poll(async () => (await metrics())?.width).toBe(width);
    await button("Zoom in").click();
    await expect.poll(async () => (await metrics())?.width).toBeLessThan(width);
    await button("Zoom out").click();
    await expect.poll(async () => (await metrics())?.width).toBe(width);
    await button("Fit to width").click();
    await expect.poll(async () => (await metrics())?.left).toBeGreaterThanOrEqual(0);
    const address = page.getByLabel("Browser address");
    await address.fill(origin + "/fluid");
    await address.press("Enter");
    await expect(tab("Fluid")).toHaveAttribute("aria-selected", "true");
    await expect(button("Fit to width")).toHaveAttribute("aria-pressed", "true");
    await expect(button("100% Reset zoom")).toHaveText("100%");
    await expect.poll(async () => (await metrics())?.width).toBe(width);
    // Reproduce a split on a half pixel at the right edge of the window.
    // The content fits by itself, but its right inset clips the left edge.
    await page.getByTitle("Reset zoom").click();
    const split = await page.addStyleTag({
      content: ".bp-stage { width: 400.5px; align-self: flex-end; }",
    });
    await address.fill(origin + "/rtl");
    await address.press("Enter");
    await expect(tab("Right aligned")).toHaveAttribute("aria-selected", "true");
    await expect.poll(async () => (await metrics())?.left).toBeLessThan(0);
    expect((await metrics()).width).toBe(401);
    await button("Fit to width").click();
    await expect.poll(async () => (await metrics())?.left).toBeGreaterThanOrEqual(0);
    await split.evaluate((style) => style.parentNode!.removeChild(style));
    await address.fill(origin + "/relative");
    await address.press("Enter");
    await expect(tab("Relative margins")).toHaveAttribute("aria-selected", "true");
    // During a resize the old zoom can briefly reveal the left edge at an oversized width.
    const expectRelativeFit = () =>
      expect
        .poll(async () => {
          const sample = await metrics();
          return { visible: sample?.left >= 0, withinWidth: sample?.width <= 1413 };
        })
        .toEqual({ visible: true, withinWidth: true });
    await expectRelativeFit();

    // Start a fresh fit at minimum panel width, then widen without toggling it.
    await page.getByTitle("Reset zoom").click();
    const divider = page.getByRole("separator").last();
    await divider.press("End");
    await button("Fit to width").click();
    await expect(button("25% Reset zoom")).toBeVisible();
    await expect.poll(async () => (await metrics())?.left).toBeLessThan(0);
    // A wider panel can show the old scale while the guest applies the new viewport.
    // Hold the correction past the next page measurement to exercise that order.
    await app.evaluate(({ BrowserWindow, WebContentsView }) => {
      const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
        c.getVisible(),
      );
      if (!(child instanceof WebContentsView)) throw new Error("No visible guest");
      const tap = child.webContents.debugger;
      const send = tap.sendCommand.bind(tap);
      let afterWide = false;
      tap.sendCommand = async (method, params, sessionId) => {
        if (method === "Emulation.setDeviceMetricsOverride") {
          if (afterWide) await new Promise((r) => setTimeout(r, 175));
          if (params && "width" in params && Number(params.width) > 1413) afterWide = true;
        }
        return send(method, params, sessionId);
      };
    });
    for (let step = 0; step < 3; step++) await divider.press("ArrowLeft");
    await expectRelativeFit();
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
});
