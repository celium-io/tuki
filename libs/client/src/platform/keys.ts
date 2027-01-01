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

// Workspace shortcuts use physical keys so changing the input language never disables them.
export const commands = {
  search: ["Search threads, projects and commands", "Ctrl+K"],
  settings: ["Settings", "Ctrl+,"],
  usage: ["Usage", "Ctrl+U"],
  sidebar: ["Toggle sidebar", "Ctrl+B"],
  newThread: ["New thread", "Ctrl+N"],
  sideChat: ["New side chat", "Ctrl+Shift+N"],
  focus: ["Focus message box", "Ctrl+J"],
  find: ["Find in thread", "Ctrl+F"],
  dictate: ["Dictate", "Ctrl+Shift+D"],
  project: ["Open project", "Ctrl+O"],
  open: ["Open file", "Ctrl+P"],
  files: ["Toggle files", "Ctrl+Shift+E"],
  changes: ["Review changes", "Ctrl+Shift+G"],
  terminal: ["Toggle terminal", "Ctrl+`"],
  browser: ["Toggle browser", "Ctrl+Shift+B"],
  tab: ["New browser tab", "Ctrl+T"],
} as const;
export type CommandId = keyof typeof commands;
export const commandIds = Object.keys(commands) as CommandId[];
export type Bindings = Record<CommandId, string>;
export const defaults = Object.fromEntries(
  commandIds.map((id) => [id, commands[id][1]]),
) as Bindings;

const names = new Map<string, string>(
  Object.entries({
    Backquote: "`",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Semicolon: ";",
    Quote: "'",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
  }),
);
for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") names.set("Key" + letter, letter);
for (const digit of "0123456789") names.set("Digit" + digit, digit);

export function bindingKey(code: string, command: boolean, alt: boolean, shift: boolean) {
  if (!command || alt) return;
  const key = names.get(code);
  if (key) return (shift ? "Ctrl+Shift+" : "Ctrl+") + key;
}

const validKeys = new Set(
  [...names.values()].flatMap((key) => ["Ctrl+" + key, "Ctrl+Shift+" + key]),
);

// A binding must be usable without stealing editing, system or panel controls.
const reservedActions = new Map([
  ["Ctrl+0", "Reset zoom"],
  ["Ctrl+Shift+0", "Reset zoom"],
  ["Ctrl+C", "Copy or interrupt"],
  ["Ctrl+V", "Paste"],
  ["Ctrl+X", "Cut"],
  ["Ctrl+A", "Select all"],
  ["Ctrl+Z", "Undo"],
  ["Ctrl+Shift+Z", "Redo"],
  ["Ctrl+Y", "Redo"],
  ["Ctrl+S", "Save file"],
  ["Ctrl+Shift+F", "Find in terminal"],
  ["Ctrl+W", "Close tab"],
  ["Ctrl+Shift+W", "Close window"],
  ["Ctrl+L", "Browser address"],
  ["Ctrl+R", "Reload page"],
  ["Ctrl+Shift+R", "Reload page"],
  ["Ctrl+Q", "Quit"],
  ["Ctrl+H", "Hide"],
  ["Ctrl+M", "Minimize"],
  ["Ctrl+Shift+C", "Copy in terminal"],
  ["Ctrl+Shift+V", "Paste in terminal"],
]);
export function reservedFor(key: string) {
  if (!validKeys.has(key)) return "Unsupported key combination";
  return reservedActions.get(key);
}

// A corrupt override must never silently replace another command.
export function readBindings(value: unknown): Bindings {
  if (!value || typeof value !== "object") return defaults;
  const next = { ...defaults };
  const seen = new Set<string>();
  for (const id of commandIds) {
    const key = Object.hasOwn(value, id) ? (value as Record<string, unknown>)[id] : defaults[id];
    if (typeof key !== "string" || (key && (reservedFor(key) || seen.has(key)))) return defaults;
    next[id] = key;
    if (key) seen.add(key);
  }
  return next;
}

export function shortcutIndex(bindings: Bindings) {
  const plain = new Map<string, CommandId>();
  const shifted = new Map<string, CommandId>();
  for (const id of commandIds) {
    const value = bindings[id];
    if (!value) continue;
    const index = value.startsWith("Ctrl+Shift+") ? shifted : plain;
    for (const [code, key] of names) if (value.endsWith("+" + key)) index.set(code, id);
  }
  return (code: string, command: boolean, alt: boolean, shift: boolean) =>
    command && !alt ? (shift ? shifted : plain).get(code) : undefined;
}
