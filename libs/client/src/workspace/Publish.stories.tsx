import type { WorkspaceCommand } from "@tuki/protocol";
import { expect, fn, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { createHost, HostContext, type Host } from "../host/host";
import { localCapabilities } from "../platform/platform";
import { Publish } from "./Publish";
import "./workspace.css";
import "./github.css";

const target = { threadId: "garden", trackedId: "trails" };
const name = "Commit, push and open pull request";
const review = {
  branch: "orchard",
  base: "main",
  head: "a".repeat(40),
  snapshot: "staged",
  repo: "example/garden",
  unpublished: "",
};
const request = fn(async (cmd: WorkspaceCommand) => {
  if (cmd.type === "reviewPublish") return review;
  if (cmd.type === "reviewSuggestion")
    return { provider: "codex", model: "Example", revision: "reviewed", context: "+ Orchard" };
  if (cmd.type === "suggestGit")
    return { kind: "pull", title: "Update the orchard", body: "Plant" };
  if (cmd.type === "publish") throw new Error("Commit hook failed. Check tree names.");
  throw new Error("Unexpected command");
});
let host: Host;
const meta = preview.meta({
  title: "Workspace/Publish",
  component: Publish,
  args: {
    target,
    draftKey: "garden",
    message: "Plant trees",
    busy: false,
    complete: fn(),
    page: {
      type: "changes",
      branch: review.branch,
      snapshot: review.snapshot,
      changes: [{ path: "garden.txt", status: "A", revision: "staged" }],
    },
  },
  render: (args) => (
    <HostContext value={host}>
      <Publish {...args} />
    </HostContext>
  ),
  beforeEach() {
    const previous = window.tuki;
    request.mockClear();
    Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
    host = createHost("", () => window.tuki);
    return () => {
      host.lifetime.abort();
      window.tuki = previous;
    };
  },
});

export const HookFailure = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByText("garden.txt")).toBeVisible();
    const confirm = dialog.getByRole("button", { name });
    await expect(confirm).toBeDisabled();
    const title = dialog.getByRole("textbox", { name: "Title" });
    const body = dialog.getByRole("textbox", { name: "Description" });
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "reviewPublish",
      ...target,
      snapshot: review.snapshot,
    });
    await userEvent.type(title, "My draft");
    await userEvent.click(dialog.getByRole("button", { name: "Suggest" }));
    const suggestion = within(
      await within(document.body).findByRole("dialog", { name: "Suggest pull request text" }),
    );
    await expect(await suggestion.findByText("+ Orchard")).toBeVisible();
    await expect(request).toHaveBeenCalledTimes(2);
    await expect(request).toHaveBeenLastCalledWith({ type: "reviewSuggestion", ...target });
    await userEvent.click(suggestion.getByRole("button", { name: "Send to model" }));
    const apply = await suggestion.findByRole("button", { name: "Use suggestion" });
    await expect(request).toHaveBeenLastCalledWith({
      type: "suggestGit",
      ...target,
      kind: "pull",
      revision: "reviewed",
    });
    await expect(title).toHaveValue("My draft");
    await expect(body).toHaveValue("");
    await userEvent.click(apply);
    await expect(title).toHaveValue("Update the orchard");
    await expect(body).toHaveValue("Plant");
    await userEvent.type(body, " trees");
    await userEvent.click(confirm);
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Check tree names");
    await expect(request).toHaveBeenCalledTimes(4);
    await expect(request).toHaveBeenLastCalledWith({
      type: "publish",
      ...target,
      job: expect.any(String),
      plan: {
        review,
        start: { step: "commit" },
        message: "Plant trees",
        title: "Update the orchard",
        body: "Plant trees",
        base: "main",
        draft: false,
      },
    });
    await expect(dialog.getByRole("textbox", { name: "Commit message" })).toHaveValue(
      "Plant trees",
    );
    await expect(title).toHaveValue("Update the orchard");
    await expect(body).toHaveValue("Plant trees");
    await expect(confirm).toBeEnabled();
    await expect(args.complete).not.toHaveBeenCalled();
  },
});
