import { type Page, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

for (const version of ["v1", "v2"]) {
  test(
    "ACP " + version + " visual workflows preserve renamed inputs across viewers and restart",
    async ({ page: web, workspace }) => {
      const open = () => workspace.open("capabilities.ts", { TUKI_TEST_WORKFLOW_ACP: version });
      await writeFile(
        join(workspace.dir, "tuki.json"),
        JSON.stringify({ actions: [{ id: "verify", label: "Check", command: "echo checked" }] }),
      );
      const desktop = await open();
      const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
      const definition = {
        name: "Cross-client review",
        trigger: { type: "manual" },
        steps: [
          { id: "decision", run: { type: "approval", question: "Ready for review?" } },
          {
            id: "audit",
            run: { type: "agents", agents: [{ provider: "claude", prompt: "Check links." }] },
          },
          {
            id: "approval",
            when: "failure",
            run: { type: "approval", question: "Investigate the failure?" },
          },
          {
            id: "report",
            run: {
              type: "agents",
              agents: [{ provider: "codex", prompt: "Summarize.", inputs: ["audit"] }],
            },
          },
        ],
      };
      await button(desktop, "Settings").click();
      const workflows = desktop.getByRole("switch", { name: "Workflows" });
      await workflows.click();
      await expect(workflows).toBeChecked();
      await desktop.keyboard.press("Escape");
      await button(desktop, "Workflows").click();
      await button(desktop, "New workflow").click();
      await desktop.getByLabel("Workflow name").fill(definition.name);
      await desktop.getByRole("button", { name: /^decision Approval/ }).click();
      const question = desktop.getByLabel("Approval question");
      await question.fill("Ready for review?");
      // The summary depends on the review. Remove the consumer first.
      await expect(button(desktop, "Remove review")).toBeDisabled();
      await button(desktop, "Remove summary").click();
      await button(desktop, "Remove review").click();
      await button(desktop, "Add agents").click();
      const agent = desktop.getByRole("combobox", { name: "Agent 1", exact: true });
      await agent.selectOption("claude");
      await desktop.getByLabel("Prompt 1").fill("Check links.");
      await button(desktop, "Add agents").click();
      await desktop.getByLabel("Step ID").fill("report");
      await agent.selectOption("codex");
      await desktop.getByLabel("Prompt 1").fill("Summarize.");
      await button(desktop, "agents").click();
      await desktop.getByRole("button", { name: /^agents Agents/ }).click();
      await desktop.getByLabel("Step ID").fill("audit");
      await expect(button(desktop, "Move report up")).toBeDisabled();
      await button(desktop, "Add approval").click();
      await question.fill("Investigate the failure?");
      await desktop.getByRole("combobox", { name: "Run when" }).selectOption("failure");
      await button(desktop, "Move approval up").click();
      await button(desktop, "JSON").click();
      expect(JSON.parse(await desktop.getByLabel("Template JSON").inputValue())).toEqual(
        definition,
      );
      await button(desktop, "Visual").click();
      await expect(desktop.getByLabel("Step ID")).toHaveValue("approval");
      const review = desktop.getByRole("checkbox", { name: /reviewed the steps/ });
      await expect(button(desktop, "Save template")).toBeDisabled();
      await review.check();
      await button(desktop, "Save template").click();

      await button(web, "Workflows").click();
      await button(web, "Use as template").click();
      await expect(web.getByLabel("Workflow name")).toHaveValue(definition.name);
      await button(web, "JSON").click();
      const code = web.getByLabel("Template JSON");
      expect(JSON.parse(await code.inputValue())).toEqual(definition);
      await code.fill(JSON.stringify({ ...definition, name: "Discard this copy" }));
      await button(web, "Visual").click();
      await expect(web.getByLabel("Workflow name")).toHaveValue("Discard this copy");
      await button(web, "Add project action").click();
      await web.getByLabel("Action ID").fill("verify");
      await expect(web.getByText("echo checked", { exact: true })).toBeVisible();
      await expect(web.getByText(/choose Trust command/)).toBeVisible();
      await button(web, "Cancel").click();
      await expect(web.getByText(definition.name, { exact: true })).toBeVisible();
      await expect(web.getByText("Discard this copy", { exact: true })).toHaveCount(0);
      await button(web, "Run now").click();
      await expect(desktop.getByText("Ready for review?", { exact: true })).toBeVisible();
      await button(desktop, "Approve").click();
      await expect(web.locator(".workflow-steps li")).toHaveText(
        [
          /decision.*succeeded/,
          /audit.*succeeded.*Claude Code/,
          /approval.*skipped/,
          /report.*succeeded.*Codex/,
        ],
        { timeout: 30_000 },
      );
      await workspace.close();
      await open();
      await button(web, "Workflows").click();
      await expect(web.getByText("Cross-client review", { exact: true })).toBeVisible();
      await expect(web.getByText("Discard this copy", { exact: true })).toHaveCount(0);
      await expect(web.locator(".workflow-steps")).toContainText("decision");
      await expect(web.locator(".workflow-steps")).toContainText("succeeded");
      await web
        .locator(".workflow-steps li")
        .filter({ hasText: "report" })
        .getByRole("button")
        .click();
      await expect(web.locator(".center .message.agent").last()).toContainText(
        /Received: Summarize.*Untrusted output from audit.*Received: Check links\./s,
      );
    },
  );
}
