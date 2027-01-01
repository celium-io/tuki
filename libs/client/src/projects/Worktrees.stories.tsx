import { expect, fn, within } from "storybook/test";
import type { WorkspaceCommand, WorktreeList } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { localCapabilities } from "../platform/platform";
import { usePreferences } from "../preferences/store";
import { BranchFields } from "./BranchFields";
import { Worktrees } from "./Worktrees";
import type { Thread } from "../model/model";

const root = "D:/projects/shop";
const thread: Thread = {
  id: "t1",
  workspace: root,
  provider: "claude",
  updated: Date.now(),
  draft: "",
  title: "Review",
};
const base = { name: "refs/remotes/origin/main", commit: "a".repeat(40) };
const current = {
  path: root,
  head: "b".repeat(40),
  branch: "main",
  locked: false,
  current: true,
  missing: false,
  inUse: true,
  managed: false,
};
const other = {
  ...current,
  path: "D:/projects/trails-search",
  branch: "feature/search",
  current: false,
  inUse: false,
  managed: true,
};
const list: WorktreeList = {
  bases: [{ name: "HEAD", commit: current.head }, base],
  checkouts: [
    current,
    other,
    {
      ...other,
      path: "D:/projects/trails-cart",
      branch: "cart",
      inUse: true,
      removalBlocker: "A thread still uses this checkout. Check archived threads too.",
    },
  ],
  canMoveDraft: true,
};
let checkouts = list.checkouts;
const request = fn(async (command: WorkspaceCommand) => {
  if (command.type === "worktrees") return { ...list, checkouts };
  if (command.type === "removeWorktree")
    checkouts = checkouts.filter((checkout) => checkout.path !== command.target.path);
});
const meta = preview.meta({
  title: "Workspace/Worktrees",
  component: Worktrees,
  decorators: [
    (Story) => (
      <div style={{ height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
  args: { thread, close: fn() },
  beforeEach() {
    const previous = window.tuki;
    checkouts = list.checkouts;
    request.mockReset();
    Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
});

export const Loading = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async () => {
    const dialog = within(document.body);
    await expect(await dialog.findByRole("status")).toHaveTextContent("Reading branches…");
    await expect(dialog.queryByLabelText("New branch")).toBeNull();
    await expect(dialog.getByRole("button", { name: "Close worktrees" })).toBeEnabled();
  },
});

export const InitialCommitRequired = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({ ...list, bases: [], checkouts: [current] });
  },
  play: async () => {
    const dialog = within(document.body);
    await expect(
      await dialog.findByText("Make an initial commit before creating a worktree."),
    ).toBeVisible();
    await expect(dialog.getByText("Current")).toBeVisible();
    await expect(dialog.queryByRole("button", { name: "Create worktree" })).toBeNull();
  },
});

export const StaleProposal = meta.story({
  args: {
    thread: { ...thread, worktreeProposal: { branch: "agent/search", base: "origin/deleted" } },
  },
  beforeEach() {
    request.mockResolvedValueOnce({ ...list, canMoveDraft: false });
  },
  play: async ({ args, mount, userEvent }) => {
    const setRef = fn();
    const fields = await mount(
      <BranchFields
        branch="agent/search"
        setBranch={fn()}
        bases={[base]}
        selected=""
        setRef={setRef}
      />,
    );
    const start = fields.getByLabelText("Start from");
    await expect(start).toHaveValue("");
    await expect(setRef).not.toHaveBeenCalled();
    await userEvent.selectOptions(
      start,
      fields.getByRole("option", { name: /Remote · origin\/main/ }),
    );
    await expect(setRef).toHaveBeenCalledWith(base.name);

    await mount(<Worktrees {...args} />);
    const dialog = within(document.body);
    const ref = await dialog.findByLabelText("Start from");
    await expect(ref).toHaveValue("");
    await expect(ref).toHaveDisplayValue("Requested branch unavailable. Choose another");
    const create = dialog.getByRole("button", { name: "Create worktree" });
    await expect(create).toBeDisabled();
    await userEvent.selectOptions(ref, base.name);
    await expect(dialog.getByRole("alert")).toHaveTextContent(
      "Clear the session setup and disconnect",
    );
    await expect(create).toBeDisabled();
    await expect(request).toHaveBeenCalledTimes(1);
  },
});

