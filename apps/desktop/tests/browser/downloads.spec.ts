import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { once } from "node:events";
import { readFile, stat, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

test("native downloads finish with internet provenance and cancel without keeping partial files", async ({
  desktop: { app, page, root },
}) => {
  test.setTimeout(120000);
  const bytes = 500 * 1024 * 1024;
  const chunk = Buffer.alloc(1024 * 1024, 17);
  const site = createServer((req, res) => {
    if (req.url === "/large" || req.url === "/held") {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": bytes,
        "Content-Disposition": 'attachment; filename="trails.dat"',
      });
      if (req.url === "/held") {
        res.write(chunk);
        return;
      }
      let left = bytes;
      function write() {
        while (left && !res.destroyed) {
          left -= chunk.length;
          if (!res.write(chunk)) {
            res.once("drain", write);
            return;
          }
        }
        res.end();
      }
      write();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(
      '<title>Maps</title><style>body{margin:0}a{display:block;height:40px;width:200px}</style><a href="/large">Maps</a><a href="/held">More</a>',
    );
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  try {
    const address = site.address();
    if (!address || typeof address === "string") throw Error("No loopback server");
    await page.keyboard.press("Control+t");
    const input = page.getByLabel("Browser address");
    await input.fill("http://127.0.0.1:" + address.port + "/");
    await input.press("Enter");
    await expect(page.getByRole("tab", { name: "Maps", exact: true })).toBeVisible();
    async function click(y: number, path: string) {
      await app.evaluate(
        ({ BrowserWindow, WebContentsView }, args) => {
          const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
            c.getVisible(),
          );
          if (!(child instanceof WebContentsView)) throw Error("No web tab");
          const guest = child.webContents;
          // Replace only the OS dialog result. Chromium writes the actual bytes.
          guest.session.once("will-download", (event, item) => {
            if (!event.defaultPrevented) item.setSavePath(args.path);
          });
          for (const type of ["mouseDown", "mouseUp"] as const)
            guest.sendInputEvent({ type, button: "left", x: 10, y: args.y, clickCount: 1 });
        },
        { y, path },
      );
    }
    const destination = join(root, "maps.dat");
    await click(12, destination);
    const downloads = page.locator(".bp-downloads");
    await downloads.locator("summary").click();
    await expect(downloads.getByRole("button", { name: "Show in folder" })).toBeVisible({
      timeout: 60000,
    });
    expect((await stat(destination)).size).toBe(bytes);
    if (process.platform === "win32")
      expect(await readFile(destination + ":Zone.Identifier", "utf8")).toMatch(/ZoneId=[34]/);
    await click(52, join(root, "partial.dat"));
    await downloads.getByRole("button", { name: "Cancel download" }).click();
    await expect(downloads.getByText(/Cancelled/)).toBeVisible();
    await expect
      .poll(async () => (await readdir(root)).filter((f) => f.startsWith("partial.dat")))
      .toEqual([]);
  } finally {
    site.close();
    site.closeAllConnections();
  }
});
