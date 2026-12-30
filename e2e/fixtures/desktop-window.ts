import { expect, type ElectronApplication, type Page } from "@playwright/test";

export function isWorkspace(page: Page) {
  return /^file:\/\/[^?#]*\/renderer\/index\.html(?:[?#]|$)/.test(page.url());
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
  return page!;
}
