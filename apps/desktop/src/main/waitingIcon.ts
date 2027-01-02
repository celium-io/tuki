import { nativeImage } from "electron";
import badges from "./waiting.png?asset";

// One row of 32 px tiles, 1 through 9 followed by 9+. Keep the original
// count in the screen reader description passed to setOverlayIcon.
const size = 32;
let strip: Electron.NativeImage | undefined;

export function waitingIcon(count: number) {
  strip ??= nativeImage.createFromPath(badges);
  const x = (Math.min(count, 10) - 1) * size;
  const tile = strip.crop({ x, y: 0, width: size, height: size });
  return nativeImage.createFromBitmap(tile.toBitmap(), {
    width: size,
    height: size,
    scaleFactor: 2,
  });
}
