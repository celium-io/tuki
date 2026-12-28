import { expect } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";
import { macMenu } from "../../src/main/menu.ts";

test("the Mac menu leaves browser tab keys to the panel", async ({ desktop: { app } }) => {
  const { items, installed } = await app.evaluate(({ Menu }, template) => {
    const read = (menu: Electron.Menu | null): string[] =>
      (menu?.items ?? []).flatMap(({ role, accelerator, submenu }) => [
        ...(role ? [`${role}: ${accelerator ?? ""}`.toLowerCase()] : []),
        ...read(submenu ?? null),
      ]);
    return {
      items: read(Menu.buildFromTemplate(template)),
      installed: read(Menu.getApplicationMenu()),
    };
  }, macMenu);
  expect(installed).toEqual(process.platform === "darwin" ? items : []);
  // An unhandled ⌘W once closed the whole window.
  const closing = items.filter((item) => /[+](w|r)$/.test(item));
  expect(closing).toEqual(["close: shift+command+w"]);
  for (const role of ["quit", "undo", "cut", "copy", "paste", "selectall", "zoomin", "minimize"])
    expect(
      items.some((item) => item.startsWith(role + ": ")),
      role,
    ).toBe(true);
});

test("only the plain close key belongs to browser tabs", async ({ desktop: { page } }) => {
  await page.keyboard.press("Control+t");
  const address = page.getByLabel("Browser address");
  await expect(address).toBeFocused();
  // macOS offers a key to the menu only when the page leaves it unhandled.
  const unhandled = (shiftKey: boolean) =>
    address.evaluate(
      (field, shiftKey) =>
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            code: "KeyW",
            metaKey: true,
            shiftKey,
            bubbles: true,
            cancelable: true,
          }),
        ),
      shiftKey,
    );
  const tabs = page.locator(".bp-tab");
  await expect(tabs).toHaveCount(1);
  expect(await unhandled(true)).toBe(true);
  expect(await unhandled(false)).toBe(false);
  await expect(tabs).toHaveCount(0);
});
