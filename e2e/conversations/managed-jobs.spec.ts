import { expect, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("a desktop benchmark holds a web build until the process exits", async ({
  workspace,
  page: web,
}) => {
  const file = (name: string) => join(workspace.dir, name);
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("Missing preview port");
  reservation.close();
  await once(reservation, "close");
  const preview = "http://127.0.0.1:" + address.port;
  await writeFile(
    file("tuki.json"),
    JSON.stringify({
      actions: [
        { id: "measure", label: "Measure", resource: "performance", command: "node measure.cjs" },
        { id: "build", label: "Build", resource: "heavy", command: "node build.cjs", preview },
      ],
    }),
  );
  await writeFile(
    file("measure.cjs"),
    "setInterval(()=>{if(require('node:fs').existsSync('release'))process.exit(0)},50);setTimeout(()=>process.exit(1),45000)",
  );
  await writeFile(file("build.cjs"), "require('node:fs').appendFileSync('proof','built')");
  const desktop = await workspace.open(peer);
  await desktop.setViewportSize({ width: 1024, height: 768 });
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Review trails");
  await message.press("Enter");
  await expect(desktop.getByText("Received: Review trails", { exact: true })).toBeVisible();
  await desktop
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(desktop.locator(".crumb strong")).toHaveText("New thread");
  await button(desktop, "Project actions").click();
  for (const label of ["Measure", "Build"]) {
    const row = desktop.getByRole("listitem").filter({ has: button(desktop, "Run " + label) });
    await row.getByRole("button", { name: "Trust command" }).click();
    await expect(button(desktop, "Run " + label)).toBeEnabled();
  }
  await button(desktop, "Run Measure").click();
  await button(web, "Project actions").click();
  await expect(web.getByRole("region", { name: "Jobs on this host" })).toContainText("Running", {
    timeout: 15000,
  });
  await button(web, "Run Build").click();
  const waiting = web.getByRole("status").filter({ hasText: /Waiting for Measure to finish/ });
  await expect(waiting).toBeVisible();
  await button(web, "View jobs").click();
  await expect(
    web.getByRole("region", { name: "Jobs on this host" }).getByRole("listitem"),
  ).toHaveText([/Measure.*Running/, /Build.*Waiting/]);
  await button(web, "Cancel").click();
  await expect(waiting).toHaveCount(0);
  await button(web, "Project actions").click();
  await expect(
    web.getByRole("region", { name: "Jobs on this host" }).getByRole("listitem"),
  ).toHaveCount(1);
  await button(web, "Run Build").click();
  await expect(waiting).toBeVisible();
  await button(desktop, "Project actions").click();
  const jobs = desktop.getByRole("region", { name: "Jobs on this host" });
  await expect(jobs.getByRole("listitem")).toHaveText([/Measure.*Running/, /Build.*Waiting/]);
  await button(desktop, "Close project actions").click();
  await button(desktop, "Close panel").click();
  await desktop
    .getByRole("button", { name: /^Project activity in / })
    .first()
    .click();
  const board = desktop.getByRole("region", { name: "Project activity" });
  await expect(
    board.getByRole("region", { name: "Jobs on this host" }).getByRole("listitem"),
  ).toHaveText([/Measure.*Running/, /Build.*Waiting/]);
  const recent = board.getByRole("region", { name: "Recently finished" });
  await expect(recent).toContainText("Review trails");
  let visits = 0;
  await using other = createServer((_, res) => {
    visits++;
    res.end("Other app");
  });
  other.listen(address.port, "127.0.0.1");
  await once(other, "listening");
  await writeFile(file("release"), "");
  await expect(waiting).toHaveCount(0, { timeout: 15000 });
  await expect(jobs).toHaveCount(0);
  await expect(recent).toContainText("Review trails");
  expect(await readFile(file("proof"), "utf8")).toBe("built");
  await expect(web.getByRole("status").filter({ hasText: "already in use" })).toBeVisible();
  await expect(web.locator(".xterm-rows:visible")).toContainText("Shell exited with code 0");
  await expect(web.getByLabel("Browser address")).toHaveCount(0);
  expect(visits).toBe(0);
});
