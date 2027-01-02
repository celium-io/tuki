import { keyLabel, type Keyboard } from "../platform/keys.ts";

export function deliveryKeys(
  phoneInput: boolean,
  sendKey: "enter" | "mod-enter",
  steerFirst: boolean,
  keyboard?: Keyboard,
) {
  const modifiedEnter = phoneInput || sendKey === "mod-enter";
  const modified = keyLabel("Ctrl+Enter", keyboard);
  const primary = modifiedEnter ? modified : "Enter";
  const alternate = modifiedEnter ? keyLabel("Ctrl+Shift+Enter", keyboard) : modified;
  return {
    modifiedEnter,
    primary,
    alternate,
    steer: steerFirst ? primary : alternate,
    queue: steerFirst ? alternate : primary,
  };
}
