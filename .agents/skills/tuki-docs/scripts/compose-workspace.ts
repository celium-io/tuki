// Frame the real Electron and paired phone captures. The watch is an illustration
// of the companion in development. It shows a different, finished thread, because
// the phone's search thread is waiting for approval.
import { expect, type Browser } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Render at the capture density. Resampling tiny UI text hurts readability and lossless compression.
export const scale = 1.5;

export async function composeWorkspace(browser: Browser, directory: string) {
  const image = (device: string) =>
    "data:image/png;base64," + readFileSync(join(directory, `workspace-${device}.png`), "base64");
  const font = readFileSync(
    "apps/docs/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
    "base64",
  );
  const page = await browser.newPage({ deviceScaleFactor: scale });
  await page.setContent(`<!DOCTYPE html><style>
    @font-face { font-family: Inter; src: url(data:font/woff2;base64,${font}) }
    body { margin: 0; font: 500 19px/1.36 Inter; color: #fff8ec; text-align: center }
    img { display: block; image-rendering: pixelated }
    .desktop { position: absolute; top: 2px; left: 2px;
      border-radius: 18px; outline: 2px solid #535a6e }
    .phone { position: absolute; right: 4px; bottom: 4px; width: 340px;
      padding: 18px 8px 22px; border-radius: 42px; background: #080b16;
      outline: 3px solid #898fa2 }
    .phone:after { content: ""; display: block; width: 104px; height: 4px;
      margin: 8px auto -12px; border-radius: 4px; background: #dddfe6 }
    .phone img { width: 100% }
    .watch { position: absolute; bottom: 110px; right: 396px; width: 246px }
    .band { position: absolute; inset: -50px 54px -60px; border-radius: 36px;
      background: repeating-linear-gradient(#2b3040 0 5px, #202636 5px 8px);
      border-inline: 4px solid #414759 }
    .face { position: relative; aspect-ratio: 1; display: grid; place-content: center;
      background: #080b16; border: 4px solid #898fa2; border-radius: 50% }
    .face:after { content: ""; position: absolute; top: 42%; right: -13px;
      width: 10px; height: 16%; background: #666c80; border-radius: 0 4px 4px 0 }
    .face b { color: #a4f542; font-weight: 650; font-size: .95em }
    .face span { color: #ff8755; font-size: .9em }
    .face div, .face strong { border-radius: 2em; display: flex; align-items: center;
      justify-content: center; gap: .32em; margin-top: .4em; padding: .38em 0 }
    .face div { background: #202636; font-size: .94em; padding-inline: 2.6em }
    .face strong { background: #a4f542; color: #080b16; font-size: 1.32em; font-weight: 700 }
    .face svg { width: 1em; height: 1em }
    small { position: absolute; bottom: 50px; right: 429px; width: 180px;
      padding: 8px 0; border-radius: 12px; background: #171b28; color: #ffa077;
      font-size: 18px; font-weight: 600 }
    @media (max-width: 640px) {
      .desktop { display: none }
      .phone { bottom: auto; top: 4px }
      .watch { bottom: 30px; right: auto; left: 8px; width: 198px; font-size: 15px }
      .band { inset: -30px 44px -28px; border-radius: 26px }
      small { right: 20px; bottom: 56px; font-size: 17px; width: 182px }
    }
  </style>
  <img class="desktop" srcset="${image("desktop")} ${scale}x">
  <div class="phone"><img src="${image("phone")}"></div>
  <div class="watch">
    <div class="band"></div>
    <div class="face">
      <b>Pin a favorite note</b>
      <span>Done</span>
      <strong>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
          <rect x="9" y="2" width="6" height="13" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
        </svg>
        Reply
      </strong>
      <div>Listen</div>
    </div>
  </div>
  <small>In development</small>`);
  await page.evaluate(() => document.fonts.ready);
  for (const [name, width, height] of [
    ["review", 1560, 784],
    ["chat", 444, 826],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.locator(".face").getByText("Reply", { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await page.screenshot({
      path: join(directory, `workspace-${name}.png`),
      omitBackground: true,
    });
  }
}
