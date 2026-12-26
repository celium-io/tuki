type Key = Pick<KeyboardEvent, "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"> & {
  target: EventTarget | null;
  getModifierState(key: string): boolean;
};

// Match the physical number row. The character differs between layouts, and
// AltGr plus a number types symbols such as @ and €. The numpad enters Alt codes.
export function phraseSlot(event: Key) {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.getModifierState("AltGraph")) return;
  // A dialog, menu or web page keeps its own keys.
  if ((event.target as Element | null)?.closest?.("dialog,[role=dialog],[role=menu],.tuki-browser"))
    return;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  return digit ? Number(digit) : undefined;
}

// Use the visible button so the key and a click always do the same thing.
export function pressPhrase(inputId: string, slot: number) {
  const button = [inputId, "prompt", "side-prompt"]
    .map((id) =>
      document
        .getElementById(id)
        ?.closest(".composer-area")
        ?.querySelector<HTMLButtonElement>(`[data-phrase="${slot}"]`),
    )
    // A phone-width window shows one chat at a time.
    .find((candidate) => candidate?.checkVisibility());
  button?.click();
  return !!button;
}

const mac = typeof navigator !== "undefined" && navigator.platform.includes("Mac");
export const phraseKey = (slot: number) => (mac ? "⌥" : "Alt+") + slot;
