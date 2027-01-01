import { useEffect, useEffectEvent, useRef } from "react";
import { sideInputId } from "./focusPrompt";
import { macMenuKey } from "../platform/browser";
import { defaults, type CommandId } from "../platform/keys";
import { useHost } from "../host/host";
import { useBindings, workspaceShortcut } from "./bindings";

export function useWorkspaceShortcuts(
  blocked: boolean,
  handle: (
    action: CommandId | undefined,
    lastChat: string,
    code: string,
    event?: KeyboardEvent,
  ) => boolean | undefined,
) {
  const bindings = useBindings();
  const browser = useHost().platform?.browser;
  const lastChat = useRef("prompt");
  const markMain = () => (lastChat.current = "prompt");
  const markSide = (id: string) => (lastChat.current = sideInputId(id));
  const hotkey = useEffectEvent((event: KeyboardEvent, terminal: boolean) => {
    if (blocked || event.defaultPrevented || event.isComposing || macMenuKey(event)) return;
    const action = workspaceShortcut(
      event.code,
      event.ctrlKey || event.metaKey,
      event.altKey,
      event.shiftKey,
    );
    // Leave shell history and line editing alone unless the user explicitly rebound the key.
    if (
      terminal &&
      (!action ||
        (action !== "terminal" &&
          action !== "shortcuts" &&
          action !== "effort" &&
          action !== "nextWaiting" &&
          action !== "approvals" &&
          !action.startsWith("thread") &&
          bindings[action] === defaults[action]))
    )
      return;
    if (event.repeat) {
      if (action) {
        event.preventDefault();
        if (terminal) event.stopPropagation();
      }
      return;
    }
    if (handle(action, lastChat.current, event.code, event)) {
      event.preventDefault();
      if (terminal) event.stopPropagation();
    }
  });
  const native = useEffectEvent((action: CommandId, code: string, key: string) => {
    if (!blocked && bindings[action] === key) handle(action, lastChat.current, code);
  });
  useEffect(() => {
    browser?.setBindings?.(bindings);
  }, [bindings, browser]);
  useEffect(() => {
    const unsubscribe = browser?.onWorkspaceShortcut?.((...args) => native(...args));
    // xterm handles keydown before it bubbles to the workspace.
    const inTerminal = (event: KeyboardEvent) =>
      event.target instanceof Element && !!event.target.closest(".ws-terminal");
    const capture = (event: KeyboardEvent) => {
      if (inTerminal(event)) hotkey(event, true);
    };
    const listen = (event: KeyboardEvent) => {
      if (!inTerminal(event)) hotkey(event, false);
    };
    window.addEventListener("keydown", capture, true);
    window.addEventListener("keydown", listen);
    return () => {
      unsubscribe?.();
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("keydown", listen);
    };
  }, [browser]);
  return { markMain, markSide, bindings };
}
