import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ hasTouch: true });

test("Allow answers only the requesting agent and never enables workspace tools", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(`${import.meta.dirname}/../fixtures/display.ts`, {
    TUKI_TEST_DELEGATION: "1",
  });
  await desktop.setViewportSize({ width: 1024, height: 768 });
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Ask a helper to review the first wave.");
  await input.press("Enter");
  const card = web.getByRole("group", { name: "Approval required" });
  await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
  const grant = desktop.getByRole("checkbox", { name: "Workspace tools for this session" });
  await expect(grant).toBeEnabled();
  await expect(grant).not.toBeChecked();
  for (const viewport of [
    { width: 390, height: 750 },
    { width: 568, height: 320 },
  ]) {
    await web.setViewportSize(viewport);
    await expect(
      card.getByText('Allow the tuki MCP server to run tool "delegate_tasks"?', { exact: true }),
    ).toBeInViewport();
    await expect(card.getByText(/didn’t include the tool arguments/)).toBeInViewport();
    await expect(card.getByText("Delegate tasks", { exact: true })).toHaveCount(0);
    await expect(card.getByText(/Workspace tools/)).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Allow once" })).toBeInViewport();
  }
  await web.setViewportSize({ width: 390, height: 750 });
  const details = card.getByText("Details", { exact: true });
  await details.focus();
  await details.press("Enter");
  await expect(card.locator("details pre")).toContainText('"toolCallId":"partial"');
  await details.press("Space");
  await expect(card.locator("details pre")).toBeHidden();
  await card.getByRole("button", { name: "Allow once" }).click();
  const notice = /Tuki blocked this request.*Thread details → Workspace tools/;
  for (const viewer of [desktop, web]) {
    await expect(viewer.getByText(notice)).toHaveCount(1);
    await expect(viewer.getByText("Delegate tasks", { exact: true })).toBeVisible();
    await expect(viewer.getByText(/Review levels/).first()).toBeVisible();
  }
  const warning = card.getByText(/Allowing this request won’t enable them/);
  await expect(warning).toBeVisible();
  await grant.click();
  await expect(grant).toBeChecked();
  await expect(warning).toHaveCount(0);
  await grant.click();
  await expect(grant).not.toBeChecked();
  await expect(warning).toBeVisible();
  await card.getByRole("button", { name: "Deny", exact: true }).click();
  for (const viewer of [desktop, web]) {
    await expect(viewer.getByText("Helper request declined.", { exact: true })).toHaveCount(1);
  }
  await expect(card).toHaveCount(0);
  await expect(grant).not.toBeChecked();
  await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
  await expect(desktop.locator(".thread-name")).toHaveText([/Ask a helper to review/]);
  await desktop.keyboard.press("Control+n");
  await expect(desktop.getByText(notice)).toHaveCount(0);
  await web.reload();
  await expect(web.getByText(notice)).toHaveCount(1);
  await expect(web.getByText("Helper request declined.", { exact: true })).toHaveCount(1);
  await expect(card).toHaveCount(0);
});

test("Replies only keeps a late terminal failure beside the next approval", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(`${import.meta.dirname}/../fixtures/display.ts`);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.focus();
  await input.press("Control+Shift+Semicolon");
  await input.press("Control+Shift+Semicolon");
  await expect(input).toBeFocused();
  await input.fill("Review changes");
  await input.press("Enter");
  const allow = desktop.getByRole("button", { name: "Allow once" });
  await allow.click();
  await expect(web.getByRole("button", { name: "Ran 2 commands" })).toBeVisible();
  await expect(desktop.locator(".command-group")).toHaveCount(0);
  await allow.click();
  await expect(
    desktop.locator(".tool").filter({ hasText: "echo Hello" }).getByText("Failed"),
  ).toBeVisible();
  await expect(desktop.getByRole("heading", { name: "Next steps" })).toBeVisible();
  await expect(allow).toBeEnabled();
  await expect(web.getByRole("button", { name: /Ran 3 commands/ })).toBeVisible();
  await desktop.keyboard.press("Control+f");
  const search = desktop.getByRole("searchbox", { name: "Find in thread" });
  await search.fill("echo forest");
  await expect(desktop.locator(".matched-detail")).toContainText("echo forest");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(desktop.getByText("echo forest")).toHaveCount(0);
  await expect(allow).toBeEnabled();
  await desktop.getByRole("button", { name: "No, keep planning" }).click();
  await expect(desktop.getByText("Plan declined", { exact: true })).toBeVisible();
  await expect(desktop.getByText("Preview HTML", { exact: true })).toBeVisible();
});

