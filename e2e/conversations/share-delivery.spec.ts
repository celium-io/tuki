import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";
import { button } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const files = [
  { name: "east.txt", text: "Bluebells East" },
  { name: "west.txt", text: "Rosemary West" },
];

for (const action of ["Send copy", "Copy to draft"]) {
  for (const delivered of [true, false]) {
    test(
      action + " loses the " + (delivered ? "reply" : "request"),
      async ({ workspace, page }) => {
        const log = join(workspace.dir, "requests.jsonl");
        const attempts: { action: { share: { id: string } } }[] = [];
        await page.routeWebSocket("**/client", (socket) => {
          const server = socket.connectToServer();
          let dropping = false;
          server.onMessage((frame) => {
            if (!dropping) socket.send(frame);
          });
          socket.onMessage((frame) => {
            const { command } = JSON.parse(String(frame));
            if (command?.action?.type === "sendAttachments") {
              attempts.push(command);
              if (attempts.length === 1) {
                dropping = true;
                setTimeout(() => {
                  void server.close({ code: 4001 });
                  void socket.close({ code: 4001 });
                }, 600);
                if (!delivered) return;
              }
            }
            server.send(frame);
          });
        });
        const desktop = await workspace.open(peer, { TUKI_TEST_MODEL_TRACE: log });
        async function start(title: string, draft: string) {
          await message(desktop).fill(title);
          await message(desktop).press("Enter");
          await expect(desktop.getByText("Received: " + title, { exact: true })).toBeVisible();
          await expect(message(desktop)).toHaveValue("");
          await message(desktop).fill(draft);
        }
        await start("Garden survey", "Source draft");
        await expect(message(page)).toHaveValue("Source draft");
        await button(desktop, "New thread in " + basename(workspace.dir)).click();
        await expect(message(desktop)).toHaveValue("");
        await start("Garden review", "Destination draft");
        await page.locator('input[type="file"]').setInputFiles(
          files.map(({ name, text }) => ({
            name,
            mimeType: "text/plain",
            buffer: Buffer.from(text),
          })),
        );
        for (const { name } of files)
          await expect(button(page, "Remove attachment, " + name)).toBeVisible();
        const panel = page.getByRole("group", { name: "Share files" });
        const open = async () => {
          await button(page, "Attach").click();
          await page.getByRole("menuitem", { name: "Share files" }).click();
        };
        const sending = action === "Send copy";
        const note = "Check east first";
        const share = async () => {
          await open();
          await page.getByLabel("Destination thread").selectOption({ index: 1 });
          await expect(page.getByLabel("Message with files")).toHaveValue("");
          if (sending) await page.getByLabel("Message with files").fill(note);
          await button(page, action).click();
        };
        async function checkCopies(viewer: Page, copies: number) {
          const remove = viewer.getByRole("button", { name: /^Remove attachment,/ });
          await expect(remove).toHaveCount(copies * files.length);
          for (let i = 0; i < copies * files.length; i++) {
            const { name, text } = files[i % files.length]!;
            const details = copies > 1 ? `, ${i + 1}, ${Buffer.byteLength(text)} bytes` : "";
            await expect(remove.nth(i)).toHaveAccessibleName(
              "Remove attachment, " + name + details,
            );
          }
        }
        async function check(count: number) {
          await expect(message(page)).toHaveValue("Source draft");
          await checkCopies(page, 1);
          await expect(
            desktop.locator(".message.user .bubble").filter({ hasText: note }),
          ).toHaveCount(sending ? count : 0);
          await checkCopies(desktop, sending ? 0 : count);
          const prompts = async () =>
            (await readFile(log, "utf8"))
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line).params.prompt)
              .slice(2);
          await expect.poll(async () => (await prompts()).length).toBe(sending ? count : 0);
          for (const blocks of await prompts()) {
            expect(blocks).toEqual([
              { type: "text", text: note },
              ...files.map(({ name, text }, index) => ({
                type: "resource",
                resource: {
                  uri: "tuki://attachment/" + index + "/" + name,
                  mimeType: "text/plain",
                  text,
                },
              })),
            ]);
          }
        }
        await share();
        const retry = button(page, sending ? "Retry send" : "Retry copy to draft");
        const result = panel.getByRole("status");
        if (delivered) {
          await expect(result).toContainText(sending ? "Files accepted" : "Files copied to draft");
          await expect(button(page, action)).toHaveCount(0);
          await expect(retry).toHaveCount(0);
        } else {
          await expect(retry).toBeEnabled();
          for (const width of [390, 320, 1280]) {
            await page.setViewportSize({ width, height: 720 });
            await expect(retry).toBeInViewport();
            expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
          }
          await button(page, "Close sharing").click();
          await expect(button(page, "Attach")).toBeFocused();
          await expect(page.locator(".share-result")).toHaveCount(0);
          await open();
          await expect(retry).toBeEnabled();
          await expect(panel).toBeFocused();
          if (sending) await expect(page.getByLabel("Message with files")).toHaveValue(note);
        }
        await expect(message(desktop)).toHaveValue("Destination draft");
        await check(delivered ? 1 : 0);
        expect(attempts).toHaveLength(1);
        await message(desktop).fill("Later edit");
        if (delivered) await button(page, "Done").click();
        else await retry.click();
        await expect(panel).toHaveCount(0);
        await expect(button(page, "Unsaved edits")).toHaveCount(0);
        await expect(button(page, "Attach")).toBeFocused();
        if (!delivered)
          await expect(page.locator(".share-result")).toHaveText(
            sending
              ? "Queued 2 files for Garden review."
              : "Copied 2 files to the draft in Garden review.",
          );
        await check(1);
        expect(attempts).toHaveLength(delivered ? 1 : 2);
        expect(attempts.at(-1)).toEqual(attempts[0]);
        // The same content can still be shared deliberately.
        await share();
        await expect(panel).toHaveCount(0);
        await check(2);
        expect(attempts).toHaveLength(delivered ? 2 : 3);
        expect(attempts.at(-1)!.action.share.id).not.toBe(attempts[0]!.action.share.id);
        await expect(message(desktop)).toHaveValue("Later edit");
      },
    );
  }
}
