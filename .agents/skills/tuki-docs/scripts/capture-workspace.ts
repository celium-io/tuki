// From the checkout, run `moon run desktop:build web:build server:build`, then run this script with Node.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { accessSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import type { ElectronApplication } from "@playwright/test";
import { taskTemp } from "../../../../.github/quality/clean.ts";

const before = `export function search(notes, query) {
  return notes.filter(note =>
    note.title.includes(query)
  );
}
`;
const after = `export function search(notes, query) {
  const term = query.trim().toLowerCase();

  return notes.filter(note =>
    note.title.toLowerCase().includes(term)
  );
}
`;
const question = "I can’t find “Weekend plans” by typing “weekend”. Can you fix search?";
const done = "All 4 search tests passed.";
const followUp = "Can we search tags too?";

type Request = { id: number | string } & (
  | { method: "initialize" | "session/new" }
  | { method: "session/prompt"; params: { prompt: { text?: string }[] } }
);
type Update =
  | {
      sessionUpdate: "agent_message_chunk";
      content: { type: "text"; text: string };
    }
  | {
      sessionUpdate: "tool_call";
      toolCallId: string;
      title: string;
      kind: "read" | "edit";
      status: "completed";
    };

// Act as a local ACP agent for this capture only.
async function peer() {
  const sessionId = crypto.randomUUID();
  const send = (fields: Record<string, unknown>) =>
    console.log(JSON.stringify({ jsonrpc: "2.0", ...fields }));
  const update = (update: Update) =>
    send({ method: "session/update", params: { sessionId, update } });
  const say = (text: string) =>
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    });
  for await (const line of createInterface({ input: process.stdin })) {
    const request: Request = JSON.parse(line);
    const { id, method } = request;
    if (method === "initialize")
      send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
    if (method === "session/new") {
      const configOptions = [
        {
          id: "model",
          type: "select",
          name: "Model",
          currentValue: "meadow",
          options: [{ name: "Meadow 7.2", value: "meadow" }],
        },
        {
          id: "reasoning_effort",
          type: "select",
          name: "Effort",
          currentValue: "high",
          options: [{ name: "High", value: "high" }],
        },
      ];
      send({ id, result: { sessionId, configOptions } });
    }
    if (method !== "session/prompt") continue;
    const prompt = request.params.prompt.map((part) => part.text).join("");
    if (prompt.includes(followUp)) {
      say("I’ll check tags as well as titles, then run the tests again.");
      send({
        id: "edit-tags",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: {
            toolCallId: "tags",
            title: "Edit a file",
            kind: "edit",
            locations: [{ path: "search.js" }],
          },
          options: [
            { optionId: "deny", name: "Deny", kind: "reject_once" },
            { optionId: "once", name: "Allow once", kind: "allow_once" },
          ],
        },
      });
      continue;
    }
    if (prompt.includes(question)) {
      say("I’ll check how the search box compares note titles.");
      update({
        sessionUpdate: "tool_call",
        toolCallId: "read",
        title: "Read search.js",
        kind: "read",
        status: "completed",
      });
      update({
        sessionUpdate: "tool_call",
        toolCallId: "edit",
        title: "Edited search.js",
        kind: "edit",
        status: "completed",
      });
      say(
        "Search was matching exact capitalization. Now `weekend` finds **Weekend plans**, even with extra spaces at either end.\n\n" +
          done,
      );
    } else say("Done.");
    send({ id, result: { stopReason: "end_turn" } });
  }
}

async function prepareFixture(home: string) {
  const cwd = join(home, "notebook");
  mkdirSync(cwd, { recursive: true });
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(GIT|TUKI|ELECTRON)_/i.test(key)),
    ),
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env, windowsHide: true });
  git("init", "-q", "-b", "main");
  writeFileSync(join(cwd, "search.js"), before);
  git("add", "search.js");
  writeFileSync(join(cwd, "search.js"), after);
  const notes = [{ title: "Weekend plans" }];
  const { search }: { search(input: typeof notes, query: string): typeof notes } = await import(
    pathToFileURL(join(cwd, "search.js")).href
  );
  for (const term of ["weekend", " WEEKEND ", "plans"])
    assert.deepEqual(search(notes, term), notes);
  assert.deepEqual(search(notes, "Monday"), []);
  const exe = process.platform === "win32" ? "tuki-server.exe" : "tuki-server";
  const binary = resolve(
    process.env.TUKI_SERVER_BIN || join(process.env.CARGO_TARGET_DIR || "target", "debug", exe),
  );
  accessSync(binary);
  accessSync(resolve("apps/web/dist/index.html"));
  return {
    ...env,
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    TUKI_CLAUDE_ADAPTER: import.meta.filename,
    TUKI_CODEX_ADAPTER: import.meta.filename,
    TUKI_CAPTURE_PEER: "1",
    TUKI_WORKSPACE: cwd,
    TUKI_DATA_DIR: join(home, "data"),
    TUKI_SERVER_BIN: binary,
    TUKI_BACKGROUND_WINDOW: "1",
    TUKI_BROWSER_HOST: "headless",
  };
}

