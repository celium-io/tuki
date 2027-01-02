import { expect } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";
import { proxyTo } from "../fixtures/phone-browser.ts";

// Sample the full-page control above its centered label, even on a scaled stream.
function showsControl(frame: HTMLCanvasElement) {
  const [red, green, blue] = frame
    .getContext("2d")!
    .getImageData(Math.floor(frame.width / 2), Math.floor(frame.height / 4), 1, 1).data;
  return red! < 60 && green! > 150 && blue! < 120;
}

for (const mode of ["desktop", "headless"]) {
  for (const scenario of [
    "Basic",
    "certificate",
    "popup",
    "popup sign-in",
    ...(mode === "desktop"
      ? ["popup sign-in during navigation"]
      : ["popup cancellation", "popup resize"]),
    "delayed sign-in",
    "PDF",
  ]) {
    test(mode + " handles " + scenario + " in personal tabs", async ({ workspace, page: web }) => {
      const hits: string[] = [];
      const sample = crypto.randomUUID();
      let pdf: Buffer | undefined;
      let closePopup: (() => void) | undefined;
      let finishNavigation: (() => void) | undefined;
      let release: (() => void) | undefined;
      const popup = scenario.startsWith("popup");
      const noOpener = scenario === "popup cancellation" || scenario === "popup resize";
      let cancelled = false;
      if (scenario === "PDF") {
        await web.setContent(
          '<style>body{background:#00cc44}</style><h1>Garden</h1><div style="break-before:page">Second page</div>',
        );
        pdf = await web.pdf({ printBackground: true });
      }
      const site = createServer((req, res) => {
        const path = req.url!;
        hits.push(path);
        if (path === "/pending") {
          res.once("close", () => {
            cancelled = !res.writableEnded;
          });
          finishNavigation = () => {
            res.writeHead(200, { "Content-Type": "text/html" });
            res.end(`<title>Next page</title><meta name="viewport" content="width=device-width">
              <script>function measure(){fetch('/width/'+innerWidth)}
              addEventListener('resize',measure);measure()</script>`);
          };
          return;
        }
        if (path === "/hold") {
          closePopup = () => res.end("ok");
          return;
        }
        if (path === "/large") {
          res.writeHead(200, { "Content-Type": "application/pdf" });
          res.end(Buffer.alloc(13 * 1024 * 1024));
          return;
        }
        if (path === "/PDF") {
          res.writeHead(200, { "Content-Type": "application/pdf" });
          res.end(pdf);
          return;
        }
        if (
          path === "/Basic" &&
          req.headers.authorization !==
            "Basic " + Buffer.from("Example:" + sample).toString("base64")
        ) {
          const refuse = () => {
            res.writeHead(401, {
              "WWW-Authenticate": 'Basic realm="Garden"',
              "Content-Type": "text/html",
            });
            res.end("<title>Denied</title>");
          };
          if (scenario === "delayed sign-in" || popup) release = refuse;
          else refuse();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/html",
          "Cache-Control": "no-store",
          Connection: "close",
        });
        if (path === "/one" || path === "/two") {
          res.end(`<title>Route ${path.slice(1)}</title>`);
          return;
        }
        if (path === "/popup" && noOpener) {
          res.end(
            `<title>Parent</title><a style="position:fixed;inset:0;background:#00cc44" href="/pending" target="_blank" rel="noopener">Open</a>`,
          );
          return;
        }
        res.end(
          path === "/delayed"
            ? `<title>Parent</title><a style="position:fixed;inset:0;background:#00cc44" href="/Basic">Sign in</a>`
            : path === "/popup"
              ? `<title>Parent</title><button style="position:fixed;inset:0;background:#00cc44" onclick="const w=window.open('${scenario === "popup" ? "/child" : "/Basic"}','_blank');if(w)fetch('/handle')"><span style="padding:8px;background:black;color:white">Open</span></button><script>window.open('/unsolicited');onmessage=()=>fetch('/reply')</script>`
              : path === "/child"
                ? `<title>Child</title><script>if(opener && typeof require === "undefined" && !window.tuki)opener.postMessage("done",location.origin);fetch("/hold").then(()=>window.close())</script>`
                : "<title>Welcome</title>",
        );
      });
      site.listen(0, "127.0.0.1");
      await once(site, "listening");
      const port = (site.address() as AddressInfo).port;
      const proxy = scenario === "certificate" ? await proxyTo(port) : undefined;
      const origin = proxy?.origin ?? "http://127.0.0.1:" + port;
      try {
        const desktop = await workspace.open(peer, { TUKI_BROWSER_HOST: mode });
        const delayNative = mode === "desktop" && scenario === "popup";
        if (delayNative) {
          // Reconnect before navigating from the other viewer. Hold only desktop
          // registration, leaving state updates and navigation replies in order.
          await desktop.addInitScript(() => {
            const send = WebSocket.prototype.send;
            const released = new Promise<void>((resolve) =>
              window.addEventListener("release-native", () => resolve(), { once: true }),
            );
            WebSocket.prototype.send = function (data) {
              if (typeof data === "string" && data.includes('"type":"nativeViewer"')) {
                void released.then(() => send.call(this, data));
              } else send.call(this, data);
            };
          });
          await desktop.reload();
          await expect(
            desktop.getByRole("textbox", { name: "Message", exact: true }),
          ).toBeVisible();
        }
        const page = mode === "desktop" ? desktop : web;
        const other = mode === "desktop" ? web : desktop;
        await page.keyboard.press("Control+t");
        const address = page.getByLabel("Browser address");
        await expect(address).toBeVisible();
        await other.keyboard.press("Control+Shift+b");
        await expect(other.getByLabel("Browser address")).toBeVisible();
        const visit = async () => {
          await address.fill(origin + "/" + scenario);
          await address.press("Enter");
        };
        const signIn = async () => {
          const password = page.getByLabel("Website password");
          await page.getByLabel("Website username").fill("Example");
          await password.evaluate((field: HTMLInputElement, value) => {
            field.value = value;
          }, sample);
          await password.press("Enter");
        };
        if (popup || scenario === "delayed sign-in") {
          const secondAddress = other.getByLabel("Browser address");
          await secondAddress.fill(origin + (popup ? "/popup" : "/delayed"));
          await secondAddress.press("Enter");
        } else await visit();
        if (scenario === "Basic") {
          const password = page.getByLabel("Website password");
          await expect(password).toBeVisible();
          await expect(page.locator(".bp-dialog-site")).toHaveText(origin);
          await expect(other.getByLabel("Website password")).toHaveCount(0);
          await page.getByRole("button", { name: "Cancel", exact: true }).click();
          await expect(page.locator(".panel-tab[data-page]")).toHaveText("Denied");
          await visit();
          await signIn();
          await expect(page.locator(".panel-tab[data-page]")).toHaveText("Welcome");
          await expect(other.locator(".panel-tab[data-page]")).toHaveText("Welcome");
        } else if (scenario === "certificate") {
          const proceed = page.getByRole("button", { name: "Allow connection" });
          await expect(proceed).toBeVisible();
          await expect(other.getByRole("button", { name: "Allow connection" })).toHaveCount(0);
          await page.getByRole("button", { name: "Cancel", exact: true }).click();
          await expect(page.getByText("Page unavailable")).toBeVisible();
          await visit();
          await proceed.click();
          await expect(page.locator(".panel-tab[data-page]")).toHaveText("Welcome");
          await visit();
          await expect(proceed).toBeVisible();
          await page.getByRole("button", { name: "Cancel", exact: true }).click();
        } else if (popup || scenario === "delayed sign-in") {
          await expect(page.locator(".panel-tab[data-page]")).toHaveText("Parent");
          // The title and first streamed frame can precede the parent's click handler.
          const reload = page.getByRole("button", { name: "Reload", exact: true });
          await expect(reload).toBeVisible();
          if (scenario === "popup sign-in during navigation") {
            // Keep the opener interactive while the other viewer waits for its next page.
            const pending = other.getByLabel("Browser address");
            await pending.fill(origin + "/pending");
            await pending.press("Enter");
            await expect.poll(() => hits).toContain("/pending");
            await expect(pending).toHaveValue(origin + "/popup");
          }
          if (delayNative) {
            await expect(page.getByText("Connecting to browser…")).toBeVisible();
            await expect(page.locator(".bp-frame")).toHaveCount(0);
            await page.evaluate(() => window.dispatchEvent(new Event("release-native")));
            await expect(page.locator(".bp-frame")).toBeVisible();
          }
          if (scenario === "popup") {
            for (const path of ["one", "popup", "two"]) {
              if (path !== "one") {
                await page.getByRole("button", { name: "Add tab", exact: true }).click();
                await page.getByRole("menuitem", { name: /New browser page/ }).click();
                await expect(address).toHaveValue("");
              }
              await address.fill(origin + "/" + path);
              await address.press("Enter");
              await expect(page.locator('.panel-tab[data-page][aria-selected="true"]')).toHaveText(
                path === "popup" ? "Parent" : `Route ${path}`,
              );
              // Finish each navigation before switching away from its tab.
              await expect(reload).toBeVisible();
            }
            await page.getByRole("tab", { name: "Parent", exact: true }).click();
            await other.getByRole("tab", { name: "Parent", exact: true }).click();
            await expect(address).toHaveValue(origin + "/popup");
            await expect(reload).toBeVisible();
          }
          // Another desktop journey keeps the usual order.
          const delayPopup =
            mode === "desktop" && popup && scenario !== "popup sign-in during navigation";
          if (delayPopup) {
            // Tell the server about the popup only once its site holds the request,
            // or once a quick page has finished loading. Release it inside the app.
            // Tuki forgets the click after 1.5 seconds.
            await workspace.application.evaluate(({ app }, quick) => {
              const { send } = WebSocket.prototype;
              const reached = new Promise<void>((resolve) =>
                app.once("web-contents-created", (_event, contents) => {
                  if (quick) contents.once("did-stop-loading", () => resolve());
                  else contents.once("did-start-navigation", () => resolve());
                }),
              );
              WebSocket.prototype.send = function (data) {
                if (typeof data === "string" && data.includes('"method":"Tuki.popup"')) {
                  Object.assign(globalThis, { heldPopup: true });
                  void reached.then(() => send.call(this, data));
                } else send.call(this, data);
              };
            }, scenario === "popup");
          }
          if (mode === "desktop") {
            // The address bar can switch before the native guest paints its control.
            await expect
              .poll(() =>
                workspace.application.evaluate(async ({ BrowserWindow, WebContentsView }) => {
                  const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((v) =>
                    v.getVisible(),
                  );
                  if (!(view instanceof WebContentsView)) return false;
                  const point = { x: 100, y: 100 };
                  const pixel = await view.webContents.capturePage({
                    ...point,
                    width: 1,
                    height: 1,
                  });
                  const [blue, green, red] = pixel.toBitmap();
                  if (!(red! < 60 && green! > 150 && blue! < 120)) return false;
                  for (const type of ["mouseDown", "mouseUp"] as const)
                    view.webContents.sendInputEvent({
                      type,
                      ...point,
                      button: "left",
                      clickCount: 1,
                    });
                  return true;
                }),
              )
              .toBe(true);
          } else {
            const canvas = page.locator(".bp-stream canvas");
            // A blank frame can clear the spinner before the control is painted.
            await expect.poll(() => canvas.evaluate(showsControl)).toBe(true);
            await expect(page.locator(".bp-stream-wait")).toHaveCount(0);
            await canvas.click();
          }
          if (delayPopup) {
            await expect
              .poll(() => workspace.application.evaluate(() => "heldPopup" in globalThis))
              .toBe(true);
          }
          if (noOpener) {
            await expect.poll(() => hits).toContain("/pending");
            await expect(address).toHaveValue(origin + "/pending");
            await expect(other.getByLabel("Browser address")).toHaveValue(origin + "/popup");
            const stop = page.getByRole("button", { name: "Stop loading", exact: true });
            await expect(stop).toBeVisible();
            if (scenario === "popup cancellation") {
              await stop.click();
              await expect.poll(() => cancelled).toBe(true);
            } else {
              await page.getByRole("button", { name: "Use phone width" }).click();
              finishNavigation!();
              await expect.poll(() => hits).toContain("/width/390");
            }
            await expect(reload).toBeVisible();
            expect(hits.filter((path) => path === "/pending")).toHaveLength(1);
            return;
          }
          if (scenario !== "popup") {
            await expect.poll(() => hits).toContain("/Basic");
            if (popup) {
              await expect(address).toHaveValue(origin + "/Basic");
              await expect(other.getByLabel("Browser address")).toHaveValue(origin + "/popup");
              await expect(
                page.getByRole("button", { name: "Stop loading", exact: true }),
              ).toBeVisible();
              if (delayPopup) {
                // A resize waits for the site only while the desktop shows another tab.
                await page.getByRole("tab", { name: "Parent", exact: true }).click();
                await expect(address).toHaveValue(origin + "/popup");
              }
              // The sign-in page has no stable title until the server replies.
              const pending = '.panel-tab[data-page][aria-selected="false"]';
              await other.locator(pending).click();
              await expect(other.getByLabel("Browser address")).toHaveValue(origin + "/Basic");
              if (delayPopup) {
                // The pending popup once blocked frames from every other tab.
                await other.getByRole("tab", { name: "Parent", exact: true }).click();
                await expect
                  .poll(() => other.locator(".bp-stream canvas").evaluate(showsControl))
                  .toBe(true);
                await other.locator(pending).click();
                await page.locator(pending).click();
                await expect(address).toHaveValue(origin + "/Basic");
              }
            }
            await other.locator(".bp-stream canvas").press("ArrowDown");
            if (!popup) {
              await page.getByRole("button", { name: "Add tab", exact: true }).click();
              await page.getByRole("menuitem", { name: /New browser page/ }).click();
              await expect(address).toHaveValue("");
            }
            release!();
            if (!popup) {
              await expect(page.getByLabel("Website message")).toBeVisible();
              await expect(page.getByLabel("Website password")).toHaveCount(0);
              await expect(other.getByLabel("Website message")).toHaveCount(0);
              await page
                .locator(".panel-tab[data-page]")
                .filter({ has: page.getByLabel("Website message") })
                .click();
            }
            await expect(page.getByLabel("Website password")).toBeVisible();
            await expect(other.getByLabel("Website password")).toHaveCount(0);
            if (popup) {
              await signIn();
              await expect(page.getByRole("tab", { name: "Welcome", exact: true })).toBeVisible();
              await expect(other.getByRole("tab", { name: "Welcome", exact: true })).toBeVisible();
              expect(hits.filter((h) => h === "/Basic")).toHaveLength(2);
              if (scenario === "popup sign-in during navigation") {
                await other.locator('.panel-tab[data-page][aria-selected="false"]').click();
                await other.getByRole("button", { name: "Use phone width" }).click();
                finishNavigation!();
                await expect(
                  other.locator('.panel-tab[data-page][aria-selected="true"]'),
                ).toHaveText("Next page");
                await expect.poll(() => hits).toContain("/width/390");
                await expect(address).toHaveValue(origin + "/Basic");
                await expect(other.getByLabel("Browser address")).toHaveValue(origin + "/pending");
              }
              return;
            }
            await page.getByRole("button", { name: "Cancel", exact: true }).click();
            await expect(page.getByRole("tab", { name: "Denied", exact: true })).toBeVisible();
            expect(hits.filter((h) => h === "/Basic")).toHaveLength(1);
            return;
          }
          await expect.poll(() => hits).toContain("/reply");
          expect(hits).not.toContain("/unsolicited");
          expect(hits).toContain("/handle");
          await expect(page.locator(".panel-tab[data-page]")).toHaveCount(4);
          expect(hits.filter((h) => h === "/child")).toHaveLength(1);
          await expect(address).toHaveValue(origin + "/child");
          await expect(reload).toBeVisible();
          await expect(other.getByLabel("Browser address")).toHaveValue(origin + "/popup");
          await expect.poll(() => !!closePopup).toBe(true);
          closePopup!();
          await expect(page.locator(".panel-tab[data-page]")).toHaveCount(3);
          await expect(address).toHaveValue(origin + "/popup");
          await other.getByRole("tab", { name: "Route one", exact: true }).click();
          await expect(other.getByLabel("Browser address")).toHaveValue(origin + "/one");
          await page.getByRole("button", { name: "Close Parent tab", exact: true }).click();
          await expect(address).toHaveValue(origin + "/two");
          await expect(other.getByLabel("Browser address")).toHaveValue(origin + "/one");
        } else {
          const canvas = page.getByLabel("PDF page 1");
          await expect(canvas).toBeVisible();
          await expect(page.getByRole("button", { name: "Page zoom" })).toHaveCount(0);
          await expect(
            page.getByRole("button", { name: "Attach screenshot to draft" }),
          ).toHaveCount(0);
          await expect(page.getByRole("button", { name: "Save before" })).toHaveCount(0);
          await expect
            .poll(() =>
              canvas.evaluate(
                (c: HTMLCanvasElement) => c.getContext("2d")!.getImageData(160, 160, 1, 1).data[1],
              ),
            )
            .toBe(204);

          await page.getByRole("button", { name: "Next page", exact: true }).click();
          await expect(page.getByLabel("PDF page 2")).toBeVisible();
          await expect(other.getByLabel("PDF page 1")).toBeVisible();
          const jump = page.getByRole("spinbutton", { name: "Page number" });
          await jump.fill("9");
          await jump.press("Enter");
          await expect(page.getByLabel("PDF page 2")).toBeVisible();
          await jump.fill("1");
          await jump.press("Enter");
          await expect(canvas).toBeVisible();
          const width = () => canvas.evaluate((c) => c.clientWidth);
          const original = await width();
          await page.getByRole("button", { name: "Zoom in", exact: true }).click();
          await expect.poll(width).toBeGreaterThan(original);
          await page.getByRole("button", { name: "Reset zoom", exact: true }).click();
          await expect.poll(width).toBe(original);
          await page.getByRole("button", { name: "Next page", exact: true }).click();
          expect(hits.filter((h) => h === "/PDF")).toHaveLength(1);
          await address.fill(origin + "/large");
          await address.press("Enter");
          await expect(page.getByText(/up to 12 MiB/)).toBeVisible();
          await expect(page.getByLabel("PDF page 2")).toHaveCount(0);
          await page.getByRole("button", { name: "Try again" }).click();
          await expect.poll(() => hits.filter((h) => h === "/large").length).toBe(2);
        }
      } finally {
        await proxy?.close();
        site.closeAllConnections();
        site.close();
      }
    });
  }
}
