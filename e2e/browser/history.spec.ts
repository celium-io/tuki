import { expect } from "@playwright/test";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

async function site(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  return "http://127.0.0.1:" + address.port;
}

for (const mode of ["native", "headless"]) {
  test(
    mode + " only reopens a confirmed local page after restart",
    async ({ workspace, page: other }) => {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(request.url!);
        if (request.url === "/start") {
          response.writeHead(302, { location: "/flowers?filter=blue#top" });
          response.end();
          return;
        }
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<title>Wildflowers</title><a href='/map'>Map</a>");
      });
      const url = (await site(server)) + "/flowers";
      try {
        const env = { TUKI_BROWSER_HOST: mode };
        const page = await workspace.open(peer, env);
        await page.keyboard.press("Control+Shift+b");
        const input = page.getByLabel("Browser address");
        await input.fill(
          mode === "headless" ? new URL("/start", url).href : url + "?filter=blue#top",
        );
        await input.press("Enter");
        const tab = page.getByRole("tab", { name: /Wildflowers/ });
        await expect(tab).toBeVisible();
        await expect(page.getByRole("button", { name: "Reload", exact: true })).toBeVisible();
        await tab.click({ button: "middle" });
        await expect(tab).toHaveCount(0);
        await other.keyboard.press("Control+Shift+b");
        await other.getByRole("button", { name: "History", exact: true }).click();
        await expect(other.getByText("No browsing history")).toBeVisible();
        await workspace.close();
        const restored = await workspace.open(peer, env);
        await expect(restored.getByRole("tab", { name: /Wildflowers/ })).toHaveCount(0);
        await restored.keyboard.press("Control+Shift+t");
        await expect(restored.getByLabel("Browser address")).toHaveValue(url);
        await expect.poll(() => requests.includes("/flowers")).toBe(true);
        await restored.getByRole("button", { name: "History", exact: true }).click();
        await expect(restored.getByRole("button", { name: url, exact: true })).toBeVisible();
        await restored.getByRole("button", { name: "Clear browsing history" }).click();
        await expect(restored.getByText("No browsing history")).toBeVisible();
      } finally {
        server.close();
        server.closeAllConnections();
      }
    },
  );
}
