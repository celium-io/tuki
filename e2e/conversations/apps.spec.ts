import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Page } from "@playwright/test";
import { appPeer, peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const apps = (page: Page) =>
  page.locator(".shortcuts").getByRole("button", { name: "Apps", exact: true });
const modelButton = (page: Page) =>
  page.locator(".apps-chat").getByRole("button", { name: /^Select model,/ });
async function chooseModel(page: Page, model: string, agent = "Test assistant") {
  await modelButton(page).click();
  const menu = page.getByRole("dialog", { name: "Select model" });
  await menu.getByPlaceholder("Search models").fill(model);
  await menu.getByRole("option").filter({ hasText: model }).filter({ hasText: agent }).click();
  await expect(modelButton(page)).toHaveAccessibleName("Select model, " + model + ", " + agent);
}
async function enable(page: Page) {
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Apps", exact: true });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press("Escape");
  await apps(page).click();
}
test("a template stays a draft until published, and the two viewers see the same records", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await expect(apps(page)).toHaveCount(0);
  await enable(desktop);
  await button(desktop, "New app").click();
  await button(desktop, "Describe your app").click();
  await expect(desktop.getByText(/No verified builder agent/)).toBeVisible();
  await expect(button(desktop, "Send to builder")).toHaveCount(0);
  await button(desktop, "Start with fields or a template").click();
  await desktop.getByRole("button", { name: /^Shopping/ }).click();
  await desktop.getByLabel("App name").fill("Travel kit");
  await button(desktop, "Save draft").click();
  await expect(button(desktop, "Publish app")).toBeVisible();
  await apps(page).click();
  await expect(page.getByText("Unpublished draft")).toBeVisible();
  await button(desktop, "Publish app").click();
  await page.getByRole("button", { name: /Travel kit.*Version 1/ }).click();
  await button(page, "Add record").click();
  await page.getByLabel("Product", { exact: true }).fill("Trail mug");
  await page.keyboard.press("Escape");
  await button(page, "Keep editing").click();
  await expect(page.getByLabel("Product", { exact: true })).toHaveValue("Trail mug");
  await page.getByRole("textbox", { name: "Store", exact: true }).fill("Summit\nNorth");
  await page.getByLabel("Price (USD)").fill("12.95");
  await page.getByLabel("Artwork").selectOption("Coffee");
  await button(page, "Save record").click();
  await expect(desktop.getByText("USD 12.95")).toBeVisible();
  await button(desktop, "Edit").click();
  await desktop.getByLabel("Product", { exact: true }).fill("New mug");
  await button(page, "Favorite").click();
  await expect(button(desktop, "Save record")).toBeDisabled();
  await expect(desktop.getByRole("dialog").getByRole("alert")).toContainText("Record changed");
  await expect(desktop.getByLabel("Product", { exact: true })).toHaveValue("New mug");
  await button(desktop, "Cancel").click();
  const discard = desktop.getByRole("dialog", { name: "Discard changes?" });
  await expect(discard).toContainText("Trail mug");
  await expect(discard).toContainText("Store Summit North");
  await expect(discard).toContainText(/Row #.+Revision 1/);
  await button(desktop, "Discard changes").click();
  await expect(desktop.getByRole("dialog")).toHaveCount(0);
  await button(page, "App chat").click();
  await expect(page.getByText(/No verified agent/)).toBeVisible();
  await expect(page.getByLabel("Message app agent")).toHaveCount(0);
  await button(page, "Close app chat").click();
  await button(page, "Gallery").click();
  await expect(page.getByRole("img", { name: "Coffee" })).toBeVisible();
  await expect(button(page, "Favorite")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Edit").click();
  await expect(page.getByRole("textbox", { name: "Store", exact: true })).toHaveValue(
    "Summit\nNorth",
  );
  await page.getByLabel("Product", { exact: true }).fill("Camp mug");
  await button(page, "Save record").click();
  await expect(desktop.getByText("Camp mug")).toBeVisible();
  await button(desktop, "Move to bin").click();
  await expect(page.getByText("No records yet")).toBeVisible();
  await button(page, "Bin").click();
  await button(page, "Restore").click();
  await expect(desktop.getByText("Camp mug")).toBeVisible();
  await workspace.close();
  const reopened = await workspace.open(peer);
  await apps(reopened).click();
  await reopened.getByRole("button", { name: /Travel kit.*Version 1/ }).click();
  await expect(reopened.getByText("Camp mug")).toBeVisible();
  await button(reopened, "Edit").click();
  await expect(reopened.getByRole("textbox", { name: "Store", exact: true })).toHaveValue(
    "Summit\nNorth",
  );
  await button(reopened, "Cancel").click();
  await expect(button(reopened, "Favorite")).toHaveAttribute("aria-pressed", "true");
});

test("a blank app supports custom fields and a narrow pane", async ({ workspace, page }) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await apps(page).click();
  await button(page, "New app").click();
  await page.getByRole("button", { name: /^Blank/ }).click();
  await page.getByLabel("App name").fill("Garden");
  await button(page, "Add field").click();
  await page.getByLabel("Field 2", { exact: true }).fill("Seeds");
  await page.getByLabel("Type 2").selectOption("integer");
  await button(page, "Change template").click();
  await button(page, "Keep editing").click();
  await expect(page.getByLabel("App name")).toHaveValue("Garden");
  await page.keyboard.press("Escape");
  await apps(page).click();
  await button(page, "Resume setup").click();
  await expect(page.getByLabel("Field 2", { exact: true })).toHaveValue("Seeds");
  await expect(page.getByLabel("Type 2")).toHaveValue("integer");
  await button(page, "Save draft").click();
  await button(page, "Publish app").click();
  await button(page, "All apps").click();
  await expect(button(page, "New app")).toBeVisible();
  await page.getByRole("button", { name: /Garden.*Version 1/ }).click();
  await page.setViewportSize({ width: 390, height: 780 });
  await button(page, "Add record").click();
  await page.getByRole("dialog").getByLabel("Name").fill("Basil");
  await page.getByLabel("Seeds").fill("6");
  await button(page, "Save record").click();
  await expect(page.getByText("Basil")).toBeVisible();
  await button(page, "Edit").click();
  const title = page.getByRole("dialog").getByLabel("Name");
  await title.fill("Coriander");
  await title.fill("Basil");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Basil")).toBeVisible();
  await expect(
    page.locator(".personal-apps").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).resolves.toBe(true);
});

test("a failed view cannot reload over an unsent app chat question", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await enable(page);
  await button(page, "New app").click();
  await page.getByRole("button", { name: /^Shopping/ }).click();
  await page.getByLabel("App name").fill("Hiking kit");
  await button(page, "Save draft").click();
  await button(page, "Publish app").click();
  await button(page, "App chat").click();
  const message = page.getByLabel("Message app agent");
  await message.fill("What should I pack?");
  await page.route("**/assets/**", (route) => route.fulfill({ status: 404 }));
  await page
    .getByRole("button", { name: /Project activity in / })
    .first()
    .click();
  await button(page, "Reload").click();
  await expect(page.locator(".load-failure")).toContainText("Save your edits");
  await page.unroute("**/assets/**");
  await apps(page).click();
  await page.getByRole("button", { name: /Hiking kit.*Version 1/ }).click();
  await button(page, "App chat").click();
  await expect(message).toHaveValue("What should I pack?");
});

