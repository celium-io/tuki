import { expect } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("streamed page actions copy the hit link and leave the page open", async ({ workspace }) => {
  await using site = createServer((_, res) =>
    res.end(
      '<title>Paths</title><style>body{margin:0}a{display:block;background:lime;height:150px}</style><a href="/trail">Trail</a>',
    ),
  );
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const address = site.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const origin = "http://127.0.0.1:" + address.port;
  const page = await workspace.open(peer, { TUKI_BROWSER_HOST: "headless" });
  let delayed: (() => void) | undefined;
  let hold = true;
  await page.routeWebSocket(/\/browser\?/, (viewer) => {
    const server = viewer.connectToServer();
    server.onMessage((message) => {
      if (hold && typeof message === "string" && JSON.parse(message).type === "linkTarget") {
        delayed = () => viewer.send(message);
      } else viewer.send(message);
    });
  });
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    }),
  );
  await page.keyboard.press("Control+t");
  const bar = page.getByLabel("Browser address");
  await bar.fill(origin);
  await bar.press("Enter");
  const canvas = page.locator(".bp-stream canvas");
  await expect
    .poll(() =>
      canvas.evaluate((node: HTMLCanvasElement) => {
        const pixel = node.getContext("2d")!.getImageData(50, 50, 1, 1).data;
        return pixel[1]! - pixel[0]!;
      }),
    )
    .toBeGreaterThan(200);
  await canvas.click({ button: "right", position: { x: 50, y: 50 } });
  await expect.poll(() => !!delayed).toBe(true);
  await canvas.click({ position: { x: 50, y: 180 } });
  hold = false;
  delayed!();
  await expect(canvas).toBeFocused();
  await canvas.click({ button: "right", position: { x: 50, y: 50 } });
  await expect(page.getByRole("button", { name: "Open link externally" })).toBeVisible();
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", origin + "/trail");
  await expect(bar).toHaveValue(origin + "/");
  await expect(canvas).toBeFocused();
});