test("command, patch and plan approvals retain the action and the result", async ({
  workspace,
  page: web,
}) => {
  const held = Promise.withResolvers<() => void>();
  let hold = false;
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (hold && frame.includes("appendPlanComments")) {
        hold = false;
        held.resolve(() => server.send(frame));
      } else server.send(frame);
    });
    server.onMessage((frame) => socket.send(frame));
  });
  const desktop = await workspace.open(`${import.meta.dirname}/../fixtures/display.ts`);
  const progress = "I’ll review the results before updating the guide.";
  const unfinished = "The next step is";
  await web.setViewportSize({ width: 390, height: 750 });
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review changes");
  await input.press("Enter");
  for (const viewer of [desktop, web]) {
    const card = viewer.getByRole("group", { name: "Approval required" });
    await expect(card.getByText("echo Hello", { exact: true })).toBeVisible();
  }
  await desktop.getByRole("button", { name: "Allow once" }).click();
  for (const viewer of [desktop, web]) {
    const card = viewer.getByRole("group", { name: "Approval required" });
    await expect(card.getByRole("region", { name: "Proposed changes" })).toContainText("+new");
    await expect(card.getByText("modify src/guide.md", { exact: true })).toBeInViewport();
    await expect(card.getByText("+new", { exact: true }).first()).toBeInViewport();
    await card.getByText("Full patch").click();
    await expect(card.locator("details pre")).toContainText("diff --git");
    await card.getByText("Full patch").click();
    await expect(card.getByRole("button", { name: "Allow once" })).toBeInViewport({ ratio: 1 });
    await expect(viewer.getByText("echo Hello", { exact: true })).toHaveCount(1);
    await expect(viewer.locator(".tool-row")).toHaveCount(1);
    await expect(viewer.getByRole("button", { name: "Ran 2 commands" })).toBeVisible();
    await expect(viewer.getByRole("img", { name: "Exit code 0 · Tool in progress" })).toBeVisible();
    await expect(viewer.getByText("Run check", { exact: true })).toHaveCount(0);
    await expect(viewer.getByText(progress)).toHaveCount(0);
  }
  for (const viewport of [
    { width: 320, height: 800 },
    { width: 568, height: 320 },
  ]) {
    await web.setViewportSize(viewport);
    const card = web.getByRole("group", { name: "Approval required" });
    for (const name of [
      "Cancel request",
      "Allow once",
      "Always allow changes in this project",
      "Deny",
      "Deny with a note",
    ]) {
      const action = card.getByRole("button", { name, exact: true });
      await expect(action).toBeInViewport({ ratio: 1 });
      await expect(action.locator("kbd")).toBeInViewport({ ratio: 1 });
    }
  }
  await web.setViewportSize({ width: 390, height: 750 });
  await web.getByRole("button", { name: "Allow once" }).click();
  async function checkCommands(viewer: typeof web) {
    const group = viewer.getByRole("button", { name: "Ran 3 commands · 1 failed", exact: true });
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(group.locator("svg.danger")).toBeVisible();
    await expect(viewer.locator(".command-group")).toHaveCount(1);
    await expect(viewer.getByText("echo Hello", { exact: true })).toHaveCount(0);
    await expect(viewer.getByText(progress, { exact: true })).toBeVisible();
    await group.click();
    await expect(viewer.locator(".group-member .tool-title")).toHaveText([
      "echo river",
      "echo forest",
      "echo Hello",
    ]);
    await viewer.getByText("echo Hello", { exact: true }).click();
    await expect(viewer.getByText("Exit code 0 · Tool failed", { exact: true })).toBeVisible();
    await expect(viewer.getByText("Hello", { exact: true })).toBeVisible();
    await expect(viewer.getByText("Terminal term")).toHaveCount(0);
    await group.click();
  }
  for (const viewer of [desktop, web]) {
    await expect(viewer.getByRole("heading", { name: "Next steps" })).toBeVisible();
    await checkCommands(viewer);
    await expect(viewer.getByText(unfinished)).toHaveCount(0);
    await viewer.getByText("Update guide", { exact: true }).click();
    await expect(viewer.getByRole("region", { name: "Changes", exact: true })).toContainText(
      "-old",
    );
  }
  await web.getByRole("button", { name: "Comment on plan line 3" }).click();
  await web.getByRole("dialog").getByLabel("Comment").fill("Include the phone.");
  await web.getByRole("button", { name: "Add comment" }).click();
  await web.getByRole("button", { name: "Review comments (1)" }).click();
  await web.getByRole("button", { name: "Add to draft" }).click();
  await expect(input).toHaveValue("Plan line 3\n> 2. Test\nInclude the phone.");
  await expect(web.locator(".message.user")).toHaveCount(1);
  await web.getByRole("button", { name: "Comment on plan line 5" }).click();
  await expect(web.getByRole("dialog").getByText("Check **both** devices.")).toBeVisible();
  await web.getByRole("dialog").getByLabel("Comment").fill("Check offline too.");
  await web.getByRole("button", { name: "Add comment" }).click();
  await web.getByRole("button", { name: "Review comments (1)" }).click();
  hold = true;
  await web.getByRole("button", { name: "Add to draft" }).click();
  const release = await held.promise;
  await desktop.getByRole("button", { name: "No, keep planning" }).click();
  await expect(desktop.getByText("Plan declined", { exact: true })).toBeVisible();
  release();
  await expect(web.getByRole("dialog").getByRole("alert")).toContainText("plan changed");
  await expect(input).toHaveValue("Plan line 3\n> 2. Test\nInclude the phone.");
  await expect(web.getByRole("button", { name: "Add to draft" })).toBeDisabled();
  await web
    .getByRole("checkbox", { name: "Include the original steps from the earlier plan" })
    .check();
  await web.getByRole("button", { name: "Add to draft" }).click();
  await expect(input).toHaveValue(
    /Plan line 5\n> Check \*\*both\*\* devices\.\nCheck offline too\.$/,
  );
  const card = web.getByRole("group", { name: "Approval required" });
  await expect(card.getByText("Preview HTML", { exact: true })).toBeVisible();
  await expect(card.getByText("Build report", { exact: true })).toBeVisible();
  await expect(card.locator("h1")).toHaveCount(0);
  await card.getByText("Full input").click();
  await expect(card.locator("details pre").last()).toContainText("32 checks");
  await card.getByRole("button", { name: "Allow once" }).click();
  await expect(card.getByText("Review action", { exact: true })).toBeVisible();
  await expect(card.getByText("mcp__sample__publish", { exact: true })).toBeVisible();
  await expect(card.getByText("post", { exact: true })).toBeVisible();
  await expect(card.getByText("sample: publish", { exact: true })).toBeVisible();
  await expect(card.getByText("example.org", { exact: true })).toBeVisible();
  await expect(card.getByText(/"public": true/).first()).toBeVisible();
  await card.getByRole("button", { name: "Allow once" }).click();
  for (const viewer of [desktop, web]) {
    await expect(viewer.getByText("Stopped", { exact: true })).toBeVisible();
    await expect(viewer.locator(".message.agent p")).toHaveText([progress, unfinished]);
    await expect(viewer.getByText("Plan declined", { exact: true })).toBeVisible();
    await expect(viewer.getByRole("heading", { name: "Next steps" })).toBeVisible();
    await expect(viewer.getByText("Internal rejection details")).not.toBeVisible();
    await expect(viewer.getByRole("button", { name: "Comment on plan line 3" })).toBeVisible();
  }
  await web.reload();
  await checkCommands(web);
  await expect(web.locator(".message.agent p")).toHaveText([progress, unfinished]);
  await expect(web.getByText("Plan declined", { exact: true })).toBeVisible();
  await expect(web.getByRole("heading", { name: "Next steps" })).toBeVisible();
  await expect(web.getByRole("button", { name: "No, keep planning" })).toHaveCount(0);
  await web.getByText("Agent details", { exact: true }).click();
  await expect(web.locator(".declined-plan details")).toContainText("Internal rejection details");
  await web.getByRole("button", { name: "Comment on plan line 3" }).click();
  await expect(web.getByRole("dialog").getByText("2. Test")).toBeVisible();
  await web.getByRole("dialog").getByLabel("Comment").fill("Review saved plan.");
  await web.getByRole("button", { name: "Add comment" }).click();
  await web.getByRole("button", { name: "Review comments (1)" }).click();
  await web.getByRole("button", { name: "Add to draft" }).click();
  await expect(input).toHaveValue(/Plan line 3\n> 2. Test\nReview saved plan\.$/);
});
