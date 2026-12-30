import { type Page, type Locator, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });
const checkbox = (dialog: Locator, name: string | RegExp) =>
  dialog.getByRole("checkbox", { name, exact: true });
const read = (file: string) => readFile(file, "utf8");

async function review(page: Page) {
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Context sharing", exact: true }).click();
  await button(page, "Review contexts").click();
  const dialog = page.getByRole("dialog", { name: "Context Unifier" });
  await expect(checkbox(dialog, "story-check · Global")).toBeVisible();
  return dialog;
}

for (const first of ["desktop", "web"]) {
  test(`Context Unifier from ${first} shares only approved items and stops from the other viewer`, async ({
    page: web,
    workspace,
  }) => {
    const root = await realpath(workspace.dir);
    const home = join(root, "Sample home");
    const claude = join(home, ".claude");
    const codex = join(home, ".codex");
    const skill = join(home, ".agents", "skills", "story-check");
    const neighbor = join(claude, "skills", "copy-edit");
    const memory = join(codex, "memories");
    const rules = join(claude, "CLAUDE.md");
    const original = "Keep headings short.\r\n";
    for (const path of [skill, neighbor, memory]) await mkdir(path, { recursive: true });
    await writeFile(join(skill, "SKILL.md"), "Review the story.");
    await writeFile(join(skill, "guide.md"), "Check the title.");
    await writeFile(join(neighbor, "SKILL.md"), "Keep this skill local.");
    await writeFile(rules, original);
    const summary = join(memory, "memory_summary.md");
    await writeFile(summary, "The sample project uses ink.");
    await writeFile(join(memory, "MEMORY.md"), "Unselected memory.");
    const desktop = await workspace.open("capabilities.ts", {
      HOME: home,
      USERPROFILE: home,
      CLAUDE_CONFIG_DIR: claude,
      CODEX_HOME: codex,
    });
    const [owner, other] = first === "desktop" ? [desktop, web] : [web, desktop];
    const library = join(root, "profile", "managed", "contexts");
    const linked = join(claude, "skills", "story-check");
    const instructions = join(codex, "AGENTS.md");
    const dialog = await review(owner);
    await button(dialog, "Preview memory_summary.md").click();
    await expect(dialog.locator("pre")).toHaveText("The sample project uses ink.");
    await checkbox(dialog, "story-check · Global").check();
    await button(dialog, "Close review").click();
    await expect(dialog).toHaveCount(0);
    expect(existsSync(library)).toBe(false);
    expect(existsSync(linked)).toBe(false);
    expect(existsSync(instructions)).toBe(false);
    expect(await read(rules)).toBe(original);

    await button(owner, "Review contexts").click();
    await expect(checkbox(dialog, "story-check · Global")).not.toBeChecked();
    await checkbox(dialog, "story-check · Global").check();
    await checkbox(dialog, "memory_summary.md · Global").check();
    await checkbox(dialog, "Automatic updates").uncheck();
    await button(dialog, "Enable and sync").click();
    await expect(button(dialog, "Stop syncing")).toBeEnabled();
    expect(await realpath(linked)).toBe(skill);
    expect(await realpath(join(library, "skills", "story-check"))).toBe(skill);
    expect(await read(join(linked, "guide.md"))).toBe("Check the title.");
    expect(await read(rules)).toContain(original);
    expect(await read(rules)).toContain(library);
    expect(await read(instructions)).toContain(library);
    const imports = join(library, "shared", "imports");
    const files = await readdir(imports);
    expect(files).toHaveLength(1);
    const copy = join(imports, files[0]!);
    expect(await read(copy)).toBe("The sample project uses ink.");

    await writeFile(summary, "The sample project uses paint.");
    const next = await review(other);
    await expect(checkbox(next, "Automatic updates")).not.toBeChecked();
    await expect(checkbox(next, "memory_summary.md · Global")).toBeChecked();
    await expect(checkbox(next, "MEMORY.md · Global")).not.toBeChecked();
    expect(await read(copy)).toBe("The sample project uses ink.");
    await button(next, "Sync now").click();
    await expect(next.getByRole("status")).toContainText("Sync complete");
    expect(await read(copy)).toBe("The sample project uses paint.");
    await button(next, "Stop syncing").click();
    await button(next, "Cancel").click();
    await expect(button(next, "Confirm stop")).toHaveCount(0);
    expect(await realpath(linked)).toBe(skill);
    await button(next, "Stop syncing").click();
    await button(next, "Confirm stop").click();
    await expect(button(next, "Enable and sync")).toBeEnabled();
    await button(dialog, "Refresh list").click();
    await expect(button(dialog, "Enable and sync")).toBeEnabled();
    expect(existsSync(linked)).toBe(false);
    expect(existsSync(instructions)).toBe(false);
    expect(await read(rules)).toBe(original);
    expect(await read(join(skill, "SKILL.md"))).toBe("Review the story.");
    expect(await read(join(neighbor, "SKILL.md"))).toBe("Keep this skill local.");
    expect(await read(copy)).toBe(await read(summary));
  });
}