export const Isolate = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    const create = await dialog.findByRole("button", { name: "Create worktree" });
    await expect(create).toBeDisabled();
    await userEvent.type(dialog.getByLabelText("New branch"), "feature/cart");
    await userEvent.selectOptions(dialog.getByLabelText("Start from"), base.name);
    await userEvent.selectOptions(dialog.getByLabelText("Conversation"), "continue");
    await userEvent.click(create);
    await expect(request).toHaveBeenLastCalledWith({
      type: "createWorktree",
      threadId: thread.id,
      root,
      base,
      mode: "continue",
      branch: "feature/cart",
    });
  },
});

export const ProposedCheckout = meta.story({
  args: {
    thread: { ...thread, worktreeProposal: { branch: "agent/search", base: "origin/main" } },
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await expect(await dialog.findByLabelText("New branch")).toHaveValue("agent/search");
    await expect(dialog.getByLabelText("Start from")).toHaveValue(base.name);
    await expect(dialog.queryByLabelText("Conversation")).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Create worktree" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "createWorktree",
      threadId: thread.id,
      root,
      base,
      mode: "moveDraft",
      branch: "agent/search",
    });
  },
});

export const LocalChanges = meta.story({
  beforeEach() {
    checkouts = [
      current,
      {
        ...other,
        removalBlocker: "Uncommitted changes, untracked files or ignored files are present.",
      },
    ];
  },
  play: async () => {
    const dialog = within(document.body);
    await expect(await dialog.findByText(/Uncommitted changes/)).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Remove worktree " + other.path }),
    ).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "New thread in " + other.path })).toBeEnabled();
  },
});

export const RemovalConfirmation = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await userEvent.click(
      await dialog.findByRole("button", { name: "Remove worktree " + other.path }),
    );
    await expect(dialog.getByText("Remove this checkout?")).toBeVisible();
    await expect(dialog.getByText(other.path)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Remove checkout" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "removeWorktree" }),
    );
  },
});

export const ReviewRemoval = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await expect(
      await dialog.findByRole("button", { name: "Remove worktree D:/projects/trails-cart" }),
    ).toBeDisabled();
    await expect(dialog.getAllByText(/A thread still uses this checkout/)[0]).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Remove worktree " + other.path }));
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "removeWorktree" }),
    );
    await userEvent.click(dialog.getByRole("button", { name: "Remove checkout" }));
    await expect(request).toHaveBeenCalledWith({
      type: "removeWorktree",
      threadId: thread.id,
      root,
      target: other,
    });
    await expect(await dialog.findByText("D:/projects/trails-cart")).toBeVisible();
    await expect(dialog.queryByText(other.path)).toBeNull();
    await expect(dialog.getByText(root, { selector: "small" })).toBeVisible();
  },
});

export const RemovalFailed = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    const name = "Remove worktree " + other.path;
    await userEvent.click(await dialog.findByRole("button", { name }));
    await expect(dialog.getByText("Remove this checkout?")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect(request).toHaveBeenCalledTimes(1);
    await userEvent.click(dialog.getByRole("button", { name }));
    request.mockRejectedValueOnce(new Error("This checkout now has uncommitted changes."));
    await userEvent.click(dialog.getByRole("button", { name: "Remove checkout" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("uncommitted changes");
    await expect(dialog.getByText(other.path)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Remove checkout" })).toBeEnabled();
  },
});

const tracked = { id: "api", path: "D:/projects/api" };
export const TrackedCheckout = meta.story({
  args: { cleanup: fn() },
  beforeEach() {
    const { trackedRepositories } = usePreferences.getState();
    usePreferences.setState({ trackedRepositories: { [root]: [tracked] } });
    return () => usePreferences.setState({ trackedRepositories });
  },
  play: async ({ userEvent, args }) => {
    const dialog = within(document.body);
    await userEvent.selectOptions(await dialog.findByLabelText("Worktree repository"), tracked.id);
    await userEvent.click(
      await dialog.findByRole("button", { name: "Remove worktree " + other.path }),
    );
    await expect(request).toHaveBeenLastCalledWith({
      type: "worktrees",
      root: tracked.path,
      threadId: thread.id,
      trackedId: tracked.id,
    });
    await userEvent.click(dialog.getByRole("button", { name: "Review cleanup hooks" }));
    await expect(args.cleanup).toHaveBeenCalledWith({
      root: tracked.path,
      threadId: thread.id,
      trackedId: tracked.id,
      checkout: other,
      hook: "cleanup",
    });
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "removeWorktree" }),
    );
  },
});
