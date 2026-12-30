import { expect, type Page } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 844 } });
const box = (p: Page) => p.getByRole("textbox", { name: "Message", exact: true });
async function send(p: Page, text: string) {
  await box(p).fill(text);
  await button(p, "Send message").click();
}
async function network(page: Page) {
  const state = {
    drop: false,
    holdReplies: false,
    holdViews: false,
    heldDraft: "",
    offline: false,
    connections: 0,
    actions: [] as string[],
    close: () => {},
    resume: () => {},
  };
  const delayed: Array<() => void> = [];
  await page.routeWebSocket("**/client", (ws) => {
    if (state.offline) return void ws.close();
    state.connections++;
    const host = ws.connectToServer();
    state.close = () => void ws.close();
    state.resume = () => {
      state.holdReplies = state.holdViews = false;
      for (const deliver of delayed.splice(0)) deliver();
    };
    ws.onMessage((m) => {
      const action = JSON.parse(String(m)).command?.action?.type;
      if (action) state.actions.push(action);
      if (!state.drop) host.send(m);
    });
    host.onMessage((m) => {
      if (state.drop) return;
      if (state.holdReplies) {
        const view = JSON.parse(String(m)).view;
        const draft = view?.threads?.[view.selected]?.draft;
        if (typeof draft === "string") state.heldDraft = draft;
      }
      if (state.holdReplies || (state.holdViews && JSON.parse(String(m)).view))
        delayed.push(() => ws.send(m));
      else ws.send(m);
    });
  });
  return state;
}

test("a silent socket times out and an interrupted attachment stays available", async ({
  page,
  workspace,
}) => {
  const net = await network(page);
  const { close, desktop } = await openPhone(workspace, page);
  try {
    await send(page, "warm");
    await expect(page.getByText("Received: warm")).toBeVisible();
    net.drop = true;
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
    await expect.poll(() => net.actions.includes("attachImages")).toBe(true);
    await expect(page.getByText(/Disconnected.*Reconnecting/)).toBeVisible({ timeout: 12000 });
    net.drop = false;
    await expect(page.getByText(/Disconnected.*Reconnecting/)).toHaveCount(0, { timeout: 18000 });
    await expect(page.getByText("notes.txt", { exact: true })).toBeVisible();
    await button(page, "Retry attachment").click();
    await expect(desktop.getByText("notes.txt", { exact: true })).toBeVisible();
  } finally {
    await close();
  }
});

test("Send shows progress and a lost reply never restores the accepted edit", async ({
  page,
  workspace,
}) => {
  const net = await network(page);
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await send(page, "warm");
    await expect(page.getByText("Received: warm")).toBeVisible();
    net.holdReplies = true;
    await send(page, "exactly once");
    await expect(desktop.getByText("Received: exactly once")).toBeVisible();
    await expect.soft(page.locator("button.send")).toBeDisabled({ timeout: 500 });
    const before = net.connections;
    net.close();
    net.holdReplies = false;
    await expect.poll(() => net.connections).toBeGreaterThan(before);
    await expect(page.getByText("Received: exactly once")).toBeVisible();
    await expect(box(page)).toHaveValue("");
    await expect(box(desktop)).toHaveValue("");
    expect(net.actions.filter((a) => a === "submit")).toHaveLength(2);
  } finally {
    await close();
  }
});

test("a second viewer cannot consume an already sent shared draft", async ({ page, workspace }) => {
  const net = await network(page);
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await box(desktop).fill("same draft");
    await expect(box(page)).toHaveValue("same draft");
    net.holdViews = true;
    await button(desktop, "Send message").click();
    await expect(desktop.getByText("Received: same draft")).toBeVisible();
    await button(page, "Send message").click();
    await expect.poll(() => net.actions.includes("submit")).toBe(true);
    net.resume();
    await expect(
      page.getByRole("alert").filter({ hasText: /draft.*changed|already sent/i }),
    ).toBeVisible();
    await expect(box(page)).toHaveValue("");
    await expect(page.getByText("Unsynced text from a changed conversation")).toHaveCount(0);
    await expect(desktop.getByText("Received: same draft")).toHaveCount(1);
  } finally {
    await close();
  }
});

