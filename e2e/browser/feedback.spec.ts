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
    client + " reviews an element privately before adding the marked crop and comment together",
    async ({ workspace, page: web }) => {
      let clicks = 0;
      const change = Promise.withResolvers<void>();
      const replaced = Promise.withResolvers<void>();
      const shift = Promise.withResolvers<void>();
      const shifted = Promise.withResolvers<void>();
      const stack = Promise.withResolvers<void>();
      const stacked = Promise.withResolvers<void>();
      const site = createServer((req, res) => {
        if (req.url === "/clicked") clicks++;
        if (req.url === "/replaced") {
          replaced.resolve();
          res.end();
          return;
        }
        if (req.url === "/shift" || req.url === "/stack") {
          void (req.url === "/shift" ? shift : stack).promise.then(() => res.end());
          return;
        }
        if (req.url === "/shifted" || req.url === "/stacked") {
          (req.url === "/shifted" ? shifted : stacked).resolve();
          res.end();
          return;
        }
        if (req.url === "/change") {
          void change.promise.then(() => res.end("changed"));
          return;
        }
        res.setHeader("Content-Type", "text/html");
        res.end(`<!doctype html><title>Field Notes</title><style>
      body{margin:0;background:#f6f5ed;color:#173b33;font:15px system-ui;padding:26px}
      header{font-weight:650;border-bottom:1px solid #ddd;padding-bottom:18px}
      article{margin-top:32px;background:white;border:1px solid #e4e2d9;border-radius:12px;padding:20px}
      section{display:grid;width:max-content}section>*{grid-area:1/1}
      article a{display:none;background:white;z-index:1}
      #swap:checked~article a{display:block}
      #stack:checked~article button{z-index:2}
      h2{margin:0}button{background:#175846;color:white;padding:10px 14px;border:0;border-radius:7px;font-weight:600}</style>
      <script>addEventListener("load",()=>fetch("/change").then(()=>{const button=document.querySelector("button");button.replaceWith(button.cloneNode(true));fetch("/replaced")}))</script>
      <script>addEventListener("load",()=>fetch("/shift").then(()=>{document.querySelector("#swap").checked=true;fetch("/shifted")}))</script>
      <script>addEventListener("load",()=>fetch("/stack").then(()=>{document.querySelector("#stack").checked=true;fetch("/stacked")}))</script>
      <header>Field Notes</header><input id="stack" type="checkbox" hidden><input id="swap" type="checkbox" hidden><article><h2>Sunday hike</h2><p>Lake trail &middot; 6 km</p>
      <section><button onclick="fetch('/clicked')" data-private="private-marker">Save trip</button><a href="/clicked">Delete trip</a></section></article>
      <input type="password" style="position:absolute;top:370px;left:42px" value="private-field">`);
      });
      site.listen(0, "127.0.0.1");
      await once(site, "listening");
      const url = "http://127.0.0.1:" + (site.address() as AddressInfo).port + "/?private-query";
      try {
        const desktop = await workspace.open(
          peer,
          client === "web" ? { TUKI_BROWSER_HOST: "headless" } : {},
        );
        const [page, other] = client === "web" ? [web, desktop] : [desktop, web];
        await composer(page).fill("group command output");
        await button(page, "Send message").click();
        await expect(page.getByText("Check the build error.", { exact: true })).toBeVisible();
        const draft = "Keep the trail distance visible.";
        await composer(page).fill(draft);
        await expect(composer(other)).toHaveValue(draft);
        await page.keyboard.press("Control+t");
        const address = page.getByLabel("Browser address");
        await address.fill(url);
        await address.press("Enter");
        await expect(page.getByRole("tab", { name: "Field Notes", exact: true })).toBeVisible();
        const camera = button(page, "Attach screenshot to draft");
        await expect(camera).toBeEnabled();
        await camera.click();
        await expect(other.locator(".attachment")).toHaveCount(1);
        const frame = await page.locator(".bp-frame").first().boundingBox();
        expect(frame).not.toBeNull();
        const start = button(page, "Comment on element");
        await start.click();
        const pick = button(page, "Select an element");
        await expect(pick).toBeFocused();
        await pick.press("Escape");
        await expect(start).toBeFocused();
        await start.click();
        const pos = async (x: number, y: number) =>
          pick.evaluate(
            (node, { x, y, width, height }) => {
              const image = node.querySelector("img")!;
              return {
                position: {
                  x: (x * image.clientWidth) / width,
                  y: (y * image.clientHeight) / height,
                },
              };
            },
            { x, y, width: frame!.width, height: frame!.height },
          );
        await expect
          .poll(() => pick.locator("img").evaluate((image) => image.clientWidth))
          .toBeGreaterThan(0);
        const target = await pos(80, 216);
        await pick.click(await pos(60, 380));
        await expect(page.getByRole("alert")).toContainText("outside form fields");
        await pick.hover(target);
        await expect(page.locator(".bp-highlight")).toBeVisible();
        await pick.click(target);
        const note = page.getByLabel("What should change?");
        await expect(note).toBeVisible();
        await note.fill("Make Save trip full width.");
        const crop = page.getByRole("img", { name: "Marked screenshot" });
        await expect(crop).toBeVisible();
        const data = await crop.getAttribute("src");
        await expect
          .poll(() =>
            crop.evaluate((node: HTMLImageElement) => {
              const canvas = document.createElement("canvas");
              canvas.width = node.naturalWidth;
              canvas.height = node.naturalHeight;
              const ctx = canvas.getContext("2d")!;
              ctx.drawImage(node, 0, 0);
              const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
              return pixels.some(
                (value, i) =>
                  i % 4 === 0 && value === 187 && pixels[i + 1] === 38 && pixels[i + 2] === 90,
              );
            }),
          )
          .toBe(true);
        await expect(composer(other)).toHaveValue(draft);
        await expect(other.locator(".attachment")).toHaveCount(1);
        await expect(other.getByText("Make Save trip full width.")).toHaveCount(0);
        // Hold the last target check. A discard decision cannot race the shared write.
        await page.evaluate(() => {
          const send = WebSocket.prototype.send;
          WebSocket.prototype.send = function (data) {
            if (typeof data === "string" && JSON.parse(data).command?.type === "inspectElement") {
              WebSocket.prototype.send = send;
              window.addEventListener("release-inspection", () => send.call(this, data), {
                once: true,
              });
            } else send.call(this, data);
          };
        });
        await button(page, "Add to shared draft").click();
        await expect(button(page, "Cancel")).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(button(page, "Discard changes")).toHaveCount(0);
        await expect(other.locator(".attachment")).toHaveCount(1);
        await page.evaluate(() => window.dispatchEvent(new Event("release-inspection")));
        for (const viewer of [page, other]) {
          await expect(composer(viewer)).toHaveValue(
            /^Keep the trail distance visible\.\n\nButton .*\nMake Save trip full width\.$/,
          );
          await expect(viewer.locator(".attachment")).toHaveCount(2);
          await expect(button(viewer, "Remove image, Button.png")).toBeVisible();
          await expect(button(viewer, "Preview Button.png").locator("img")).toHaveAttribute(
            "src",
            data!,
          );
          await expect(viewer.locator(".message.user")).toHaveCount(1);
        }
        const saved = await composer(page).inputValue();
        expect(saved).not.toContain("private-");
        await start.click();
        await pick.click(target);
        await expect(note).toBeVisible();
        await note.fill("Keep this note.");
        await note.press("Escape");
        await expect(button(page, "Keep editing")).toBeFocused();
        await button(page, "Keep editing").click();
        await expect(note).toBeFocused();
        await note.press("Escape");
        await button(page, "Keep editing").press("Escape");
        await expect(note).toBeFocused();
        await expect(note).toHaveValue("Keep this note.");
        if (client === "web") {
          const warning = page.waitForEvent("dialog", { timeout: 3500 }).then(async (dialog) => {
            await dialog.dismiss();
            return dialog.type();
          });
          void page.reload().catch(() => {});
          expect(await warning).toBe("beforeunload");
          await expect(note).toHaveValue("Keep this note.");
        }
        await composer(other).fill("An edit in the other window");
        await expect(composer(page)).toHaveValue("An edit in the other window");
        await button(page, "Add to shared draft").click();
        await expect(page.getByRole("dialog").getByRole("alert")).toContainText("draft changed");
        await expect(note).toHaveValue("Keep this note.");
        await button(page, "Cancel").click();
        await button(page, "Discard changes").click();
        if (client === "web")
          expect(
            await page.evaluate(() =>
              window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
            ),
          ).toBe(true);
        await start.click();
        await pick.click(target);
        await expect(note).toBeVisible();
        await note.fill("Select again.");
        change.resolve();
        await replaced.promise;
        await button(page, "Add to shared draft").click();
        await expect(page.getByRole("dialog").getByRole("alert")).toContainText("page changed");
        await expect(note).toHaveValue("Select again.");
        await note.clear();
        await button(page, "Cancel").click();
        // A checked property can swap controls via CSS without a DOM mutation.
        await start.click();
        await expect(pick).toBeVisible();
        shift.resolve();
        await shifted.promise;
        await pick.click(target);
        await expect(page.getByRole("dialog").getByRole("alert")).toContainText("page changed");
        await button(page, "Cancel").click();

        // Both controls occupy the same grid cell. Only the stacking order changes.
        await start.click();
        await expect(pick).toBeVisible();
        stack.resolve();
        await stacked.promise;
        await pick.click(target);
        await expect(page.getByRole("dialog").getByRole("alert")).toContainText("page changed");
        await button(page, "Cancel").click();

        await start.click();
        await pick.click(target);
        await note.fill("Keep this if the tab closes.");
        await other.keyboard.press("Control+Shift+b");
        await button(other, "Close Field Notes tab").click();
        await expect(page.getByRole("dialog").getByRole("alert")).toContainText("page changed");
        await expect(note).toHaveValue("Keep this if the tab closes.");
        await expect(button(page, "Add to shared draft")).toBeDisabled();
        await button(page, "Cancel").click();
        await button(page, "Discard changes").click();
        await expect(page.locator(".panel-tab[data-page]")).toHaveCount(0);
        await expect(composer(other)).toHaveValue("An edit in the other window");
        await expect(other.locator(".attachment")).toHaveCount(2);
        await expect(other.locator(".message.user")).toHaveCount(1);
        expect(clicks).toBe(0);
        await composer(page).fill(saved);
        await button(page, "Send message").click();
        await expect(other.locator(".message.agent").last()).toContainText(
          "Make Save trip full width.",
        );
        await expect(other.locator(".message.user")).toHaveCount(2);
        await expect(other.locator(".attachment")).toHaveCount(0);
      } finally {
        site.close();
        site.closeAllConnections();
      }
    },
  );
}