async function capture() {
  const { chromium, expect, _electron: electron } = await import("@playwright/test");
  const { openPhone } = await import("../../../../e2e/fixtures/phone-browser.ts");
  const { desktopOptions } = await import("../../../../e2e/fixtures/scripted-workspace.ts");
  const output = mkdtempSync(join(taskTemp(), "tuki-workspace-"));
  const home = join(output, "profile");
  const { composeWorkspace, scale } = await import("./compose-workspace.ts");
  const browser = await chromium.launch();
  let desktop: ElectronApplication | undefined;
  let closePhone: (() => Promise<void>) | undefined;
  try {
    const env = await prepareFixture(home);
    const phone = await browser.newPage({
      viewport: { width: 340, height: 628 },
      deviceScaleFactor: scale,
      hasTouch: true,
      isMobile: true,
      ignoreHTTPSErrors: true,
    });
    async function open(_script: string, options?: Record<string, string>) {
      const launch = desktopOptions({ ...env, ...options });
      launch.args.unshift("--force-device-scale-factor=" + scale);
      desktop = await electron.launch(launch);
      const page = await desktop.firstWindow();
      await desktop.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(1326, 686);
      });
      await page.route("https://models.dev/**", (route) => route.abort());
      await phone.route("**/*", (route) =>
        new URL(route.request().url()).origin === options?.TUKI_REMOTE_ORIGIN
          ? route.continue()
          : route.abort(),
      );
      page.setDefaultTimeout(6500);
      return page;
    }
    const paired = await openPhone({ open }, phone);
    closePhone = paired.close;
    const page = paired.desktop;
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const composer = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    const send = async (text: string) => {
      await composer.fill(text);
      await composer.press("Enter");
    };
    for (const title of [
      "Export notes as Markdown",
      "Pin a favorite note",
      "Dark mode for the editor",
    ]) {
      await send(title);
      await page.getByText("Done.", { exact: true }).waitFor();
      await button("New thread in notebook").click();
      await page.locator(".center .crumb strong").getByText("New thread").waitFor();
    }
    await send(question);
    await page.getByText(done, { exact: true }).waitFor();
    await page.getByRole("button", { name: /Meadow 7\.2 High/ }).waitFor();
    await button("Thread menu").click();
    await page.getByRole("menuitem", { name: "Rename thread" }).click();
    await page.getByRole("textbox", { name: "Thread title" }).fill("Fix note search");
    await button("Save").click();
    await composer.fill(followUp);
    await button("Changes").click();
    await page.getByLabel("Git changes").getByText("search.js", { exact: true }).first().click();
    await page.locator(".ws-editor .tok-inserted").filter({ hasText: "query.trim()" }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: join(output, "workspace-desktop.png"),
      animations: "disabled",
    });
    await phone.getByRole("button", { name: "Threads", exact: true }).click();
    await phone.getByRole("button", { name: /Fix note search/ }).click();
    await expect(phone.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      followUp,
    );
    await phone.getByRole("button", { name: "Send message" }).click();
    const approval = phone.getByRole("group", { name: "Approval required" });
    await expect(approval).toContainText("search.js");
    await expect(approval.getByRole("button", { name: "Deny" })).toBeVisible();
    await expect(approval.getByRole("button", { name: "Allow once" })).toBeVisible();
    await expect(button("Allow once")).toBeVisible();
    await phone.evaluate(() => document.fonts.ready);
    await expect(phone.getByText(followUp, { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await expect(approval).toBeInViewport({ ratio: 1 });
    await phone.screenshot({
      path: join(output, "workspace-phone.png"),
      animations: "disabled",
    });
    await composeWorkspace(browser, output);
    console.log(output);
  } finally {
    await browser.close();
    await closePhone?.();
    await desktop?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  }
}

void (process.env.TUKI_CAPTURE_PEER === "1" ? peer() : capture());