test("app chat reviews a selection without losing a draft across narrow layouts", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await page.setViewportSize({ width: 1440, height: 920 });
  await enable(page);
  await button(page, "New app").click();
  await page.getByRole("button", { name: /^Shopping/ }).click();
  await page.getByLabel("App name").fill("Weekend kit");
  await button(page, "Save draft").click();
  await button(page, "Publish app").click();
  await expect(button(page, "Add record")).toBeEnabled();
  await button(page, "Gallery").click();
  for (const title of ["Enamel mug", "Trail map", "Sun hat"]) {
    await button(page, "Add record").click();
    await page.getByLabel("Product", { exact: true }).fill(title);
    await button(page, "Save record").click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: /^Select .*Trail map.*for app chat/ }).click();
  const removeMap = page.getByRole("button", { name: /^Remove Trail map/ });
  await button(page, "App chat").click();
  await expect(removeMap).toBeVisible();
  await page.getByRole("button", { name: /Agent permissions/ }).click();
  await expect(page.getByRole("group", { name: "Agent permissions" })).toBeVisible();
  await page.getByRole("combobox", { name: "Access", exact: true }).selectOption("askFirst");
  await button(page, "Save permissions").click();
  await expect(button(page, "Agent permissions, Ask First")).toBeVisible();
  const message = page.getByLabel("Message app agent");
  await chooseModel(page, "Detailed");
  await message.fill("How many items are in the kit?");
  await button(page, "Send app message").click();
  await expect(page.getByText(/There are 3 items in the kit/)).toBeVisible();
  await expect(removeMap).toBeVisible();
  await message.fill("Both");
  await button(page, "Send app message").click();
  await expect(message).toHaveValue("");
  await message.fill("Newer question");
  await expect(page.getByText(/Request failed/)).toBeVisible();
  await expect(page.getByText("Both", { exact: true })).toBeVisible();
  await expect(message).toHaveValue("Newer question");
  await expect(removeMap).toBeVisible();
  await message.fill("Mark this as a favorite");
  const expand = page.getByLabel("Allow changes across the app for this message");
  await expand.check();
  await chooseModel(page, "Standard");
  await expect(expand).not.toBeChecked();
  await chooseModel(page, "Detailed");
  await expand.check();
  await message.fill("Mark only this as a favorite");
  await expect(expand).not.toBeChecked();
  await message.fill("Mark this as a favorite");
  await expand.check();
  await button(page, "Close app chat").click();
  await button(page, "App chat").click();
  await expect(message).toHaveValue("Mark this as a favorite");
  await expect(expand).not.toBeChecked();
  await expect(modelButton(page)).toHaveAccessibleName("Select model, Detailed, Test assistant");
  await button(page, "Send app message").click();
  await expect(button(page, "Approve changes")).toBeVisible();
  await expect(page.getByText(/I found the trail map/)).toBeVisible();
  await expect(removeMap).toBeVisible();
  await page.locator(".personal-apps").evaluate((el) => {
    el.style.maxWidth = "570px";
  });
  await expect(button(page, "Add record")).toBeHidden();
  await expect(button(page, "Approve changes")).toBeInViewport();
  await page.locator(".personal-apps").evaluate((el) => {
    el.style.maxWidth = "";
  });
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(button(page, "Add record")).toBeHidden();
  await expect(
    page.locator(".personal-apps").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).resolves.toBe(true);
  await expect(button(page, "Approve changes")).toBeInViewport();
  await button(page, "Approve changes").click();
  await expect(page.getByText("1 change saved")).toBeVisible();
  await button(page, "Close app chat").click();
  const selected = page.getByRole("article").filter({ hasText: "Trail map" });
  await expect(selected.getByRole("button", { name: "Favorite" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page
      .getByRole("article")
      .filter({ hasText: "Sun hat" })
      .getByRole("button", { name: "Favorite" }),
  ).toHaveAttribute("aria-pressed", "false");
});

test("app chats keep the model, selection, draft and history with the chosen chat", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await enable(page);
  await button(page, "New app").click();
  await page.getByRole("button", { name: /^Shopping/ }).click();
  await page.getByLabel("App name").fill("Supplies");
  await button(page, "Save draft").click();
  await button(page, "Publish app").click();
  await button(page, "Add record").click();
  await page.getByLabel("Product", { exact: true }).fill("Ink");
  await button(page, "Save record").click();
  await page.getByRole("button", { name: /^Select .*Ink.*for app chat/ }).click();
  await button(page, "App chat").click();
  const chats = page.getByRole("combobox", { name: "App conversation" });
  const input = page.getByLabel("Message app agent");
  await chooseModel(page, "Detailed");
  await input.fill("First draft");
  await page.getByLabel("Allow changes across the app for this message").check();
  await button(page, "New chat").click();
  await expect(input).toHaveValue("");
  await expect(page.getByText(/Whole app · No records/)).toBeVisible();
  const id = await chats.inputValue();
  expect(id).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 800 });
  await chooseModel(page, "Standard", "Test reviewer");
  await input.fill("Count");
  await button(page, "Send app message").click();
  await expect(page.getByText(/Standard · 1 records, 0 selected, 0 previous turns/)).toBeVisible();
  await input.fill("Second draft");
  await chats.selectOption("");
  await expect(input).toHaveValue("First draft");
  await expect(page.getByLabel("Allow changes across the app for this message")).not.toBeChecked();
  await expect(modelButton(page)).toHaveAccessibleName("Select model, Detailed, Test assistant");
  await expect(page.getByText(/0 previous turns/)).toHaveCount(0);
  await input.fill("Count");
  await button(page, "Send app message").click();
  await expect(page.getByText(/Detailed · 1 records, 1 selected, 0 previous turns/)).toBeVisible();
  await expect(chats.locator("option")).toHaveText(["1. Count", "2. Count"]);
  await chats.selectOption(id);
  await expect(input).toHaveValue("Second draft");
  await expect(modelButton(page)).toHaveAccessibleName("Select model, Standard, Test reviewer");
  await modelButton(page).click();
  const search = page.getByPlaceholder("Search models");
  await expect(search).toBeVisible();
  await search.press("Escape");
  await expect(input).toBeFocused();
  await expect(
    page.locator(".apps-chat").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).resolves.toBe(true);
});

test("app chat separates a shared proposal from each window's next selection", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await page.setViewportSize({ width: 1440, height: 920 });
  await enable(desktop);
  await button(desktop, "New app").click();
  await desktop.getByRole("button", { name: /^Shopping/ }).click();
  await desktop.getByLabel("App name").fill("Travel kit");
  await button(desktop, "Save draft").click();
  await button(desktop, "Publish app").click();
  for (const [title, store, price] of [
    ["Trail mug", "North", "12"],
    ["Trail mug", "South", "18"],
    ["Lantern", "East", "24"],
  ] as const) {
    await button(desktop, "Add record").click();
    await product(desktop).fill(title);
    await desktop.getByLabel("Store", { exact: true }).fill(store);
    await desktop.getByLabel("Price (USD)").fill(price);
    await button(desktop, "Save record").click();
    await expect(desktop.getByText(store, { exact: true })).toBeVisible();
  }
  await openKit(page);
  const row = (p: Page, store: string) => p.getByRole("row").filter({ hasText: store });
  const pick = (p: Page, store: string) => row(p, store).locator(".apps-pick");
  const flag = (p: Page, store: string) => row(p, store).getByRole("button", { name: "Favorite" });
  const ask = async (p: Page, text: string) => {
    await p.getByLabel("Message app agent").fill(text);
    await button(p, "Send app message").click();
  };
  const proposal = page.locator(".apps-proposal");
  const north = await pick(page, "North").getAttribute("title");
  expect(north).toBeTruthy();
  await pick(page, "North").click();
  await button(page, "App chat").click();
  await page.getByRole("button", { name: /Agent permissions/ }).click();
  await page.getByLabel("Access", { exact: true }).selectOption("askFirst");
  await button(page, "Save permissions").click();
  await expect(button(page, "Agent permissions, Ask First")).toBeVisible();
  await ask(page, "Review");
  await expect(button(page, "Approve changes")).toBeVisible();
  await desktop.locator(".personal-apps").evaluate((el) => {
    el.style.maxWidth = "570px";
  });
  await button(desktop, "App chat").click();
  await expect(button(desktop, "Decline")).toBeVisible();
  await expect(button(desktop, "Add record")).toBeHidden();
  const review = desktop.locator(".apps-proposal");
  await expect(review).toContainText("Changes limited to 1 selected record");
  await expect(review).toContainText("Trail mug · Store North · USD 12.00");
  await expect(review.locator("article small[title]")).toHaveAttribute("title", north!);
  await expect(desktop.locator(".apps-chat-form")).toContainText(/Next message.*Whole app/);
  await button(desktop, "Close app chat").click();
  const south = await pick(desktop, "South").getAttribute("title");
  expect(south).toBeTruthy();
  expect(north).not.toEqual(south);
  await pick(desktop, "South").click();
  await button(desktop, "App chat").click();
  await expect(review).toContainText("Store North");
  await expect(desktop.locator(".apps-chips")).toContainText("Store South");
  await button(desktop, "Decline").click();
  await expect(page.getByText(/Declined/)).toBeVisible();
  await expect(flag(page, "North")).toHaveAttribute("aria-pressed", "false");
  await ask(desktop, "Review");
  await expect(proposal).toContainText("Trail mug · Store South · USD 18.00");
  await expect(proposal.locator("article small[title]")).toHaveAttribute("title", south!);
  await expect(proposal).not.toContainText("North");
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(proposal.locator("article")).toBeInViewport();
  await expect(
    page.getByRole("button", { name: /Remove Trail mug · Store North/ }),
  ).toBeInViewport();
  await expect(button(page, "Approve changes")).toBeInViewport();
  await button(page, "Approve changes").click();
  await expect(page.getByText("1 change saved")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 920 });
  for (const store of ["North", "South", "East"])
    await expect(flag(page, store)).toHaveAttribute(
      "aria-pressed",
      store === "South" ? "true" : "false",
    );
  const input = page.getByLabel("Message app agent");
  await desktop.getByLabel("Message app agent").fill("Count");
  await expect(desktop.locator(".apps-chips")).toContainText("Outdated");
  await expect(button(desktop, "Send app message")).toBeDisabled();
  await button(desktop, "Close app chat").click();
  await expect(pick(desktop, "South")).toHaveAccessibleName(/Reselect .*Store South/);
  await pick(desktop, "South").click();
  await button(desktop, "App chat").click();
  await expect(desktop.getByLabel("Message app agent")).toHaveValue("Count");
  await expect(desktop.getByText(/Selection changed/)).toHaveCount(0);
  await button(desktop, "Send app message").click();
  await expect(page.getByText(/3 records, 1 selected, 2 previous turns/)).toBeVisible();
  await button(desktop, "Close app chat").click();
  await input.fill("Review");
  const allow = page.getByLabel("Allow changes across the app for this message");
  await allow.check();
  await row(desktop, "North").getByRole("button", { name: "Edit", exact: true }).click();
  await product(desktop).fill("Bottle");
  await button(desktop, "Save record").click();
  await expect(pick(page, "North")).toHaveAccessibleName(/Reselect .*Bottle/);
  await expect(pick(page, "North")).toHaveAttribute("aria-pressed", "false");
  await expect(allow).not.toBeChecked();
  await expect(button(page, "Send app message")).toBeDisabled();
  await expect(input).toHaveValue("Review");
  await pick(page, "North").click();
  await expect(page.getByText(/Selection changed/)).toHaveCount(0);
  await expect(page.locator(".apps-chips")).toContainText(/Bottle.*Revision 2/);
  await button(page, "Send app message").click();
  await expect(proposal).toContainText("Changes limited to 1 selected record");
  await expect(proposal.locator("article small[title]")).toHaveAttribute("title", north!);
  await expect(proposal).toContainText("Bottle");
  await input.fill("Keep this question");
  using db = new DatabaseSync(join(workspace.dir, "profile", "tuki.sqlite3"));
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(
    "CREATE TRIGGER skip_exchange BEFORE INSERT ON app_exchanges BEGIN SELECT RAISE(IGNORE); END",
  );
  try {
    await button(page, "Approve changes").click();
    await expect(
      page.getByText(/No changes saved/).filter({ hasNotText: /Declined/ }),
    ).toBeVisible();
    await expect(input).toHaveValue("Keep this question");
    await expect(page.locator(".apps-chips")).toContainText("Bottle");
    await expect(button(page, "Send app message")).toBeEnabled();
    await button(desktop, "Gallery").click();
    for (const store of ["North", "South", "East"]) {
      const card = desktop.getByRole("article").filter({ hasText: store });
      await expect(card.getByRole("button", { name: "Favorite" })).toHaveAttribute(
        "aria-pressed",
        store === "South" ? "true" : "false",
      );
    }
  } finally {
    db.exec("DROP TRIGGER skip_exchange");
  }
});

