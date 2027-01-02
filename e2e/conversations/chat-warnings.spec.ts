import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { peer } from "@tuki/testing/paths";

test("dismiss one chat warning, reopen the thread and restore it from Settings", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const warnings = [
    "Approvals changed from Full access to Read-only when the agent reconnected. Choose the mode again if you still want it.",
    "Ignored setting: computer_use.windows.always_allowed_app_ids",
    "Under-development features enabled: mcp_2026_07_28",
  ];
  const id = crypto.randomUUID();
  await desktop.evaluate(
    async ({ id, workspace, warnings }) => {
      const thread = {
        id,
        workspace,
        provider: "claude",
        title: "Field logs",
        updated: Date.now(),
      };
      const entries = warnings.map((text, position) => ({
        threadId: id,
        position,
        type: "notice",
        time: thread.updated,
        text,
      }));
      await window.tuki.remote.request({
        type: "importThread",
        data: { thread, entries, usage: [] },
      });
    },
    { id, workspace: workspace.dir, warnings },
  );
  const select = (page: typeof desktop) =>
    page.evaluate(
      (threadId) =>
        window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
      id,
    );
  await select(desktop);
  await select(web);
  const button = (name: string) => desktop.getByRole("button", { name, exact: true });
  const settings = button("Settings");
  const notices = desktop.locator(".notice");
  await expect(notices).toHaveText(warnings);
  await expect(settings).toHaveAccessibleDescription("3 unacknowledged warnings");
  await notices.nth(1).getByRole("button", { name: "Dismiss warning" }).press("Enter");
  await expect(notices).toHaveText([warnings[0]!, warnings[2]!]);
  await expect(settings).toHaveAccessibleDescription("2 unacknowledged warnings");
  await expect(notices.last().getByRole("button", { name: "Dismiss warning" })).toBeFocused();
  await expect(web.locator(".notice")).toHaveText(warnings);
  await desktop.evaluate(async (root) => {
    const threadId = await window.tuki.remote.request({
      type: "newThread",
      root,
      provider: null,
      draft: "Check the garden",
      parentId: null,
    });
    await window.tuki.remote.request({
      type: "thread",
      threadId,
      action: { type: "selectThread" },
    });
  }, workspace.dir);
  await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    "Check the garden",
  );
  await select(desktop);
  await expect(notices).toHaveText([warnings[0]!, warnings[2]!]);
  await desktop.reload();
  await expect(notices).toHaveText([warnings[0]!, warnings[2]!]);
  await settings.click();
  await button("Providers & accounts").click();
  const panel = desktop.getByRole("region", { name: "Chat warnings" });
  await expect(panel).toContainText(warnings[1]!);
  await panel.getByRole("button", { name: "Show in chat" }).click();
  await desktop.keyboard.press("Escape");
  await expect(notices).toHaveText(warnings);
  await expect(settings).toHaveAccessibleDescription("3 unacknowledged warnings");
});
