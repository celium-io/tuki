import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Page, expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

type Speech = { events: string[]; words: string };
const input = (page: Page, name = "Message") => page.getByRole("textbox", { name, exact: true });
const listening = (page: Page) => page.getByRole("status").filter({ hasText: "Listening" });
const shortcut = "Control+Shift+KeyD";

// Chromium's stand-in microphone beeps. No test opens a real one.
test.use({ switches: ["--use-fake-device-for-media-stream"] });

async function hold(page: Page, during: () => Promise<void>) {
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.down("KeyD");
  await during();
  await page.waitForTimeout(600);
  // Fingers rarely lift together. D can keep repeating after Ctrl is up.
  await page.keyboard.up("Control");
  await page.keyboard.down("KeyD");
  await page.keyboard.up("Shift");
  await page.keyboard.down("KeyD");
  await page.keyboard.up("KeyD");
}

// Stand in for the browser's recognizer.
async function fakeRecognizer(web: Page) {
  await web.addInitScript(() => {
    const speech: Speech = { events: [], words: "check the tests" };
    const result = (transcript: string, isFinal: boolean) =>
      Object.assign([{ transcript }], { isFinal });
    class SpeechRecognition {
      declare onresult: (event: { results: ReturnType<typeof result>[] }) => void;
      declare onend: () => void;
      start() {
        speech.events.push("start");
        this.onresult({ results: [result(speech.words.slice(0, 5), false)] });
      }
      stop() {
        speech.events.push("stop");
        this.onresult({ results: [result(speech.words, true)] });
        this.onend();
      }
      abort() {
        speech.events.push("abort");
        this.onend();
      }
    }
    Object.assign(window, { SpeechRecognition, speech });
  });
  return () => web.evaluate(() => (window as unknown as { speech: Speech }).speech.events);
}

