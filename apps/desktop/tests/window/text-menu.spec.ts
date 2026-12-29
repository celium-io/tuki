import { expect } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";

test("spelling choices use the clicked word and respect disabled edits", async ({
  desktop: { app },
}) => {
  // Supply a fixed dictionary result across OS languages. Never write to the system dictionary.
  const result = await app.evaluate(({ BrowserWindow, Menu }) => {
    const contents = BrowserWindow.getAllWindows()[0]!.webContents;
    const actions: string[] = [];
    const menus: string[][] = [];
    const session = contents.session;
    const original = session.addWordToSpellCheckerDictionary;
    const replace = contents.replaceMisspelling;
    const popup = Menu.prototype.popup;
    try {
      contents.replaceMisspelling = (word) => {
        actions.push("replace " + word);
      };
      session.addWordToSpellCheckerDictionary = (word) => {
        actions.push("add " + word);
        return true;
      };
      Menu.prototype.popup = function () {
        menus.push(
          this.items
            .filter((item) => item.enabled && item.type !== "separator")
            .map((item) => item.role || item.label),
        );
        for (const item of this.items)
          if (item.label === "really" || item.label === "Add to Dictionary")
            item.click(undefined, undefined, undefined);
      };
      const params = {
        isEditable: true,
        frame: contents.mainFrame,
        misspelledWord: "realy",
        dictionarySuggestions: ["really", "relay"],
        editFlags: { canPaste: false, canCut: false, canCopy: true, canSelectAll: true },
      };
      contents.emit("context-menu", {}, params);
      contents.emit("context-menu", {}, { ...params, frame: null });
      contents.emit(
        "context-menu",
        {},
        { ...params, misspelledWord: "", dictionarySuggestions: [] },
      );
    } finally {
      contents.replaceMisspelling = replace;
      session.addWordToSpellCheckerDictionary = original;
      Menu.prototype.popup = popup;
    }
    return { menus, actions };
  });
  expect(result).toEqual({
    menus: [
      ["really", "relay", "Add to Dictionary", "copy", "selectall"],
      ["copy", "selectall"],
    ],
    actions: ["replace really", "add realy"],
  });
});

test("right click offers editing and preserves custom menus", async ({
  desktop: { app, page, prompt, send },
}) => {
  await app.evaluate(({ Menu }) => {
    const menus: string[][] = [];
    Object.assign(globalThis, { menus });
    Menu.prototype.popup = function () {
      menus.push(this.items.map((item) => item.role || item.label));
    };
  });
  const menus = () =>
    app.evaluate(() => (globalThis as typeof globalThis & { menus: string[][] }).menus);
  await prompt().fill("Garden map");
  await prompt().selectText();
  await prompt().click({ button: "right" });
  await expect.poll(menus).toEqual([expect.arrayContaining(["cut", "copy", "paste", "selectall"])]);
  await send("Garden map");
  const reply = page.locator(".message.agent .prose p");
  await expect(reply).toHaveText("Received: Garden map");
  await reply.selectText();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("Received: Garden map");
  await reply.click({ button: "right" });
  await expect.poll(menus).toHaveLength(2);
  expect((await menus())[1]).toEqual(["copy"]);
  await page.locator(".thread-name").filter({ hasText: "Garden map" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Pin", exact: true })).toBeVisible();
  expect(await menus()).toHaveLength(2);
});
