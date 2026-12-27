import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";
import { openThreadActions } from "../fixtures/desktop.ts";

test("a pending task survives archival and blocks deletion from another window", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare notes");
  await input.press("Enter");
  await expect(web.getByText("Received: Prepare notes", { exact: true })).toBeVisible();
  const board = web.getByRole("region", { name: "Project activity" });
  const activity = web.getByRole("button", { name: /Project activity in / }).first();
  await activity.click();
  await board.getByRole("button", { name: "Task", exact: true }).click();
  await web.getByLabel("Task title").fill("Review notes");
  await web.getByRole("button", { name: "Create task" }).click();
  const card = board.getByRole("button", { name: /Review notes/ });
  await expect(card).toContainText("Pending");
  await openThreadActions(desktop, "Prepare notes");
  await desktop.getByRole("menuitem", { name: "Archive" }).click();
  await expect(desktop.getByRole("dialog")).toContainText("1 unfinished");
  await desktop.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(board.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await expect(card).toContainText("Pending");
  let readings = 0;
  web.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload === "string" && payload.includes('"hostResources"')) readings++;
    });
  });
  await web.reload();
  await activity.click();
  await expect(card).toContainText("Pending");
  expect(readings).toBe(0);
  await board.getByRole("button", { name: "Restore", exact: true }).click();
  await expect.poll(() => readings).toBeGreaterThan(0);
  await openThreadActions(desktop, "Prepare notes");
  await desktop.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = desktop.getByRole("dialog");
  await expect(dialog).toContainText("1 unfinished");
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(card).toContainText("Pending");
});

test("the browser releases a single agent follow-up from the desktop", async ({
  workspace,
  page: web,
}) => {
  let offline = false;
  let drop = () => {};
  await web.routeWebSocket("**/client", (socket) => {
    if (offline) return void socket.close();
    socket.connectToServer();
    drop = () => void socket.close();
  });
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  async function send(text: string) {
    await expect(input).toHaveValue("");
    await input.fill(text);
    await input.press("Enter");
  }
  await send("Prepare review");
  await expect(web.getByText("Received: Prepare review", { exact: true })).toBeVisible();
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Agent access" }).click();
  await expect(desktop.getByRole("radio", { name: "On request" })).toBeChecked();
  await desktop.getByLabel("Workspace tools for this session").click();
  await expect(desktop.getByLabel("Workspace tools for this session")).toBeChecked();
  await desktop.keyboard.press("Escape");
  await send(
    "tuki:" +
      JSON.stringify({
        name: "tuki_thread_launch",
        arguments: { title: "Search report", message: "first" },
      }),
  );
  const receipt = desktop.locator(".message.agent").filter({ hasText: '"threadId"' }).first();
  await expect(receipt).toBeVisible();
  const threadId = (await receipt.innerText()).match(/"threadId"\s*:\s*"([^"]+)"/)?.[1];
  expect(threadId).toBeTruthy();
  await desktop.getByRole("button", { name: "Open thread sidebar", exact: true }).click();
  const tasks = desktop.getByRole("region", { name: "Delegated tasks" });
  await expect(tasks.getByRole("button", { name: /Search report.*Completed/ })).toBeVisible();
  await send(
    "tuki:" +
      JSON.stringify({ name: "tuki_thread_send", arguments: { threadId, message: "second" } }),
  );
  const review = { name: "Review message", exact: true };
  await expect(desktop.getByRole("button", review)).toBeVisible();
  await web.getByRole("button", { name: "Open thread sidebar", exact: true }).click();
  await web
    .getByRole("region", { name: "Delegated tasks" })
    .getByRole("button", { name: /Search report/ })
    .first()
    .click();
  await expect(web.getByText("Received: first", { exact: true })).toBeVisible();
  await expect(web.getByRole("button", review)).toHaveCount(0);
  await expect(web.getByText("Received: second", { exact: true })).toHaveCount(0);
  await web.keyboard.press("Control+Tab");
  await web.getByRole("button", review).click();
  const dialog = web.getByRole("dialog", { name: /Send to Search report/ });
  await expect(dialog.getByText("second", { exact: true })).toBeVisible();
  await web.keyboard.down("Control");
  await web.keyboard.press("Tab");
  const preview = web.getByRole("status", { name: "Recent threads", includeHidden: true });
  await expect(preview).toBeEmpty();
  await web.keyboard.up("Control");
  const approve = dialog.getByRole("button", { name: "Send once" });
  offline = true;
  drop();
  await expect(approve).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Decline" })).toBeDisabled();
  await expect(dialog).toContainText("Wait for reconnection");
  offline = false;
  await expect(approve).toBeEnabled();
  await expect(desktop.getByRole("button", review)).toBeVisible();
  await approve.click();
  await expect(desktop.getByRole("button", review)).toHaveCount(0);
  await expect(web.getByRole("button", review)).toHaveCount(0);
  await tasks
    .getByRole("button", { name: /Search report/ })
    .first()
    .click();
  await expect(desktop.getByText("Received: second", { exact: true })).toHaveCount(1);
});

