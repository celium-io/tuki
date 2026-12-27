import { expect, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { openLinkedHost } from "@tuki/testing/linked-hosts";
import { peer } from "@tuki/testing/paths";
import { button, openPhone } from "../fixtures/phone-browser.ts";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ ignoreHTTPSErrors: true, trace: "off" });

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const prompt = (page: Page) => page.getByRole("textbox", { name: "New prompt", exact: true });
const section = (page: Page, name: string) => page.locator(".home").getByRole("region", { name });
const headings = (page: Page) => page.locator(".home h2");
const home = (page: Page) => page.locator(".shortcuts").getByRole("button", { name: "Home" });

async function enable(page: Page) {
  await page.keyboard.press("Control+Comma");
  await page.getByRole("switch", { name: "Home", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Home", exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(message(page)).toBeVisible();
}
async function requestApproval(page: Page) {
  await message(page).fill("approval");
  await button(page, "Send message").click();
  await expect(button(page, "Allow once")).toBeVisible();
}

test("Home distinguishes same-name projects in rows and choices", async ({ workspace }) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  for (const parent of ["east", "west"]) {
    const path = join(workspace.dir, parent, "trails");
    await mkdir(path, { recursive: true });
    await desktop.evaluate((root) => window.tuki.remote.request({ type: "addRoot", root }), path);
    await expect(desktop.locator(".center .crumb span").first()).toHaveAttribute("title", path);
    await requestApproval(desktop);
  }
  await home(desktop).click();
  const waiting = section(desktop, "Needs attention");
  const choices = desktop.getByRole("combobox", { name: "Project", exact: true });
  for (const suffix of ["east", "west"]) {
    const label = "trails · " + suffix;
    await expect(waiting.getByText(label, { exact: true })).toBeVisible({ timeout: 3000 });
    await expect(choices.getByRole("option", { name: label, exact: true })).toHaveCount(1);
  }
});

test("Home follows a request answered elsewhere and opens prompts unsent", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const project = basename(workspace.dir);
  await expect(home(desktop)).toHaveCount(0);
  await enable(desktop);
  await requestApproval(desktop);
  await button(desktop, "New project").click();
  await desktop.getByRole("textbox", { name: "Project name" }).fill("Notebook");
  await button(desktop, "Create project").click();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await requestApproval(desktop);

  await home(desktop).click();
  await expect(desktop.getByRole("heading", { name: "Home", exact: true })).toBeFocused();
  const waiting = section(desktop, "Needs attention").getByRole("button");
  await expect(waiting).toHaveCount(2);
  await expect(waiting).toContainText(["Notebook", project]);
  await expect(button(desktop, "Allow once")).toBeHidden();
  await prompt(desktop).fill("Compare the tide tables");

  // The web viewer answers from its own conversation. Home changes without a reload.
  await home(web).click();
  await section(web, "Needs attention").getByRole("button").filter({ hasText: "Notebook" }).click();
  await expect(web.locator(".center .crumb span")).toHaveText("Notebook");
  await button(web, "Allow once").click();
  await expect(waiting).toHaveCount(1);
  await expect(waiting).toContainText(project);
  await expect(section(desktop, "Recent work").getByRole("button").first()).toContainText(
    "Notebook",
  );
  await expect(prompt(desktop)).toHaveValue("Compare the tide tables");

  // A panel that fit beside the conversation must not cover it on a smaller screen.
  const original = web.viewportSize()!;
  await button(web, "Open thread sidebar").click();
  const details = web.getByRole("region", { name: "Thread details" });
  await expect(details).toBeVisible();
  await home(web).click();
  await web.setViewportSize({ width: 640, height: 720 });
  await section(web, "Recent work").getByRole("button").filter({ hasText: "Notebook" }).click();
  await expect(message(web)).toBeVisible();
  await expect(details).toBeHidden();
  await expect(web.locator(".center .crumb span")).toHaveText("Notebook");
  const saved = await web.evaluate(() => {
    const id = sessionStorage.getItem("lastThread")!;
    return JSON.parse(sessionStorage.getItem("panelTabs")!)[id];
  });
  expect(saved.tabs).toContain("details");
  await web.setViewportSize(original);

  // The open conversation has no selection change to leave Home with.
  await section(desktop, "Recent work").getByRole("button").first().click();
  await expect(message(desktop)).toBeVisible();
  await expect(message(desktop)).toBeFocused();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await home(desktop).click();
  await expect(prompt(desktop)).toHaveValue("Compare the tide tables");

  await desktop.getByRole("combobox", { name: "Project", exact: true }).selectOption(project);
  await prompt(desktop).press("Enter");
  await expect(message(desktop)).toHaveValue("Compare the tide tables");
  await expect(message(desktop)).toBeFocused();
  await expect(desktop.locator(".center .crumb span")).toHaveText(project);
  await expect(desktop.locator(".center .message.user")).toHaveCount(0);
  await expect(web.locator(".center .crumb span")).toHaveText("Notebook");
  await button(desktop, "Send message").click();
  await expect(desktop.locator(".center .message.user")).toHaveText([/Compare the tide tables/]);

  await home(desktop).click();
  await expect(prompt(desktop)).toHaveValue("");
  await desktop
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption({ label: "No Project" });
  await prompt(desktop).fill("Plan a walk");
  await button(desktop, "Open thread").click();
  await expect(message(desktop)).toHaveValue("Plan a walk");
  await expect(desktop.locator(".center .crumb span")).toHaveText("No Project");
  await expect(desktop.locator(".center .message.user")).toHaveCount(0);
});

