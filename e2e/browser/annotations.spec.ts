import { expect, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("collect only new browser errors and append a reviewed location once", async ({
  workspace,
  page,
}) => {
  const site = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      request.url?.startsWith("/failure.html")
        ? '<title>Issue</title>\n<script>throw new TypeError("private-error")</script>'
        : "<title>Ready</title>",
    );
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  try {
    const desktop = await workspace.open(peer, { TUKI_BROWSER_HOST: "headless" });
    await composer(page).fill("Reproduce this.");
    await expect(composer(desktop)).toHaveValue("Reproduce this.");
    await page.keyboard.press("Control+t");
    const navigate = async (path: string) => {
      const address = page.getByLabel("Browser address");
      await address.fill("http://127.0.0.1:" + (site.address() as AddressInfo).port + path);
      await address.press("Enter");
    };
    await navigate("/");
    await expect(page.getByRole("tab", { name: "Ready", exact: true })).toBeVisible();
    await button(page, "Browser errors").click();
    await button(page, "Collect errors").click();
    await expect(button(page, "Stop and clear")).toBeVisible();
    await navigate("/failure.html?token=private-query");
    const errors = page.getByRole("region", { name: "Browser errors" });
    await expect(errors).toContainText("Uncaught TypeError in failure.html:2");
    await expect(errors).not.toContainText("private-");
    await expect(composer(desktop)).toHaveValue("Reproduce this.");
    await errors.getByRole("button", { name: "Add to draft" }).click();
    await expect(composer(desktop)).toHaveValue(
      "Reproduce this.\nBrowser error — Uncaught TypeError in failure.html:2",
    );
    await button(page, "Stop and clear").click();
    await button(page, "Collect errors").click();
    await expect(errors).toContainText("No errors collected.");
  } finally {
    site.close();
    site.closeAllConnections();
  }
});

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
 <button style="background:#1d4ed8" class="private-class">Lake<span style="color:transparent;font-size:2px">private-hidden</span><span style="-webkit-text-security:disc;font-size:2px">private-pin</span></button><input type="password" value="private-password">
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
        await expect(page.getByRole("tab", { name: "Trail palette", exact: true })).toBeVisible();
        await button(page, "Use phone width").click();
        await expect(page.locator(".bp-frame").first()).toHaveJSProperty("clientWidth", 390);
        if (client === "web")
          await expect(page.locator(".bp-stream canvas")).toHaveJSProperty("width", 390);
        const details = await page.evaluateHandle(() => {
          const requests: string[] = [];
          const send = WebSocket.prototype.send;
          WebSocket.prototype.send = function (data) {
            if (typeof data === "string" && data.includes("inspectElement")) {
              const command = JSON.parse(data).command;
              if (command?.type === "inspectElement" && command.detail)
                requests.push(command.detail.kind);
            }
            send.call(this, data);
          };
          return requests;
        });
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
        const labels = ["Forest", "Lake", "Dune"];
        const path = ":root > *:nth-child(2) > *:nth-child(";
        const selectors = labels.map((_, i) => path + "1) >> frame >> " + path + (2 * i + 1) + ")");
        const notes = ["Increase contrast.", "Use a darker blue.", "Try a lighter shade."];
        for (let index = 0; index < notes.length; index++) {
          if (index) {
            await button(page, "Add another").click();
            await select(100, 84 + index * 80);
          }
          await note.fill(notes[index]!);
          const include = button(page, "Include element text");
          await expect(include).toBeVisible();
          await expect(button(page, "Include selector")).toBeVisible();
          expect(await details.jsonValue()).toHaveLength(index * 2);
          await include.click();
          await expect(
            page.getByRole("dialog").getByText(labels[index]!, { exact: true }),
          ).toBeVisible();
          await button(page, "Include selector").click();
          await expect(
            page.getByRole("dialog").getByText(selectors[index]!, { exact: true }),
          ).toBeVisible();
        }
        await button(page, "1. Button").click();
        await expect(note).toHaveValue(notes[0]!);
        await button(page, "Adjust").click();
        const size = page.getByRole("dialog").getByLabel("Font size (px)");
        const initial = await size.inputValue();
        await size.fill("31");
        await expect(page.getByText(/Font size from .* to 31px/)).toBeVisible();
        await button(page, "Undo").click();
        await expect(size).toHaveValue(initial);
        await size.fill("26");
        await button(page, "Reset").click();
        await expect(size).toHaveValue(initial);
        await size.fill("28");
        await expect(composer(other)).toHaveValue("Review colors.");
        await button(page, "Remove element text").click();
        await expect(button(page, "Include element text")).toBeVisible();
        await note.fill("Brighten the green.");
        await expect(composer(other)).toHaveValue("Review colors.");
        await expect(other.locator(".attachment")).toHaveCount(0);
        await button(page, "Add to shared draft").click();
        await expect(composer(other)).toHaveValue(
          /1\. Button .*390 .*Brighten the green\..*2\. Button .*Use a darker blue\..*3\. Button .*Try a lighter shade\./s,
        );
        await expect(other.locator(".attachment")).toHaveCount(3);
        const draft = await composer(other).inputValue();
        expect(draft).not.toContain("private-");
        expect(draft).toContain("Font size from " + initial + "px to 28px");
        expect(draft).not.toMatch(/to (26|31)px/);
        expect(draft).not.toContain("Forest");
        expect(draft.split("\n").filter((line) => line.startsWith("Selector: "))).toEqual(
          selectors.map((value) => "Selector: " + value),
        );
        expect(draft.split("\n").filter((line) => line.startsWith("Page text"))).toEqual([
          'Page text (quoted): "Lake"',
          'Page text (quoted): "Dune"',
        ]);
        const colors = [
          [22, 101, 52],
          [29, 78, 216],
          [180, 83, 9],
        ];
        for (const [index, color] of colors.entries()) {
          const name = index + 1 + ". Button.png";
          await expect(button(other, "Remove image, " + name)).toBeVisible();
          const crop = button(other, "Preview " + name).locator("img");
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
        await expect(button(page, "Include selector")).toHaveCount(0);
        await note.fill("Leave more space.");
        await button(page, "Add to shared draft").click();
        await expect(note).toHaveCount(0);
        await expect(button(page, "Mark area")).toBeFocused();
        await expect(composer(other)).toHaveValue(/Area .*Leave more space\./s);
        await expect(button(page, "Mark area")).toBeFocused();
        await expect(other.locator(".attachment")).toHaveCount(4);
        expect(await details.jsonValue()).toEqual([
          "text",
          "selector",
          "text",
          "selector",
          "text",
          "selector",
          "style",
        ]);
        await button(page, "Mark area").click();
        await expect(area).toBeFocused();
        const box = await area.boundingBox();
        if (!box) throw Error("Missing area picker");
        await page.mouse.move(box.x + 20, box.y + 20);
        await page.mouse.down();
        await page.mouse.move(box.x + 110, box.y + 110, { steps: 3 });
        await page.mouse.up();
        await expect(note).toBeVisible();
        await button(page, "Cancel").click();
        await expect(other.locator(".attachment")).toHaveCount(4);
      } finally {
        site.close();
        site.closeAllConnections();
      }
    },
  );
}
