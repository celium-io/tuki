import { expect, type Page } from "@playwright/test";
import { basename } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const input = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const project = (page: Page) => page.locator(".center .crumb span");

for (const client of ["Electron", "web"]) {
  test(`${client} chooses a project before sending and leaves the original draft in place`, async ({
    workspace,
    page: web,
  }) => {
    const desktop = await workspace.open(peer);
    const [sender, observer] = client === "Electron" ? [desktop, web] : [web, desktop];
    const source = basename(workspace.dir);
    const destination = "Field notes";
    const picker = sender.locator(".welcome h1").getByRole("button");
    const menu = sender.getByRole("menu", { name: "New thread in project" });
    const choice = (name: string) => menu.getByRole("menuitemradio", { name, exact: true });
    const attachment = (page: Page) => button(page, "Remove attachment, outline.txt");

    await button(observer, "New project").click();
    await observer.getByRole("textbox", { name: "Project name" }).fill(destination);
    await button(observer, "Create project").click();
    await expect(project(observer)).toHaveText(destination);
    const root = await project(observer).getAttribute("title");
    if (!root) throw new Error("Missing project folder");
    await observer.evaluate(
      (root) => window.tuki.remote.request({ type: "setProjectProvider", root, provider: "codex" }),
      root,
    );

    await expect(picker).toHaveAccessibleName(source);
    await input(sender).fill("Keep this draft");
    await sender.locator('.composer input[type="file"]').setInputFiles({
      name: "outline.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Outline"),
    });
    await expect(attachment(sender)).toBeVisible();
    await picker.press("Enter");
    await expect(choice(source)).toHaveAttribute("aria-checked", "true");
    await expect(choice(destination)).toHaveAttribute("aria-checked", "false");
    await expect(menu).toHaveText(["No Project", source, destination].join(""));
    await sender.keyboard.press("Escape");
    await expect(picker).toBeFocused();
    await picker.click();
    await choice(source).click();
    await expect(menu).toBeHidden();
    await expect(input(sender)).toHaveValue("Keep this draft");
    await expect(attachment(sender)).toBeVisible();

    await picker.click();
    await choice("No Project").click();
    await expect(project(sender)).toHaveText("No Project");
    await expect(picker).toHaveAccessibleName("What’s on your mind?");
    await expect(input(sender)).toHaveValue("");
    await expect(attachment(sender)).toHaveCount(0);
    await picker.click();
    await expect(choice("No Project")).toHaveAttribute("aria-checked", "true");
    await choice(destination).click();
    await expect(project(sender)).toHaveAttribute("title", root);
    await expect(picker).toHaveAccessibleName(destination);
    await expect(sender.getByRole("button", { name: /^Select model, Codex/ })).toBeVisible();
    await input(sender).fill("Plan a walk");
    await input(sender).press("Enter");
    await expect(sender.locator(".message.agent .prose")).toHaveText("Received: Plan a walk");
    await expect(picker).toHaveCount(0);

    const projects = observer.getByRole("navigation", { name: "Projects" });
    const threads = (name: string) =>
      projects
        .locator("section")
        .filter({ has: button(observer, name) })
        .locator(".thread-name");
    await expect(threads(destination)).toHaveCount(2);
    await threads(destination).getByText("Plan a walk", { exact: true }).click();
    await expect(observer.locator(".center .crumb strong")).toHaveText("Plan a walk");
    await observer.reload();
    await expect(project(observer)).toHaveAttribute("title", root);
    await expect(observer.locator(".message.user .bubble")).toHaveText("Plan a walk");
    await expect(observer.locator(".welcome")).toHaveCount(0);
    await threads(source).click();
    await expect(project(observer)).toHaveAttribute("title", workspace.dir);
    await expect(input(observer)).toHaveValue("Keep this draft");
    await expect(attachment(observer)).toBeVisible();
    await expect(observer.locator(".message.user")).toHaveCount(0);
  });
}
