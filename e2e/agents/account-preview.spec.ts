import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("preview consent belongs to one account and only the desktop can give it", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await desktop.evaluate(
    (command) =>
      window.tuki.remote.request({
        type: "saveAgent",
        id: "registry-kiro",
        revision: null,
        agent: { name: "Kiro CLI", version: "3.14.0", command, enabled: true },
      }),
    [process.execPath, peer, "--fixture-home=KIRO_HOME"],
  );
  const add = { name: "Add account (preview)", exact: true };
  const account = { name: "Kiro CLI", exact: true };
  for (const page of [desktop, web]) {
    await page.keyboard.press("Control+Comma");
    await page.getByRole("button", { name: "Providers & accounts" }).click();
    await expect(page.getByRole("region", account)).toBeVisible();
  }
  await expect(web.getByRole("button", add)).toHaveCount(0);
  const card = desktop.getByRole("region", account);
  const dialog = desktop.getByRole("dialog");
  const accept = dialog.getByRole("checkbox", { name: /Try multiple accounts/ });
  const submit = dialog.getByRole("button", { name: "Add and sign in" });
  await card.getByRole("button", add).click();
  await expect(dialog.getByText(/simulated accounts only/)).toBeVisible();
  await expect(dialog.getByText(/Check the active account before sending/)).toBeVisible();
  await dialog.getByLabel("Name").fill("Work");
  await expect(submit).toBeDisabled();
  await accept.check();
  await expect(submit).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(card.getByRole("listitem")).toHaveCount(1);
  await card.getByRole("button", add).click();
  await expect(accept).not.toBeChecked();
  await dialog.getByLabel("Name").fill("Work");
  await accept.check();
  await submit.click();
  await expect(dialog.getByRole("heading")).toHaveText("Kiro CLI · Work account");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(web.getByRole("region", account).getByRole("listitem")).toHaveCount(2);
  await expect(card.getByRole("button", { name: "Manage Default" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Manage Work" })).toBeVisible();
});
