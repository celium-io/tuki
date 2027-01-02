import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";
import { runShellCommand } from "../fixtures/desktop.ts";
import { button, openPairingHost, copyPairingLink } from "../fixtures/phone-browser.ts";
import { peer } from "@tuki/testing/paths";

test.use({ ignoreHTTPSErrors: true, localViewer: false });

async function pair(desktop: Page, page: Page, terminal: boolean) {
  const { origin, pair } = await desktop.evaluate(
    async (terminal) => window.tuki.managePhones!({ action: "pairWorkspace", terminal }),
    terminal,
  );
  if (!origin || !pair) throw new Error("Missing pairing invitation");
  await page.goto(origin + "/#pair=" + pair);
  await expect(page).toHaveURL(origin + "/");
  await page.getByLabel("Device name").fill("Workshop laptop");
  await button(page, "Pair device").click();
  await expect(button(page, "Files")).toBeVisible();
  expect(await page.evaluate(() => [document.cookie, sessionStorage.getItem("access")])).toEqual([
    "",
    null,
  ]);
}

test("a paired workspace edits and stages a project file, reconnects and loses access on revocation", async ({
  workspace,
  context,
}) => {
  const project = join(workspace.dir, "trails");
  await mkdir(project);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: project, encoding: "utf8", windowsHide: true });
  git("init", "-q");
  const file = join(project, "route.md");
  const map = join(project, "map.md");
  await writeFile(file, "North trail\r\n");
  await writeFile(map, "Old map\r\nLegend\n");
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  try {
    await desktop.evaluate(
      (root) => window.tuki.remote.request({ type: "addRoot", root }),
      project,
    );
    await pair(desktop, page, false);
    for (const action of ["Open project", "Terminal", "Browser", "Settings", "Project actions"])
      await expect(button(page, action)).toHaveCount(0);
    await page.keyboard.press("Control+Backquote");
    await expect(page.locator(".ws-terminal")).toHaveCount(0);
    await button(page, "New thread in No Project").click();
    await expect(page.locator(".crumb")).not.toContainText("trails");
    await button(page, "New thread in trails").click();
    await expect(page.locator(".crumb")).toContainText("trails");
    await expect(page.locator(".welcome h1")).toHaveText("trails");
    const picker = page.locator(".welcome h1").getByRole("button");
    await picker.click();
    await page.getByRole("menuitemradio", { name: "No Project" }).click();
    await expect(picker).toHaveAccessibleName("What’s on your mind?");
    await picker.click();
    await page.getByRole("menuitemradio", { name: "trails", exact: true }).click();
    await expect(picker).toHaveAccessibleName("trails");
    await expect(page.locator(".welcome h1")).toHaveAttribute("title", project);
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("approval");
    await button(page, "Send message").click();
    await button(page, "Allow once").click();
    await expect(page.locator(".message.agent").last()).toContainText("Permission: once");
    await button(page, "Files").click();
    await button(page, "map.md").click();
    const preview = page.getByLabel("File contents", { exact: true });
    await expect(preview).toContainText("Old map");
    await expect(button(page, "Edit file")).toHaveCount(0);
    const reason = page.getByText("Read only · Mixed line endings");
    await expect(reason).toBeInViewport();
    await writeFile(map, "Old map\rLegend\r");
    await button(page, "Refresh").click();
    await expect(page.getByText("Read only · Bare CR line endings")).toBeInViewport();
    await expect(reason).toHaveCount(0);
    await expect(button(page, "Edit file")).toHaveCount(0);
    expect(await readFile(map, "utf8")).toBe("Old map\rLegend\r");
    await writeFile(map, "New map\nLegend\n");
    await button(page, "Refresh").click();
    await expect(preview).toContainText("New map");
    await expect(page.getByText(/Read only ·/)).toHaveCount(0);
    await expect(button(page, "Edit file")).toBeEnabled();
    await button(page, "Edit file").click();
    const editor = page.getByLabel("Edit file contents");
    await editor.press("End");
    await page.keyboard.type(" draft");
    await writeFile(map, "Other map\r\nLegend\n");
    await button(page, "Save changes").click();
    await button(page, "Reload latest").click();
    await button(page, "Discard changes").click();
    await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(
      "Read only · Mixed line endings",
    );
    await expect(editor).toContainText("New map draft");
    await expect(button(page, "Save changes")).toBeDisabled();
    expect(await readFile(map, "utf8")).toBe("Other map\r\nLegend\n");
    await writeFile(map, "New map\nLegend\n");
    await button(page, "Reload latest").click();
    await button(page, "Discard changes").click();
    await expect(editor).not.toContainText("draft");
    await button(page, "Cancel").click();
    await button(page, "Browse files").click();
    await button(page, "route.md").click();
    const edit = async (target: Page, text: string) => {
      await button(target, "Edit file").click();
      await target.getByLabel("Edit file contents").focus();
      await target.keyboard.press("ControlOrMeta+a");
      await target.keyboard.type(text);
      await target.keyboard.press("Enter");
    };
    await edit(page, "Discard");
    await button(page, "Cancel").click();
    await button(page, "Discard changes").click();
    await expect(page.getByLabel("Edit file contents")).toHaveCount(0);
    expect(await readFile(file, "utf8")).toBe("North trail\r\n");
    await edit(page, "River trail");
    await button(page, "Save changes").click();
    await expect(preview).toContainText("River trail");
    expect(await readFile(file, "utf8")).toBe("River trail\r\n");
    await edit(page, "Older route");
    await button(desktop, "Files").click();
    await button(desktop, "route.md").click();
    await edit(desktop, "Newer route");
    await button(desktop, "Save changes").click();
    await expect(desktop.getByLabel("File contents", { exact: true })).toContainText("Newer route");
    await button(page, "Save changes").click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(/changed/i);
    await expect(page.getByLabel("Edit file contents")).toContainText("Older route");
    await button(page, "Cancel").click();
    await button(page, "Keep editing").click();
    await expect(page.getByLabel("Edit file contents")).toContainText("Older route");
    await button(page, "Cancel").click();
    await button(page, "Discard changes").click();
    await button(page, "Edit file").click();
    await expect(page.getByLabel("Edit file contents")).toHaveText("Newer route");
    await button(page, "Cancel").click();
    await button(page, "Changes").click();
    await expect(button(page, "GitHub")).toHaveCount(0);
    await expect(button(page, "Repository")).toHaveCount(0);
    await button(page, "Stage route.md").click();
    await expect(button(page, "Unstage route.md")).toBeVisible();
    expect(git("show", ":route.md").trim()).toBe("Newer route");
    expect(git("ls-files").trim()).toBe("route.md");
    expect(await readFile(map, "utf8")).toBe("New map\nLegend\n");
    await page.reload();
    await expect(button(page, "Unstage route.md")).toBeVisible();
    await expect(button(page, "Terminal")).toHaveCount(0);
    const device = await desktop.evaluate(
      async () => (await window.tuki.managePhones!({ action: "list" })).devices[0],
    );
    expect(device?.name).toBe("Workshop laptop");
    await desktop.evaluate((id) => window.tuki.managePhones!({ action: "revoke", id }), device!.id);
    await expect(page.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await expect(page.locator(".desk")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
  } finally {
    await page.close();
    await close();
  }
});

