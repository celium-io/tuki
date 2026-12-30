import { expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 320, height: 640 } });
const prompt = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const prefix =
  "Compare the garden plans and mark the differences for the morning shift. Select Gate ";
const a = prefix + "A.";
const b = prefix + "B.";

async function openStash(page: Page, count: number) {
  await button(page, "Attach").click();
  await page
    .getByRole("menuitem", { name: count ? `Stash, ${count} saved` : "Stash", exact: true })
    .click();
}

test("stashing text keeps pasted images in reading order through submission", async ({
  workspace,
  page,
  context,
}) => {
  const log = join(workspace.dir, "prompts");
  await writeFile(log, "");
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await page.setViewportSize({ width: 1100, height: 780 });
  const { desktop, close } = await openPhone(
    { open: (_, env) => workspace.open("suggestions.ts", { ...env, TUKI_TEST_SUGGESTIONS: log }) },
    phone,
  );
  try {
    const input = prompt(desktop);
    const viewers = [desktop, page, phone];
    const files = (viewer: Page) => viewer.locator(".attachments button bdi");
    const draft = "First: . Second: .";
    await openStash(phone, 0);
    await input.fill(draft);
    await expect(prompt(phone)).toHaveValue(draft);
    const paste = (color: string, at: number) =>
      input.evaluate(
        (node: HTMLTextAreaElement, { color, at }) => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 18;
          const ctx = canvas.getContext("2d")!;
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 18, 18);
          const data = canvas.toDataURL().split(",")[1]!;
          const clipboardData = new DataTransfer();
          clipboardData.items.add(
            new File([Uint8Array.fromBase64(data)], color + ".png", { type: "image/png" }),
          );
          node.focus();
          node.setSelectionRange(at, at);
          node.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
          );
          return data;
        },
        { color, at },
      );
    const blue = await paste("Blue", 17);
    await expect(input).toHaveValue("First: . Second: [Blue.png ×].");
    const red = await paste("Red", 7);
    for (const viewer of viewers)
      await expect(prompt(viewer)).toHaveValue("First: [Red.png ×]. Second: [Blue.png ×].");
    await button(phone, "Stash text").tap();
    for (const viewer of viewers) {
      await expect(prompt(viewer)).toHaveValue("");
      await expect(files(viewer)).toHaveText(["Red.png", "Blue.png"]);
    }
    await phone.reload();
    await expect(files(phone)).toHaveText(["Red.png", "Blue.png"]);
    const text = "Describe the first image only.";
    await input.fill(text);
    await expect(prompt(phone)).toHaveValue(text);
    await openStash(phone, 1);
    await button(phone, "Add to draft, prompt 1").tap();
    const restored = text + "\n\n" + draft;
    for (const viewer of viewers) {
      await expect(prompt(viewer)).toHaveValue(restored);
      await expect(files(viewer)).toHaveText(["Red.png", "Blue.png"]);
    }
    expect(await readFile(log, "utf8")).toBe("");
    await input.press("Enter");
    await expect
      .poll(async () => {
        const contents = await readFile(log, "utf8");
        return contents.endsWith("\n") && JSON.parse(contents).prompt;
      })
      .toEqual([
        { type: "text", text: restored },
        { type: "image", mimeType: "image/png", data: red, uri: "tuki://attachment/0/Red.png" },
        { type: "image", mimeType: "image/png", data: blue, uri: "tuki://attachment/1/Blue.png" },
      ]);
    for (const viewer of viewers) await expect(files(viewer)).toHaveCount(0);
  } finally {
    await close();
  }
});

