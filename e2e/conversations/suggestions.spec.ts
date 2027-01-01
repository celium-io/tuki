import { expectStoredText } from "../fixtures/stored-file.ts";
import { type Page, expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { test, type ScriptedWorkspace } from "../fixtures/scripted-workspace.ts";

const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const choice = (page: Page) => page.getByRole("button", { name: /Review this .*4 attached/ });
async function alternative(page: Page, name: string) {
  const more = page.getByRole("button", { name: "More suggestions" });
  await more.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(composer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await more.press("Enter");
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function openSuggestions(
  page: Page,
  workspace: ScriptedWorkspace,
  version: string,
  client: string,
) {
  const log = join(workspace.dir, "prompts");
  await writeFile(log, "");
  if (version === "v1") await writeFile(log + ".v1", "");
  const desktop = await workspace.open("suggestions.ts", { TUKI_TEST_SUGGESTIONS: log });
  const [sender, viewer] = client === "web" ? [page, desktop] : [desktop, page];
  const requests = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return { sender, viewer, requests };
}

async function pasteLog(page: Page, text: string) {
  return composer(page).evaluate((node: HTMLTextAreaElement, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    return node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, text);
}

test("a large paste stays attached while typing and delivers every line after reload", async ({
  page,
  workspace,
}) => {
  const { sender, viewer, requests } = await openSuggestions(page, workspace, "v1", "Electron");
  const log = "log 🦜 0123456789\n".repeat(110000) + "end\n";
  const box = composer(sender);
  await box.fill("Check ");
  await box.press("End");
  await sender.evaluate(() => {
    window.addEventListener(
      "input",
      (event) =>
        requestAnimationFrame(() => performance.measure("afterPaste", { start: event.timeStamp })),
      { capture: true, once: true },
    );
  });
  expect(await pasteLog(sender, log)).toBe(false);
  await box.press("x");
  await expect(box).toHaveValue(/x$/);
  const frame = await sender.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    return performance.getEntriesByName("afterPaste")[0]?.duration;
  });
  console.log("Input to frame after 2 MiB paste (ms)", frame);
  expect(frame).toBeLessThan(100);
  const preview = (page: Page) => page.getByRole("button", { name: /Preview pasted text 1/ });
  await expect(preview(viewer)).toBeVisible();
  await expect(composer(viewer)).toHaveValue(/^Check \[1\. Pasted text\.txt.*\]x$/);
  await viewer.reload();
  await preview(viewer).click();
  const dialog = viewer.getByRole("dialog", { name: /Pasted text/ });
  await expect(dialog.locator("pre")).toContainText("log 🦜");
  await dialog.screenshot({ path: test.info().outputPath("paste-preview.png") });
  expect((await dialog.locator("pre").innerText()).length).toBeLessThan(4096);
  await dialog.getByRole("button", { name: "Keep file" }).click();
  await viewer.getByRole("button", { name: "Send message" }).click();
  await expect.poll(async () => (await requests()).length).toBe(1);
  const blocks = (await requests())[0].prompt;
  expect(blocks.map((block: { type: string }) => block.type)).toEqual(["text", "resource", "text"]);
  expect(blocks[0].text).toBe("Check ");
  expect(blocks[1].resource.text === log).toBe(true);
  expect(blocks[2].text).toBe("x");
});

test("large paste threshold, plain shortcut and conversion at the original caret", async ({
  page,
  workspace,
}) => {
  const { sender, viewer } = await openSuggestions(page, workspace, "v1", "web");
  const box = composer(sender);
  await box.fill("ab");
  await box.press("Home");
  await box.press("ArrowRight");
  const log = "🦜".repeat(8192);
  expect(await pasteLog(sender, log.slice(2))).toBe(true);
  await sender.keyboard.down("Control");
  await sender.keyboard.down("Shift");
  await sender.keyboard.down("v");
  expect(await pasteLog(sender, log)).toBe(true);
  await sender.keyboard.up("v");
  await sender.keyboard.up("Shift");
  await sender.keyboard.up("Control");
  expect(await pasteLog(sender, log)).toBe(false);
  await sender.getByRole("button", { name: /Preview pasted text 1/ }).click();
  await sender.getByRole("button", { name: "Insert as text" }).click();
  for (const target of [sender, viewer]) {
    await expect(composer(target)).toHaveValue("a" + log + "b");
    await expect(target.getByRole("button", { name: /Preview pasted text/ })).toHaveCount(0);
  }
});

for (const version of ["v1", "v2"]) {
  test(
    version + " sends only retained namesakes after reviewing picked and pasted files",
    async ({ page, workspace }) => {
      const { sender, viewer, requests } = await openSuggestions(
        page,
        workspace,
        version,
        version === "v1" ? "Electron" : "web",
      );
      const name = "west.txt";
      const mimeType = "text/plain";
      await sender
        .locator('.composer input[type="file"]')
        .setInputFiles(
          ["keep", "discard"].map((content) => ({ name, mimeType, buffer: Buffer.from(content) })),
        );
      const remove = (target: Page) => target.getByRole("button", { name: /^Remove attachment,/ });
      await expect(remove(viewer)).toHaveCount(2);
      await composer(sender).fill("Check here");
      await composer(sender).evaluate((node: HTMLTextAreaElement) => {
        node.setSelectionRange(5, 5);
        const clipboardData = new DataTransfer();
        for (const content of ["red", "oak"]) {
          clipboardData.items.add(new File([content], "west.txt", { type: "text/plain" }));
        }
        node.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
      });
      for (const page of [sender, viewer]) {
        await expect(composer(page)).toHaveValue(
          "Check[1. west.txt · text/plain · 3 bytes ×][2. west.txt · text/plain · 3 bytes ×] here",
        );
        await expect(remove(page)).toHaveCount(4);
      }
      await expect(
        viewer.getByRole("button", { name: "Remove attachment, west.txt, inline 1, 3 bytes" }),
      ).toBeVisible();
      await composer(sender).press("Backspace");
      await composer(sender).press("X");
      await expect(composer(viewer)).toHaveValue(
        "Check[1. west.txt · text/plain · 3 bytes ×]X here",
      );
      await sender
        .getByRole("button", { name: "Remove attachment, west.txt, 2, 7 bytes" })
        .press("Space");
      for (const page of [sender, viewer]) await expect(remove(page)).toHaveCount(2);
      await composer(sender).press("Enter");
      await expect.poll(async () => (await requests())[0]?.prompt).toHaveLength(4);
      const blocks = (await requests())[0].prompt;
      expect(blocks[0]).toEqual({ type: "text", text: "Check" });
      await expectStoredText(blocks[1], name, "red");
      expect(blocks[2]).toEqual({ type: "text", text: "X here" });
      await expectStoredText(blocks[3], name, "keep");
      await expect(remove(viewer)).toHaveCount(0);
    },
  );

  test(
    version + " preserves pasted file positions across viewers, reload and submission",
    async ({ page, workspace }) => {
      const { sender, viewer, requests } = await openSuggestions(
        page,
        workspace,
        version,
        version === "v1" ? "Electron" : "web",
      );
      const input = composer(sender);
      const head = "Compare 💡 ";
      const label = "[snapshot.png ×]";
      await input.fill(head + " here");
      async function paste(content: string) {
        await input.evaluate(
          (node: HTMLTextAreaElement, { at, content }) => {
            node.focus();
            node.setSelectionRange(at, at);
            const clipboardData = new DataTransfer();
            clipboardData.items.add(new File([content], "snapshot.png", { type: "image/png" }));
            node.dispatchEvent(
              new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
            );
          },
          { at: head.length, content },
        );
      }
      await paste("one");
      await expect(input).toHaveValue(head + label + " here");
      await input.press("x");
      await expect(input).toHaveValue(head + label + "x here");
      await input.press("ControlOrMeta+z");
      await expect(input).toHaveValue(head + label + " here");
      await paste("two");
      await expect(input).toHaveValue(head + label + label + " here");
      await expect(input).toHaveJSProperty("selectionStart", head.length + label.length);
      await input.pressSequentially(" with ");
      const both = head + label + " with " + label + " here";
      await expect(composer(viewer)).toHaveValue(both);
      await page.reload();
      await expect(composer(page)).toHaveValue(both);
      await paste("delete");
      const files = (client: Page) =>
        client.getByRole("button", { name: "Remove image, snapshot.png", exact: true });
      for (const client of [sender, viewer]) {
        await expect(composer(client)).toHaveValue(
          head + label + label + " with " + label + " here",
        );
        await expect(files(client)).toHaveCount(3);
      }
      await input.press("Backspace");
      for (const client of [sender, viewer]) {
        await expect(composer(client)).toHaveValue(both);
        await expect(files(client)).toHaveCount(2);
      }
      await input.press("Enter");
      await expect
        .poll(async () => (await requests())[0]?.prompt)
        .toEqual([
          { type: "text", text: head },
          {
            type: "image",
            mimeType: "image/png",
            data: "dHdv",
            uri: "tuki://attachment/0/snapshot.png",
          },
          { type: "text", text: " with " },
          {
            type: "image",
            mimeType: "image/png",
            data: "b25l",
            uri: "tuki://attachment/1/snapshot.png",
          },
          { type: "text", text: " here" },
        ]);
      await expect(composer(viewer)).toHaveValue("");
    },
  );
  for (const client of ["Electron", "web"]) {
    test(
      version + " previews and sends an ordered suggestion from " + client,
      async ({ page: web, workspace }) => {
        const { sender, viewer, requests } = await openSuggestions(web, workspace, version, client);
        await composer(sender).fill("offer");
        await composer(sender).press("Enter");
        await expect(choice(viewer)).toBeVisible();
        await expect(choice(sender)).toHaveText("Tab");
        await expect(composer(sender)).toHaveAttribute("placeholder", /^Review this .*4 attached$/);
        await expect(composer(sender)).toHaveValue("");
        expect(
          await composer(sender).evaluate((node) =>
            node.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Tab",
                bubbles: true,
                cancelable: true,
                isComposing: true,
              }),
            ),
          ),
        ).toBe(true);
        await composer(viewer).press("Escape");
        await expect(choice(viewer)).toBeHidden();
        await expect(composer(viewer)).toHaveAttribute("placeholder", /Ask anything/);
        await composer(sender).press("Tab");
        const draft = "Review this\nNotes (ref://notes)\nThen summarize";
        for (const page of [sender, viewer]) {
          await expect(composer(page)).toHaveValue(draft);
          await expect(
            page.getByRole("button", { name: /^Remove (attachment|image)/ }),
          ).toHaveCount(4);
          await expect(choice(page)).toBeHidden();
        }
        await web.reload();
        await expect(composer(web)).toHaveValue(draft);
        expect(await requests()).toHaveLength(1);
        await composer(sender).press("Enter");
        await expect.poll(async () => (await requests()).length).toBe(2);
        const { prompt } = (await requests())[1];
        expect(prompt.map((block: { type: string }) => block.type)).toEqual([
          "text",
          "image",
          "resource_link",
          "resource",
          "audio",
          "resource",
          "text",
        ]);
        expect(prompt[2].uri).toBe("ref://notes");
        expect(prompt[5].resource).toEqual({ uri: "ref://blob", blob: "Aw==" });
        await expect(composer(viewer)).toHaveValue("");
        await expect(
          viewer.getByRole("button", { name: /^Remove (attachment|image)/ }),
        ).toHaveCount(0);
        await composer(viewer).fill("offer");
        await composer(viewer).press("Enter");
        await choice(sender).click();
        await expect(composer(viewer)).toHaveValue(draft);
        await sender
          .getByRole("button", { name: "Remove attachment, application/octet-stream" })
          .click();
        await composer(sender).fill("Edited follow-up");
        await expect(composer(viewer)).toHaveValue("Edited follow-up");
        await composer(sender).press("Enter");
        await expect.poll(async () => (await requests()).length).toBe(4);
        const changed = (await requests())[3].prompt;
        expect(changed.map((block: { type: string }) => block.type)).toEqual([
          "text",
          "image",
          "resource",
          "audio",
        ]);
        expect(changed[0].text).toBe("Edited follow-up");
        expect(changed[2].resource.text).toBe("Example");
        // The adapter can log the prompt before the sender sees the previous send finish.
        await expect(composer(sender)).toHaveValue("");
        await composer(sender).fill("offer");
        await composer(sender).press("Enter");
        await expect
          .poll(async () => (await requests())[4]?.prompt)
          .toEqual([{ type: "text", text: "offer" }]);
        await alternative(sender, "/side Another choice");
        await expect(composer(viewer)).toHaveValue("/side Another choice");
        await composer(viewer).press("Enter");
        await expect.poll(async () => (await requests()).length).toBe(6);
        expect((await requests())[5].prompt).toEqual([
          { type: "text", text: "/side Another choice" },
        ]);
        await expect(composer(sender)).toHaveValue("");

        for (const [index, question] of ["A separate question", "Another choice"].entries()) {
          await composer(sender).fill("offer");
          await composer(sender).press("Enter");
          await alternative(sender, "/side Another choice");
          await expect(composer(sender)).toHaveValue("/side Another choice");
          const parent = sender.locator(".center .message.user");
          const before = await parent.count();
          // Keep both edits and Enter ahead of the debounce, including when
          // undo restores the exact agent text before the first save.
          const command = index === 0 && version === "v1" ? "/btw" : "/side";
          await composer(sender).evaluate(
            (input: HTMLTextAreaElement, text) => {
              for (const value of [text + "x", text]) {
                input.setRangeText(value, 0, input.value.length, "end");
                input.dispatchEvent(new InputEvent("input", { bubbles: true }));
              }
              input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            },
            command + " " + question,
          );
          await expect.poll(async () => (await requests()).length).toBe(8 + 2 * index);
          expect(
            (await requests()).at(-1).prompt[0].text.endsWith("Side question:\n" + question),
          ).toBe(true);
          await expect(sender.locator(".side-view .message.user .bubble")).toHaveText(question);
          await expect(parent).toHaveCount(before);
          for (const page of [sender, viewer]) {
            await expect(composer(page)).toHaveValue("");
            await expect(page.locator(".center")).not.toContainText("A separate question");
          }
        }
      },
    );

    test(
      version + " keeps a suggested command inert after a handoff in " + client,
      async ({ page, workspace }) => {
        const { sender, viewer, requests } = await openSuggestions(
          page,
          workspace,
          version,
          client,
        );
        await composer(sender).fill("offer");
        await composer(sender).press("Enter");
        const command = "/side Another choice";
        await alternative(sender, command);
        await expect(composer(viewer)).toHaveValue(command);
        await viewer.getByRole("button", { name: /^Select model,/ }).click();
        await viewer.getByRole("option", { name: "Codex", exact: true }).click();
        await viewer.keyboard.press("Escape");
        await expect(sender.getByRole("button", { name: "Select model, Codex" })).toBeVisible();
        await composer(sender).press("Enter");
        await expect(sender.getByRole("alert")).toContainText("previous agent");
        await expect(sender.getByRole("textbox", { name: "Side message" })).toHaveCount(0);
        await page.reload();
        for (const view of [sender, viewer]) await expect(composer(view)).toHaveValue(command);
        expect(await requests()).toHaveLength(1);
        await composer(sender).fill("My question");
        await composer(sender).press("Enter");
        await expect.poll(async () => (await requests()).length).toBe(2);
        const { prompt } = (await requests())[1];
        expect(prompt[0].text).toContain("offer");
        expect(prompt.slice(1)).toEqual([{ type: "text", text: "My question" }]);
        await expect(composer(viewer)).toHaveValue("");
      },
    );

    test(
      version + " protects the reviewed suggestion in " + client,
      async ({ page, workspace }) => {
        const { sender, viewer, requests } = await openSuggestions(
          page,
          workspace,
          version,
          client,
        );
        const literal = '$review @"notes.md"';
        const send = sender.getByRole("button", { name: "Send message" });
        async function choose() {
          await composer(sender).fill("offer");
          await composer(sender).press("Enter");
          await alternative(sender, literal);
          await expect(composer(sender)).toHaveValue(literal);
          await expect(composer(viewer)).toHaveValue(literal);
          await expect(viewer.locator(".prompt-decoration mark")).toHaveText([
            "$review",
            '@"notes.md"',
          ]);
        }
        await choose();
        // The adapter can log the prompt before the sender receives its acknowledgement.
        // Observe the real request so the next Enter targets an available composer.
        const receipt = await sender.evaluateHandle(() => {
          const remote = window.tuki.remote;
          const request = remote.request;
          const done = Promise.withResolvers();
          remote.request = (command) => {
            const result = request(command);
            if (command.type === "thread" && command.action.type === "submit") {
              remote.request = request;
              done.resolve(result);
            }
            return result;
          };
          return { done: done.promise };
        });
        await send.click();
        await receipt.evaluate((value) => value.done);
        await receipt.dispose();
        await expect.poll(async () => (await requests()).length).toBe(2);
        expect((await requests())[1].prompt).toEqual([{ type: "text", text: literal }]);
        await choose();
        // Hold the real Send command until the other window's edit has reached both viewers.
        const held = await sender.evaluateHandle(() => {
          const remote = window.tuki.remote;
          const request = remote.request;
          const ready = Promise.withResolvers<void>();
          const release = Promise.withResolvers<void>();
          remote.request = async (command) => {
            if (command.type === "thread" && command.action.type === "submit") {
              ready.resolve();
              await release.promise;
            }
            return request(command);
          };
          return {
            ready: ready.promise,
            resume() {
              remote.request = request;
              release.resolve();
            },
          };
        });
        const edit = literal + " for me";
        try {
          await send.click();
          await held.evaluate((gate) => gate.ready);
          await composer(viewer).fill(edit);
          await expect(composer(sender)).toHaveValue(edit);
        } finally {
          await held.evaluate((gate) => gate.resume());
          await held.dispose();
        }
        await expect(sender.getByRole("alert")).toContainText("suggested draft changed");
        await page.reload();
        for (const view of [sender, viewer]) await expect(composer(view)).toHaveValue(edit);
        expect(await requests()).toHaveLength(3);
        await send.click();
        await expect.poll(async () => (await requests()).length).toBe(4);
        const sent = (await requests())[3].prompt;
        expect(sent.slice(0, -1)).toEqual(
          version === "v2"
            ? [
                { type: "skill", name: "review" },
                { type: "text", text: '@"notes.md" for me' },
              ]
            : [{ type: "text", text: edit }],
        );
        expect(sent.at(-1)).toEqual({
          type: "resource_link",
          name: "notes.md",
          uri: pathToFileURL(join(workspace.dir, "notes.md")).href,
        });
        await expect(composer(viewer)).toHaveValue("");
      },
    );
  }
}

