import { expect, type ElectronApplication, type Page } from "@playwright/test";

export function isWorkspace(page: Page) {
  return /^file:\/\/[^?#]*\/renderer\/index\.html(?:[?#]|$)/.test(page.url());
}

// Windows reserves caption space against the native frame, even in an emulated viewport.
export async function resizeWorkspaceWindow(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
) {
  const win = await app.browserWindow(page);
  const contentWidth = await win.evaluate(
    (window, size) => {
      window.setSize(size.width, size.height);
      return window.getContentSize()[0];
    },
    { width, height },
  );
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(contentWidth);
}

// Restoration can close the first window. On Windows even the workspace opens
// on a temporary document, so check live pages again as navigation commits.
export async function workspaceWindow(app: ElectronApplication, timeout = 30_000) {
  let page: Page | undefined;
  await expect
    .poll(
      () => {
        if (app.context().isClosed())
          throw new Error("Electron closed before opening the Tuki workspace");
        page = app.windows().find(isWorkspace);
        return page;
      },
      { timeout, message: "Waiting for the Tuki workspace renderer" },
    )
    .toBeDefined();
  const win = await app.browserWindow(page!);
  expect(await win.evaluate((win) => win.isVisible() || win.isFocused())).toBe(false);
  return page!;
}

export async function findCommand(page: Page, name: string) {
  const input = page.locator(".palette").getByRole("combobox");
  if (!(await input.isVisible())) {
    // A focused terminal can consume the keystroke after a project action.
    await page.getByRole("button", { name: "Thread menu" }).press("ControlOrMeta+k");
  }
  await input.fill(name);
  return page.getByRole("group", { name: "Actions" }).getByRole("option", { name });
}

export async function runCommand(page: Page, name: string) {
  const command = await findCommand(page, name);
  await expect(command).toBeEnabled();
  await command.click();
}
