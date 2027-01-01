import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ separateProject: true });

test("preview a tall picture, copy all pixels and save the original without removing it", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const image = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 3600;
    const p = c.getContext("2d")!;
    p.fillStyle = "#fff";
    p.fillRect(0, 0, 320, 3600);
    for (let i = 0; i < 50; i++) {
      const y = i * 72;
      p.fillStyle = i % 2 === 0 ? "#f3f8f5" : "#ffffff";
      p.fillRect(0, y, 320, 72);
      p.fillStyle = "#287454";
      p.fillRect(19, y, 2, 72);
      p.beginPath();
      p.arc(20, y + 28, 5, 0, 2 * Math.PI);
      p.fill();
      p.font = "bold 13px sans-serif";
      p.fillStyle = "#143923";
      p.fillText(
        ["Meadow ridge", "Fern trail", "Lake crossing", "Pine forest", "North entrance"][i % 5]!,
        38,
        y + 29,
      );
      p.font = "10px sans-serif";
      p.fillStyle = "#537161";
      p.fillText(
        "Waypoint " + (i + 1) + "   ·   Distance " + (i * 0.2).toFixed(1) + " km",
        38,
        y + 47,
      );
      p.fillText(300 + 4 * i + " m", 260, y + 29);
    }
    return c.toDataURL().split(",")[1]!;
  });
  const buffer = Buffer.from(image, "base64");
  await desktop.locator(".composer input[type=file]").setInputFiles(
    ["tall.png", "other.png"].map((name, i) => ({
      name,
      mimeType: "image/png",
      buffer: i
        ? Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
            "base64",
          )
        : buffer,
    })),
  );
  for (const viewer of [desktop, page]) {
    if (viewer === page) await page.setViewportSize({ width: 390, height: 844 });
    const trigger = viewer.getByRole("button", { name: "Preview tall.png" });
    await trigger.click();
    const dialog = viewer.getByRole("dialog", { name: "tall.png" });
    const img = dialog.getByRole("img");
    await expect(img).toHaveJSProperty("naturalHeight", 3600);
    if (viewer === page) {
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 2,
      });
      const height = await img.evaluate((el) => el.clientHeight);
      for (const gap of [30, 60, 90])
        await session.send("Input.dispatchTouchEvent", {
          type: gap === 30 ? "touchStart" : "touchMove",
          touchPoints: [
            { x: 190, y: 380 - gap, id: 1 },
            { x: 190, y: 380 + gap, id: 2 },
          ],
        });
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect.poll(() => img.evaluate((el) => el.clientHeight)).toBeGreaterThan(height * 1.4);
      await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await session.detach();
    }
    await dialog.getByRole("button", { name: "Actual size" }).click();
    await expect(img).toHaveCSS("height", "3600px");
    await dialog.getByRole("button", { name: "Zoom in" }).click();
    await dialog.getByRole("region", { name: "Picture" }).evaluate((box) => {
      box.scrollTop = box.scrollHeight;
    });
    await dialog.screenshot({
      path: test.info().outputPath(viewer === desktop ? "viewer-desktop.png" : "viewer-web.png"),
    });
    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(viewer.getByRole("dialog", { name: "other.png" })).toBeVisible();
    await expect(viewer.getByRole("dialog").getByRole("img")).toHaveJSProperty("naturalWidth", 1);
    await viewer.keyboard.press("ArrowLeft");
    await expect(dialog).toBeVisible();
    if (viewer === desktop) {
      await workspace.application.evaluate(({ clipboard }) => {
        clipboard.write = async ([item]) => {
          const bytes = await (await item!.getType("image/png")).arrayBuffer();
          Object.assign(globalThis, { copiedImage: Buffer.from(bytes).toString("base64") });
        };
      });
    } else
      await viewer.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            write: async ([item]: ClipboardItem[]) => {
              const blob = await item!.getType("image/png");
              const bitmap = await createImageBitmap(blob);
              const reader = new FileReader();
              reader.onload = () => {
                document.body.dataset.copied = String(reader.result);
              };
              reader.readAsDataURL(blob);
              document.body.dataset.pixels = bitmap.width + "x" + bitmap.height;
              bitmap.close();
            },
          },
        });
      });
    await dialog.getByRole("button", { name: "Copy image" }).click();
    if (viewer === desktop) {
      await expect
        .poll(() => workspace.application.evaluate(() => Reflect.get(globalThis, "copiedImage")))
        .toBe(image);
    } else {
      await expect(viewer.locator("body")).toHaveAttribute("data-pixels", "320x3600");
      await expect(viewer.locator("body")).toHaveAttribute(
        "data-copied",
        "data:image/png;base64," + image,
      );
    }
    const save = dialog.getByRole("button", { name: "Save" });
    if (viewer === desktop) {
      const path = join(workspace.dir, "saved.png");
      await workspace.application.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, path);
      await save.click();
      await expect.poll(() => readFile(path, "base64").catch(() => "")).toBe(image);
    } else {
      const [download] = await Promise.all([viewer.waitForEvent("download"), save.click()]);
      expect(await readFile(await download.path())).toEqual(buffer);
    }
    await viewer.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(viewer.getByRole("button", { name: "Remove image, tall.png" })).toBeVisible();
  }
});

test("an attached WebM plays locally and closes without changing the draft", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const encoded = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 64;
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const recording = new Promise<Blob>(
      (resolve) => (recorder.ondataavailable = (e) => resolve(e.data)),
    );
    recorder.start();
    const context = canvas.getContext("2d")!;
    for (const color of ["#102d40", "#dce999", "#102d40"]) {
      context.fillStyle = color;
      context.fillRect(0, 0, 96, 64);
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    recorder.stop();
    const bytes = await (await recording).arrayBuffer();
    stream.getTracks().forEach((track) => track.stop());
    return btoa(String.fromCharCode(...new Uint8Array(bytes)));
  });
  await desktop.locator(".composer input[type=file]").setInputFiles({
    name: "trail.webm",
    mimeType: "video/webm",
    buffer: Buffer.from(encoded, "base64"),
  });
  for (const client of [desktop, page]) {
    const trigger = client.getByRole("button", { name: "Preview trail.webm" });
    await trigger.click();
    const dialog = client.getByRole("dialog", { name: "trail.webm" });
    const video = dialog.locator("video");
    await expect(video).toHaveJSProperty("videoWidth", 96);
    await video.evaluate(async (node: HTMLVideoElement) => {
      node.muted = true;
      await node.play();
    });
    await expect
      .poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime))
      .toBeGreaterThan(0);
    await expect(dialog.getByRole("button", { name: "Copy image" })).toHaveCount(0);
    await client.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});
