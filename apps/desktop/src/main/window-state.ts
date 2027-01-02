import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle, Screen } from "electron";
import { z } from "zod";

const savedWindow = z.object({
  x: z.int32(),
  y: z.int32(),
  width: z.int32().positive(),
  height: z.int32().positive(),
  maximized: z.boolean(),
});
const defaults = { width: 1440, height: 930, minWidth: 760, minHeight: 530 };

function read(path: string) {
  try {
    return savedWindow.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

export function windowPlacement(
  dir: string,
  background: boolean,
  screen: Pick<Screen, "getPrimaryDisplay" | "getDisplayMatching">,
): {
  options: BrowserWindowConstructorOptions;
  maximized: boolean;
  remember?: (win: Pick<BrowserWindow, "getNormalBounds" | "isMaximized">) => void;
} {
  if (background)
    return { options: { ...defaults, focusable: false, skipTaskbar: true }, maximized: false };
  const file = join(dir, "window.json");
  const saved = read(file);
  // Electron reports both the work area and normal bounds in device-independent pixels.
  const area: Rectangle = (saved ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay())
    .workArea;
  const minWidth = Math.min(defaults.minWidth, area.width);
  const minHeight = Math.min(defaults.minHeight, area.height);
  const width = Math.min(area.width, Math.max(minWidth, saved?.width ?? defaults.width));
  const height = Math.min(area.height, Math.max(minHeight, saved?.height ?? defaults.height));
  const position = saved && {
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
  };
  return {
    options: { ...position, width, height, minWidth, minHeight },
    maximized: saved?.maximized ?? false,
    remember(win: Pick<BrowserWindow, "getNormalBounds" | "isMaximized">) {
      // Finish the small write before the last window can exit.
      const state = { ...win.getNormalBounds(), maximized: win.isMaximized() };
      try {
        writeFileSync(file + ".tmp", JSON.stringify(state));
        renameSync(file + ".tmp", file);
      } catch {
        console.warn("Could not save window placement.");
      }
    },
  };
}