test("a lost save and a send elsewhere keep a separate local copy until dismissed", async ({
  page,
  workspace,
}) => {
  const net = await network(page);
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await send(page, "warm");
    await expect(page.getByText("Received: warm")).toBeVisible();
    net.holdReplies = true;
    await box(page).fill("shared edit");
    await expect(box(desktop)).toHaveValue("shared edit");
    await button(desktop, "Send message").click();
    await expect(desktop.getByText("Received: shared edit")).toBeVisible();
    net.close();
    net.holdReplies = false;
    const recovery = page.getByText("Unsynced text from a changed conversation");
    await expect(recovery).toBeVisible();
    await page.reload();
    await recovery.click();
    await expect(page.locator("details.queued pre")).toHaveText("shared edit");
    await expect(box(page)).toHaveValue("");
    await expect(box(desktop)).toHaveValue("");
    await button(page, "Discard local copy").click();
    await expect(recovery).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("tuki.unsavedDrafts"))).toBeNull();
  } finally {
    await close();
  }
});

test("reload restores offline typing and syncing clears the saved copy", async ({
  page,
  workspace,
}) => {
  const net = await network(page);
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await box(page).fill("old");
    await expect(box(desktop)).toHaveValue("old");
    net.offline = true;
    net.close();
    await expect(page.getByText(/Disconnected.*Reconnecting/)).toBeVisible();
    await box(page).fill("new offline");
    net.offline = false;
    await page.reload();
    await expect(box(page)).toHaveValue("new offline");
    await expect(box(desktop)).toHaveValue("new offline");
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(sessionStorage).includes("new offline")))
      .toBe(false);
  } finally {
    await close();
  }
});

test("browser Back dismisses nested phone screens before leaving chat", async ({
  page,
  workspace,
}) => {
  const { close } = await openPhone(workspace, page);
  try {
    await button(page, "Thread options").click();
    await button(page, "Disconnect this device").click();
    await page.goBack();
    await expect(button(page, "Disconnect this device")).toBeVisible();
    await page.goBack();
    await expect(box(page)).toBeVisible();
    await button(page, "Threads").click();
    await page.goBack();
    await expect(box(page)).toBeVisible();
    await send(page, "searchable");
    await expect(page.getByText("Received: searchable")).toBeVisible();
    await button(page, "Thread options").click();
    await button(page, "Find in thread").click();
    const search = page.getByRole("searchbox", { name: "Find in thread" });
    await search.fill("searchable");
    const opened = await page.evaluate(() => performance.timeOrigin);
    await button(page, "Threads").click();
    await expect(search).toBeHidden();
    await page.goBack();
    await expect(search).toHaveValue("searchable");
    await expect(search).toBeVisible();
    await page.goBack();
    await expect(search).toHaveCount(0);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(opened);
    await expect(box(page)).toBeVisible();
    await button(page, "Attach").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await box(page).fill("/");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(box(page)).toHaveValue("/");
    await expect(box(page)).toBeVisible();
  } finally {
    await close();
  }
});

test("Return adds a line, composition is safe and web links open locally", async ({
  page,
  workspace,
  context,
}) => {
  const { close } = await openPhone(workspace, page);
  try {
    await box(page).fill("שלום");
    await box(page).press("Enter");
    await expect.soft(box(page)).toHaveValue("שלום\n", { timeout: 700 });
    await expect.soft(box(page)).toHaveAttribute("enterkeyhint", "enter", { timeout: 500 });
    await box(page).fill("日本語");
    await box(page).dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await expect(box(page)).toHaveValue("日本語");
    await expect(button(page, "Send message")).toBeEnabled();
    await box(page).fill("[Example](https://example.org/)");
    await box(page).press("Control+Enter");
    await expect(page.getByText(/Received: Example/)).toBeVisible();
    await context.route("https://example.org/**", (r) => r.fulfill({ body: "Example" }));
    const link = page.getByRole("link", { name: "Example" }).last();
    await expect(link).toBeVisible();
    const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await expect(tab).toHaveURL("https://example.org/");
    expect(await tab.evaluate(() => window.opener === null)).toBe(true);
    await tab.close();
  } finally {
    await close();
  }
});

