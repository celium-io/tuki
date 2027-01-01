import type { WorkspaceCommand } from "@tuki/protocol";
import { expect, fn, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { localCapabilities } from "../platform/platform";
import { GitSuggest } from "./GitSuggest";
import "./workspace.css";
import "./github.css";

const target = { threadId: "garden", trackedId: "trails" };
const suggestion = { kind: "commit", message: "Add the orchard trail" };
const request = fn(async (cmd: WorkspaceCommand) => {
  if (cmd.type === "reviewSuggestion")
    return {
      provider: "codex",
      model: "Example",
      revision: "reviewed",
      context: "+ Orchard trail",
    };
  if (cmd.type === "suggestGit") return suggestion;
  throw new Error("Unexpected command");
});

const meta = preview.meta({
  title: "Workspace/Git suggestions",
  component: GitSuggest,
  args: { target, kind: "commit", apply: fn() },
  beforeEach() {
    const previous = window.tuki;
    request.mockClear();
    Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
    return () => {
      window.tuki = previous;
    };
  },
});

export const Review = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Suggest" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByText("+ Orchard trail")).toBeVisible();
    await expect(request).toHaveBeenCalledExactlyOnceWith({ type: "reviewSuggestion", ...target });
    await expect(args.apply).not.toHaveBeenCalled();
    await expect(dialog.getByRole("button", { name: "Send to model" })).toBeEnabled();
  },
});

export const SuggestedText = meta.story({
  tags: ["phone"],
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Suggest" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(await dialog.findByRole("button", { name: "Send to model" }));
    await expect(await dialog.findByText(suggestion.message)).toBeVisible();
    await expect(request).toHaveBeenLastCalledWith({
      type: "suggestGit",
      ...target,
      kind: "commit",
      revision: "reviewed",
    });
    await expect(args.apply).not.toHaveBeenCalled();
    await expect(dialog.getByRole("button", { name: "Use suggestion" })).toBeEnabled();
  },
});
