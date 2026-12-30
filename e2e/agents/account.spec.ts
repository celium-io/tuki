import { type Page, expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

async function openAccount(page: Page) {
  await page.getByRole("button", { name: "Thread menu" }).click();
  await page.getByRole("menuitem", { name: "Agent account" }).click();
}

for (const version of ["1", "2"]) {
  test(`ACP v${version} distinguishes external and unnecessary sign-in in both clients`, async ({
    page: web,
    workspace,
  }) => {
    const status = join(workspace.dir, "account-status");
    const desktop = await workspace.open(`${import.meta.dirname}/../fixtures/account.ts`, {
      TUKI_TEST_ACCOUNT_ACP: version,
      TUKI_TEST_ACCOUNT_LOG: status,
      TUKI_TEST_EXTERNAL_AUTH: "1",
    });
    for (const state of ["unauthenticated", "status_unavailable", "not_required"]) {
      await writeFile(status, state);
      for (const page of [desktop, web]) {
        await openAccount(page);
        const dialog = page.getByRole("dialog");
        const expected =
          state === "status_unavailable"
            ? "This agent does not report sign-in status."
            : state.replaceAll("_", " ");
        await expect(dialog.getByText(expected, { exact: true })).toBeVisible();
        const guidance = dialog.getByText(/no ACP sign-in method/);
        if (state === "not_required") await expect(guidance).toHaveCount(0);
        else await expect(guidance).toBeVisible();
        await expect(dialog.getByRole("button", { name: /Sign in|Sign out/ })).toHaveCount(0);
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
      }
    }
  });

  test(`ACP v${version} account and terminal sign-in in Electron and web`, async ({
    page: web,
    workspace,
  }) => {
    const log = join(workspace.dir, "account.log");
    await writeFile(log, "");
    const desktop = await workspace.open(`${import.meta.dirname}/../fixtures/account.ts`, {
      TUKI_TEST_ACCOUNT_ACP: version,
      TUKI_TEST_ACCOUNT_LOG: log,
    });
    let writes = "";
    for (const page of [desktop, web]) {
      const dialog = page.getByRole("dialog");
      const click = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
      const signedOut = dialog.getByText("unauthenticated", { exact: true });
      const signedIn = dialog.getByText("authenticated / Work (active)", { exact: true });
      await openAccount(page);
      await expect(signedOut).toBeVisible();
      await expect(dialog.getByText("Work / requests / 30% used")).toBeVisible();
      await click("Sign in to Work");
      await expect(signedIn).toBeVisible();
      writes += "sign-in\n";
      await click("Sign out");
      await click("Cancel sign out");
      await expect(signedIn).toBeVisible();
      await click("Sign out");
      await click("Sign in via terminal");
      const terminal = dialog.locator(".xterm-rows");
      await expect(terminal).toContainText("Account terminal ready");
      await expect(dialog.getByRole("button", { name: "New terminal" })).toHaveCount(0);
      await page.keyboard.type("check");
      await page.keyboard.press("Enter");
      await expect(terminal).toContainText("Terminal input received");
      await click("Close terminal panel");
      await expect(dialog.getByText("Confirm sign out")).toHaveCount(0);
      await click("Close");
      await openAccount(page);
      await expect(signedIn).toBeVisible();
      expect(await readFile(log, "utf8")).toBe(writes);
      await click("Sign out");
      await click("Confirm sign out");
      await expect(signedOut).toBeVisible();
      await expect(dialog.getByText(/30% used/)).toHaveCount(0);
      await click("Close");
      writes += "sign-out\n";
      expect(await readFile(log, "utf8")).toBe(writes);
    }
    await openAccount(desktop);
    await expect(desktop.getByText("unauthenticated", { exact: true })).toBeVisible();
  });
}