test("a revoked workspace's commit draft cannot block Reload after pairing again", async ({
  workspace,
  context,
}) => {
  const project = join(workspace.dir, "trails");
  await mkdir(project);
  await writeFile(join(project, "route.md"), "North trail\n");
  for (const args of [
    ["init", "-q"],
    ["add", "route.md"],
  ])
    execFileSync("git", args, { cwd: project, windowsHide: true });
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  try {
    await desktop.evaluate(
      (root) => window.tuki.remote.request({ type: "addRoot", root }),
      project,
    );
    await pair(desktop, page, false);
    await button(page, "New thread in No Project").click();
    await expect(page.locator(".welcome h1").getByRole("button")).toHaveAccessibleName(
      "What’s on your mind?",
    );
    await button(page, "New thread in trails").click();
    await expect(page.locator(".welcome h1")).toHaveAttribute("title", project);
    await button(page, "Changes").click();
    await page.getByLabel("Commit message").fill("Keep this edit");
    await button(page, "Files").click();
    const canLeave = () =>
      page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    expect(await canLeave()).toBe(false);
    const { origin, pair: code } = await desktop.evaluate(async () => {
      const { devices } = await window.tuki.managePhones!({ action: "list" });
      await window.tuki.managePhones!({ action: "revoke", id: devices[0]!.id });
      return window.tuki.managePhones!({ action: "pair" });
    });
    await page.getByLabel("Private pairing link").fill(origin + "/#pair=" + code);
    await page.route("**/assets/Answer-*.js", (route) => route.abort());
    await button(page, "Pair device").click();
    await expect(button(page, "Threads")).toBeVisible();
    const message = desktop.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("orchard notes");
    await message.press("Enter");
    await expect(button(page, "Retry")).toBeVisible();
    expect(await canLeave()).toBe(true);
    await page.unroute("**/assets/Answer-*.js");
    await Promise.all([page.waitForEvent("load"), button(page, "Reload").click()]);
    await expect(page.locator(".message .prose").last()).toContainText("orchard notes");
  } finally {
    await page.close();
    await close();
  }
});

