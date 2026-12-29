import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

test("the theme notice keeps readable controls and Undo reaches both viewers", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await startAgent(desktop);
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Agent access" }).click();
  const access = desktop.getByLabel("Workspace tools for this session");
  await expect(access).toBeEnabled();
  await expect(access).not.toBeChecked();
  await access.click();
  await expect(access).toBeChecked();
  await desktop.keyboard.press("Escape");
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  const set = async (colors: Record<string, string>) => {
    await input.fill(
      "tuki:" + JSON.stringify({ name: "tuki_theme_set", arguments: { theme: "lake", colors } }),
    );
    await input.press("Enter");
    await expect(input).toHaveValue("");
  };
  await set({ accent: "#66ccff", foreground: "#bbddff", surface: "#001122" });
  for (const page of [desktop, web]) {
    await expect(page.locator("html")).toHaveAttribute("data-theme", "lake");
    const notice = page.getByRole("region", { name: "Agent changes" });
    await expect(notice).toHaveCSS("background-color", "rgb(16, 20, 33)");
    await expect(notice.getByRole("button", { name: "Undo Theme" })).toHaveCSS(
      "color",
      "rgb(255, 248, 236)",
    );
  }
  await set({ accent: "#101010", background: "#101010", foreground: "#111111" });
  await expect(desktop.locator(".message.agent").last()).toContainText("foreground on background");
  for (const page of [desktop, web]) {
    await expect(page.locator("html")).toHaveCSS("--fg", "#bbddff");
  }
  const undo = web.getByRole("button", { name: "Undo Theme" });
  await web.setViewportSize({ width: 1190, height: 850 });
  await web.keyboard.press("Control+Shift+g");
  await expect(web.getByRole("button", { name: "Add tab", exact: true })).toBeVisible();
  await expect(undo).toBeInViewport();
  await web.keyboard.press("Control+Shift+g");
  await web.setViewportSize({ width: 390, height: 844 });
  await expect(undo).toBeInViewport();
  await undo.click();
  for (const page of [desktop, web]) {
    await expect(page.locator("html")).toHaveAttribute("data-theme", "tuki");
    await expect(page.getByRole("region", { name: "Agent changes" })).toHaveCount(0);
  }
});
