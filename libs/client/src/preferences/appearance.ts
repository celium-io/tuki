import { useLayoutEffect } from "react";
import type { Palette } from "../platform/preferences";
import { useViewerPreferences } from "./store";

const tokens = {
  accent: "--accent",
  background: "--bg",
  foreground: "--fg",
  surface: "--surface",
  raised: "--raised",
  hover: "--hover",
  muted: "--muted",
  border: "--line",
  orange: "--orange",
  lime: "--lime",
} satisfies Record<keyof Palette["colors"], string>;

export function useAppearance() {
  const theme = useViewerPreferences((s) => s.theme);
  const palette = useViewerPreferences((s) =>
    Object.hasOwn(s.customThemes, s.theme) ? s.customThemes[s.theme] : undefined,
  );
  const fontSize = useViewerPreferences((s) => s.fontSize);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const prior = root.dataset.theme;
    root.dataset.theme = theme;
    if (palette) {
      root.dataset.appearance = palette.appearance;
      for (const key of Object.keys(tokens) as (keyof typeof tokens)[]) {
        const value = palette.colors[key];
        if (value) root.style.setProperty(tokens[key], value);
      }
    }
    root.style.setProperty("--chat-size", fontSize + "px");
    return () => {
      if (prior) root.dataset.theme = prior;
      else delete root.dataset.theme;
      delete root.dataset.appearance;
      root.style.removeProperty("--chat-size");
      if (palette) for (const token of Object.values(tokens)) root.style.removeProperty(token);
    };
  }, [theme, palette, fontSize]);
}