test("app chat recovers when the server rejects a selection before records refresh", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await page.setViewportSize({ width: 1440, height: 920 });
  await published(desktop, page);
  const select = page.locator(".apps-pick");
  await select.click();
  await button(page, "App chat").click();
  const message = page.getByLabel("Message app agent");
  await message.fill("Count");
  const held = await page.evaluateHandle(() => {
    const remote = window.tuki.remote;
    const request = remote.request;
    const release = Promise.withResolvers<void>();
    remote.request = async (command) => {
      const reply = await request(command);
      if (command.type === "apps" && command.action.type === "records") await release.promise;
      return reply;
    };
    return () => release.resolve();
  });
  await button(desktop, "Edit").click();
  await product(desktop).fill("Water bottle");
  await button(desktop, "Save record").click();
  await expect(desktop.getByText("Water bottle")).toBeVisible();
  const send = button(page, "Send app message");
  await send.click();
  await expect(page.getByRole("alert")).toContainText("Selection changed");
  await expect(send).toBeDisabled();
  await expect(select).toBeDisabled();
  await held.evaluate((release) => release());
  await held.dispose();
  await expect(select).toHaveAccessibleName(/Reselect .*Water bottle/);
  await select.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(message).toHaveValue("Count");
  await send.click();
  await expect(page.getByText(/1 selected, 0 previous turns/)).toBeVisible();
  await page.getByRole("button", { name: /Agent permissions/ }).click();
  await page.getByLabel("Access", { exact: true }).selectOption("askFirst");
  await button(page, "Save permissions").click();
  await expect(button(page, "Agent permissions, Ask First")).toBeVisible();
  await button(page, "Bin").click();
  await expect(page.getByText("The bin is empty")).toBeVisible();
  const sent = await page.evaluateHandle(() => {
    const remote = window.tuki.remote;
    const request = remote.request;
    const release = Promise.withResolvers<void>();
    remote.request = async (command) => {
      const reply = await request(command);
      if (
        command.type === "apps" &&
        command.action.type === "chat" &&
        command.action.action.type === "send"
      )
        await release.promise;
      return reply;
    };
    return () => release.resolve();
  });
  await message.fill("Review");
  await send.click();
  await expect(button(page, "Approve changes")).toBeVisible();
  await button(desktop, "App chat").click();
  await button(desktop, "Approve changes").click();
  await expect(page.getByText("1 change saved")).toBeVisible();
  await expect(page.locator(".apps-chips")).toContainText("Outdated");
  await expect(message).toHaveValue("Review");
  await sent.evaluate((release) => release());
  await sent.dispose();
  await expect(message).toHaveValue("");
  await message.fill("Count");
  await expect(send).toBeDisabled();
  await button(page, "Back to records").click();
  await expect(select).toHaveAccessibleName(/Reselect .*Water bottle/);
  await select.click();
  await expect(send).toBeEnabled();
});

test("app chat remembers a rejected selection while the changed row is out of view", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await page.setViewportSize({ width: 1440, height: 920 });
  await published(desktop, page);
  await button(desktop, "Add record").click();
  await product(desktop).fill("Lantern");
  await button(desktop, "Save record").click();
  const row = (p: Page, name: string) => p.getByRole("row").filter({ hasText: name });
  await row(page, "Trail mug").locator(".apps-pick").click();
  await row(page, "Lantern").locator(".apps-pick").click();
  await button(page, "Bin").click();
  await expect(page.getByText("The bin is empty")).toBeVisible();
  await row(desktop, "Trail mug").getByRole("button", { name: "Edit", exact: true }).click();
  await product(desktop).fill("Bottle");
  await button(desktop, "Save record").click();
  await expect(desktop.getByText("Bottle")).toBeVisible();
  await button(page, "App chat").click();
  const message = page.getByLabel("Message app agent");
  const send = button(page, "Send app message");
  await message.fill("Count");
  await send.click();
  await expect(page.getByRole("alert")).toContainText("Selection changed");
  await button(page, "Close app chat").click();
  await button(page, "App chat").click();
  await expect(message).toHaveValue("Count");
  await expect(send).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("Selection changed");
  await message.clear();
  await message.fill("Count");
  await expect(send).toBeDisabled();
  await button(page, "Back to records").click();
  await expect(row(page, "Lantern").locator(".apps-pick")).toHaveAttribute("aria-pressed", "true");
  await row(page, "Bottle")
    .getByRole("button", { name: /^Reselect/ })
    .click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await send.click();
  await expect(page.getByText(/2 records, 2 selected, 0 previous turns/)).toBeVisible();
});