test("Allow works without scrolling and stays locked through the host update", async ({
  page,
  workspace,
}) => {
  const net = await network(page);
  const { close, desktop } = await openPhone(workspace, page);
  try {
    await send(desktop, "long approval");
    const allow = button(page, "Allow once");
    await expect(allow).toBeVisible();
    for (const height of [844, 330]) {
      await page.setViewportSize({ width: height === 844 ? 390 : 360, height });
      await expect(allow).toBeEnabled();
      await expect(button(page, "Deny")).toBeEnabled();
      await expect(allow).toBeInViewport();
      const heightInView = await page
        .locator(".request-body pre")
        .evaluate(
          (el) => el.parentElement!.getBoundingClientRect().bottom - el.getBoundingClientRect().top,
        );
      expect(heightInView).toBeGreaterThan(44);
      const body = page.locator(".request-body");
      expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await expect(body).toHaveJSProperty("scrollTop", 0);
      await expect(page.getByText("Scroll for more")).toBeVisible();
    }
    await page.setViewportSize({ width: 568, height: 320 });
    const command = "echo " + "sample ".repeat(112) + "; end-marker";
    await expect(page.locator(".request-body strong")).toHaveText("Run command");
    await expect(page.locator(".request-body pre")).toHaveText(command);
    const expand = button(page, "Expand review");
    await expand.tap();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("pre")).toHaveText(command);
    await expect(page.locator(".request-body pre")).toHaveCount(1);
    expect(await dialog.locator(".request-body").evaluate((el) => el.clientHeight)).toBeGreaterThan(
      140,
    );
    await expect(allow).toBeInViewport({ ratio: 1 });
    await dialog.locator(".request-body").press("End");
    await expect
      .poll(() =>
        dialog
          .locator(".request-body")
          .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
      )
      .toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(expand).toBeFocused();
    await expand.tap();
    await expect(dialog.locator(".request-body")).toHaveJSProperty("scrollTop", 0);
    net.holdViews = true;
    await allow.tap();
    await expect(desktop.getByText("Permission: once")).toBeVisible();
    await expect(allow).toBeDisabled();
    net.resume();
    await expect(allow).toHaveCount(0);
    expect(net.actions.filter((a) => a === "respond")).toHaveLength(1);
  } finally {
    await close();
  }
});

test("chat shows waiting threads and Threads reopens outside Inbox", async ({
  page,
  workspace,
}) => {
  const { close, desktop } = await openPhone(workspace, page);
  try {
    await send(desktop, "approval");
    await expect(button(page, "Allow once")).toBeVisible();
    await button(page, "Threads").click();
    await button(page, "New thread").click();
    await expect(box(page)).toBeVisible();
    await expect.soft(button(page, "Threads")).toContainText("1", { timeout: 1200 });
    await button(page, "Threads").click();
    await page.getByRole("searchbox").fill("Unmatched query");
    await page.locator(".inbox-toggle").click();
    await button(page, "Back to chat").click();
    await button(desktop, "Deny").click();
    await button(page, "Threads").click();
    await expect(page.getByRole("searchbox")).toHaveValue("");
  } finally {
    await close();
  }
});

test("a conflicting phone edit stays available for review beside the shared draft", async ({
  page,
  workspace,
}) => {
  const net = await network(page);
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await box(desktop).fill("Route");
    await expect(box(page)).toHaveValue("Route");
    net.holdReplies = true;
    await box(desktop).fill("Follow the river");
    await expect.poll(() => net.heldDraft).toBe("Follow the river");
    await box(page).fill("Check the bridge");
    await expect.poll(() => net.actions.includes("setDraft")).toBe(true);
    net.resume();
    const copy = page.getByText("Unsynced text from a changed conversation");
    await expect(copy).toBeVisible();
    await copy.tap();
    await expect(page.getByText("Check the bridge", { exact: true })).toBeVisible();
    for (const viewer of [page, desktop]) await expect(box(viewer)).toHaveValue("Follow the river");
    await button(page, "Discard local copy").tap();
    await expect(copy).toHaveCount(0);
    await box(page).fill("Follow the river and check the bridge");
    await expect(box(desktop)).toHaveValue("Follow the river and check the bridge");
    expect(net.actions).not.toContain("submit");
  } finally {
    await close();
  }
});
