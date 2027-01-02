import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceWindow } from "../../../../e2e/fixtures/desktop-window.ts";
import { desktopOptions } from "../../../../e2e/fixtures/scripted-workspace.ts";
import { peer } from "@tuki/testing/paths";
import {
  type ElectronApplication,
  type Page,
  test,
  expect,
  _electron as electron,
} from "@playwright/test";

// The desktop app normally shows tabs natively. With a headless server it shows the
// same streamed viewer that web and phone clients use, so this covers that path.
let app: ElectronApplication;
let page: Page;
let root: string;

const hasServerDescriptor = () => existsSync(join(root, ".profile", "running.json"));
const browserProfiles = async () =>
  (await readdir(root)).filter((name: string) => name.startsWith("tuki-browser-"));

test.beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "tuki-stream-"));
  const env: Record<string, string> = {
    ...process.env,
    // Keep the server's temporary Chromium profiles private to this test.
    TMPDIR: root,
    TMP: root,
    TEMP: root,
    TUKI_WORKSPACE: root,
    TUKI_DATA_DIR: join(root, ".profile"),
    TUKI_CLAUDE_ADAPTER: peer,
    TUKI_CODEX_ADAPTER: peer,
    TUKI_BROWSER_HOST: "headless",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch(desktopOptions(env));
  app.process().stderr!.on("data", (data) => {
    if (process.env.TUKI_E2E_LOG)
      console.error(data.toString().replace(/token=[^&\s]+/g, "token=…"));
  });
  page = await workspaceWindow(app);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
});

test.afterEach(async () => {
  try {
    if (app) {
      // A Windows process using this directory keeps it locked during shutdown.
      // Hold it past the old 2.5s kill timer to exercise the server's cleanup retries.
      const [profile] = await browserProfiles();
      if (profile && process.platform === "win32") {
        const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 3000)"], {
          cwd: join(root, profile),
          windowsHide: true,
          stdio: "ignore",
        });
        await once(holder, "spawn");
      }
      await test.step("Close Electron with the viewer connected", () => app.close(), {
        timeout: 15_000,
      });
      expect(hasServerDescriptor(), "Electron quit before its server finished cleanup").toBe(false);
      expect(await browserProfiles(), "Chromium left a temporary profile").toEqual([]);
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

/** Reads the canvas pixel at a fraction of its size as [r, g, b]. */
function pixel(x: number, y: number) {
  return page.locator(".bp-stream canvas").evaluate(
    (canvas: HTMLCanvasElement, [x, y]) => {
      const data = canvas
        .getContext("2d")!
        .getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1).data;
      return Array.from(data.slice(0, 3));
    },
    [x, y] as const,
  );
}
/** Polls until the middle of the streamed page shows roughly this color. */
const shows = (color: [number, number, number], timeout = 10_000) =>
  expect
    .poll(async () => (await pixel(0.5, 0.6)).every((v, i) => Math.abs(v - color[i]!) < 40), {
      timeout,
    })
    .toBe(true);

test("fit keeps the far edge of a streamed page clickable", async () => checkFit(false));