test("typing while a new thread opens keeps every character on a slow connection", async ({
  workspace,
  context,
}) => {
  const project = join(workspace.dir, "trails");
  await mkdir(project);
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  // Hold replies past the draft delay so the old composer sends its last edit.
  await page.routeWebSocket(/\/client$/, (socket) => {
    socket.connectToServer().onMessage((data) => {
      setTimeout(() => socket.send(data), 500);
    });
  });
  try {
    await desktop.evaluate(
      (root) => window.tuki.remote.request({ type: "addRoot", root }),
      project,
    );
    await pair(desktop, page, false);
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const scene = page.locator(".welcome h1");
    const open = button(page, "New thread in trails");
    await button(page, "New thread in No Project").click();
    await expect(page.locator(".crumb")).not.toContainText("trails");
    await open.click();
    await expect(page.locator(".crumb")).toContainText("trails");
    // The open composer is unsaved, so the next one replaces it.
    await open.click();
    await input.click();
    await page.keyboard.type("Walk the river trail", { delay: 60 });
    await expect(input).toHaveValue("Walk the river trail");
    const row = page.locator(".sidebar").getByText("Walk the river trail");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await button(page, "Send message").click();
    await expect(page.locator(".message.user")).toContainText("Walk the river trail");
    await expect(row).toBeVisible();
    // A saved thread keeps the text that was typed in it.
    await open.click();
    await input.fill("Bring a map");
    await expect(input).toHaveValue("");
    await expect(scene).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await row.click();
    await expect(input).toHaveValue("Bring a map");
  } finally {
    await page.close();
    await close();
  }
});