test("a pane changes layout without changing the selected record, forms or quick toggles", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await page.setViewportSize({ width: 1440, height: 920 });
  await enable(page);
  const click = (name: string) => button(page, name).click();
  await click("New app");
  await page.getByRole("button", { name: /^Shopping/ }).click();
  await page.getByLabel("App name").fill("Weekend kit");
  await click("Save draft");
  await click("Edit app");
  await click("Gallery");
  await click("Arrange");
  await page.getByLabel("View type").selectOption("phone");
  await click("Ask builder");
  await expect(page.getByText("Selected · Gallery / Phone")).toBeVisible();
  await page.getByLabel("Message builder").fill("Hide the artwork here");
  await click("Tablet");
  await click("Builder chat");
  await expect(button(page, "Send to builder")).toBeDisabled();
  await click("Phone");
  await click("Ask builder");
  await click("Send to builder");
  const preview = page.locator(".apps-sample");
  await expect(preview.locator(".apps-list article")).toHaveCount(3);
  await expect(page.getByText("Gallery · Phone · Hidden fields → Artwork")).toBeVisible();
  await click("Show original");
  await expect(preview.locator(".apps-gallery")).toBeVisible();
  await click("Show changes");
  await click("Phone");
  await expect(page.getByRole("checkbox", { name: "Show Favorite" })).toBeDisabled();
  await click("Move up Price");
  await click("Move up Price");
  await click("Move up Price");
  await page.getByLabel("Spacing").selectOption("compact");
  await expect(preview.locator(".apps-title").first()).toContainText("USD 12.99");
  await click("Reset Phone layout");
  await expect(preview.locator(".apps-gallery")).toBeVisible();
  await click("Undo");
  await expect(preview.locator(".apps-list")).toHaveAttribute("data-spacing", "compact");
  await click("Tablet");
  await page.getByLabel("View type").selectOption("table");
  await click("Desktop");
  await page.getByLabel("Artwork size").selectOption("large");
  await page.setViewportSize({ width: 320, height: 800 });
  const pane = page.locator(".personal-apps");
  await expect.poll(() => pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await click("Phone");
  await expect(preview.locator(".apps-picture")).toHaveCount(0);
  await click("Save draft");
  await click("Publish app");
  await click("Add record");
  await page.getByLabel("Product", { exact: true }).fill("Trail mug");
  await page.getByLabel("Price (USD)").fill("12.95");
  await page.getByLabel("Artwork").selectOption("Coffee");
  await click("Save record");
  await click("Gallery");
  const list = pane.locator(".apps-list");
  await expect(list.locator(".apps-title")).toContainText("USD 12.95");
  await expect(list.locator(".apps-picture")).toHaveCount(0);
  await click("Favorite");
  await expect(button(page, "Favorite")).toHaveAttribute("aria-pressed", "true");
  const pick = pane.locator(".apps-pick");
  await pick.click();
  await page.setViewportSize({ width: 1440, height: 920 });
  await expect(pane.locator(".apps-gallery")).toHaveAttribute("data-artwork", "large");
  await expect(page.getByRole("img", { name: "Coffee" })).toBeVisible();
  await expect
    .poll(() => pane.locator(".apps-art").evaluate((el) => el.clientWidth))
    .toBeLessThanOrEqual(320);
  await expect(pick).toHaveAttribute("aria-pressed", "true");
  await expect(pane).toHaveCSS("scrollbar-gutter", "stable");
  await click("App chat");
  await expect(pane.getByRole("table")).toBeVisible();
  await click("Close app chat");
  await pane.evaluate((el) => {
    el.style.maxWidth = "460px";
  });
  await expect(list).toBeVisible();
  await expect(pick).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "Favorite")).toHaveAttribute("aria-pressed", "true");
  await click("Edit");
  await expect(page.getByLabel("Artwork")).toHaveValue("Coffee");
  await click("Cancel");
  await apps(desktop).click();
  await desktop.getByRole("button", { name: /Weekend kit.*Version 1/ }).click();
  await button(desktop, "Gallery").click();
  await button(desktop, "Edit app").click();
  await button(desktop, "Gallery").click();
  await button(desktop, "Phone").click();
  await expect(desktop.locator(".apps-sample .apps-picture")).toHaveCount(0);
  await expect(desktop.locator(".apps-sample .apps-title").first()).toContainText("USD 12.99");
  await button(desktop, "Reset Phone layout").click();
  await expect(desktop.locator(".apps-sample .apps-gallery")).toBeVisible();
  await button(desktop, "Undo").click();
  await expect(desktop.locator(".apps-sample .apps-list")).toHaveAttribute(
    "data-spacing",
    "compact",
  );
  await button(desktop, "Desktop").click();
  await button(desktop, "Reset Desktop layout").click();
  await expect(button(desktop, "Save draft")).toBeEnabled();
  await desktop.getByLabel("Artwork size").selectOption("large");
  await expect(button(desktop, "History")).toBeEnabled();
  await expect(button(desktop, "Save draft")).toHaveCount(0);
  await button(desktop, "History").click();
  await button(desktop, "Undo").click();
  await expect(desktop.getByRole("heading", { name: "Desktop layout" })).toBeVisible();
  await button(desktop, "Redo").click();
  await button(desktop, "Phone").click();
  await button(desktop, "Ask builder").click();
  await desktop.getByLabel("Message builder").fill("Keep prices first");
  await button(desktop, "Phone").click();
  await desktop.getByLabel("Spacing").selectOption("relaxed");
  await button(desktop, "All apps").click();
  await desktop.getByRole("button", { name: /Resume design.*Weekend kit/ }).click();
  await expect(desktop.getByRole("heading", { name: "Phone layout" })).toBeVisible();
  await expect(desktop.getByLabel("Spacing")).toHaveValue("relaxed");
  await button(desktop, "Builder chat").click();
  await expect(desktop.getByLabel("Message builder")).toHaveValue("Keep prices first");
  await expect(desktop.getByText("Selected · Gallery / Phone")).toBeVisible();
});

test("pinning a quick toggle keeps a section heading with the other fields", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await enable(page);
  const click = (name: string) => button(page, name).click();
  await click("New app");
  await page.getByRole("button", { name: /^Shopping/ }).click();
  await click("Save draft");
  await click("Edit app");
  await click("Gallery");
  await click("Arrange Favorite in sample 1 · Yes");
  await click("Move up Favorite");
  await click("Start section here");
  await page.getByLabel("Section 1", { exact: true }).fill("Price details");
  await page.getByLabel("Pin at top right").check();
  const card = page.locator(".apps-gallery article").first();
  await expect(card.locator("[data-pinned]")).toHaveText("Favorite");
  await expect(card.locator("[data-section]")).toContainText("Price detailsPriceUSD");
  await click("Save draft");
  await click("Publish app");
  await click("Add record");
  await page.getByLabel("Product", { exact: true }).fill("Camp stove");
  await page.getByLabel("Price (USD)").fill("28.50");
  await click("Save record");
  await click("Gallery");
  await expect(card.locator("[data-section]")).toContainText("Price detailsPriceUSD 28.50");
  await click("Favorite");
  await expect(button(page, "Favorite")).toHaveAttribute("aria-pressed", "true");
});

test("visual edits and a focused suggestion stay local until saved and published", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await page.setViewportSize({ width: 1440, height: 920 });
  await enable(page);
  const click = async (name: string) => button(page, name).click();
  await click("New app");
  await click("Describe your app");
  await page.getByLabel("Message builder").fill("Make a list");
  await chooseModel(page, "Detailed");
  await chooseModel(page, "Standard", "Test reviewer");
  await click("Send to builder");
  await expect(page.getByText(/Test reviewer \/ Standard/)).toBeVisible();
  await click("Save draft");
  await click("Edit design");
  await click("Arrange Artwork in sample 1");
  await page.getByLabel("New view name").fill("Cards");
  await click("Duplicate view");
  await page.getByLabel("View type").selectOption("gallery");
  await page.getByRole("combobox", { name: "Spacing" }).selectOption("compact");
  await page.getByRole("combobox", { name: "Alignment" }).selectOption("center");
  const gallery = page.locator(".apps-sample .apps-gallery");
  await expect(gallery).toHaveAttribute("data-spacing", "compact");
  await button(page, "Arrange Artwork in sample 1").dragTo(
    button(page, "Arrange Item in sample 1 · Item 1"),
  );
  await expect(gallery.locator("article").first().getByRole("button").first()).toHaveAccessibleName(
    "Arrange Item in sample 1 · Item 1",
  );
  await click("Undo");
  await expect(gallery.locator("article").first().getByRole("button").first()).toHaveAccessibleName(
    "Arrange Artwork in sample 1",
  );
  await click("Redo");
  await click("Arrange Item in sample 1 · Item 1");
  await click("Start section here");
  await page.getByLabel("Section 1", { exact: true }).fill("Details");
  await click("Arrange Artwork in sample 1");
  await click("Start section here");
  await page.getByLabel("Section 2", { exact: true }).fill("Photo");
  await click("Move up section Photo");
  await expect(gallery.locator(".apps-section").first()).toHaveText("Photo");
  await click("Save draft");
  await expect(button(page, "Undo")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 780 });
  await click("Arrange Artwork in sample 1");
  const pane = page.locator(".personal-apps");
  await expect(pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await click("Ask builder");
  await expect(page.getByText("Selected · Cards / Artwork")).toBeVisible();
  await page.getByLabel("Message builder").fill("Enlarge this artwork");
  await click("All apps");
  await page.getByRole("button", { name: /Resume builder.*Trail supplies/ }).click();
  await expect(page.getByLabel("Message builder")).toHaveValue("Enlarge this artwork");
  await expect(modelButton(page)).toHaveAccessibleName("Select model, Standard, Test reviewer");
  await expect(page.getByText("Selected · Cards / Artwork")).toBeVisible();
  await expect(button(page, "Cards")).toHaveAttribute("aria-pressed", "true");
  await click("Send to builder");
  await expect(page.getByText(/Test reviewer \/ Standard.*Updated the design/)).toBeVisible();
  await expect(gallery).toHaveAttribute("data-artwork", "large");
  await click("Show original");
  await expect(gallery).toHaveAttribute("data-artwork", "medium");
  await click("Show changes");
  await click("Undo");
  await expect(gallery).toHaveAttribute("data-artwork", "medium");
  await click("Redo");
  await click("Save draft");
  await click("Publish app");
  await click("Add record");
  await page.getByLabel("Item", { exact: true }).fill("Lantern");
  await click("Save record");
  await click("Cards");
  const published = pane.locator(".apps-gallery");
  await expect(published).toHaveAttribute("data-artwork", "large");
  await expect(published).toHaveAttribute("data-align", "center");
  await expect(published.locator(".apps-section")).toHaveText(["Photo", "Details"]);
  await expect(published).toContainText("Lantern");
});

