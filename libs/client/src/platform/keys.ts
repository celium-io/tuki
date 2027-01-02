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
export const previousThreadKey = "Ctrl+Tab";
const system = [previousThreadKey, "Ctrl+`"];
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
  shortcuts: ["Keyboard shortcuts", "Ctrl+/"],
  effort: ["Choose effort level", "Ctrl+Shift+L"],
  approvals: ["Choose approval mode", "Ctrl+Shift+Y"],
  thread1: ["Go to thread 1", "Ctrl+1"],
  thread2: ["Go to thread 2", "Ctrl+2"],
  thread3: ["Go to thread 3", "Ctrl+3"],
  thread4: ["Go to thread 4", "Ctrl+4"],
  thread5: ["Go to thread 5", "Ctrl+5"],
  thread6: ["Go to thread 6", "Ctrl+6"],
  thread7: ["Go to thread 7", "Ctrl+7"],
  thread8: ["Go to thread 8", "Ctrl+8"],
  thread9: ["Go to thread 9", "Ctrl+9"],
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
  nextWaiting: ["Next waiting thread", "Ctrl+Shift+."],
  focusApproval: ["Focus approval request", "Ctrl+Shift+,"],
  bookmarks: ["Switch between chat and bookmark", "Ctrl+Shift+O"],
  visibility: ["Cycle conversation visibility", "Ctrl+Shift+;"],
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
    // Existing profiles could already assign this new default to another command.
    if (
      (id === "nextWaiting" ||
        id === "focusApproval" ||
        id === "bookmarks" ||
        id === "visibility") &&
      !Object.hasOwn(value, id) &&
      seen.has(defaults[id])
    ) {
      next[id] = "";
      continue;
    }
    const key = Object.hasOwn(value, id) ? (value as Record<string, unknown>)[id] : defaults[id];
    if (typeof key !== "string" || (key && (reservedFor(key) || seen.has(key)))) return defaults;
    next[id] = key;
    if (key) seen.add(key);
  }
  return next;
}

export function assignBinding(
  bindings: Bindings,
  id: CommandId,
  key: string,
  swap: boolean,
): Bindings {
  const conflict = commandIds.find((other) => other !== id && bindings[other] === key);
  const next = { ...bindings, [id]: key };
  if (conflict) next[conflict] = swap ? bindings[id] : "";
  return next;
}

export function browserTakes(key: string, mac: boolean) {
  // The Mac web labels for new thread and tab use Control instead of Command.
  if (mac && reserved.includes(key)) return false;
  if (mac && ["Ctrl+,", "Ctrl+[", "Ctrl+]", "Ctrl+Shift+H"].includes(key)) return true;
  if (!mac && key === "Ctrl+Shift+O") return true;
  return /^Ctrl\+(?:[1-9BDEFGJKNOPTU]|Shift\+[BDEGIJMNPT])$/.test(key);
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

export function normalizeShortcut(value: string) {
  return value
    .toLowerCase()
    .replaceAll(/command|cmd|control|⌘|⌃/g, "ctrl")
    .replaceAll("⌥", "alt")
    .replaceAll("⇧", "shift")
    .replaceAll(/[+\s]/g, "")
    .replace("shiftctrl", "ctrlshift");
}
export const sendShortcut = (modified: boolean) => (modified ? "Ctrl+Enter" : "Enter");
export const phraseKeys = Array.from({ length: 9 }, (_, i) => "Alt+" + (i + 1));