test("a project switch restores only that project's files, even if the last read fails", async ({
  workspace,
  context,
}) => {
  const orchard = join(workspace.dir, "orchard");
  const trails = join(workspace.dir, "trails");
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  try {
    for (const root of [orchard, trails]) {
      await mkdir(root);
      await desktop.evaluate((root) => window.tuki.remote.request({ type: "addRoot", root }), root);
    }
    const fruit = join(orchard, "fruit.txt");
    await writeFile(fruit, "Plums");
    await writeFile(join(trails, "route.md"), "Lake trail");
    await pair(desktop, page, false);
    await button(page, "New thread in orchard").click();
    await expect(page.locator(".crumb")).toContainText("orchard");
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await input.fill("Inspect fruit");
    await button(page, "Send message").click();
    await expect(page.getByText("Received: Inspect fruit")).toBeVisible();
    await button(page, "Files").click();
    await button(page, "fruit.txt").click();
    const preview = page.getByLabel("File contents", { exact: true });
    await expect(preview).toContainText("Plums");
    await button(page, "New thread in trails").click();
    await expect(page.locator(".crumb")).toContainText("trails");
    await input.fill("[Route](route.md)");
    await button(page, "Send message").click();
    await page.getByRole("link", { name: "Route" }).click();
    await expect(preview).toContainText("Lake trail");
    await expect(button(page, "File tab fruit.txt")).toHaveCount(0);
    await rm(fruit);
    await page.getByRole("button", { name: /^Inspect fruit/ }).click();
    await expect(page.getByLabel("Project files").getByRole("alert")).toBeVisible();
    await expect(button(page, "File tab fruit.txt")).toHaveAttribute("aria-pressed", "true");
    await expect(preview).toHaveCount(0);
    await expect(button(page, "Edit file")).toHaveCount(0);
    await expect(button(page, "File tab route.md")).toHaveCount(0);
    await writeFile(fruit, "Pears");
    await button(page, "Refresh").click();
    await expect(preview).toContainText("Pears");
    await expect(button(page, "Edit file")).toBeEnabled();
  } finally {
    await page.close();
    await close();
  }
});

test("desktop can revoke a paired workspace after restarting with remote access off", async ({
  workspace,
  context,
}) => {
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  try {
    await pair(desktop, page, false);
  } finally {
    await page.close();
    await close();
  }
  await workspace.close();
  const local = await workspace.open(peer);
  await button(local, "Settings").click();
  await local.getByRole("button", { name: "Clients", exact: true }).click();
  await expect(local.getByText("Remote access off")).toBeVisible();
  await expect(button(local, "Pair a phone")).toHaveCount(0);
  await button(local, "Refresh devices").click();
  await expect(local.getByText("Workshop laptop")).toBeVisible();
  await button(local, "Revoke").click();
  await button(local, "Confirm revoke").click();
  await expect(local.getByText("No paired devices.")).toBeVisible();
  await workspace.close();
  const reopened = await workspace.open(peer);
  expect(
    await reopened.evaluate(
      async () => (await window.tuki.managePhones!({ action: "list" })).devices,
    ),
  ).toEqual([]);
});

