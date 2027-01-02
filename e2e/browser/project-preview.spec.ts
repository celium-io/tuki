import { expect } from "@playwright/test";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { writeFile, readFile, unlink } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const html =
  '<link rel="stylesheet" href="style.css"><h1>Daypack</h1><output>0/0</output><script src="app.js"></script>';
const script = `const box = document.createElement("input");
box.type = "checkbox";
box.checked = localStorage.getItem("packed") === "yes";
document.body.append(box);
function render(){document.querySelector("output").textContent = box.checked ? "1/1" : "0/1";}
box.onchange = () => {localStorage.setItem("packed",box.checked ? "yes" : "no");render()};
render();`;
const style = "body {color: rgb(18, 74, 69)}";
for (const client of ["desktop", "web"]) {
  test(
    client + " opens an HTML link, explains offline limits and reloads a running app",
    async ({ workspace, page }) => {
      const hits: string[] = [];
      const server = createServer((req, res) => {
        hits.push(req.url!);
        if (req.url === "/app.js")
          res.writeHead(200, { "content-type": "application/javascript" }).end(script);
        else if (req.url === "/style.css")
          res.writeHead(200, { "content-type": "text/css" }).end(style);
        else res.writeHead(200, { "content-type": "text/html" }).end(html);
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/";
        await writeFile(join(workspace.dir, "index.html"), html);
        await writeFile(
          join(workspace.dir, "inline.html"),
          "<style>" + style + "</style><output>0/0</output><script>" + script + "</script>",
        );
        await writeFile(
          join(workspace.dir, "tuki.json"),
          JSON.stringify({
            actions: [{ id: "check", label: "Check", command: "echo starting", preview: url }],
          }),
        );
        const desktop = await workspace.open(peer);
        const p = client === "desktop" ? desktop : page;
        const button = (name: string | RegExp) => p.getByRole("button", { name, exact: true });
        const msg = p.getByRole("textbox", { name: "Message", exact: true });
        await msg.fill("[Open](index.html) and [Inline](inline.html)");
        await msg.press("Enter");
        const link = (name: string) =>
          p.locator(".message.agent").getByRole("link", { name, exact: true });
        await link("Open").click();
        await button(/^View source/).click();
        await expect(p.locator(".cm-content")).toContainText("style.css");
        await expect(p.locator(".panel-tab[data-page]")).toHaveCount(0);
        const files = p.getByRole("region", { name: "Project files" });
        const refresh = files.getByRole("button", { name: "Refresh", exact: true });
        await unlink(join(workspace.dir, "index.html"));
        await refresh.click();
        await expect(files.getByRole("alert")).toBeVisible();
        await expect(button("Open HTML")).toBeDisabled();
        await link("Open").click();
        await expect(button("Open HTML")).toHaveCount(0);
        await expect(files.getByRole("alert")).toBeVisible();
        await writeFile(join(workspace.dir, "index.html"), html + "<p>Restored</p>");
        await refresh.click();
        await expect(p.locator(".cm-content")).toContainText("Restored");
        await expect(p.getByRole("dialog", { name: "Open HTML" })).toHaveCount(0);
        await button("Open HTML").click();
        await button(/^Offline preview/).click();
        const warning = p.locator(".bp-error");
        await expect(warning).toContainText("blocked a resource");
        const comment = button("Comment on element");
        await comment.click();
        const pick = button("Select an element");
        await expect(pick).toBeFocused();
        await pick.press("Escape");
        await expect(comment).toBeFocused();
        await expect(warning).toContainText("blocked a resource");
        await expect(button("Run project")).toBeEnabled();
        expect(hits).toEqual([]);
        await button("Reload").click();
        await expect(warning).toContainText("blocked a resource");
        await link("Inline").click();
        await button(/^Offline preview/).click();
        await expect(warning).toContainText("browser storage is blocked");
        const other = client === "desktop" ? page : desktop;
        await other.getByRole("button", { name: "Browser", exact: true }).click();
        await other
          .locator(".panel-tab[data-page]")
          .filter({ hasText: "inline.html" })
          .first()
          .click();
        await expect(other.locator(".bp-error")).toContainText("storage is blocked");
        await expect(other.getByRole("button", { name: "Run project", exact: true })).toHaveCount(
          0,
        );
        await button("Run project").click();
        const dialog = p.getByRole("dialog", { name: "Run project" });
        await expect(dialog.getByText("echo starting")).toBeVisible();
        await expect(button("Run Check")).toBeDisabled();
        const address = dialog.getByRole("textbox", { name: /Already running/ });
        await address.fill("https://example.org:8080");
        await button("Open local app").click();
        await expect(dialog.getByRole("alert")).toContainText("Enter a port");
        await p.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await link("Open").click();
        await button(/^Run project/).click();
        await button("Use this address").click();
        await expect(address).toHaveValue(url);
        expect(hits).toEqual([]);
        await button("Open local app").click();
        await expect(p.getByLabel("Browser address")).toHaveValue(url);
        await expect
          .poll(() => hits)
          .toEqual(expect.arrayContaining(["/", "/style.css", "/app.js"]));
        const read = (click = false) =>
          workspace.application.evaluate(({ BrowserWindow, WebContentsView }, click) => {
            const view = BrowserWindow.getAllWindows()[0]!.contentView.children.at(-1);
            if (view instanceof WebContentsView)
              return view.webContents.executeJavaScript(
                (click ? "document.querySelector('input').click();" : "") +
                  "[document.querySelector('output')?.textContent,getComputedStyle(document.body).color]",
              );
          }, click);
        await expect.poll(() => read()).toEqual(["0/1", "rgb(18, 74, 69)"]);
        expect(await read(true)).toEqual(["1/1", "rgb(18, 74, 69)"]);
        hits.length = 0;
        await button("Reload").click();
        await expect.poll(() => hits).toContain("/");
        await expect.poll(() => read()).toEqual(["1/1", "rgb(18, 74, 69)"]);
        await expect(p.getByRole("button", { name: /^Terminal Check/ })).toHaveCount(0);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
  );
}

test("a headless preview opens a project command only after review and Run", async ({
  workspace,
  page,
}) => {
  const file = (name: string) => join(workspace.dir, name);
  const starts = file("starts");
  await writeFile(file("index.html"), html);
  await writeFile(file("start.cjs"), "require('node:fs').appendFileSync('starts','x')");
  await writeFile(
    file("tuki.json"),
    JSON.stringify({ actions: [{ id: "site", label: "Site", command: "node start.cjs" }] }),
  );
  await workspace.open(peer, { TUKI_BROWSER_HOST: "headless" });
  const msg = page.getByRole("textbox", { name: "Message", exact: true });
  await msg.fill("[Open](index.html)");
  await msg.press("Enter");
  await page.locator(".message.agent").getByRole("link", { name: "Open" }).click();
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
  await button(/^Offline preview/).click();
  await expect(page.locator(".bp-error")).toContainText("blocked a resource");
  await button("Run project").click();
  await expect(button("Run Site")).toBeDisabled();
  await expect(page.getByText("node start.cjs", { exact: true })).toBeVisible();
  await button("Trust command").click();
  await expect(button("Run Site")).toBeEnabled();
  await button("Close project actions").click();
  await button("Run project").click();
  await expect(button("Run Site")).toBeEnabled();
  expect(existsSync(starts)).toBe(false);
  await button("Run Site").click();
  await expect.poll(() => existsSync(starts)).toBe(true);
  await expect(page.locator(".xterm-rows:visible")).toContainText("Shell exited with code 0", {
    timeout: 15000,
  });
  expect(await readFile(starts, "utf8")).toBe("x");
});