test("a resumed builder request needs a fresh selection after another viewer edits the design", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await enable(page);
  await button(page, "New app").click();
  await button(page, "Describe your app").click();
  const message = page.getByLabel("Message builder");
  const send = button(page, "Send to builder");
  await message.fill("Make a list");
  await send.click();
  await button(page, "Save draft").click();
  await expect(button(page, "Publish app")).toBeVisible();
  await button(page, "Arrange Artwork in sample 1").click();
  await message.fill("Enlarge this artwork");
  await button(page, "All apps").click();
  await apps(desktop).click();
  await desktop.getByRole("button", { name: /Trail supplies.*Unpublished draft/ }).click();
  await button(desktop, "Edit app").click();
  await desktop.getByLabel("App name").fill("Camping gear");
  await button(desktop, "Save draft").click();
  await page.getByRole("button", { name: /Resume builder.*Camping gear/ }).click();
  await expect(message).toHaveValue("Enlarge this artwork");
  await expect(page.getByText("Select the field again or clear the selection.")).toBeVisible();
  await expect(send).toBeDisabled();
  await message.fill("");
  await message.fill("Enlarge this artwork");
  await expect(button(page, "Clear builder selection")).toHaveCount(0);
  await button(page, "Arrange Artwork in sample 1").click();
  await button(page, "Clear builder selection").click();
  await expect(send).toBeEnabled();
  await expect(button(page, "Clear builder selection")).toHaveCount(0);
  await button(page, "Arrange Artwork in sample 1").click();
  await send.click();
  await expect(page.getByText(/Updated the design after/)).toBeVisible();
});

test("builder previews stay private and follow manual edits without saving", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await enable(desktop);
  await apps(page).click();
  const click = (name: string) => button(page, name).click();
  const message = page.getByLabel("Message builder");
  async function ask(text: string) {
    await message.fill(text);
    await click("Send to builder");
  }
  await click("New app");
  await click("Describe your app");
  await chooseModel(page, "Detailed");
  await ask("Make it better");
  const question = page.getByText(/Would you prefer a list or a gallery/);
  await expect(question).toBeVisible();
  await expect(button(page, "Save draft")).toHaveCount(0);
  await click("All apps");
  await page.getByRole("button", { name: /Resume builder/ }).click();
  await expect(question).toBeVisible();
  await expect(modelButton(page)).toHaveAccessibleName("Select model, Detailed, Test assistant");
  await ask("Make a list");
  await click("Edit design");
  await page.getByLabel("App name").fill("Travel kit");
  await click("Add field");
  await page.getByLabel("Field 3", { exact: true }).fill("Notes");
  await click("Builder chat");
  await ask("Light kit");
  await expect(page.getByRole("heading", { name: "Light kit" })).toBeVisible();
  await expect(page.getByText("Notes 1")).toBeVisible();
  await expect(page.locator(".apps-element[data-changed]")).toHaveCount(0);
  await click("Edit design");
  const name = page.getByLabel("App name");
  await name.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await name.pressSequentially(" bag");
  await expect(page.getByText("Rename Travel kit → Light kit bag")).toBeVisible();
  await click("All apps");
  await page.getByRole("button", { name: /Resume design.*Light kit bag/ }).click();
  await expect(page.getByText("Rename Travel kit → Light kit bag")).toBeVisible();
  await page.getByLabel("App name").fill("Travel kit");
  await click("Builder chat");
  await ask("Use a gallery");
  const gallery = page.locator(".apps-gallery article");
  await expect(gallery).toHaveCount(3);
  await expect(page.getByRole("heading", { name: "Travel kit" })).toBeVisible();
  await expect(gallery.first().locator("[data-changed]")).toHaveCount(3);
  await click("Show original");
  await expect(gallery).toHaveCount(0);
  await click("Show changes");
  await click("Undo");
  await expect(gallery).toHaveCount(0);
  await click("Redo");
  await expect(gallery).toHaveCount(3);
  await page.setViewportSize({ width: 340, height: 800 });
  await ask("Preview and wait");
  await expect(page.getByRole("heading", { name: "Work in progress" })).toBeVisible();
  await expect(page.getByText("Previewing changes…")).toBeInViewport();
  await expect(button(page, "Save draft")).toBeDisabled();
  await expect(button(page, "Undo")).toBeDisabled();
  await expect(desktop.getByText("Create your first app")).toBeVisible();
  await message.fill("A newer request");
  await click("Stop builder");
  await expect(button(page, "Save draft")).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Travel kit" })).toBeVisible();
  await expect(message).toHaveValue("A newer request");
  await click("All apps");
  await page.getByRole("button", { name: /Resume design.*Travel kit/ }).click();
  await click("Builder chat");
  await expect(question).toBeVisible();
  await expect(message).toHaveValue("A newer request");
  await click("Clear chat");
  await expect(question).toHaveCount(0);
  await expect(message).toHaveValue("A newer request");
  await click("Save draft");
  await expect(button(page, "Publish app")).toBeVisible();
  await expect(
    desktop.getByRole("button", { name: /Travel kit.*Unpublished draft/ }),
  ).toBeVisible();
});