test("Ctrl+V pastes on the viewer and a short drop keeps the program running", async ({
  workspace,
  context,
}) => {
  const project = join(workspace.dir, "summer");
  await mkdir(project);
  await writeFile(
    join(project, "echo.cjs"),
    [
      "process.stdin.setRawMode(true)",
      "process.stdout.write('\\x1b[2J\\x1b[H')",
      "process.stdin.on('data', data => console.log('received ' + data.toString('hex')))",
      "console.log('Ready for keys')",
    ].join("\n"),
  );
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  try {
    await desktop.evaluate(
      (root) => window.tuki.remote.request({ type: "addRoot", root }),
      project,
    );
    await page.addInitScript(() => {
      const sockets = new Set<WebSocket>();
      let offline = false;
      window.WebSocket = class extends WebSocket {
        constructor(...args: ConstructorParameters<typeof WebSocket>) {
          super(...args);
          sockets.add(this);
          this.addEventListener("close", () => sockets.delete(this));
          if (offline) this.close();
        }
      };
      window.addEventListener("break-connection", () => {
        offline = true;
        for (const socket of sockets) socket.close();
      });
      window.addEventListener("restore-connection", () => {
        offline = false;
      });
    });
    await pair(desktop, page, true);
    await button(page, "Terminal").click();
    const input = page.locator(".xterm-helper-textarea").first();
    const output = page.locator(".xterm-rows").first();
    await runShellCommand(page, "node echo.cjs");
    await expect(output).toContainText("Ready for keys");
    // Synthetic events exercise xterm without consulting the operating system clipboard.
    const paste = () =>
      input.evaluate((element) => {
        const key = new KeyboardEvent("keydown", {
          key: "v",
          code: "KeyV",
          keyCode: 86,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        });
        if (!element.dispatchEvent(key)) return false;
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "abc");
        element.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
        return true;
      });
    expect(await paste()).toBe(true);
    await expect(output).toContainText("received 616263");
    await expect(output).not.toContainText("received 16");
    await page.evaluate(() => window.dispatchEvent(new Event("break-connection")));
    const reconnecting = page.getByText("Reconnecting to shell…");
    await expect(reconnecting).toBeVisible();
    const shell = page.locator(".ws-terminal").first();
    await shell.screenshot({ path: test.info().outputPath("reconnecting.png") });
    await page.evaluate(() => window.dispatchEvent(new Event("restore-connection")));
    await expect(reconnecting).toBeHidden();
    await expect(output).not.toContainText("Disconnected from the Tuki host.");
    await input.focus();
    await page.keyboard.type("x");
    await expect(output).toContainText("received 78");
    await shell.screenshot({ path: test.info().outputPath("resumed.png") });
  } finally {
    await page.close();
    await close();
  }
});

