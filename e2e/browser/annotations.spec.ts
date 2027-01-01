import { expect, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

for (const client of ["desktop", "web"]) {
  test(
    client + " reviews scrolled frame targets with masked fields at phone width",
    async ({ workspace, page: web }) => {
      const site = createServer((req, res) => {
        res.setHeader("Content-Type", "text/html");
        if (req.url === "/frame") {
          res.end(`<!doctype html><style>body{margin:0;height:1300px;padding-top:130px}button,input{display:block;box-sizing:border-box;width:150px;height:40px;margin-left:30px;border:0;color:white}input{background:magenta}</style>
 <button style="background:#166534" id="private-id">Forest</button>
 <div style="display:contents"><template shadowrootmode="open">
   <input value="private-field" style="display:block;box-sizing:border-box;width:150px;height:40px;margin-left:30px;border:0;background:magenta">
 </template></div>
 <button style="background:#1d4ed8" class="private-class">Lake</button><input type="password" value="private-password">
 <button style="background:#b45309">Dune</button>
 <div contenteditable style="display:contents">private-editor</div>
 <iframe style="position:absolute;left:190px;top:170px;width:45px;height:120px;border:0"
   srcdoc="<body style='background:magenta'>private-edit<script>document.designMode='on'</script>"></iframe>
 <script>scrollTo(0,100)</script>`);
          return;
        }
        res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;padding:250px 0 1200px 20px}iframe{display:block;border:4px solid black;width:300px;height:280px}</style>
 <iframe src="/frame"></iframe><script>onload=()=>{scrollTo(0,220);document.title="Trail palette"}</script>`);
      });
      site.listen(0, "127.0.0.1");
      await once(site, "listening");
      try {
        const desktop = await workspace.open(
          peer,
          client === "web" ? { TUKI_BROWSER_HOST: "headless" } : {},
        );
        const [page, other] = client === "web" ? [web, desktop] : [desktop, web];
        await composer(page).fill("Review colors.");
        await expect(composer(other)).toHaveValue("Review colors.");
        await page.keyboard.press("Control+t");
        const address = page.getByLabel("Browser address");
        await address.fill("http://127.0.0.1:" + (site.address() as AddressInfo).port + "/");
        await address.press("Enter");
        await expect(button(page, "Trail palette")).toBeVisible();
        await button(page, "Use phone width").click();
        await expect(page.locator(".bp-frame").first()).toHaveJSProperty("clientWidth", 390);
        if (client === "web")
          await expect(page.locator(".bp-stream canvas")).toHaveJSProperty("width", 390);
        await button(page, "Comment on element").click();
        const pick = button(page, "Select an element");
        const select = async (x: number, y: number) => {
          const image = pick.locator("img");
          await expect.poll(() => image.evaluate((img) => img.clientWidth)).toBeGreaterThan(0);
          const scale = await image.evaluate((img) => img.clientWidth / 390);
          await pick.click({ position: { x: x * scale, y: y * scale } });
        };
        await select(100, 84);
        const note = page.getByLabel("What should change?");
        const notes = ["Increase contrast.", "Use a darker blue.", "Try a lighter shade."];
        for (let index = 0; index < notes.length; index++) {
          if (index) {
            await button(page, "Add another").click();
            await select(100, 84 + index * 80);
          }
          await note.fill(notes[index]!);
        }
        await button(page, "1. Button").click();
        await expect(note).toHaveValue(notes[0]!);
        await note.fill("Brighten the green.");
        await expect(composer(other)).toHaveValue("Review colors.");
        await expect(other.locator(".attachment")).toHaveCount(0);
        await button(page, "Add to shared draft").click();
        await expect(composer(other)).toHaveValue(
          /1\. Button .*390 .*Brighten the green\..*2\. Button .*Use a darker blue\..*3\. Button .*Try a lighter shade\./s,
        );
        await expect(other.locator(".attachment")).toHaveCount(3);
        expect(await composer(other).inputValue()).not.toContain("private-");
        const colors = [
          [22, 101, 52],
          [29, 78, 216],
          [180, 83, 9],
        ];
        for (const [index, color] of colors.entries()) {
          const crop = button(other, "Remove image, " + (index + 1) + ". Button.png").locator(
            "img",
          );
          await expect(crop).toBeVisible();
          await expect
            .poll(() =>
              crop.evaluate((img: HTMLImageElement, index) => {
                const canvas = document.createElement("canvas");
                canvas.width = img.naturalWidth;
                canvas.height = img.naturalHeight;
                const ctx = canvas.getContext("2d")!;
                ctx.drawImage(img, 0, 0);
                // The first button starts at (54,64). Its padded crop starts at (0,8).
                const scale = canvas.width / 260;
                const pixel = (x: number, y: number) =>
                  Array.from(ctx.getImageData(x * scale, y * scale, 1, 1).data).slice(0, 3);
                const fieldY = index === 2 ? 40 : 112;
                return [pixel(70, 76), pixel(70, fieldY), pixel(230, fieldY)];
              }, index),
            )
            .toEqual([color, [82, 82, 91], [82, 82, 91]]);
        }
        await button(page, "Mark area").click();
        const area = button(page, "Select an area");
        await expect(area).toBeFocused();
        await area.press("Enter");
        await area.press("ArrowRight");
        await area.press("ArrowDown");
        await area.press("Enter");
        await expect(note).toBeVisible();
        await button(page, "Cancel").click();
        await expect(button(page, "Mark area")).toBeFocused();
        await expect(other.locator(".attachment")).toHaveCount(3);
      } finally {
        site.close();
        site.closeAllConnections();
      }
    },
  );
}
