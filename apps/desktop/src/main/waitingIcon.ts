import { nativeImage } from "electron";

// Windows overlays are 16 logical pixels. Draw a small high-contrast count
// without loading a page or relying on installed fonts. Keep the exact number
// in the accessible description even when the icon reads 9+.
const digits = [
  [7, 5, 5, 5, 7],
  [2, 6, 2, 2, 7],
  [7, 1, 7, 4, 7],
  [7, 1, 7, 1, 7],
  [5, 5, 7, 1, 1],
  [7, 4, 7, 1, 7],
  [7, 4, 7, 5, 7],
  [7, 1, 1, 1, 1],
  [7, 5, 7, 5, 7],
  [7, 5, 7, 1, 7],
  [0, 2, 7, 2, 0],
];

export function waitingIcon(count: number) {
  const pixels = Buffer.alloc(32 * 32 * 4);
  const glyphs = count > 9 ? [9, 10] : [count];
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      if ((x - 15.5) ** 2 + (y - 15.5) ** 2 > 255) continue;
      const column = Math.floor((x - (glyphs.length === 1 ? 10 : 2)) / 4);
      const row = Math.floor((y - 6) / 4);
      const glyph = glyphs[Math.floor(column / 4)];
      const filled =
        glyph !== undefined && column % 4 < 3 && (digits[glyph]?.[row] ?? 0) & (4 >> (column % 4));
      pixels.writeUInt32LE(filled ? 0xffffffff : 0xffac2539, 4 * (y * 32 + x));
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: 32, height: 32, scaleFactor: 2 });
}
