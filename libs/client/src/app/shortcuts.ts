import { useEffect, useEffectEvent, useRef } from "react";
import { macMenuKey } from "../platform/browser";

export function useWorkspaceShortcuts(
  blocked: boolean,
  handle: (event: KeyboardEvent, lastChat: string) => void,
) {
  // Focus can fall back to the page, so remember which chat was used last.
  const lastChat = useRef("prompt");
  const markMain = () => (lastChat.current = "prompt");
  const markSide = () => (lastChat.current = "side-prompt");
  const hotkey = useEffectEvent((event: KeyboardEvent) => {
    if (blocked || event.defaultPrevented || event.isComposing || event.repeat) return;
    if (macMenuKey(event)) return;
    handle(event, lastChat.current);
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => hotkey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
  return { markMain, markSide };
}
