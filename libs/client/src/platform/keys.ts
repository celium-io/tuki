export interface Keyboard {
  mac: boolean;
  /** A browser tab, where the browser takes some shortcuts before the page sees them. */
  browser: boolean;
}

const here: Keyboard =
  typeof navigator === "undefined"
    ? { mac: false, browser: false }
    : {
        mac: navigator.platform.includes("Mac"),
        browser: !navigator.userAgent.includes("Electron/"),
      };

export const onMac = here.mac;

/** The key held for shortcuts that use Control on every system. */
export const controlKey = here.mac ? "⌃" : "Ctrl";

// ⌘Tab switches apps and ⌘` switches windows, so these stay on Control.
const system = ["Ctrl+Tab", "Ctrl+`"];
// Browsers open their own window or tab for ⌘N, ⇧⌘N and ⌘T.
const reserved = ["Ctrl+N", "Ctrl+Shift+N", "Ctrl+T"];

function command(keys: string, { mac, browser }: Keyboard) {
  return mac && !system.includes(keys) && !(browser && reserved.includes(keys));
}

/** Name a shortcut for the viewer's keyboard. Write it as `Ctrl+Shift+E`. */
export function keyLabel(keys: string, keyboard = here) {
  if (!keyboard.mac) return keys;
  const symbols: Record<string, string> = {
    Ctrl: command(keys, keyboard) ? "⌘" : "⌃",
    Alt: "⌥",
    Shift: "⇧",
  };
  const parts = keys.split("+").map((key) => symbols[key] ?? key);
  // Apple lists the modifiers in this order, before the key.
  const order = (key: string) => "⌃⌥⇧⌘".indexOf(key) + 1 || 5;
  return parts.sort((a, b) => order(a) - order(b)).join("");
}

/** The same shortcut beside a menu item, where Windows and Linux separate keys with spaces. */
export const menuKeys = (keys: string, keyboard = here) =>
  keyLabel(keys, keyboard).replaceAll("+", " ");

/** The same shortcut for `aria-keyshortcuts`. */
export const ariaKeys = (keys: string, keyboard = here) =>
  keys.replace("Ctrl", command(keys, keyboard) ? "Meta" : "Control");
