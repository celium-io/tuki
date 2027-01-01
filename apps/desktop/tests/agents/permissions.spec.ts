import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startAgent } from "../../../../e2e/fixtures/scripted-workspace.ts";

test("a credential can be shared once without entering the transcript or the draft", async ({
  desktop: { page, button, prompt, send },
}) => {
  await startAgent(page);
  await page.getByRole("button", { name: "Open thread sidebar" }).click();
  const tools = page.getByLabel("Workspace tools for this session");
  await expect(tools).not.toBeChecked();
  await tools.click();
  await expect(tools).toBeChecked();
  await page.getByRole("button", { name: "Close thread sidebar" }).click();
  await send(
    "tuki:" +
      JSON.stringify({
        name: "request_secret",
        arguments: { label: "Private token", reason: "Authenticate the test command" },
      }),
  );
  const input = page.getByLabel("Private token", { exact: true });
  await expect(input).toHaveAttribute("type", "password");
  const fixture = crypto.randomUUID();
  await input.fill(fixture);
  await button("Share once").click();
  await expect(input).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Approval required" })).toContainText(
    "POST with Bearer [credential hidden]",
  );
  await expect(page.locator("body")).not.toContainText("tuki_secret_");
  await button("Allow once").click();
  await expect(page.locator(".message.agent").last()).toContainText('"reused":401');
  await expect(prompt()).toHaveValue("");
  await page.reload();
  await expect(page.locator(".message.agent").last()).toContainText('"reused":401');
  await expect(page.locator("body")).not.toContainText(fixture);
  await expect(page.locator("body")).not.toContainText("tuki_secret_");
  await page.getByRole("button", { name: "Open thread sidebar" }).click();
  await tools.click();
  await expect(tools).not.toBeChecked();
  await page.getByRole("button", { name: "Close thread sidebar" }).click();
});

test("ACP file and terminal operations require separate approvals", async ({
  desktop: { page, button, send, workspace },
}) => {
  await send("host");
  for (const label of [
    "Replace project file",
    "Read project file",
    "Run command on this computer",
  ]) {
    await expect(page.getByText(label)).toBeVisible();
    if (label === "Read project file") {
      await expect(page.getByText(join(workspace, "acp.txt"), { exact: true })).toBeVisible();
    }
    await button("Allow once").click();
  }
  await expect(page.getByText("Client services verified")).toBeVisible();
});

test("automatic write refusals explain the reason in chat and to the agent", async ({
  desktop: { page, workspace, send, prompt },
}) => {
  const file = join(workspace, "notes.txt");
  const bytes = Buffer.from([0xe9]);
  writeFileSync(file, bytes);
  for (const [question, reason] of [
    ["review nested file", "The parent folder does not exist."],
    ["review existing file", "The existing file is not UTF-8 text."],
  ] as const) {
    await send(question);
    const explanation = "Tuki blocked the file write. " + reason;
    await expect(page.locator(".message.agent").last()).toContainText(
      "File response: " + explanation,
    );
    await expect(page.getByText(explanation, { exact: true })).toBeVisible();
    await expect(page.getByRole("group", { name: "Approval required" })).toHaveCount(0);
    await expect(prompt()).toHaveValue("");
  }
  expect(readFileSync(file)).toEqual(bytes);
  expect(existsSync(join(workspace, "drafts"))).toBe(false);
});

test("denying an ACP write leaves the workspace untouched", async ({
  desktop: { page, send, workspace },
}) => {
  await send("host");
  const approval = page.getByRole("group", { name: "Approval required" });
  const patch = approval.getByLabel("Proposed changes");
  await expect(patch).toContainText("Create acp.txt");
  await expect(patch).toContainText("+one");
  await expect(patch).toContainText("+two");
  const deny = approval.getByRole("button", { name: "Deny", exact: true });
  await approval.getByRole("button", { name: "Allow once" }).press("d");
  await expect(deny).toBeFocused();
  await deny.press("Enter");
  await expect(page.getByText("Write denied")).toBeVisible();
  expect(existsSync(join(workspace, "acp.txt"))).toBe(false);
});

test("ACP form fields preserve numbers and booleans", async ({
  desktop: { page, button, send },
}) => {
  await send("questions");
  await page.getByRole("textbox", { name: /^Count/ }).fill("7");
  await page.getByRole("combobox").selectOption("false");
  await button("Send answers").click();
  await expect(page.getByText("Answered accept 7 false")).toBeVisible();
});

test("structured file links, audio and documents reach ACP", async ({
  desktop: { page, button, prompt, send },
}) => {
  await page.locator('input[type="file"]').setInputFiles([
    { name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("hello") },
    { name: "sound.wav", mimeType: "audio/wav", buffer: Buffer.from("audio") },
  ]);
  // File selection returns before the server assigns the attachment IDs used by Send.
  await expect(button("Remove attachment, note.txt")).toBeVisible();
  await expect(button("Remove attachment, sound.wav")).toBeVisible();
  await send('context test @"index.html"');
  await expect(page.getByText("Blocks text,text,audio,resource_link")).toBeVisible();
  await expect(prompt()).toHaveValue("");
  await expect(page.getByRole("button", { name: /^Remove attachment,/ })).toHaveCount(0);
});
