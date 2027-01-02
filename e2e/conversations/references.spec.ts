import { test } from "../fixtures/desktop.ts";
import { openBrowserViewer } from "../fixtures/scripted-workspace.ts";
import { expect, type Page, chromium } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

test("file prefixes outrank side answers and palette searches visible labels", async ({
  desktop: { page, workspace, prompt, send, button },
}) => {
  await writeFile(join(workspace, "scale.js"), "export const scale = 2;");
  await send("Current working folder question");
  await expect(page.getByText("Received: Current working folder question")).toBeVisible();
  await button("Side chats").click();
  await page.getByRole("menuitem", { name: "New side chat" }).click();
  const side = page.getByRole("textbox", { name: "Side message" });
  await side.fill("Scale.js total()");
  await side.press("Enter");
  await expect(button("Add to chat")).toBeVisible();
  await prompt().fill("@sca");
  await expect(page.getByRole("option", { name: /Append last answer/ })).toBeVisible();
  await prompt().press("Enter");
  await expect(prompt()).toHaveValue('@"scale.js" ');
  await page.keyboard.press("Control+k");
  const query = page.getByRole("combobox");
  await query.fill("tuki-e2e");
  await expect(page.locator(".palette")).not.toContainText("Current working folder question");
  await query.fill("light");
  await expect(page.getByRole("option", { name: "Light theme" })).toHaveCount(0);
  await query.fill("Light theme");
  await expect(page.getByRole("option", { name: "Light theme" })).toBeVisible();
  await query.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("closing the model list leaves focus in a file search that is already open", async ({
  desktop: { page, workspace, prompt },
}) => {
  await writeFile(join(workspace, "notes.md"), "Read me");
  await page.getByRole("button", { name: /^Select model,/ }).click();
  await expect(page.getByRole("dialog", { name: "Select model" })).toBeVisible();
  // Open the search as the list closes. The list returns focus later, on a timer.
  await page.evaluate(async () => {
    const press = (init: KeyboardEventInit) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }),
      );
    press({ key: "Escape", code: "Escape" });
    await Promise.resolve();
    press({ key: "p", code: "KeyP", ctrlKey: true });
  });
  await expect(page.getByRole("dialog", { name: "Open file" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Select model" })).toHaveCount(0);
  await page.evaluate(() => new Promise((done) => setTimeout(done)));
  await page.keyboard.type("notes");
  await expect(page.getByRole("combobox", { name: "Open file" })).toHaveValue("notes");
  await expect(page.getByRole("option", { name: "notes.md", selected: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-content")).toContainText("Read me");
  await expect(prompt()).toHaveValue("");
});

test("open project files by name and attach references with @", async ({
  desktop: { page, root, workspace, prompt },
}) => {
  await mkdir(join(workspace, "source"));
  await writeFile(join(workspace, "source", "notes here.md"), "Read me");
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("notes");
  const item = page.getByRole("option", { name: "source/notes here.md" });
  await expect(item).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-content")).toContainText("Read me");
  await prompt().fill("Compare ");
  await prompt().pressSequentially("@");
  await expect(prompt()).toBeFocused();
  await prompt().pressSequentially("not");
  await expect(page.getByRole("option", { name: /notes here.md/ })).toBeVisible();
  await prompt().press("Enter");
  await expect(prompt()).toHaveValue('Compare @"source/notes here.md" ');
  await expect(prompt()).toBeFocused();
  await prompt().pressSequentially("mail@example.org");
  await expect(
    page.getByRole("listbox", { name: "Project files, threads and side chats" }),
  ).toHaveCount(0);
  await prompt().fill("Compare @unknown-entry");
  await expect(page.getByText("No matching files or chats")).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(0);
  await expect(page.locator(".message.user")).toHaveCount(0);
  await prompt().press("Enter");
  await expect(page.locator(".message.agent .prose")).toHaveText([
    "Received: Compare @unknown-entry",
  ]);
  await expect(prompt()).toHaveValue("");
  await completeDuringRefresh(page, "tomorrow");
  const browser = await chromium.launch();
  try {
    const web = await browser.newPage();
    await openBrowserViewer(web, join(root, ".profile"));
    await expect(web.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      'Compare @"source/notes here.md" tomorrow',
    );
    await completeDuringRefresh(web, "today");
    await expect(prompt()).toHaveValue('Compare @"source/notes here.md" today');
    await expect(web.locator(".message.user .bubble")).toHaveText(["Compare @unknown-entry"]);
  } finally {
    await browser.close();
  }
});

async function completeDuringRefresh(view: Page, suffix: string) {
  const input = view.getByRole("textbox", { name: "Message", exact: true });
  const file = view.getByRole("option", { name: /notes here.md/, selected: true });
  const draft = "Compare @notes " + suffix;
  await input.fill(draft);
  await input.press("Home");
  for (let i = 0; i < 11; i++) await input.press("ArrowRight");
  await expect(file).toBeVisible();
  await input.press("Escape");
  await expect(file).toHaveCount(0);
  await expect(input).toHaveValue(draft);
  const refresh = await view.evaluateHandle(() => {
    const api = window.tuki.workspace;
    const query = api.query;
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    api.query = async (folder, request, target) => {
      const reply = await query(folder, request, target);
      if (request.type === "paths") {
        ready.resolve();
        await release.promise;
      }
      return reply;
    };
    return {
      ready: ready.promise,
      resume() {
        api.query = query;
        release.resolve();
      },
    };
  });
  try {
    await input.press("ArrowLeft");
    await refresh.evaluate((gate) => gate.ready);
    await input.press("ArrowRight");
    await expect(file).toBeVisible();
    const fileId = await file.getAttribute("id");
    if (!fileId) throw new Error("Missing active option ID");
    await expect(input).toHaveAttribute("aria-activedescendant", fileId);
    await input.press("Tab");
    await expect(input).toHaveValue('Compare @"source/notes here.md" ' + suffix);
    await expect(input).toBeFocused();
  } finally {
    await refresh.evaluate((gate) => gate.resume());
    await refresh.dispose();
  }
  await expect(
    view.getByRole("listbox", { name: "Project files, threads and side chats" }),
  ).toHaveCount(0);
  await expect(view.getByRole("dialog")).toHaveCount(0);
}

test("thread references stay editable and alerts open the originating conversation", async ({
  desktop: { page, app, root, button, prompt, send },
}) => {
  const count = () => app.evaluate(() => Reflect.get(globalThis, "waitingCount"));
  await app.evaluate(({ Notification, BrowserWindow, app }) => {
    if (process.platform === "win32") {
      BrowserWindow.prototype.setOverlayIcon = (icon, description) => {
        Reflect.set(globalThis, "waitingCount", icon ? Number.parseInt(description) : 0);
      };
    } else {
      app.setBadgeCount = (count) => Reflect.set(globalThis, "waitingCount", count);
    }
    Notification.isSupported = () => true;
    Notification.prototype.show = function () {
      Reflect.set(globalThis, "testAlertBody", this.body);
      Reflect.set(globalThis, "testAlertTitle", this.title);
    };
  });
  await page.keyboard.press("Control+,");
  await button("Attention and finished turns").click();
  await page.keyboard.press("Escape");
  await expect(page.evaluate(() => localStorage.getItem("tuki.notifications"))).resolves.toBe(
    "all",
  );
  // Playwright focuses the sending window. Simulate switching apps before delivery.
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event("blur"));
  });
  await send("Orchard review");
  await expect(page.getByText("Received: Orchard review")).toBeVisible();
  await expect
    .poll(() => app.evaluate(() => Reflect.get(globalThis, "testAlertBody")))
    .toBe("A turn finished.");
  expect(await app.evaluate(() => Reflect.get(globalThis, "testAlertTitle"))).toBe("Tuki");
  // Exercise web delivery and navigation independently of the desktop claim.
  await page.evaluate(() => localStorage.setItem("tuki.notifications", "off"));
  const browser = await chromium.launch();
  try {
    const web = await browser.newPage();
    await web.addInitScript(() => {
      class Alert {
        static permission = "denied";
        static async requestPermission() {
          return Alert.permission;
        }
        constructor(title: string, options: NotificationOptions) {
          document.body.dataset.preview = title;
          document.body.dataset.alert = options.body;
          Object.assign(window, { lastAlert: this });
        }
        close() {}
      }
      Object.assign(window, { Notification: Alert });
    });
    await openBrowserViewer(web, join(root, ".profile"));
    const input = web.getByRole("textbox", { name: "Message", exact: true });
    await expect(web.getByText("Received: Orchard review")).toBeVisible();
    await web.keyboard.press("Control+,");
    const alerts = web.getByRole("group", { name: "On this device" });
    const all = alerts.getByRole("button", { name: "Attention and finished turns" });
    await all.click();
    await expect(web.getByRole("alert")).toContainText("Allow notifications");
    await expect(alerts.getByRole("button", { name: "Off" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await web.evaluate(() => {
      Object.assign(Notification, { permission: "granted" });
    });
    await all.click();
    await expect(all).toHaveAttribute("aria-pressed", "true");
    await web.getByRole("button", { name: "Project name", exact: true }).click();
    await web.keyboard.press("Escape");
    await web.getByRole("button", { name: "New thread in workspace", exact: true }).click();
    await expect(web.locator(".center .crumb strong")).toHaveText("New thread");
    await input.fill("Review @Orchard");
    await web.getByRole("option", { name: /Orchard review/ }).click();
    await expect(input).toHaveValue(/^Review Thread .+ \(Orchard review\) $/);
    await input.fill("Keep my draft");
    await expect(
      page.getByRole("navigation", { name: "Projects" }).locator(".thread-name"),
    ).toHaveCount(2);
    await send("approval");
    await expect.poll(count).toBe(1);
    await expect(web.locator("body")).toHaveAttribute("data-preview", "workspace");
    await expect(web.locator("body")).toHaveAttribute("data-alert", "Approval needed.");
    await web.evaluate(() => {
      const alert = Reflect.get(window, "lastAlert") as Notification;
      alert.onclick?.(new Event("click"));
    });
    await expect(web.getByRole("button", { name: "Allow once" })).toBeVisible();
    await web.keyboard.press("Control+,");
    await expect(alerts).toBeVisible();
    await web.getByRole("button", { name: "Project and title", exact: true }).click();
    await web.evaluate(() => {
      document.hasFocus = () => false;
      window.dispatchEvent(new Event("blur"));
    });
    await button("Allow once").click();
    await expect.poll(count).toBe(0);
    await expect(web.locator("body")).toHaveAttribute("data-alert", "A turn finished.");
    await expect(web.locator("body")).toHaveAttribute("data-preview", "workspace · Orchard review");
    await web.evaluate(() => {
      const alert = Reflect.get(window, "lastAlert") as Notification;
      alert.onclick?.(new Event("click"));
    });
    await expect(web.getByText("Permission: once")).toBeVisible();
    await button("New thread in workspace").click();
    await expect(page.locator(".center .crumb strong")).toHaveText("New thread");
    await expect(prompt()).toHaveValue("");
    await prompt().fill("Check @Orchard");
    await page.getByRole("option", { name: /Orchard review/ }).click();
    await expect(prompt()).toHaveValue(/^Check Thread .+ \(Orchard review\) $/);
  } finally {
    await browser.close();
  }
});

test("polite announcements read a complete turn once and leave the draft focused", async ({
  desktop: { page, button, prompt, send },
}) => {
  await page.keyboard.press("Control+,");
  await button("Status and messages").click();
  await page.getByRole("switch", { name: "Show thread and status in window title" }).click();
  await page.keyboard.press("Escape");
  const live = page.locator(".turn-announcements");
  await expect(live).toHaveAttribute("aria-live", "polite");
  await live.evaluate((region) => {
    const changes: string[] = [];
    Reflect.set(window, "spokenChanges", changes);
    new MutationObserver(() => changes.push(region.textContent ?? "")).observe(region, {
      childList: true,
      subtree: true,
    });
  });
  await send("Orchard review");
  await expect(live).toContainText("Received: Orchard review");
  await expect(live).toContainText("Done");
  await expect(page).toHaveTitle(/Done · Tuki$/);
  await prompt().fill("Next draft");
  await expect(prompt()).toBeFocused();
  const changes = await page.evaluate(() => Reflect.get(window, "spokenChanges") as string[]);
  expect(changes.filter((text) => text.includes("Done"))).toHaveLength(1);
  expect(changes.filter((text) => text.includes("Received"))).toHaveLength(1);
  await page.reload();
  await expect(live).toBeEmpty();
  await expect(prompt()).toHaveValue("Next draft");
  await button("Side chats").click();
  await page.getByRole("menuitem", { name: "New side chat" }).click();
  const side = page.getByRole("textbox", { name: "Side message" });
  await side.fill("Review notes");
  await side.press("Enter");
  const sideLive = page.locator(".side-view .turn-announcements");
  await expect(sideLive).toContainText("Review notes");
  await expect(sideLive).toContainText("Done");
  await expect(page.locator(".turn-announcements").first()).toBeEmpty();
  await expect(side).toBeFocused();
});