test("a late selection cannot focus another project's composer while opening a draft", async ({
  page: web,
  workspace,
}) => {
  const selection = Promise.withResolvers<() => void>();
  const creation = Promise.withResolvers<() => void>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let target: string | undefined;
    const held: (string | Buffer)[] = [];
    socket.onMessage((frame) => {
      const { command } = JSON.parse(String(frame));
      if (command?.action?.type === "selectThread") target = command.threadId;
      if (command?.type === "newThread") creation.resolve(() => server.send(frame));
      else server.send(frame);
    });
    server.onMessage((frame) => {
      if (held.length || (target && JSON.parse(String(frame)).view?.selected === target)) {
        held.push(frame);
        selection.resolve(() => {
          target = undefined;
          for (const message of held.splice(0)) socket.send(message);
        });
      } else socket.send(frame);
    });
  });
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await button(desktop, "New project").click();
  await desktop.getByRole("textbox", { name: "Project name" }).fill("Notebook");
  await button(desktop, "Create project").click();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await requestApproval(desktop);
  await home(web).click();
  const notebook = section(web, "Needs attention").getByRole("button", { name: /Notebook/ });
  await expect(notebook).toBeVisible();
  await notebook.click();
  const select = await selection.promise;
  await button(web, "Back to chat").click();
  await home(web).click();
  await prompt(web).fill("Plan the crossing");
  await button(web, "Open thread").click();
  const create = await creation.promise;
  select();
  await expect(notebook).toHaveAttribute("aria-current", "true");
  await expect(prompt(web)).toHaveValue("Plan the crossing");
  await expect(message(web)).toBeHidden();
  create();
  await expect(message(web)).toHaveValue("Plan the crossing");
  await expect(message(web)).toBeFocused();
  await expect(web.locator(".center .crumb span")).toHaveText(basename(workspace.dir));
  await expect(message(desktop)).toHaveValue("");
});

test("resuming the current conversation supersedes a draft still opening", async ({
  page: web,
  workspace,
}) => {
  const created = Promise.withResolvers<() => void>();
  const restored = Promise.withResolvers<void>();
  let original = "";
  let resumed = "";
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let opening = false;
    const held: (string | Buffer)[] = [];
    socket.onMessage((frame) => {
      const { command } = JSON.parse(String(frame));
      if (command?.type === "newThread") opening = true;
      if (opening && command?.action?.type === "selectThread") resumed = command.threadId;
      server.send(frame);
    });
    server.onMessage((frame) => {
      const selected = JSON.parse(String(frame)).view?.selected;
      if (resumed && selected === original) restored.resolve();
      if (!opening) return socket.send(frame);
      held.push(frame);
      if (selected && selected !== original) {
        created.resolve(() => {
          opening = false;
          for (const message of held) socket.send(message);
        });
      }
    });
  });
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await requestApproval(web);
  original = await web.evaluate(() => sessionStorage.getItem("lastThread")!);
  await home(web).click();
  await prompt(web).fill("Save for later");
  await button(web, "Open thread").click();
  const deliver = await created.promise;
  await section(web, "Needs attention").locator('button[aria-current="true"]').click();
  await expect.poll(() => resumed).toBe(original);
  deliver();
  await restored.promise;
  await expect(button(web, "Allow once")).toBeVisible();
  await expect(message(web)).toHaveValue("");
  await expect(web.evaluate(() => sessionStorage.getItem("lastThread"))).resolves.toBe(original);
});