test("a delegated model and live task stay visible to the parent while another viewer answers", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare review");
  await input.press("Enter");
  await expect(web.getByText("Received: Prepare review", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Agent access" }).click();
  const tools = desktop.getByLabel("Workspace tools for this session");
  await expect(tools).toBeEnabled();
  await expect(tools).not.toBeChecked();
  await tools.click();
  await expect(tools).toBeChecked();
  await desktop.keyboard.press("Escape");
  await input.fill(
    "tuki:" +
      JSON.stringify({
        name: "delegate_task",
        arguments: { start: true, model: "other", title: "Check routes", task: "approval" },
      }),
  );
  await input.press("Enter");
  for (const page of [desktop, web]) {
    await page.getByRole("button", { name: "Open thread sidebar", exact: true }).click();
    const tasks = page.getByRole("region", { name: "Delegated tasks" });
    await expect(
      tasks.getByRole("button", { name: /Check routes.*Needs attention.*other/ }),
    ).toBeVisible();
  }
  await web
    .getByRole("region", { name: "Delegated tasks" })
    .getByRole("button", { name: /Check routes/ })
    .click();
  await expect(web.getByRole("button", { name: "Select model, Claude Code, Other" })).toBeVisible();
  await web.getByRole("button", { name: "Allow once" }).click();
  await expect(
    desktop
      .getByRole("region", { name: "Delegated tasks" })
      .getByRole("button", { name: /Check routes.*Completed.*other/ }),
  ).toBeVisible();
});

test("project dependencies follow the selected run across desktop and browser", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare release");
  await input.press("Enter");
  await expect(web.getByText("Received: Prepare release", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Agent access" }).click();
  const tools = desktop.getByLabel("Workspace tools for this session");
  await expect(tools).toBeEnabled();
  await expect(tools).not.toBeChecked();
  await tools.click();
  await expect(tools).toBeChecked();
  await desktop.keyboard.press("Escape");
  await input.fill(
    "tuki:" +
      JSON.stringify({
        name: "delegate_tasks",
        arguments: {
          tasks: [
            { title: "Publish guide", task: "approval" },
            { title: "Verify routes", task: "approval" },
            { title: "Review links", task: "approval" },
          ],
        },
      }),
  );
  await input.press("Enter");
  const graph = (page: typeof web) => page.getByRole("dialog", { name: "Task dependencies" });
  for (const page of [desktop, web]) {
    await page.getByRole("button", { name: "Open thread sidebar", exact: true }).click();
    await page.getByRole("button", { name: "Dependencies", exact: true }).click();
    await expect(graph(page).getByText("Needs attention", { exact: false })).toHaveCount(3);
  }
  const manage = graph(desktop);
  const add = manage.getByRole("button", { name: /Add blocker for Publish guide/ });
  await add.click();
  await manage.getByRole("button", { name: "Cancel" }).click();
  await expect(manage.getByText(/Blocked by/)).toHaveCount(0);
  for (const [i, title] of ["Verify routes", "Review links"].entries()) {
    await add.click();
    const picker = manage.getByRole("combobox", { name: "Blocked by" });
    const value = await picker
      .getByRole("option", { name: new RegExp(title) })
      .getAttribute("value");
    await picker.selectOption(value!);
    await manage.getByRole("button", { name: "Add", exact: true }).click();
    await expect(graph(web).getByText("Blocked by " + (i + 1), { exact: false })).toBeVisible();
  }
  await graph(web)
    .getByRole("button", { name: /Remove blocker Verify routes/ })
    .click();
  await expect(manage.getByText(/Blocked by 1/)).toBeVisible();
  await expect(manage.getByRole("button", { name: /Remove blocker Review links/ })).toBeVisible();
  await expect(manage.getByRole("button", { name: /Remove blocker Verify routes/ })).toHaveCount(0);
  await manage.getByRole("button", { name: "Close dependencies" }).click();
  await desktop
    .getByRole("region", { name: "Delegated tasks" })
    .getByRole("button", { name: /Review links/ })
    .click();
  await desktop.getByRole("button", { name: "Allow once" }).click();
  await expect(graph(web).getByText(/Blockers cleared/)).toBeVisible();
  const open = desktop.getByRole("button", { name: "Open thread sidebar", exact: true });
  if (await open.isVisible()) await open.click();
  await desktop.getByRole("button", { name: "Dependencies", exact: true }).click();
  await expect(graph(desktop).getByText(/Blockers cleared/)).toBeVisible();
});

test("project activity shares manual work, status and the timeline across viewers", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review notes");
  await input.press("Enter");
  await expect(web.getByText("Received: Review notes", { exact: true })).toBeVisible();
  const board = (page: typeof web) => page.getByRole("region", { name: "Project activity" });
  async function show(page: typeof web) {
    await page
      .getByRole("button", { name: /Project activity in / })
      .first()
      .click();
    await expect(board(page).getByRole("button", { name: "Task", exact: true })).toBeEnabled();
  }
  for (const page of [web, desktop]) await show(page);
  await board(desktop).getByRole("button", { name: "Task", exact: true }).click();
  const add = desktop.getByRole("dialog", { name: "Add task" });
  await add.getByLabel("Task title").fill("Confirm screenshots");
  await add.getByRole("button", { name: "Create task" }).click();
  const card = (page: typeof web) =>
    board(page).getByRole("button", { name: /Confirm screenshots/ });
  await expect(card(web)).toContainText("Pending");
  await card(web).click();
  await web
    .getByRole("dialog", { name: "Confirm screenshots" })
    .getByRole("button", { name: "Completed" })
    .click();
  await expect(card(desktop)).toContainText("Completed");
  await board(desktop).getByRole("button", { name: "Timeline" }).click();
  await board(desktop).getByText("Host resources").click();
  await expect(board(desktop).getByRole("img", { name: "RAM utilization" })).toBeVisible();
  await web.reload();
  await show(web);
  await expect(card(web)).toContainText("Completed");
});