test("workspace terminal requires an explicit grant and disconnecting removes that grant", async ({
  workspace,
  context,
}) => {
  const project = join(workspace.dir, "orchard");
  await mkdir(project);
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  try {
    await desktop.evaluate(
      (root) => window.tuki.remote.request({ type: "addRoot", root }),
      project,
    );
    await pair(desktop, page, true);
    await button(page, "New thread in No Project").click();
    await expect(page.locator(".crumb")).not.toContainText("orchard");
    await button(page, "New thread in orchard").click();
    await expect(page.locator(".crumb")).toContainText("orchard");
    await button(page, "Terminal").click();
    const terminal = page.locator(".ws-term-host").first();
    await expect(terminal.locator(".xterm-viewport")).toHaveCSS(
      "background-color",
      await terminal.evaluate((node) => getComputedStyle(node).backgroundColor),
    );
    await runShellCommand(page, "node -e \"require('fs').writeFileSync('proof.txt','ready')\"");
    await expect
      .poll(async () => (await readFile(join(project, "proof.txt"), "utf8").catch(() => "")).trim())
      .toBe("ready");
    await button(page, "Close panel").click();
    await button(page, "Disconnect this device").click();
    await button(page, "Cancel").click();
    await expect(button(page, "Terminal")).toBeVisible();
    const held = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    let requests = 0;
    await page.route("**/pair", async (route) => {
      if (++requests === 1) {
        await held.promise;
        return route.abort();
      }
      await retry.promise;
      return route.continue();
    });
    await button(page, "Disconnect this device").click();
    await button(page, "Disconnect").press("Enter");
    await expect(button(page, "Disconnecting…")).toBeDisabled();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("status")).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Control+b");
    await expect(dialog.getByRole("status")).toBeFocused();
    await expect(page.locator(".workspace-host")).toBeVisible();
    await page.setViewportSize({ width: 620, height: 800 });
    await expect(page.locator(".desk")).toHaveAttribute("data-compact", "true");
    await expect(button(page, "Disconnecting…")).toBeDisabled();
    await page.setViewportSize({ width: 740, height: 280 });
    await expect(page.locator(".desk")).toHaveAttribute("data-compact", "false");
    held.resolve();
    await expect(dialog.getByRole("alert")).toContainText("Check Phone access");
    await expect(dialog.getByRole("alert")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(button(page, "Cancel")).toBeFocused();
    await expect(button(page, "Try again")).toBeInViewport({ ratio: 1 });
    await expect(button(page, "Cancel")).toBeInViewport({ ratio: 1 });
    expect(requests).toBe(1);
    await button(page, "Try again").press("Enter");
    await expect(dialog.getByRole("status")).toBeFocused();
    await page.keyboard.press("Control+b");
    await expect(page.locator(".workspace-host")).toBeVisible();
    retry.resolve();
    await expect(page.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    expect(requests).toBe(2);
    expect(
      await desktop.evaluate(
        async () => (await window.tuki.managePhones!({ action: "list" })).devices,
      ),
    ).toEqual([]);
  } finally {
    await page.close();
    await close();
  }
});

test("a paired workspace can ask a side question without sending it to the parent", async ({
  workspace,
  context,
}) => {
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  try {
    await pair(desktop, page, false);
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Revise the garden twice");
    await message.press("Enter");
    await expect(desktop.getByText("Updated the garden notes.")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await message.fill("/btw Confirm sunrise");
    await button(page, "Send message").click();
    await expect(page.locator(".side-view .message.agent")).toContainText("Confirm sunrise");
    await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
    await expect(desktop.locator(".message.user")).toHaveCount(1);
  } finally {
    await page.close();
    await close();
  }
});

test("a narrow paired workspace chooses a live model for the next message", async ({
  workspace,
  context,
}) => {
  const { desktop, close } = await openPairingHost(workspace);
  const page = await context.newPage();
  try {
    await pair(desktop, page, false);
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Check the trail");
    await message.press("Enter");
    await expect(page.getByText("Received: Check the trail")).toBeVisible();
    await page.setViewportSize({ width: 375, height: 800 });
    const model = page.getByLabel("Model for next message");
    await model.selectOption("other");
    await expect(model).toHaveValue("other");
    await expect(page.locator(".phone-model")).not.toHaveAttribute("title");
    await expect(page.locator(".phone-model [title], .phone-model svg title")).toHaveCount(0);
    await message.fill("show checkout and model");
    await message.press("Enter");
    await expect(desktop.locator(".message.agent").last()).toContainText('"other"');
  } finally {
    await page.close();
    await close();
  }
});

test("localhost requires pairing and keeps the original restricted workspace on a second link", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const settings = async () => {
    await button(desktop, "Settings").click();
    await button(desktop, "Clients").click();
    await button(desktop, "Pair local browser").click();
    return copyPairingLink(desktop);
  };
  const link = await settings();
  const origin = new URL(link).origin;
  await page.goto(origin.replace("127.0.0.1", "localhost") + "/#old-link");
  await expect(page.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
  await expect(page).toHaveURL(origin + "/");
  await expect(page.getByText("tuki pair --local", { exact: true })).toBeVisible();
  await page.getByLabel("Private pairing link").fill(link);
  await page.getByLabel("Device name").fill("Study browser");
  await button(page, "Pair device").click();
  await expect(button(page, "Files")).toBeVisible();
  for (const action of ["Terminal", "Browser", "Settings", "Open project"])
    await expect(button(page, action)).toHaveCount(0);
  await button(desktop, "Pair local browser").click();
  const next = await copyPairingLink(desktop);
  await page.goto("about:blank");
  await page.goto(next);
  await expect(button(page, "Files")).toBeVisible();
  await button(desktop, "Refresh devices").click();
  await expect(desktop.getByText("Study browser")).toBeVisible();
  await expect(button(desktop, "Revoke")).toHaveCount(1);
  await button(desktop, "Revoke").click();
  await button(desktop, "Confirm revoke").click();
  await expect(page.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
  await page.getByLabel("Private pairing link").fill(next);
  await button(page, "Pair device").click();
  await expect(button(page, "Files")).toBeVisible();
  await workspace.close();
  await workspace.open(peer);
  await page.goto(origin);
  await expect(button(page, "Files")).toBeVisible();
});