test("Home keeps drafts on the chosen host through a switch and revocation", async ({
  workspace,
  page: web,
}) => {
  const studio = await openLinkedHost("studio", workspace.dir);
  try {
    await studio.owner.request({ type: "preferences", changes: { labHome: true } });
    const desktop = await workspace.open(peer, { TUKI_LINKED_HOSTS: "1" });
    await enable(desktop);
    const { invitation } = await studio.manage({ action: "inviteControl" });
    await button(desktop, "Settings").click();
    await desktop.getByLabel("This host’s name").fill("Desk");
    await button(desktop, "Save name").click();
    await desktop
      .getByLabel("Private host link")
      .fill(invitation!.replace("https://studio.example.org", studio.remote));
    await button(desktop, "Link host").click();
    await expect(button(desktop, "Unlink")).toBeVisible();
    await desktop.keyboard.press("Escape");
    for (const page of [desktop, web]) {
      await home(page).click();
      await prompt(page).fill("Local notes");
      const picker = page.getByRole("combobox", { name: "Active host" });
      if (page === desktop && (process.platform === "win32" || process.platform === "darwin")) {
        await expect(picker).toHaveCSS("app-region", "no-drag");
      }
      await picker.selectOption({ index: 1 });
      await expect(picker).not.toHaveValue("");
      await home(page).click();
      await expect(prompt(page)).toHaveValue("");
      await expect(button(page, "Customize Home")).toHaveCount(0);
    }
    await prompt(web).fill("Only at Studio");
    await button(web, "Open thread").click();
    await expect(message(web)).toHaveValue("Only at Studio");
    await expect(web.locator(".center .message.user")).toHaveCount(0);
    await expect
      .poll(() =>
        studio.owner.views.some((v) =>
          Object.values(v.threads ?? {}).some((row) => row?.draft === "Only at Studio"),
        ),
      )
      .toBe(true);
    await prompt(desktop).fill("Private to Studio");
    const [grant] = (await studio.manage({ action: "list" })).grants;
    await studio.manage({ action: "revoke", id: grant!.id });
    for (const page of [desktop, web]) {
      await expect(message(page)).toHaveValue("");
      await home(page).click();
      await expect(prompt(page)).toHaveValue("Local notes");
      await expect(button(page, "Customize Home")).toBeVisible();
    }
  } finally {
    await studio.dispose();
  }
});

test("the arrangement follows a keyboard, a touch screen and a restart", async ({
  browser,
  page: web,
  workspace,
}) => {
  const phone = await browser.newPage({
    hasTouch: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 320, height: 640 },
  });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    await button(phone, "Threads").tap();
    await expect(button(phone, "Home")).toHaveCount(0);
    await enable(desktop);
    await home(desktop).click();
    await expect(headings(desktop)).toHaveText([
      "New prompt",
      "Needs attention",
      "Running",
      "Recent work",
    ]);
    await button(desktop, "Customize Home").press("Enter");
    await expect(desktop.getByRole("group", { name: "Customize Home" })).toBeFocused();
    await desktop.keyboard.press("Tab");
    await expect(button(desktop, "Move New prompt down")).toBeFocused();
    await desktop.keyboard.press("Enter");
    await desktop.keyboard.press("Enter");
    await expect(desktop.locator(".home").getByRole("status")).toHaveText(
      "New prompt, position 3 of 4",
    );
    await button(desktop, "Hide Running").press("Space");
    await button(desktop, "Done").press("Enter");
    const arranged = ["Needs attention", "New prompt", "Recent work"];
    await expect(headings(desktop)).toHaveText(arranged);
    await expect(button(desktop, "Customize Home")).toBeFocused();

    await button(phone, "Home").tap();
    await expect(headings(phone)).toHaveText(arranged);
    await button(phone, "Customize Home").tap();
    await button(phone, "Move Recent work up").tap();
    await button(phone, "Show Running").tap();
    await button(phone, "Done").tap();
    const shared = ["Needs attention", "Running", "Recent work", "New prompt"];
    for (const page of [phone, desktop]) await expect(headings(page)).toHaveText(shared);

    // Tuki still starts in the last conversation. Home returns as it was arranged.
    for (const page of [desktop, web, phone]) {
      await page.reload();
      await expect(message(page)).toBeVisible();
      await expect(page.locator(".home")).toHaveCount(0);
    }
    await home(web).click();
    await expect(headings(web)).toHaveText(shared);
    await phone.close();
    await workspace.close();
    const reopened = await workspace.open(peer);
    await expect(reopened.locator(".home")).toHaveCount(0);
    await home(reopened).click();
    await expect(headings(reopened)).toHaveText(shared);
    await reopened.keyboard.press("Control+Comma");
    await reopened.getByRole("switch", { name: "Home", exact: true }).click();
    await reopened.keyboard.press("Escape");
    await expect(message(reopened)).toBeVisible();
    await expect(home(reopened)).toHaveCount(0);
  } finally {
    await phone.close();
    await close();
  }
});
