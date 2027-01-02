import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { type AddressInfo } from "node:net";
import { once } from "node:events";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

test("project actions need a real review and show the result in a named terminal", async ({
  desktop: { page, button, prompt },
}) => {
  await button("Project actions").click();
  await button("Add local action").click();
  const dialog = page.getByRole("dialog", { name: "Project actions" });
  await dialog.getByLabel("Action ID").fill("check");
  await dialog.getByLabel("Button label").fill("Check");
  await dialog.getByLabel("Command", { exact: true }).fill("echo trail-ready");
  await button("Save action").click();
  await expect(button("Run Check")).toBeDisabled();
  await button("Trust command").click();
  await expect(page.locator(".xterm-rows")).toHaveCount(0);
  await button("Run Check").click();
  await expect(button("Terminal Check")).toBeVisible();
  await expect(page.locator(".xterm-rows")).toContainText("trail-ready");
  await expect(page.locator(".xterm-rows")).toContainText("Shell exited with code 0");
  await expect(button("Restart shell")).toHaveCount(0);
  await page.reload();
  await expect(prompt()).toBeVisible();
  await expect(button("Terminal Check")).toHaveCount(0);
});

test("an occupied preview keeps the failed command visible and leaves the other app alone", async ({
  desktop: { page, workspace, button },
}) => {
  let visits = 0;
  await using other = createServer((_, res) => {
    visits++;
    res.end("Other app");
  });
  other.listen(0, "127.0.0.1");
  await once(other, "listening");
  const port = (other.address() as AddressInfo).port;
  const preview = "http://localhost:" + port + "/trail";
  await writeFile(
    join(workspace, "serve.cjs"),
    "require('node:http').createServer().on('error',err=>{console.log(err.code);process.exitCode=1}).listen(" +
      port +
      ",'127.0.0.1')",
  );
  await writeFile(
    join(workspace, "tuki.json"),
    JSON.stringify({
      actions: [{ id: "serve", label: "Preview", command: "node serve.cjs", preview }],
    }),
  );
  await button("Project actions").click();
  await button("Trust command").click();
  await button("Run Preview").click();
  await expect(page.getByRole("status").filter({ hasText: "already in use" })).toBeVisible();
  await expect(page.locator(".xterm-rows")).toContainText(/EADDRINUSE.*Shell exited with code 1/);
  await expect(button("Terminal Preview")).toBeVisible();
  await expect(page.getByLabel("Browser address")).toHaveCount(0);
  expect(visits).toBe(0);
});

test("a reviewed project action opens its loopback preview only after the server starts", async ({
  desktop: { page, workspace, button },
}) => {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as AddressInfo).port;
  reservation.close();
  await once(reservation, "close");
  const preview = "http://127.0.0.1:" + port + "/trails";
  await writeFile(
    join(workspace, "serve.cjs"),
    "const api=require('node:http').createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<title>Trail maps</title>')});" +
      "setTimeout(()=>api.listen(" +
      port +
      ",'127.0.0.1'),300);setTimeout(()=>process.exit(),20000);",
  );
  await writeFile(
    join(workspace, "tuki.json"),
    JSON.stringify({
      actions: [{ id: "serve", label: "Preview", command: "node serve.cjs", preview }],
    }),
  );
  await button("Project actions").click();
  await expect(button("Run Preview")).toBeDisabled();
  await button("Trust command").click();
  await expect(page.getByLabel("Browser address")).toHaveCount(0);
  await button("Run Preview").click();
  await expect(page.getByLabel("Browser address")).toHaveValue(preview);
  await expect(page.getByRole("tab", { name: "Trail maps", selected: true })).toBeVisible();
  await page.getByRole("tab", { name: "Terminal" }).click();
  await expect(button("Terminal Preview")).toBeVisible();
  await button("Kill terminal 1").click();
});
