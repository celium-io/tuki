import { onMac } from "../platform/keys.ts";

type Key = Pick<KeyboardEvent, "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"> & {
  target: EventTarget | null;
  getModifierState(key: string): boolean;
};

// Match the physical number row. The character differs between layouts, and
// AltGr plus a number types symbols such as @ and €. The numpad enters Alt codes.
// A Mac has no AltGr, but Firefox reports Option as both Alt and AltGr there.
export function phraseSlot(event: Key, mac = onMac) {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!mac && event.getModifierState("AltGraph")) return;
  // A dialog, menu or web page keeps its own keys.
  if ((event.target as Element | null)?.closest?.("dialog,[role=dialog],[role=menu],.tuki-browser"))
    return;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  return digit ? Number(digit) : undefined;
}

// Number shortcuts use the phrase directly. Activating the button opens its preview.
export function phraseShortcut(button: HTMLButtonElement | null, use: () => void) {
  if (!button) return;
  button.addEventListener("tuki:use-phrase", use);
  return () => button.removeEventListener("tuki:use-phrase", use);
}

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
  button?.dispatchEvent(new Event("tuki:use-phrase"));
  return !!button;
}