test("fit recovers a stale frame and reveals an inset RTL button", async () => {
  // Reproduce Chromium missing the last repaint after two quick resizes.
  // Keep the old frame until the viewer asks for a fresh one.
  let stale = false;
  let refreshed = false;
  await page.routeWebSocket(/\/browser\?/, (viewer) => {
    const server = viewer.connectToServer();
    viewer.onMessage((message) => {
      const { command } = JSON.parse(message.toString());
      if (command.type === "viewport" && command.width >= 1200) stale = true;
      if (stale && command.type === "watch" && command.id) {
        stale = false;
        refreshed = true;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (!stale || typeof message === "string") viewer.send(message);
    });
  });
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await checkFit(true);
  expect(refreshed).toBe(true);
});

async function checkFit(rtl: boolean) {
  const target = rtl ? 0.03 : 0.9;
  const fixture = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    if (rtl) {
      res.end(`<!doctype html><title>Schedule</title><style>
        body{margin:0 96px;background:blue}main{width:1200px}
        button{display:block;width:80px;height:100vh;background:red;border:0}
        </style><div dir="rtl"><main dir="ltr">
        <button onclick="document.body.style.background='lime'">Confirm</button></main></div>`);
      return;
    }
    res.end(`<!doctype html><title>Schedule</title><style>
    body{margin:0;width:1200px;background:blue}
    button{margin-left:900px;width:300px;height:75vh;background:blue;border:0}
    @media (min-width:1200px){button{background:red}}
    </style><button onclick="document.body.style.background='lime'">Confirm</button>`);
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  try {
    await page.keyboard.press("Control+t");
    const address = page.getByLabel("Browser address");
    await address.fill(
      "http://127.0.0.1:" + (fixture.address() as import("node:net").AddressInfo).port,
    );
    await address.press("Enter");
    await shows([0, 0, 255], 20_000);
    const canvas = page.locator(".bp-stream canvas");
    // Red appears only when the full 1200 CSS pixels fit, even at a fractional split.
    if (!rtl) await page.addStyleTag({ content: ".bp-stage { width: 400.5px; }" });
    const zoom = page.getByRole("button", { name: "Page zoom" });
    await zoom.click();
    await page.getByRole("button", { name: "Fit to width" }).click();
    // Sample the solid background above the button label.
    const red = async () => (await pixel(target, 0.25))[0];
    await expect.poll(red).toBeGreaterThan(220);
    const box = await canvas.boundingBox();
    await canvas.click({ position: { x: box!.width * target, y: box!.height * 0.5 } });
    await shows([0, 255, 0]);
    await page.keyboard.press("Control+0");
    await expect(page.getByRole("button", { name: "Reset zoom" })).toHaveText("100%");
    await expect.poll(red).toBeLessThan(40);
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
}

test("manual zoom enlarges a streamed page at minimum panel width", async () => {
  const fixture = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><title>Stripe</title><style>
      body{margin:0;background:blue}main{width:40px;height:100vh;background:red}
    </style><main></main>`);
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  try {
    await page.keyboard.press("Control+t");
    const address = page.getByLabel("Browser address");
    await address.fill(
      "http://127.0.0.1:" + (fixture.address() as import("node:net").AddressInfo).port,
    );
    await address.press("Enter");
    await shows([0, 0, 255], 20_000);
    await page.getByRole("separator").last().press("End");
    await page.getByRole("button", { name: "Page tools" }).click();
    await page.getByRole("button", { name: "Page zoom" }).click();
    const canvas = page.locator(".bp-stream canvas");
    const stripe = () =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const bounds = element.getBoundingClientRect();
        const scale = Math.min(bounds.width / element.width, bounds.height / element.height);
        const row = element.getContext("2d")!.getImageData(0, 10, element.width, 1).data;
        let pixels = 0;
        while (row[pixels * 4]! > 128) pixels++;
        return Math.round(pixels * scale);
      });
    await expect.poll(stripe).toBe(40);
    const plus = page.getByRole("button", { name: "Zoom in", exact: true });
    for (let step = 0; step < 4; step++) await plus.click();
    await expect(page.getByTitle("Reset zoom")).toHaveText("175%");
    await expect.poll(stripe).toBe(70);
    await plus.click();
    await expect(page.getByTitle("Reset zoom")).toHaveText("200%");
    await expect.poll(stripe).toBe(80);
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
});

test("streamed tabs draw frames and take pointer and keyboard input", async () => {
  // Click anywhere turns the page red; typing "ok" in the field turns it green.
  const fixture = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<title>Stream</title><style>html,body{margin:0;height:100%;background:#0000ff}
      input{position:fixed;top:10px;left:10px;width:200px}</style>
      <input aria-label="field" oninput="if(this.value==='ok')document.body.style.background='#00ff00'">
      <script>addEventListener('mousedown',e=>{if(e.target===document.documentElement||e.target===document.body)document.body.style.background='#ff0000'})</script>`);
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  try {
    await page.keyboard.press("Control+t");
    const address = page.getByLabel("Browser address");
    await address.fill(
      "http://127.0.0.1:" + (fixture.address() as import("node:net").AddressInfo).port + "/",
    );
    await address.press("Enter");
    const canvas = page.locator(".bp-stream canvas");
    await expect(canvas).toBeVisible();
    await shows([0, 0, 255], 20_000);

    await canvas.click({ position: { x: 300, y: 300 } });
    await shows([255, 0, 0]);

    // The viewport matches the canvas, so canvas positions are page positions.
    await canvas.click({ position: { x: 60, y: 18 } });
    await page.keyboard.type("ok");
    await shows([0, 255, 0]);
    // The Mac menu acts on these keys only if the page view leaves them alone.
    const unhandled = (shiftKey: boolean, code: string) =>
      canvas.evaluate(
        (view, init) =>
          view.dispatchEvent(
            new KeyboardEvent("keydown", {
              ...init,
              metaKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        { shiftKey, code },
      );
    expect(await unhandled(true, "KeyW")).toBe(true);
    for (const code of ["KeyQ", "KeyH", "KeyM"]) expect(await unhandled(false, code)).toBe(true);
    expect(await unhandled(true, "KeyA")).toBe(false);
    expect(hasServerDescriptor()).toBe(true);
    expect(await browserProfiles()).toHaveLength(1);
    await page.screenshot({ path: test.info().outputPath("stream.png") });
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
});
