import { expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

test("a desktop benchmark holds a web build until the process exits", async ({
  workspace,
  page: web,
}) => {
  const file = (name: string) => join(workspace.dir, name);
  await writeFile(
    file("tuki.json"),
    JSON.stringify({
      actions: [
        { id: "measure", label: "Measure", resource: "performance", command: "node measure.cjs" },
        { id: "build", label: "Build", resource: "heavy", command: "node build.cjs" },
      ],
    }),
  );
  await writeFile(
    file("measure.cjs"),
    "setInterval(()=>{if(require('node:fs').existsSync('release'))process.exit(0)},50);setTimeout(()=>process.exit(1),45000)",
  );
  await writeFile(file("build.cjs"), "require('node:fs').appendFileSync('proof','built')");
  const desktop = await workspace.open("session-options.ts");
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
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
  const waiting = web.getByText(/Waiting for capacity/);
  await expect(waiting).toBeVisible();
  await button(desktop, "Project actions").click();
  const jobs = desktop.getByRole("region", { name: "Jobs on this host" });
  await expect(jobs.getByRole("listitem")).toHaveText([/Measure.*Running/, /Build.*Waiting/]);
  await writeFile(file("release"), "");
  await expect(waiting).toHaveCount(0, { timeout: 15000 });
  await expect(jobs).toHaveCount(0);
  expect(await readFile(file("proof"), "utf8")).toBe("built");
});
