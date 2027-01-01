import { useSyncExternalStore } from "react";
import { defaults, readBindings, shortcutIndex, type Bindings } from "../platform/keys";

const storageKey = "tuki.shortcuts";
function load() {
  try {
    return readBindings(JSON.parse(localStorage.getItem(storageKey) ?? "{}"));
  } catch {
    return defaults;
  }
}
let bindings = load();
export let workspaceShortcut = shortcutIndex(bindings);
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: Bindings) {
  bindings = next;
  workspaceShortcut = shortcutIndex(next);
  for (const listener of listeners) listener();
}
if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if (!event.key || event.key === storageKey) publish(load());
  });
export function useBindings() {
  return useSyncExternalStore(subscribe, () => bindings);
}
export function saveBindings(next: Bindings) {
  const overrides = Object.fromEntries(
    Object.entries(next).filter(([id, key]) => defaults[id as keyof Bindings] !== key),
  );
  localStorage.setItem(storageKey, JSON.stringify(overrides));
  publish(next);
}