test("builder previews, edits, recovers and restores designs separately from records", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await page.setViewportSize({ width: 1440, height: 920 });
  await enable(page);
  const click = async (name: string) => button(page, name).click();
  const pane = page.locator(".personal-apps");
  await click("New app");
  await click("Describe your app");
  const message = page.getByLabel("Message builder");
  await message.fill("Make a list");
  await click("Send to builder");
  await expect(page.getByText("Simulated data")).toBeVisible();
  await expect(page.getByText("Item 1")).toBeVisible();
  await expect(button(page, "Publish app")).toHaveCount(0);
  await message.fill("Use a gallery");
  await click("Save draft");
  await expect(button(page, "Publish app")).toBeVisible();
  await expect(message).toHaveValue("Use a gallery");
  await page.setViewportSize({ width: 320, height: 780 });
  await click("Send to builder");
  await expect(page.getByText("Updated the design after 1 previous requests.")).toBeVisible();
  await expect(pane.locator(".apps-gallery article")).toHaveCount(3);
  await expect
    .poll(() =>
      pane
        .locator(".apps-transcript")
        .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    )
    .toBeLessThanOrEqual(2);
  await page.setViewportSize({ width: 1440, height: 920 });
  await click("Edit design");
  await click("Add field");
  await page.getByLabel("Field 3", { exact: true }).fill("Notes");
  await click("Save draft");
  await expect(button(page, "Publish app")).toBeVisible();
  await page.getByLabel("App name").fill("Overnight kit");
  await click("Undo");
  await click("History");
  await click("Recover");
  await expect(button(page, "Recover draft")).toBeEnabled();
  await click("Redo");
  await expect(button(page, "Recover draft")).toHaveCount(0);
  await expect(page.getByLabel("App name")).toHaveValue("Overnight kit");
  await expect(button(page, "History")).toBeDisabled();
  await click("Undo");
  await click("History");
  await click("Recover");
  await click("Recover draft");
  await expect(page.getByText("Draft recovered")).toBeVisible();
  await expect(page.getByLabel("Field 3", { exact: true })).toHaveCount(0);
  await click("Publish app");
  await expect(page.getByText("No records yet")).toBeVisible();
  await click("Add record");
  await page.getByLabel("Item", { exact: true }).fill("Flask");
  await click("Save record");
  await expect(page.getByText("Flask")).toBeVisible();
  await click("Edit app");
  await page.getByLabel("App name").fill("Day trips");
  await click("View published app");
  await expect(page.getByText("Flask")).toBeVisible();
  // Retained edits alone cannot tell the editor which fields are already published.
  await page.evaluate(() => {
    const remote = window.tuki.remote;
    const request = remote.request;
    remote.request = async (command) => {
      if (
        command.type === "apps" &&
        command.action.type === "builder" &&
        command.action.action.type === "open"
      ) {
        remote.request = request;
        throw Error("Could not reopen design.");
      }
      return request(command);
    };
  });
  await page.getByRole("button", { name: /Resume design.*Day trips/ }).click();
  await expect(page.getByRole("alert")).toContainText("Could not reopen design.");
  await expect(button(page, "Remove Item")).toHaveCount(0);
  await expect(page.getByLabel("Type of Item")).toHaveCount(0);
  await click("Retry");
  await expect(page.getByLabel("App name")).toHaveValue("Day trips");
  await expect(button(page, "Remove Item")).toHaveCount(0);
  await pane.evaluate((el) => (el.style.maxWidth = "570px"));
  await expect(pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await click("Save draft");
  await click("Publish app");
  await expect(page.getByRole("heading", { name: "Day trips" })).toBeVisible();
  await click("Edit app");
  await click("History");
  await click("Review version 1");
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(button(page, "Restore as new version")).toBeVisible();
  await expect(pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await click("Restore as new version");
  await expect(page.getByText("Restored as version 3")).toBeVisible();
  await click("View published app");
  await expect(page.getByRole("heading", { name: "Trail supplies" })).toBeVisible();
  await expect(page.getByText("Flask")).toBeVisible();
  await click("All apps");
  await click("New app");
  await click("Describe your app");
  await expect(message).toHaveValue("");
});

test("local designs and unsent builder messages resume separately from template setup", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer, {
    TUKI_TEST_APP_COMMAND: JSON.stringify([process.execPath, appPeer]),
  });
  await enable(desktop);
  await apps(page).click();
  const click = (name: string) => button(page, name).click();
  const message = page.getByLabel("Message builder");
  const resume = page.getByRole("button", { name: /Resume design.*Reading club/ });
  await click("New app");
  await click("Describe your app");
  await message.fill("Make a list");
  await click("Send to builder");
  await click("Edit design");
  await page.getByLabel("App name").fill("Reading club");
  await click("Add field");
  const author = page.getByLabel("Field 3", { exact: true });
  await author.fill("Author");
  await click("Builder chat");
  await message.fill("Add a calendar");
  await click("All apps");
  await expect(resume).toBeVisible();
  await expect(page.getByText("Create your first app")).toHaveCount(0);
  await expect(desktop.getByText("Create your first app")).toBeVisible();
  await click("New app");
  await page.getByRole("button", { name: /^Blank/ }).click();
  await page.getByLabel("App name").fill("Garden");
  await click("All apps");
  await expect(button(page, "Resume setup")).toBeVisible();
  await resume.press("Enter");
  await expect(author).toHaveValue("Author");
  await click("All apps");
  await click("Resume setup");
  await expect(page.getByLabel("App name")).toHaveValue("Garden");
  await click("Save draft");
  await click("All apps");
  await resume.click();
  await click("Save draft");
  await expect(page.getByText("Draft saved")).toBeVisible();
  await click("All apps");
  await expect(resume).toHaveCount(0);
  await expect(
    desktop.getByRole("button", { name: /Reading club.*Unpublished draft/ }),
  ).toBeVisible();
  await expect(desktop.getByText(/Unsent|Resume builder/)).toHaveCount(0);
  await desktop.getByRole("button", { name: /Reading club.*Unpublished draft/ }).press("Enter");
  await button(desktop, "Edit app").click();
  await expect(desktop.getByLabel("Field 3", { exact: true })).toHaveValue("Author");
  await desktop.getByLabel("App name").fill("Book club");
  await button(desktop, "All apps").click();
  await expect(desktop.getByRole("button", { name: /Resume design.*Book club/ })).toBeVisible();
  await expect(page.getByText(/Book club/)).toHaveCount(0);
  await expect(page.getByText("Add a calendar")).toHaveCount(0);
  await page.getByRole("button", { name: /Resume builder.*Reading club/ }).click();
  await expect(message).toHaveValue("Add a calendar");
  await message.fill("");
  await click("All apps");
  await expect(page.getByRole("button", { name: /Garden.*Unpublished draft/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Resume/ })).toHaveCount(0);
});

test("same-name apps keep published, draft and viewer-only designs distinct", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await apps(page).click();
  const click = (name: string) => button(page, name).click();
  const name = page.getByLabel("App name");
  for (const template of ["Inventory", "Shopping"]) {
    await click("New app");
    await page.getByRole("button", { name: new RegExp("^" + template) }).click();
    await name.fill("Trail supplies");
    await click("Save draft");
    await click("Publish app");
    await expect(button(page, "Add record")).toBeVisible();
    await click("All apps");
  }
  const inventory = page.getByRole("button", {
    name: /^Trail supplies.*Version 1.*Item.*Quantity/,
  });
  const shopping = page.getByRole("button", { name: /^Trail supplies.*Version 1.*Product.*Store/ });
  await expect(shopping).toBeVisible();
  await inventory.press("Enter");
  await click("Add record");
  await expect(page.getByLabel("Quantity", { exact: true })).toBeVisible();
  await click("Cancel");
  await click("Edit app");
  await name.fill("Camping kit");
  await click("Add field");
  const field = page.getByLabel("Field 5", { exact: true });
  await field.fill("Shelf");
  await click("View published app");
  await expect(page.getByRole("heading", { name: "Trail supplies" })).toBeVisible();
  await page.getByRole("button", { name: /Resume design.*Camping kit/ }).click();
  await expect(field).toHaveValue("Shelf");
  await click("All apps");
  await expect(desktop.getByText(/Camping kit/)).toHaveCount(0);
  await page.getByRole("button", { name: /Resume design.*Camping kit/ }).click();
  await click("Save draft");
  await expect(page.getByText("Draft saved")).toBeVisible();
  await name.fill("Weekend kit");
  await click("All apps");
  await shopping.click();
  await click("Add record");
  await expect(page.getByLabel("Store", { exact: true })).toBeVisible();
  await click("Cancel");
  await click("Edit app");
  await name.fill("Camping kit");
  await click("Save draft");
  await expect(page.getByText("Draft saved")).toBeVisible();
  await click("All apps");
  const pane = page.locator(".personal-apps");
  const review = page.getByRole("button", { name: /Review draft.*Camping kit.*Item.*Quantity/ });
  await expect(review).toBeVisible();
  await expect(desktop.getByRole("button", { name: /Review draft.*Camping kit/ })).toHaveCount(2);
  await expect(desktop.getByText(/Weekend kit/)).toHaveCount(0);
  await pane.evaluate((el) => (el.style.maxWidth = "340px"));
  await expect(pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await pane.evaluate((el) => (el.style.maxWidth = ""));
  await page.setViewportSize({ width: 320, height: 780 });
  await expect(pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await review.press("Enter");
  await expect(page.getByRole("heading", { name: "Camping kit" })).toBeVisible();
  await expect(pane.locator(".apps-schema:visible").getByText("Shelf")).toBeVisible();
  await click("All apps");
  await page.getByRole("button", { name: /Resume design.*Weekend kit/ }).press("Enter");
  await expect(name).toHaveValue("Weekend kit");
  await click("Reset changes");
  await click("Discard changes");
  await expect(name).toHaveValue("Camping kit");
  await click("All apps");
  await expect(inventory).toBeVisible();
  await expect(page.getByRole("button", { name: /Resume design/ })).toHaveCount(0);
  await page
    .getByRole("button", { name: /Review draft.*Camping kit.*Product.*Store/ })
    .press("Enter");
  await expect(page.getByRole("heading", { name: "Camping kit" })).toBeVisible();
  await expect(page.getByText(/Shelf/)).toHaveCount(0);
  await expect(pane.locator(".apps-schema:visible").getByText("Product")).toBeVisible();
});

test("All apps returns to the page with the unfinished design", async ({ workspace, page }) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await desktop.evaluate(async () => {
    for (let index = 0; index < 51; index++) {
      await window.tuki.remote.request({
        type: "apps",
        action: {
          type: "createDraft",
          name: "Collection " + index,
          layout: "list",
          fields: [{ id: "title", label: "Title", required: true, kind: { type: "text" } }],
        },
      });
    }
  });
  await apps(page).click();
  await button(page, "Next apps").click();
  await expect(button(page, "Previous apps")).toBeVisible();
  await page.getByRole("button", { name: /^Collection .*Unpublished draft/ }).click();
  await button(page, "Edit app").click();
  await page.getByLabel("App name").fill("Last collection");
  await button(page, "All apps").click();
  await expect(button(page, "Previous apps")).toBeVisible();
  await page.getByRole("button", { name: /Resume design.*Last collection/ }).press("Enter");
  await expect(page.getByLabel("App name")).toHaveValue("Last collection");
});