test("the shortcut dictates into the focused chat and Escape leaves the agent running", async ({
  page: web,
  workspace,
}) => {
  const events = await fakeRecognizer(web);
  await workspace.open(peer);
  await input(web).fill("Please ");
  await web.keyboard.press(shortcut);
  await expect(listening(web)).toBeVisible();
  await expect(input(web)).toBeFocused();
  await expect(web.getByRole("dialog", { name: "Dictation" })).toContainText("check");
  await expect(input(web)).toHaveValue("Please ");
  await web.keyboard.press(shortcut);
  await expect(input(web)).toHaveValue("Please check the tests");
  await expect(web.locator(".message.user")).toHaveCount(0);
  expect(await events()).toEqual(["start", "stop"]);

  await input(web).fill("");
  await hold(web, () => expect(listening(web)).toBeVisible());
  await expect(input(web)).toHaveValue("check the tests");
  expect(await events()).toEqual(["start", "stop", "start", "stop"]);

  await input(web).fill("approval");
  await input(web).press("Enter");
  const approve = web.getByRole("button", { name: /^Allow|^Approve/ }).first();
  await expect(approve).toBeVisible();
  await web.keyboard.press(shortcut);
  await expect(listening(web)).toBeVisible();
  await web.keyboard.press("Escape");
  await expect(listening(web)).toHaveCount(0);
  await expect(input(web)).toHaveValue("");
  expect((await events()).slice(4)).toEqual(["start", "abort"]);
  await expect(web.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(approve).toBeVisible();
  await approve.click();

  await web.keyboard.press("Control+Shift+KeyN");
  const side = input(web, "Side message");
  await side.fill("Also");
  await web.keyboard.press(shortcut);
  await expect(listening(web)).toBeVisible();
  await web.keyboard.press(shortcut);
  await expect(side).toHaveValue("Also check the tests");
  await expect(input(web)).toHaveValue("");

  // The microphone's popup sits outside the side chat. The shortcut must stay with the side chat.
  await web.evaluate(() => ((window as unknown as { speech: Speech }).speech.words = ""));
  await web.locator(".side-view").getByRole("button", { name: "Dictate" }).click();
  await web.getByRole("button", { name: "Stop dictation" }).click();
  await expect(web.getByText("No speech detected. Try again.")).toBeVisible();
  await expect(side).not.toBeFocused();
  await web.evaluate(() => ((window as unknown as { speech: Speech }).speech.words = "now"));
  await web.keyboard.press(shortcut);
  await expect(listening(web)).toBeVisible();
  await web.keyboard.press(shortcut);
  await expect(side).toHaveValue("Also check the tests now");
  await expect(input(web)).toHaveValue("");

  // At phone width only the side chat is on screen, even if the main chat was used last.
  await input(web).focus();
  const size = web.viewportSize()!;
  await web.setViewportSize({ width: 600, height: 800 });
  await expect(input(web)).toBeHidden();
  await web.keyboard.press(shortcut);
  await expect(listening(web)).toBeVisible();
  await web.keyboard.press(shortcut);
  await expect(side).toHaveValue("Also check the tests now now");
  await web.setViewportSize(size);
  await expect(input(web)).toHaveValue("");

  const count = (await events()).length;
  await web.keyboard.press("Control+Backquote");
  await web.locator(".xterm-helper-textarea").first().focus();
  await web.keyboard.press(shortcut);
  await expect(web.getByRole("dialog", { name: "Dictation" })).toHaveCount(0);
  await input(web).focus();
  await web.keyboard.press("Control+Comma");
  await web.getByRole("button", { name: "Chat & dictation", exact: true }).click();
  await web.keyboard.press(shortcut);
  await web.getByRole("switch", { name: "Dictation on this device" }).click();
  await web.keyboard.press("Escape");
  await input(web).focus();
  await web.keyboard.press(shortcut);
  await expect(web.getByRole("dialog", { name: "Dictation" })).toHaveCount(0);
  expect((await events()).length).toBe(count);
});

test("dictation is tidied and spells names from the chat and the user's own words", async ({
  page: web,
  workspace,
}) => {
  await fakeRecognizer(web);
  const desktop = await workspace.open(peer);
  const say = async (words: string) => {
    await web.evaluate(
      (value) => ((window as unknown as { speech: Speech }).speech.words = value),
      words,
    );
    await input(web).fill("");
    await web.keyboard.press(shortcut);
    await expect(listening(web)).toBeVisible();
    await web.keyboard.press(shortcut);
  };
  await input(web).fill("Look at src/PairingGuide.tsx");
  await input(web).press("Enter");
  await expect(web.locator(".message.user")).toContainText("PairingGuide.tsx");

  await say("Um, check the the pairing guide dot TSX with noah");
  await expect(input(web)).toHaveValue("Check the PairingGuide.tsx with noah");
  await web.getByRole("button", { name: "Use original" }).click();
  const spoken = "Um, check the the pairing guide dot TSX with noah";
  await expect(input(web)).toHaveValue(spoken);
  await expect(web.getByRole("dialog", { name: "Dictation" })).toHaveCount(0);
  // Undo does the same from the keyboard.
  await say(spoken);
  await expect(input(web)).toHaveValue("Check the PairingGuide.tsx with noah");
  await web.keyboard.press("ControlOrMeta+KeyZ");
  await expect(input(web)).toHaveValue(spoken);
  await expect(web.getByRole("dialog", { name: "Dictation" })).toHaveCount(0);

  // A synced replacement can share the cleaned prefix without owning this recording.
  await say("Um, check the trail");
  await expect(input(desktop)).toHaveValue("Check the trail");
  const original = web.getByRole("button", { name: "Use original" });
  await original.focus();
  await expect(original).toBeFocused();
  await input(desktop).fill("Check the trail tomorrow");
  await expect(input(web)).toHaveValue("Check the trail tomorrow");
  await expect(original).toHaveCount(0, { timeout: 3000 });
  await expect(input(desktop)).toHaveValue("Check the trail tomorrow");

  // Sending accepts the tidied text and withdraws the offer to undo it.
  await say("Um, say hello to the team");
  await expect(web.getByRole("button", { name: "Use original" })).toBeVisible();
  await input(web).press("Enter");
  await expect(web.locator(".message.user").last()).toContainText("Say hello to the team");
  await expect(web.getByRole("dialog", { name: "Dictation" })).toHaveCount(0);

  await web.keyboard.press("Control+Comma");
  await web.getByRole("button", { name: "Chat & dictation", exact: true }).click();
  await web.getByRole("textbox", { name: "Your words" }).fill("NoAh");
  await web.getByRole("switch", { name: "Tidy up speech" }).click();
  await web.reload();
  await say("Um, ask noah");
  await expect(input(web)).toHaveValue("Um, ask NoAh");
  await say("Um, ask them");
  await expect(input(web)).toHaveValue("Um, ask them");
  await expect(web.getByRole("dialog", { name: "Dictation" })).toHaveCount(0);
});

test("the Windows app dictates with the shortcut and explains a lost window", async ({
  workspace,
}) => {
  test.skip(process.platform !== "win32", "Local dictation is Windows only");
  const desktop = await workspace.open(peer);
  // Replace the recorder and recognizer behind the real bridge.
  await workspace.application.evaluate(({ BrowserWindow }) => {
    const { ipc } = BrowserWindow.getAllWindows()[0]!.webContents;
    let settle: ((text: string) => void) | undefined;
    let used = false;
    let given = "";
    ipc.removeHandler("dictation:settings");
    ipc.removeHandler("dictation:start");
    ipc.removeAllListeners("dictation:finish");
    ipc.removeAllListeners("dictation:cancel");
    ipc.handle("dictation:settings", () => ({
      selected: "windows",
      language: "auto",
      models: [],
    }));
    ipc.handle("dictation:start", (event, words: string[]) => {
      if (used) throw new Error("Focus Tuki first.");
      used = true;
      given = words.join(" and ");
      event.sender.send("dictation:activity", { type: "level", value: 40 });
      return new Promise<string>((resolve) => (settle = resolve));
    });
    ipc.on("dictation:finish", () => settle?.("run the tests with " + given));
  });
  await desktop.evaluate(() => localStorage.setItem("tuki.dictation.words", "Zustand\nVite"));
  await desktop.reload();
  await input(desktop).focus();
  await hold(desktop, () => expect(listening(desktop)).toBeVisible());
  await expect(input(desktop)).toHaveValue("run the tests with Zustand and Vite");
  await expect(desktop.getByRole("button", { name: "Dictate", exact: true })).toBeEnabled();
  await desktop.keyboard.press(shortcut);
  await expect(desktop.getByRole("status").filter({ hasText: "Keep Tuki in front" })).toBeVisible();
  await expect(input(desktop)).toHaveValue("run the tests with Zustand and Vite");
});

test("Windows keeps delayed dictation with the original thread and respects newer drafts", async ({
  workspace,
  page: web,
}) => {
  test.skip(process.platform !== "win32", "Local dictation is Windows only");
  const desktop = await workspace.open(peer);
  const app = workspace.application;
  await app.evaluate(({ BrowserWindow }) => {
    const { ipc } = BrowserWindow.getAllWindows()[0]!.webContents;
    ipc.removeHandler("dictation:start");
    ipc.removeHandler("dictation:settings");
    ipc.handle("dictation:settings", () => ({ selected: "windows", models: [] }));
    const events: string[] = [];
    let resolve: (text: string) => void;
    ipc.handle("dictation:start", (event) => {
      event.sender.send("dictation:activity", { type: "level", value: 50 });
      return new Promise<string>((done) => (resolve = done));
    });
    ipc.on("dictation:finish", () => events.push("finish"));
    ipc.on("dictation:cancel", () => events.push("cancel"));
    Object.assign(globalThis, { events, complete: (text: string) => resolve(text) });
  });
  const complete = (text: string) =>
    app.evaluate(
      (_, value) => (globalThis as unknown as { complete(s: string): void }).complete(value),
      text,
    );
  const events = () => app.evaluate(() => (globalThis as unknown as { events: string[] }).events);
  const draft = input(desktop);
  const row = (name: string) => desktop.locator(".thread-name").filter({ hasText: name });
  const button = (name: string) => desktop.getByRole("button", { name, exact: true });
  await draft.fill("Garden plan");
  await draft.press("Enter");
  await expect(desktop.getByText("Received: Garden plan")).toBeVisible();
  await expect(draft).toHaveValue("");
  await draft.fill("First");
  await expect(input(web)).toHaveValue("First");
  await desktop.keyboard.press("Control+n");
  await expect(draft).toHaveValue("");
  await draft.fill("Second");
  await row("Garden plan").click();
  await expect(draft).toHaveValue("First");
  await button("Dictate").click();
  await button("Stop dictation").click();
  await expect(desktop.getByText("Transcribing…")).toBeVisible();
  await row("New thread").click();
  await expect(draft).toHaveValue("Second");
  await complete("Check the garden");
  await row("Garden plan").click();
  await expect(desktop.getByText("Check the garden", { exact: true })).toBeVisible();
  expect(await events()).toEqual(["finish"]);
  await expect(input(web)).toHaveValue("First");
  await expect(web.getByText("Check the garden")).toHaveCount(0);
  await expect(draft).toHaveValue("First");
  // A second viewer can see the text before the recording window receives its reply.
  const releaseReply = await desktop.evaluateHandle(() => {
    const remote = window.tuki.remote;
    const request = remote.request;
    const reply = Promise.withResolvers<void>();
    remote.request = async (command) => {
      const result = await request(command);
      if (command.type === "thread" && command.action.type === "insertDraftText") {
        remote.request = request;
        await reply.promise;
      }
      return result;
    };
    return reply.resolve;
  });
  await draft.press("End");
  await button("Add to draft").click();
  await expect(input(web)).toHaveValue("First Check the garden");
  await expect(button("Add to draft")).toHaveCount(0);
  await expect(desktop.getByText("Adding dictation…")).toBeVisible();
  await expect(button("Dictate")).toBeDisabled();
  await expect(button("Send message")).toBeDisabled();
  await releaseReply.evaluate((release) => release());
  await expect(draft).toHaveValue("First Check the garden");
  await expect(button("Dictate")).toBeEnabled();
  await expect(button("Send message")).toBeEnabled();

  await desktop.keyboard.press(shortcut);
  await expect(listening(desktop)).toBeVisible();
  await row("New thread").click();
  await expect(draft).toHaveValue("Second");
  await expect.poll(events).toEqual(["finish", "finish"]);
  await row("Garden plan").click();
  await expect(desktop.getByText("Transcribing…")).toBeVisible();
  await input(web).fill("Changed elsewhere");
  await expect(draft).toHaveValue("Changed elsewhere");
  await complete("Later words");
  await expect(desktop.getByText("Later words", { exact: true })).toBeVisible();
  await button("Discard").click();
  await expect(draft).toHaveValue("Changed elsewhere");
  await expect(button("Dictate")).toBeEnabled();
  await desktop.keyboard.press(shortcut);
  await expect(listening(desktop)).toBeVisible();
  await desktop.keyboard.press(shortcut);
  await input(web).press("Enter");
  await expect(draft).toHaveValue("");
  await complete("After sending");
  await expect(desktop.getByText("After sending", { exact: true })).toBeVisible();
  await expect(draft).toHaveValue("");
  await button("Discard").click();
  await button("Dictate").click();
  await button("Stop dictation").click();
  await desktop.keyboard.press("Escape");
  await expect.poll(events).toEqual(["finish", "finish", "finish", "finish", "cancel"]);
  await complete("Cancelled speech");
  await row("New thread").click();
  await expect(draft).toHaveValue("Second");
  await row("Garden plan").click();
  await expect(draft).toHaveValue("");
  await expect(desktop.getByText("Cancelled speech")).toHaveCount(0);
  await expect(desktop.locator(".message.user")).toHaveCount(2);
  // A send or edit while we stay in the original thread also needs review.
  await button("Dictate").click();
  await button("Stop dictation").click();
  await input(web).fill("Keep my changes");
  await expect(draft).toHaveValue("Keep my changes");
  await complete("Extra notes");
  await expect(desktop.getByText("Extra notes", { exact: true })).toBeVisible();
  await expect(draft).toHaveValue("Keep my changes");
  await button("Discard").click();
  await button("Dictate").click();
  await button("Stop dictation").click();
  await row("New thread").click();
  await expect(draft).toHaveValue("Second");
  await row("Garden plan").click({ button: "right" });
  await desktop.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await button("Delete").click();
  await expect(row("Garden plan")).toHaveCount(0);
  await expect
    .poll(events)
    .toEqual(["finish", "finish", "finish", "finish", "cancel", "finish", "finish", "cancel"]);
  await complete("Deleted words");
  await expect(draft).toHaveValue("Second");
  await expect(desktop.getByText("Deleted words")).toHaveCount(0);
  // An untouched composer normally disappears on navigation. Only the
  // recording window should be able to reopen it until the first real edit.
  await draft.fill("Market trip");
  await draft.press("Enter");
  await expect(desktop.getByText("Received: Market trip")).toBeVisible();
  await desktop.keyboard.press("Control+n");
  await expect(desktop.locator(".center .crumb strong")).toHaveText("New thread");
  await expect(draft).toHaveValue("");
  async function leaveBlank() {
    await button("Dictate").click();
    await button("Stop dictation").click();
    await row("Market trip").click();
    await expect(desktop.locator(".center .crumb strong")).toHaveText("Market trip");
  }
  await leaveBlank();
  await row("New thread").click();
  await button("Cancel dictation").click();
  await expect.poll(async () => (await events()).slice(-2)).toEqual(["finish", "cancel"]);
  await complete("Cancelled after returning");
  await expect(draft).toHaveValue("");
  await leaveBlank();
  await complete("");
  await row("New thread").click();
  await expect(desktop.getByText("No speech detected. Try again.")).toBeVisible();
  await button("Dismiss").click();
  await leaveBlank();
  await complete("First words");
  await expect(web.locator(".thread-name").filter({ hasText: "New thread" })).toHaveCount(0);
  await row("New thread").click();
  await expect(desktop.getByText("First words", { exact: true })).toBeVisible();
  await button("Discard").click();
  await row("Market trip").click();
  await expect(row("New thread")).toHaveCount(0);

  // Renderer recovery keeps typed edits. Words awaiting review belong only to
  // the current window and must never enter its saved draft or recovered text.
  await expect(desktop.locator(".center .crumb strong")).toHaveText("Market trip");
  await button("Dictate").click();
  await button("Stop dictation").click();
  await draft.fill("Keep this edit");
  await draft.evaluate((input) => window.tuki.remote.syncDraft(input.dataset.thread!));
  await complete("Unconfirmed words");
  await expect(desktop.getByText("Unconfirmed words", { exact: true })).toBeVisible();
  // Inspect the pending edit in the input event, before a save can clear it.
  const pending = await desktop.evaluateHandle(() => {
    const snapshot = Promise.withResolvers<string | null>();
    window.addEventListener(
      "input",
      () => snapshot.resolve(sessionStorage.getItem("tuki.unsavedDrafts")),
      { once: true },
    );
    return { saved: snapshot.promise };
  });
  await draft.fill("Keep my latest edit");
  const saved = await pending.evaluate((snapshot) => snapshot.saved);
  expect(saved).toContain("Keep my latest edit");
  expect(saved).not.toContain("Unconfirmed words");
  await desktop.reload();
  await expect(draft).toHaveValue("Keep my latest edit");
  await expect(desktop.getByText("Unconfirmed words")).toHaveCount(0);
  await expect(button("Dictate")).toBeEnabled();
});

// Only the sizes match a real model.
async function pretendModel(dir: string) {
  const models = join(dir, "profile/dictation");
  await mkdir(models, { recursive: true });
  for (const [name, size] of [
    ["whisper-b5907.zip", 9168428],
    ["ggml-base.bin", 147951465],
  ] as const) {
    await using file = await open(join(models, name), "w");
    await file.truncate(size);
  }
  await writeFile(join(models, "settings.json"), '{"selected":"base"}');
}

test("the Windows app shows words while the microphone is open", async ({ workspace }) => {
  test.skip(process.platform !== "win32", "Local dictation is Windows only");
  await pretendModel(workspace.dir);
  const desktop = await workspace.open(peer);
  await workspace.application.evaluate(({ BrowserWindow, utilityProcess }) => {
    const { EventEmitter } = process.getBuiltinModule("node:events");
    BrowserWindow.getAllWindows()[0]!.isFocused = () => true;
    // Replace only the model. It answers with the length and loudness of what it heard.
    utilityProcess.fork = () => {
      const child = Object.assign(new EventEmitter(), {
        kill: () => child.emit("exit", 0),
        postMessage({ id, samples }: { id: number; samples: Float32Array }) {
          const loud = samples.some((sample) => Math.abs(sample) > 0.05);
          const text = `${loud ? "beeps" : "nothing"} for ${samples.length / 16000} seconds`;
          setImmediate(() => child.emit("message", { id, text }));
        },
      });
      setImmediate(() => child.emit("message", { ready: true }));
      return child as unknown as Electron.UtilityProcess;
    };
  });
  const seconds = (text: string) => Number(/^beeps for ([\d.]+) seconds$/.exec(text)?.[1]);
  await desktop.getByRole("button", { name: "Dictate" }).click();
  const early = desktop.getByRole("dialog", { name: "Dictation" }).getByText(/^beeps for/);
  await expect(early).toBeVisible();
  const first = seconds(await early.innerText());
  await expect.poll(async () => seconds(await early.innerText())).toBeGreaterThan(first);
  await expect(input(desktop)).toHaveValue("");
  const pages = () =>
    workspace.application.evaluate(({ webContents }) =>
      webContents.getAllWebContents().map((page) => page.getURL()),
    );
  expect(await pages()).toContain("tuki-recorder://page/");
  await desktop.getByRole("button", { name: "Stop dictation" }).click();
  await expect(input(desktop)).toHaveValue(/^beeps for/);
  expect(seconds(await input(desktop).inputValue())).toBeGreaterThan(first);
  await expect.poll(pages).not.toContain("tuki-recorder://page/");

  await input(desktop).fill("");
  await desktop.getByRole("button", { name: "Dictate" }).click();
  await expect(early).toBeVisible();
  await desktop.getByRole("button", { name: "Cancel dictation" }).click();
  await expect.poll(pages).not.toContain("tuki-recorder://page/");
  await expect(input(desktop)).toHaveValue("");
});

test("the Windows app starts the speech process and refuses a changed model", async ({
  workspace,
}) => {
  test.skip(process.platform !== "win32", "Local dictation is Windows only");
  await pretendModel(workspace.dir);
  const desktop = await workspace.open(peer);
  await workspace.application.evaluate(({ app, BrowserWindow, utilityProcess }) => {
    BrowserWindow.getAllWindows()[0]!.isFocused = () => true;
    const fork = utilityProcess.fork;
    const exits: number[] = [];
    const beep = Promise.withResolvers<void>();
    app.on("web-contents-created", (_event, contents) => {
      contents.ipc.on("recorder:audio", (_event, samples: Float32Array) => {
        if (samples.some((sample) => Math.abs(sample) > 0.05)) beep.resolve();
      });
    });
    Object.assign(globalThis, { exits, beep: beep.promise });
    utilityProcess.fork = (...args) => {
      const child = fork(...args);
      child.once("exit", (code) => exits.push(code));
      return child;
    };
  });
  const exits = () =>
    workspace.application.evaluate(() => (globalThis as unknown as { exits: number[] }).exits);
  await desktop.getByRole("button", { name: "Dictate" }).click();
  await expect.poll(exits).toEqual([1]);
  await expect(listening(desktop)).toBeVisible();
  // A silent recording would skip the model entirely.
  await workspace.application.evaluate(
    () => (globalThis as unknown as { beep: Promise<void> }).beep,
  );
  await desktop.getByRole("button", { name: "Stop dictation" }).click();
  await expect(desktop.getByText("Could not dictate.")).toBeVisible();
});
