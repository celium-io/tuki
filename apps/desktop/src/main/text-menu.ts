import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";

export function installTextMenu(win: BrowserWindow) {
  const contents = win.webContents;
  contents.on("context-menu", (event, params) => {
    if (event.defaultPrevented || params.frame !== contents.mainFrame) return;
    const { isEditable, selectionText, editFlags, misspelledWord, dictionarySuggestions } = params;
    if (!isEditable && (!selectionText || !editFlags.canCopy)) return;
    const items: MenuItemConstructorOptions[] = [];
    if (isEditable && misspelledWord && params.formControlType !== "input-password") {
      for (const word of dictionarySuggestions)
        items.push({ label: word, click: () => contents.replaceMisspelling(word) });
      items.push(
        {
          label: "Add to Dictionary",
          click: () => contents.session.addWordToSpellCheckerDictionary(misspelledWord),
        },
        { type: "separator" },
      );
    }
    if (isEditable) items.push({ role: "cut", enabled: editFlags.canCut });
    items.push({ role: "copy", enabled: editFlags.canCopy });
    if (isEditable)
      items.push(
        { role: "paste", enabled: editFlags.canPaste },
        { type: "separator" },
        { role: "selectAll", enabled: editFlags.canSelectAll },
      );
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}
