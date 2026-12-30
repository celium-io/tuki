import { expect, type Page } from "@playwright/test";
import { appPeer, peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const apps = (page: Page) =>
  page.locator(".shortcuts").getByRole("button", { name: "Apps", exact: true });
async function enable(page: Page) {
  await page.keyboard.press("Control+Comma");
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
  await button(desktop, "Save record").click();
  await expect(desktop.getByRole("dialog").getByRole("alert")).toContainText("Record changed");
  await expect(desktop.getByLabel("Product", { exact: true })).toHaveValue("New mug");
  await button(desktop, "Cancel").click();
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
  await button(page, "Gallery").click();
  for (const title of ["Enamel mug", "Trail map", "Sun hat"]) {
    await button(page, "Add record").click();
    await page.getByLabel("Product", { exact: true }).fill(title);
    await button(page, "Save record").click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }
  await button(page, "Select Trail map for app chat").click();
  await button(page, "App chat").click();
  await expect(button(page, "Remove Trail map")).toBeVisible();
  await page.getByRole("button", { name: /Agent permissions/ }).click();
  await expect(page.getByRole("group", { name: "Agent permissions" })).toBeVisible();
  await page.getByRole("combobox", { name: "Access", exact: true }).selectOption("askFirst");
  await button(page, "Save permissions").click();
  await expect(button(page, "Agent permissions, Ask First")).toBeVisible();
  const message = page.getByLabel("Message app agent");
  await page.getByLabel("App model").selectOption("Detailed");
  await message.fill("How many items are in the kit?");
  await button(page, "Send app message").click();
  await expect(page.getByText(/There are 3 items in the kit/)).toBeVisible();
  await expect(button(page, "Remove Trail map")).toBeVisible();
  await message.fill("Both");
  await button(page, "Send app message").click();
  await expect(message).toHaveValue("");
  await message.fill("Newer question");
  await expect(page.getByText(/Request failed/)).toBeVisible();
  await expect(page.getByText("Both", { exact: true })).toBeVisible();
  await expect(message).toHaveValue("Newer question");
  await expect(button(page, "Remove Trail map")).toBeVisible();
  await message.fill("Mark this as a favorite");
  const expand = page.getByLabel("Allow changes across the app for this message");
  await expand.check();
  await message.fill("Mark only this as a favorite");
  await expect(expand).not.toBeChecked();
  await message.fill("Mark this as a favorite");
  await expand.check();
  await button(page, "Close app chat").click();
  await button(page, "App chat").click();
  await expect(message).toHaveValue("Mark this as a favorite");
  await expect(expand).not.toBeChecked();
  await page.getByLabel("App model").selectOption("Detailed");
  await button(page, "Send app message").click();
  await expect(button(page, "Approve changes")).toBeVisible();
  await expect(page.getByText(/I found the trail map/)).toBeVisible();
  await expect(button(page, "Remove Trail map")).toBeVisible();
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
