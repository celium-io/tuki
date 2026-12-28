import { useSyncExternalStore } from "react";

const system = "(prefers-color-scheme: dark)";
function subscribeTheme(update: () => void) {
  const theme = new MutationObserver(update);
  theme.observe(document.documentElement, { attributes: true });
  const media = matchMedia(system);
  media.addEventListener("change", update);
  return () => {
    theme.disconnect();
    media.removeEventListener("change", update);
  };
}
function currentTheme() {
  const { colorScheme } = getComputedStyle(document.documentElement);
  const dark = colorScheme === "dark" || (colorScheme !== "light" && matchMedia(system).matches);
  return dark ? "dark" : "light";
}

export function useColorScheme() {
  return useSyncExternalStore(subscribeTheme, currentTheme);
}