async function published(desktop: Page, page: Page) {
  await enable(desktop);
  await button(desktop, "New app").click();
  await desktop.getByRole("button", { name: /^Shopping/ }).click();
  await desktop.getByLabel("App name").fill("Travel kit");
  await button(desktop, "Save draft").click();
  await button(desktop, "Publish app").click();
  await button(desktop, "Add record").click();
  await product(desktop).fill("Trail mug");
  await button(desktop, "Save record").click();
  await expect(desktop.getByText("Trail mug")).toBeVisible();
  await openKit(page);
}
const product = (page: Page) => page.getByLabel("Product", { exact: true });
async function openKit(page: Page) {
  await apps(page).click();
  await page.getByRole("button", { name: /Travel kit.*Version/ }).click();
  await expect(button(page, "Add record")).toBeEnabled();
}
async function cycle(other: Page, editing: Page) {
  await other.keyboard.press("Control+Comma");
  await other.getByRole("button", { name: "Lab", exact: true }).click();
  const toggle = other.getByRole("switch", { name: "Apps", exact: true });
  await toggle.click();
  await expect(apps(editing)).toHaveCount(0);
  await expect(editing.getByRole("dialog")).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toBeChecked();
  await other.keyboard.press("Escape");
  await openKit(editing);
  await openKit(other);
}
async function publishNext(page: Page) {
  await button(page, "Edit app").click();
  await page.getByLabel("App name").fill("Travel kit revised");
  await button(page, "Save draft").click();
  await button(page, "Publish app").click();
  await expect(page.getByText("Trail mug")).toBeVisible();
}
test("record edits stay in this window when another viewer disables Apps", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await published(desktop, page);
  await button(desktop, "Edit").click();
  await product(desktop).fill("Camp mug");
  await desktop.getByLabel("Price (USD)").fill("12.");
  await desktop.getByRole("combobox", { name: "Artwork" }).selectOption("Coffee");
  await cycle(page, desktop);
  await expect(page.getByText(/Unsaved record/)).toHaveCount(0);
  await button(desktop, "Gallery").click();
  await button(desktop, "Edit").click();
  await expect(product(desktop)).toHaveValue("Trail mug");
  await button(desktop, "Cancel").click();
  await button(desktop, "Table").click();
  await button(desktop, "Edit").click();
  await expect(product(desktop)).toHaveValue("Camp mug");
  await expect(desktop.getByLabel("Price (USD)")).toHaveValue("12.");
  await expect(desktop.getByRole("combobox", { name: "Artwork" })).toHaveValue("Coffee");
  await desktop.keyboard.press("Escape");
  await button(desktop, "Keep editing").click();
  await desktop.getByLabel("Price (USD)").fill("12.50");
  await button(desktop, "Save record").click();
  await expect(page.getByText("Camp mug")).toBeVisible();
  await expect(desktop.getByText(/Unsaved record/)).toHaveCount(0);
  await button(page, "Add record").click();
  await product(page).fill("Travel flask");
  await cycle(desktop, page);
  await button(desktop, "Add record").click();
  await expect(product(desktop)).toHaveValue("");
  await button(desktop, "Cancel").click();
  await button(page, "Add record").click();
  await expect(product(page)).toHaveValue("Travel flask");
  await button(page, "Cancel").click();
  await button(page, "Discard changes").click();
  await workspace.close();
  const reopened = await workspace.open(peer);
  await openKit(reopened);
  await expect(reopened.getByText("USD 12.50")).toBeVisible();
  await expect(reopened.getByText("Travel flask")).toHaveCount(0);
});

