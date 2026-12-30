import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { openThreadActions } from "../fixtures/desktop.ts";
import { peer } from "@tuki/testing/paths";

for (const label of ["Delete", "Archive"]) {
  test(
    label + " needs fresh review after another viewer finishes a turn",
    async ({ workspace, page }) => {
      let paused = false;
      const held: (() => void)[] = [];
      let saved = false;
      let rejected = false;
      await page.routeWebSocket("**/client", (socket) => {
        const server = socket.connectToServer();
        server.onMessage((frame) => {
          if (String(frame).includes("Close and review")) rejected = true;
          if (paused) {
            if (String(frame).includes("Protect this draft")) saved = true;
            held.push(() => socket.send(frame));
          } else socket.send(frame);
        });
      });
      const desktop = await workspace.open(peer);
      const message = desktop.getByRole("textbox", { name: "Message", exact: true });
      async function send(text: string) {
        await message.fill(text);
        await message.press("Enter");
        await expect(desktop.getByText("Received: " + text, { exact: true })).toBeVisible();
        await expect(message).toHaveValue("");
      }
      await send("Trail map");
      await expect(page.getByText("Received: Trail map", { exact: true })).toBeVisible();
      const target = await message.getAttribute("data-thread");
      await page
        .getByRole("button", { name: /^New thread in (?!No Project)/ })
        .first()
        .click();
      const neighbor = page.getByRole("textbox", { name: "Message", exact: true });
      await expect(neighbor).not.toHaveAttribute("data-thread", target!);
      await neighbor.fill("Neighbor notes");
      await expect(neighbor).toHaveValue("Neighbor notes");
      const neighborId = await neighbor.getAttribute("data-thread");
      const dialog = page.getByRole("dialog");
      const confirm = dialog.getByRole("button", { name: label, exact: true });
      async function review() {
        await openThreadActions(page, "Trail map");
        await page.getByRole("menuitem", { name: label, exact: true }).click();
        await expect(confirm).toBeEnabled();
      }
      await review();
      await send("New route");
      await expect(confirm).toBeDisabled();
      for (const width of [390, 620, 1280]) {
        await page.setViewportSize({ width, height: 720 });
        await expect(confirm).toBeInViewport();
        await expect(confirm).toBeDisabled();
        expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      }
      await expect(dialog.getByRole("alert")).toContainText("Close and review");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await review();
      paused = true;
      await message.fill("Protect this draft");
      await expect.poll(() => saved).toBe(true);
      await confirm.click();
      await expect.poll(() => rejected).toBe(true);
      paused = false;
      for (const release of held.splice(0)) release();
      await expect(dialog.getByRole("alert")).toContainText("Close and review");
      await expect(confirm).toBeDisabled();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await page.reload();
      await expect(neighbor).toHaveAttribute("data-thread", neighborId!);
      await expect(neighbor).toHaveValue("Neighbor notes");
      await expect(message).toHaveValue("Protect this draft");
      await expect(desktop.getByText("Received: New route", { exact: true })).toBeVisible();
      await review();
      await confirm.click();
      await expect(dialog).toHaveCount(0);
      if (label === "Archive") {
        await desktop.getByRole("button", { name: "Restore conversation" }).click();
        await expect(message).toHaveValue("Protect this draft");
        await expect(desktop.getByText("Received: New route", { exact: true })).toBeVisible();
      } else {
        await expect(desktop.getByText("Received: New route", { exact: true })).toBeHidden();
        await page.reload();
        await expect(neighbor).toHaveValue("Neighbor notes");
        await expect(page.getByRole("button", { name: "Actions for Trail map" })).toHaveCount(0);
      }
    },
  );
}