test("a model picked in Settings suggests the next prompt in every window", async ({
  page: web,
  workspace,
}) => {
  const log = join(workspace.dir, "prompts");
  await writeFile(log, "");
  const desktop = await workspace.open("predictions.ts", { TUKI_TEST_SUGGESTIONS: log });
  const prompts = async () =>
    (await readFile(log, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((row) => row.event === "prompt");
  await composer(desktop).fill("Review the parser");
  await composer(desktop).press("Enter");
  await expect(desktop.getByText("Now run the large tests")).toBeVisible();
  await desktop.getByRole("button", { name: "Settings", exact: true }).click();
  await desktop.getByRole("button", { name: "Chat & dictation", exact: true }).click();
  const setting = desktop.getByLabel(/^Suggest next prompt/);
  await expect(setting).toHaveValue("agent");
  await setting.selectOption({ label: "small" });
  await desktop.keyboard.press("Escape");
  const offer = "Now run the small tests";
  for (const page of [desktop, web])
    await expect(composer(page)).toHaveAttribute("placeholder", offer);
  await composer(web).press("Tab");
  await expect(composer(desktop)).toHaveValue(offer);
  await expect(composer(web)).toHaveValue(offer);
  await composer(web).press("Enter");
  await expect.poll(async () => (await prompts()).length).toBe(4);
  await expect(composer(web)).toHaveAttribute("placeholder", offer);
  // The second message is the hidden request for the first turn.
  const [first, hidden, second] = await prompts();
  expect(first.text).toBe("Review the parser");
  expect(hidden.text).toContain("<conversation>");
  expect(second.text).toBe(offer);

  await web.getByRole("button", { name: "Settings", exact: true }).click();
  await web.getByRole("button", { name: "Chat & dictation", exact: true }).click();
  await expect(web.getByLabel(/^Suggest next prompt/)).toHaveValue(/small/);
  await web.getByLabel(/^Suggest next prompt/).selectOption("off");
  await expect(composer(desktop)).toHaveAttribute("placeholder", /Ask anything/);
});