test("Open latest keeps edits to hidden fields separate across publication and restore", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await published(desktop, page);
  await button(page, "Edit").click();
  await page.getByRole("textbox", { name: "Store", exact: true }).fill("North");
  await button(page, "Save record").click();
  await expect(desktop.getByText("North")).toBeVisible();
  await button(desktop, "Edit").click();
  await desktop.getByRole("textbox", { name: "Store", exact: true }).fill("West");
  await button(page, "Edit app").click();
  await page.getByLabel("Show Store").uncheck();
  await button(page, "Save draft").click();
  await button(page, "Publish app").click();
  await expect(page.getByText("Trail mug")).toBeVisible();
  const latest = button(desktop, "Open latest");
  await expect(latest).toBeVisible();
  await expect(button(desktop, "Save record")).toBeDisabled();
  await latest.click();
  const retained = desktop.locator("summary").filter({ hasText: /Unsaved record.*Trail mug/ });
  await expect(retained).toContainText("App version 1");
  await expect(retained).toContainText("Revision 2");
  await expect(retained).not.toContainText("North");
  await retained.click();
  await expect(desktop.getByRole("textbox", { name: "Store", exact: true })).toHaveValue("West");
  await button(desktop, "Discard record edits").click();
  await expect(desktop.getByRole("dialog")).not.toContainText("North");
  await button(desktop, "Keep editing").click();
  await expect(page.getByText(/Unsaved record/)).toHaveCount(0);
  await button(desktop, "Edit").click();
  await expect(desktop.getByRole("dialog").getByLabel("Store")).toHaveCount(0);
  await product(desktop).fill("Steel mug");
  await button(desktop, "Save record").click();
  await expect(page.getByText("Steel mug")).toBeVisible();
  await button(desktop, "Edit").click();
  await desktop.getByLabel("Price (USD)").fill("19.99");
  await button(page, "Edit app").click();
  await button(page, "History").click();
  await button(page, "Review version 1").click();
  await button(page, "Restore as new version").click();
  await expect(page.getByText("Restored as version 3")).toBeVisible();
  await latest.click();
  await expect(desktop.getByText("North", { exact: true })).toBeVisible();
  await expect(retained).toContainText("Store North");
  await expect(retained).toContainText("Trail mug");
  const original = (await retained.innerText()).match(/Row #[\da-f]+/)![0];
  await expect(
    desktop
      .getByRole("row")
      .filter({ hasText: "Steel mug" })
      .getByText(/^Row #.*Revision /),
  ).toContainText(original);
  const second = desktop.locator("summary").filter({ hasText: "App version 2" });
  await expect(second).toContainText(original);
  await expect(second).toContainText("Steel mug");
  await expect(second).not.toContainText("North");
  await button(desktop, "Edit").click();
  await expect(
    desktop.getByRole("dialog").getByRole("textbox", { name: "Store", exact: true }),
  ).toHaveValue("North");
  await button(desktop, "Cancel").click();
  await retained.click();
  await button(desktop, "Discard record edits").click();
  await expect(desktop.getByRole("dialog")).toContainText(original);
  await expect(desktop.getByRole("dialog")).toContainText("App version 1");
  await button(desktop, "Discard changes").click();
  await expect(retained).toHaveCount(0);
  await second.click();
  await expect(desktop.getByRole("textbox", { name: "Price (USD)" })).toHaveValue("19.99");
  await button(desktop, "Discard record edits").click();
  await button(desktop, "Discard changes").click();
  await workspace.close();
  const reopened = await workspace.open(peer);
  await openKit(reopened);
  await expect(reopened.getByText("Steel mug")).toBeVisible();
  await expect(reopened.getByText("North", { exact: true })).toBeVisible();
});

test("a stale design remains available to copy without authorizing a stale save", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await published(desktop, page);
  await button(desktop, "Edit app").click();
  await desktop.getByLabel("App name").fill("Travel kit local");
  await publishNext(page);
  await expect(button(desktop, "Open latest")).toBeVisible();
  await expect(desktop.getByText(/New app.*Travel kit local/)).toHaveCount(0);
  await expect(button(desktop, "Save draft")).toBeDisabled();
  await button(desktop, "Open latest").click();
  await expect(desktop.getByLabel("App name")).toHaveValue("Travel kit revised");
  await expect(desktop.getByLabel("Unsaved design")).toHaveValue(/Travel kit local/);
  await expect(button(desktop, "Save draft")).toBeDisabled();
  await expect(button(desktop, "Publish app")).toHaveCount(0);
  await button(desktop, "All apps").click();
  await desktop.getByRole("button", { name: /Resume design.*Travel kit local/ }).click();
  await expect(desktop.getByLabel("App name")).toHaveValue("Travel kit revised");
  await expect(desktop.getByLabel("Unsaved design")).toHaveValue(/Travel kit local/);
  await expect(button(desktop, "Save draft")).toBeDisabled();
  await button(desktop, "Reset changes").click();
  await button(desktop, "Keep editing").click();
  await expect(desktop.getByLabel("Unsaved design")).toHaveValue(/Travel kit local/);
  await button(desktop, "Reset changes").click();
  await button(desktop, "Discard changes").click();
  await expect(desktop.getByLabel("App name")).toBeEnabled();
  await expect(desktop.getByLabel("Unsaved design")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Travel kit revised" })).toBeVisible();
});

test("discard identifies one of several unsaved prices for same-name records", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await published(desktop, page);
  const row = (viewer: Page, store: string) => viewer.getByRole("row").filter({ hasText: store });
  for (const [store, price] of [
    ["North", "12.90"],
    ["South", "14.39"],
  ] as const) {
    await button(desktop, store === "North" ? "Edit" : "Add record").click();
    await product(desktop).fill("Trail mug");
    await desktop.getByRole("textbox", { name: "Store", exact: true }).fill(store);
    await desktop.getByLabel("Price (USD)").fill(price);
    await button(desktop, "Save record").click();
    await expect(row(page, store)).toContainText(price);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [store, price] of [
    ["North", "19.99"],
    ["South", "19.99"],
    ["North", "25.40"],
  ] as const) {
    await row(page, store).getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Price (USD)").fill(price);
    await row(desktop, store).getByRole("button", { name: "Favorite" }).click();
    await expect(button(page, "Save record")).toBeDisabled();
    await button(page, "Keep edits and close").click();
  }
  const copies = page.locator("details").filter({ hasText: "Unsaved record" });
  await expect(copies).toHaveCount(3);
  await expect(desktop.getByText(/Unsaved record/)).toHaveCount(0);
  const north = copies.filter({ hasText: "Store North" });
  const south = copies.filter({ hasText: "Store South" });
  await expect(north).toHaveCount(2);
  const first = north.filter({ hasText: "Revision 2" });
  const latest = north.filter({ hasText: "Revision 3" });
  const reference = async (store: string) => {
    const marker = row(page, store).getByText(/^Row #.*Revision /);
    await expect(marker).toBeVisible();
    await expect(row(page, store).locator(".apps-pick")).toHaveAttribute(
      "title",
      (await marker.getAttribute("title"))!,
    );
    return (await marker.innerText()).match(/Row #[\da-f]+/)![0];
  };
  const northId = await reference("North");
  const southId = await reference("South");
  expect(northId).not.toBe(southId);
  await expect(first.locator("summary")).toContainText(northId);
  await expect(latest.locator("summary")).toContainText(northId);
  await expect(south.locator("summary")).toContainText(southId);
  await first.locator("summary").click();
  await expect(first.getByRole("textbox")).toHaveValue("19.99");
  await button(page, "Discard record edits").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Store North");
  await expect(dialog).toContainText(northId);
  await expect(dialog).toContainText("Revision 2");
  await expect(dialog).toContainText("App version 1");
  await button(page, "Keep editing").click();
  await expect(copies).toHaveCount(3);
  await expect(row(desktop, "North")).toContainText("USD 12.90");
  await expect(row(desktop, "South")).toContainText("USD 14.39");
  await expect(first.getByRole("textbox")).toHaveValue("19.99");
  await button(page, "Discard record edits").click();
  await button(page, "Discard changes").click();
  await expect(first).toHaveCount(0);
  await expect(copies).toHaveCount(2);
  await latest.locator("summary").click();
  await expect(latest.getByRole("textbox")).toHaveValue("25.40");
  await south.locator("summary").click();
  await expect(south.getByRole("textbox")).toHaveValue("19.99");
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, "App chat").click();
  await expect(south.locator("summary")).toBeVisible();
  const pane = page.locator(".apps-main");
  await expect(pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await workspace.close();
  const reopened = await workspace.open(peer);
  await openKit(reopened);
  await expect(row(reopened, "North")).toContainText("USD 12.90");
  await expect(row(reopened, "South")).toContainText("USD 14.39");
});

test("a removed record leaves copyable changes and cannot update its replacement", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await published(desktop, page);
  await page.setViewportSize({ width: 320, height: 780 });
  await button(page, "Edit").click();
  await product(page).fill("Never saved");
  await button(desktop, "Move to bin").click();
  await expect(button(page, "Save record")).toBeDisabled();
  await button(page, "Keep edits and close").click();
  const retained = page.locator("summary").filter({ hasText: /Unsaved record.*Trail mug/ });
  await expect(retained).toContainText("Not on this page");
  const original = (await retained.innerText()).match(/Row #[\da-f]+/)![0];
  await retained.click();
  await expect(page.getByRole("textbox", { name: "Product" })).toHaveValue("Never saved");
  const pane = page.locator(".personal-apps");
  await expect(pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
  await button(desktop, "Add record").click();
  await product(desktop).fill("Trail mug");
  await button(desktop, "Save record").click();
  const mug = page.getByRole("row").filter({ hasText: "Trail mug" });
  await expect(mug).toBeVisible();
  await expect(mug).not.toContainText(original);
  await expect(retained).toContainText("Not on this page");
  await button(page, "Bin").click();
  await expect(mug.getByText(/^Row #.*Revision /)).toContainText(original);
  await expect(retained).toContainText("In bin");
  await button(page, "Back to records").click();
  await button(page, "Edit").click();
  await expect(product(page)).toHaveValue("Trail mug");
  await button(page, "Cancel").click();
  await retained.click();
  await button(page, "Discard record edits").click();
  await button(page, "Discard changes").click();
  await expect(retained).toHaveCount(0);
  await expect(desktop.getByText("Never saved")).toHaveCount(0);
});

test("a delayed create reply cannot clear newer input or replay the record", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await published(desktop, page);
  const held = await page.evaluateHandle(() => {
    const remote = window.tuki.remote;
    const request = remote.request;
    const release = Promise.withResolvers<void>();
    let count = 0;
    remote.request = async (command) => {
      const result = await request(command);
      if (
        command.type === "apps" &&
        command.action.type === "records" &&
        command.action.change.type === "create"
      ) {
        count++;
        await release.promise;
      }
      return result;
    };
    return { resume: () => release.resolve(), count: () => count };
  });
  await button(page, "Add record").click();
  await product(page).fill("First flask");
  await button(page, "Save record").click();
  await expect(desktop.getByText("First flask")).toBeVisible();
  await cycle(desktop, page);
  await button(page, "Add record").click();
  await expect(product(page)).toHaveValue("First flask");
  await expect(button(page, "Save record")).toBeDisabled();
  await product(page).fill("Second flask");
  await expect(button(page, "Save record")).toBeDisabled();
  await held.evaluate((g) => g.resume());
  await expect(button(page, "Save record")).toBeEnabled();
  await cycle(desktop, page);
  await button(page, "Add record").click();
  await expect(product(page)).toHaveValue("Second flask");
  await expect(desktop.getByText("First flask")).toHaveCount(1);
  await expect(desktop.getByText("Second flask")).toHaveCount(0);
  expect(await held.evaluate((g) => g.count())).toBe(1);
  await held.dispose();
  await button(page, "Cancel").click();
  await button(page, "Discard changes").click();
});

test("source previews stay private until import and repeated keys update one record", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await button(desktop, "New app").click();
  await desktop.getByRole("button", { name: /^Shopping/ }).click();
  await desktop.getByLabel("App name").fill("Field supplies");
  await button(desktop, "Save draft").click();
  await button(desktop, "Publish app").click();
  await apps(page).click();
  await page.getByRole("button", { name: /Field supplies.*Version 1/ }).click();
  const source = (p: Page) => p.getByRole("dialog", { name: "Data source" });
  const upload = async (p: Page, price: number) => {
    await source(p)
      .locator('input[type="file"]')
      .setInputFiles({
        name: "offers.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify([{ id: "mug", product: "Trail mug", price }])),
      });
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, "Data source").click();
  const kind = source(page).getByRole("combobox", { name: "Source", exact: true });
  await expect(kind).toBeVisible();
  await kind.selectOption("feed");
  const refresh = source(page).getByRole("combobox", { name: "Refresh" });
  await expect(refresh).toHaveValue("manual");
  await refresh.selectOption("daily");
  await source(page).getByLabel("Feed address").fill("https://127.0.0.1/offers.json");
  await button(page, "Preview changes").click();
  await expect(source(page).getByRole("alert")).toContainText("public HTTPS");
  await kind.selectOption("file");
  await upload(page, 1295);
  await source(page).getByLabel(/Price/).fill("price");
  await button(page, "Preview changes").click();
  await expect(source(page)).toContainText("Add · mug");
  await expect(source(page)).toContainText("USD 12.95");
  expect(await source(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(desktop.getByText("No records yet")).toBeVisible();
  await button(page, "Import now").click();
  await expect(source(page).getByRole("status")).toContainText("1 added");
  await button(page, "Close data source").click();
  await expect(desktop.getByText("USD 12.95")).toBeVisible();
  await button(desktop, "Data source").click();
  await upload(desktop, 1050);
  await expect(source(desktop).getByLabel(/Price/)).toHaveValue("price");
  await button(desktop, "Preview changes").click();
  await expect(source(desktop)).toContainText("Update · mug");
  await expect(source(desktop)).toContainText("USD 12.95 → USD 10.50");
  await button(desktop, "Import now").click();
  await expect(source(desktop).getByRole("status")).toContainText("1 updated");
  await expect(page.getByText("USD 10.50")).toBeVisible();
  await button(desktop, "Disconnect source").click();
  await button(desktop, "Confirm disconnect").click();
  await expect(source(desktop).getByRole("status")).toContainText("Disconnected");
  await button(desktop, "Close data source").click();
  await expect(desktop.getByText("Trail mug")).toHaveCount(1);
  await expect(desktop.getByText("USD 10.50")).toBeVisible();
});