test("review stashed prompts across viewers without editing the draft", async ({
  workspace,
  page,
}) => {
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await openStash(page, 0);
    const panel = page.getByRole("region", { name: "Stash" });
    for (const text of [a, b]) {
      await prompt(page).fill(text);
      await expect(prompt(desktop)).toHaveValue(text);
      await button(page, "Stash text").tap();
      await expect(prompt(desktop)).toHaveValue("");
      await expect(prompt(page)).toHaveValue("");
    }
    await prompt(desktop).fill("Keep this draft");
    await expect(prompt(page)).toHaveValue("Keep this draft");
    const preview = panel.getByRole("button", { name: /Gate B\.$/ });
    const full = panel.locator("pre");
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
      if (width === 768) {
        await expect(page.getByRole("navigation", { name: "Threads" })).toBeInViewport();
        expect((await panel.boundingBox())!.width).toBeLessThan(500);
      }
      await preview.tap();
      await expect(full).toHaveText(b);
      await expect(full).toBeInViewport({ ratio: 1 });
      await expect(panel.getByRole("button", { expanded: true })).toHaveCount(1);
      await panel.getByRole("button", { expanded: true }).tap();
      await expect(full).toHaveCount(0);
    }
    await expect(page.locator(".message")).toHaveCount(0);
    await expect(prompt(desktop)).toHaveValue("Keep this draft");
    await expect(prompt(page)).toHaveValue("Keep this draft");
    const trash = button(page, "Delete stashed prompt 1");
    await expect(trash).toHaveAccessibleDescription(b);
    await trash.tap();
    await expect(full).toHaveText(b);
    await button(page, "Cancel").tap();
    await expect(full).toHaveCount(0);
    await expect(panel.locator(".stash-title")).toHaveText([b, a]);

    await openStash(desktop, 2);
    const saved = desktop.getByRole("region", { name: "Stash" });
    const first = saved.getByRole("button", { name: /Gate B\.$/ });
    await first.focus();
    await desktop.keyboard.press("Enter");
    await expect(saved.locator("pre")).toHaveText(b);
    await desktop.keyboard.press("Space");
    await expect(saved.locator("pre")).toHaveCount(0);

    await desktop.keyboard.press("Tab");
    await expect(button(desktop, "Add to draft, prompt 1")).toBeFocused();
    await desktop.keyboard.press("Tab");
    await desktop.keyboard.press("Enter");
    await expect(button(desktop, "Cancel")).toBeFocused();
    await desktop.keyboard.press("Enter");
    await expect(button(desktop, "Delete stashed prompt 1")).toBeFocused();

    await trash.tap();
    const rtl = "בדיקת התוכנית\n\n" + "א".repeat(200) + " סוף";
    await prompt(desktop).fill(rtl);
    await expect(prompt(page)).toHaveValue(rtl);
    await button(desktop, "Stash text").click();
    await expect(prompt(page)).toHaveValue("");
    await first.press("Enter");
    await expect(saved.locator("pre")).toHaveText(b);
    await expect(full).toHaveText(b);
    await expect(button(page, "Delete")).toHaveAccessibleDescription(b);
    await button(page, "Delete").tap();
    await expect(saved.locator("pre")).toHaveCount(0);
    await expect(saved.locator(".stash-title")).toHaveText([rtl, a]);
    await button(page, "Close prompt panel").tap();
    await openStash(page, 2);
    await expect(panel.locator(".stash-title")).toHaveText([rtl, a]);
    await page.setViewportSize({ width: 320, height: 640 });
    await panel.getByRole("button", { name: /סוף$/ }).tap();
    await expect(full).toHaveJSProperty("textContent", rtl);
    await expect(full).toHaveCSS("direction", "rtl");
    await expect(full).toHaveCSS("white-space", "pre-wrap");
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(prompt(desktop)).toHaveValue("");
    await expect(page.locator(".message")).toHaveCount(0);
    await button(page, "Delete stashed prompt 1").press("Enter");
    await expect(full).toHaveJSProperty("textContent", rtl);
    await expect(button(page, "Cancel")).toBeFocused();
    await expect(button(page, "Cancel")).toBeInViewport();
    await page.keyboard.press("Enter");
    const add = button(page, "Add to draft, prompt 2");
    await expect(add).toHaveAccessibleDescription(a);
    await add.tap();
    await expect(prompt(desktop)).toHaveValue(a);
    await expect(prompt(page)).toHaveValue(a);
  } finally {
    await close();
  }
});
