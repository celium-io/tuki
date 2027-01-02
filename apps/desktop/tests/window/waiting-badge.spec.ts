import { expect } from "@playwright/test";
import { PNG } from "pngjs";
import { test } from "../../../../e2e/fixtures/desktop.ts";

test.skip(process.platform !== "win32", "Only Windows uses taskbar overlays");

test("Windows waiting overlays keep smooth counts, the full description and a clear state", async ({
  desktop: { app },
}) => {
  const counts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 42, 0];
  const icons = await app.evaluate(async ({ BrowserWindow }, counts) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const setOverlay = win.setOverlayIcon;
    const calls: { description: string; png: string | null; width: number }[] = [];
    try {
      win.setOverlayIcon = (icon, description) => {
        calls.push({
          description,
          png: icon?.toPNG({ scaleFactor: 2 }).toString("base64") ?? null,
          width: icon?.getSize().width ?? 0,
        });
      };
      // A round trip from the same frame lets the preceding badge messages arrive.
      await win.webContents.executeJavaScript(`
        for (const count of ${JSON.stringify(counts)}) window.desktop.notifications.badge(count);
        window.desktop.notifications.supported()
      `);
      return calls;
    } finally {
      win.setOverlayIcon = setOverlay;
    }
  }, counts);

  expect(icons.map((icon) => icon.description)).toEqual(counts.map((n) => n + " waiting threads"));
  expect(icons.at(-1)?.png).toBeNull();
  expect(icons[10]?.png).toBe(icons[9]?.png);
  const frames = icons.slice(0, 10);
  expect(new Set(frames.map((frame) => frame.png)).size).toBe(10);
  for (const frame of frames) {
    expect(frame.width).toBe(16);
    const { data, width, height } = PNG.sync.read(Buffer.from(frame.png!, "base64"));
    expect([width, height]).toEqual([32, 32]);
    const alpha = data.filter((_, i) => i % 4 === 3);
    expect(alpha[0]).toBe(0);
    expect(alpha.some((a) => a > 0 && a < 255)).toBe(true);
    expect(data.readUInt32BE(4 * (2 * width + 16))).toBe(0xda303bff);
    const green = data.filter((_, i) => i % 4 === 1 && data[i + 2] === 255);
    expect(green.includes(255)).toBe(true);
    expect(green.some((g) => g > 48 && g < 255)).toBe(true);
  }
});
