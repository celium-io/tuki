import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("nested subthreads preserve drafts, navigate back and survive reload", async ({
  desktop: { page, button, prompt, threadAction },
}) => {
  await prompt().fill("parent draft");
  const path = page.getByRole("navigation", { name: "Thread path" });
  const rootName = await path.locator("strong").innerText();
  await threadAction("New subthread");
  await expect(prompt()).toHaveValue("");
  await prompt().fill("child draft");
  await page.reload();
  await expect(prompt()).toHaveValue("child draft");
  const childName = await path.locator("strong").innerText();
  await threadAction("New subthread");
  await expect(path.getByRole("button")).toHaveText([rootName, childName]);
  await expect(path.getByRole("button").last()).toHaveAccessibleName(
    "Open parent thread, " + childName,
  );
  await expect(prompt()).toHaveValue("");
  await button(/^Open parent thread, .+/).click();
  await expect(prompt()).toHaveValue("child draft");
  await button(/^Open parent thread, .+/).click();
  await expect(prompt()).toHaveValue("parent draft");
  await button("Open thread sidebar").click();
  const details = page.getByRole("region", { name: "Thread details" });
  await details.getByRole("button", { name: /Subthread/ }).click();
  await expect(prompt()).toHaveValue("child draft");
  await button("Open thread sidebar").click();
  await details.getByRole("button", { name: /Parent thread/ }).click();
  await expect(prompt()).toHaveValue("parent draft");
  await expect(details.getByRole("button", { name: /Subthread/ })).toBeVisible();
});

test("native fork has a separate session, agent updates and parent link", async ({
  desktop: { page, button, send, threadAction },
}) => {
  await send("parent question");
  await expect(page.getByText("Received: parent question")).toBeVisible();
  await threadAction("Fork agent session");
  await expect(page.getByRole("banner").getByText("Fork of parent question")).toBeVisible();
  await send("identify");
  await expect(page.getByText("Session fork-test-session")).toBeVisible();
  await expect(page.getByText("Subagent / Reviewer")).toBeVisible();
  await page.getByText("Reasoning", { exact: true }).click();
  await expect(page.getByText("Checking session")).toBeVisible();
  await button(/^Open parent thread, .+/).click();
  await expect(page.getByText("Received: parent question")).toBeVisible();
  await expect(page.getByText("Session fork-test-session")).toHaveCount(0);
});

test("an agent can propose a child task and the user can return its answer", async ({
  desktop: { page, button, prompt, send, threadAction },
}) => {
  await send("delegate");
  await expect(page.getByText("Draft ready")).toBeVisible();
  await prompt().fill("Original draft");
  await button("Review subthread draft / Review changes").click();
  await expect(prompt()).toHaveValue("Check project files");
  await prompt().press("Enter");
  await expect(page.getByText("Received: Check project files")).toBeVisible();
  await threadAction("Copy last answer to parent draft");
  await expect(prompt()).toHaveValue(
    "Original draft\n\nFrom Review changes\nReceived: Check project files",
  );
});

test("a native child can stream and stop independently", async ({
  desktop: { page, button, send },
}) => {
  await send("watch child");
  await page.getByText("Subagent / Worker").click();
  await expect(page.getByText("Worker progress")).toBeVisible();
  await button("Stop subagent").click();
  await expect(page.getByText("Worker cancelled")).toBeVisible();
});

test("ACP v1 offers only fork at a checkpoint and preserves the parent", async ({
  desktop: { page, button, prompt, send, threadAction },
}) => {
  await send("checkpoint");
  await expect(page.getByText("Later answer")).toBeVisible();
  await threadAction("Conversation checkpoints");
  await expect(button("Rewind here")).toHaveCount(0);
  await expect(page.getByRole("dialog")).not.toContainText("Rewind");
  await button("Fork here").click();
  await expect(button(/^Open parent thread, .+/)).toBeVisible();
  await expect(page.getByRole("banner").getByText("Fork of checkpoint")).toBeVisible();
  await send("identify");
  await expect(page.getByText("Session cur-1-test-session")).toBeVisible();
  await button(/^Open parent thread, .+/).click();
  await expect(page.getByText("Later answer")).toBeVisible();
  await expect(page.getByText("identify", { exact: true })).toHaveCount(0);
  await expect(prompt()).toHaveValue("");
});
