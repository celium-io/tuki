import { expect, fn, within } from "storybook/test";
import type { RepositoryInfo, WorkspaceCommand } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { Repository } from "./Repository";
import "./workspace.css";

const root = "D:/projects/trails";
const address = "https://github.com/example/trails.git";
const info: RepositoryInfo = {
  branch: "main",
  head: "1234567890abcdef",
  snapshot: "reviewed",
  dirty: true,
  branches: ["main", "feature/sidebar"],
  tracking: ["origin/main"],
  remotes: [{ name: "origin", fetch: address, push: address }],
};
const request = fn(async (command: WorkspaceCommand) => {
  if (command.type !== "repository") return;
  if (command.action.type === "inspect") return info;
  if (command.action.type === "clone") return root + "/" + command.action.folder;
});
const meta = preview.meta({
  title: "Workspace/Repository",
  component: Repository,
  args: { root, busy: false, cloneOnly: false, changed: fn() },
  beforeEach() {
    const previous = window.tuki;
    request.mockReset();
    Object.assign(window, { tuki: { remote: { request } } });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
});

export const Loading = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByRole("status")).toHaveTextContent("Reading repository…");
    await expect(dialog.queryByRole("button", { name: "Push" })).toBeNull();
    await expect(dialog.getByRole("button", { name: "Close repository" })).toBeEnabled();
  },
});

export const NoRemotes = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({ ...info, remotes: [], tracking: [], head: null });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByText(/No commits/)).toBeVisible();
    await expect(dialog.getByText(/Add a remote in Remotes/)).toBeVisible();
    await expect(dialog.queryByRole("button", { name: "Fetch" })).toBeNull();
    await expect(dialog.getByRole("button", { name: "Remotes" })).toBeEnabled();
  },
});

export const InvalidCloneAddress = meta.story({
  args: { cloneOnly: true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Clone" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.type(dialog.getByLabelText("New folder in this project"), "example");
    const url = dialog.getByRole("textbox", { name: /Repository address/ });
    await userEvent.type(url, address);
    const clone = dialog.getByRole("button", { name: "Clone repository" });
    await expect(clone).toBeEnabled();
    await userEvent.type(url, "#main");
    await expect(dialog.getByRole("alert")).toHaveTextContent(
      "Remove credentials, query parameters and fragments",
    );
    await expect(clone).toBeDisabled();
    await expect(request).not.toHaveBeenCalled();
  },
});

export const FetchFailed = meta.story({
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(await dialog.findByRole("button", { name: "Fetch" }));
    request.mockRejectedValueOnce(new Error("The remote is unavailable."));
    await userEvent.click(dialog.getByRole("button", { name: "Confirm fetch" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("The remote is unavailable.");
    await expect(dialog.getByRole("button", { name: "Refresh" })).toBeEnabled();
    await expect(args.changed).not.toHaveBeenCalled();
    await expect(request).toHaveBeenLastCalledWith({
      type: "repository",
      root,
      action: {
        type: "update",
        snapshot: info.snapshot,
        operation: { type: "fetch", remote: "origin" },
      },
    });
  },
});

export const ReviewPush = meta.story({
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(await dialog.findByRole("button", { name: "Push" }));
    await expect(dialog.getByText(/Send main at 1234567890 to origin\/main/)).toHaveTextContent(
      address,
    );
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await expect(
      request.mock.calls.every(
        ([cmd]) => cmd.type === "repository" && cmd.action.type === "inspect",
      ),
    ).toBe(true);
    await userEvent.click(dialog.getByRole("button", { name: "Push" }));
    await userEvent.click(dialog.getByRole("button", { name: "Confirm push" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "repository",
      root,
      action: {
        type: "update",
        snapshot: "reviewed",
        operation: { type: "push", remote: "origin", job: expect.any(String) },
      },
    });
    await expect(args.changed).toHaveBeenCalledExactlyOnceWith(
      "Pushed the branch and set its upstream.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const reopened = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(await reopened.findByRole("button", { name: "Push" }));
    await expect(reopened.getByRole("button", { name: "Confirm push" })).toBeEnabled();
  },
});

export const LocalChanges = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Branches" }));
    await expect(await dialog.findByRole("button", { name: "Switch" })).toBeDisabled();
    await userEvent.type(dialog.getByLabelText("New branch name"), "feature/example");
    await expect(dialog.getByRole("button", { name: "Create and switch" })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Remotes" }));
    await expect(dialog.getByRole("button", { name: "Remove remote" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Add remote" })).toBeDisabled();
  },
});

export const CloneIntoFolder = meta.story({
  args: { cloneOnly: true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Clone" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByRole("button", { name: "Clone repository" })).toBeDisabled();
    await userEvent.type(dialog.getByRole("textbox", { name: /Repository address/ }), address);
    await userEvent.type(dialog.getByLabelText("New folder in this project"), "example");
    await userEvent.click(dialog.getByRole("button", { name: "Clone repository" }));
    await userEvent.click(dialog.getByRole("button", { name: "Confirm clone" }));
    await expect(await dialog.findByRole("button", { name: "Open project" })).toBeEnabled();
    await expect(request).toHaveBeenCalledWith({
      type: "repository",
      root,
      action: { type: "clone", url: address, folder: "example" },
    });
  },
});

export const FastForward = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({
      ...info,
      dirty: false,
      upstream: "origin/main",
      ahead: 0,
      behind: 3,
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByText(/3 behind/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Pull" })).toBeEnabled();
  },
});
