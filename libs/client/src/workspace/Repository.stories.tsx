import { Conflicts } from "./Conflicts";
import { expect, fn, waitFor, within } from "storybook/test";
import { HostContext, localHost } from "../host/host";
import { localCapabilities } from "../platform/platform";
import type { ConflictPreview, RepositoryInfo, WorkspaceCommand } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { BranchHistory } from "./BranchHistory";
import { ChangeScopes } from "./ChangeScopes";
import { TurnChanges } from "./TurnChanges";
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
  if (command.type === "codeCheckpoints") {
    if (command.action.type === "turn")
      return {
        changes: [{ path: "routes.txt", created: false, deleted: false }],
        undo: [],
        interrupted: false,
      };
    if (command.action.type === "compare")
      return {
        path: command.action.path,
        before: "Park\n",
        after: "Lake\n",
        beforeSize: 5,
        afterSize: 5,
        beforeMode: 0,
        afterMode: 0,
        binary: false,
        lineEndings: null,
      };
    return null;
  }
  if (command.type !== "repository") return;
  if (command.action.type === "inspect") return info;
  if (command.action.type === "conflictPreview") {
    const preview: ConflictPreview = {
      path: command.action.path,
      review: "binary-review",
      current: "00 01",
      incoming: "00 02",
      working: "00 01",
      binary: true,
    };
    return preview;
  }
  if (command.action.type === "history")
    return {
      commits: [
        {
          id: "ab457ca",
          subject: "Add the lake path",
          author: "River Lane",
          date: "2026-02-12T14:00:00Z",
        },
        {
          id: "cc9ab18",
          subject: "Mark the entrance",
          author: "Avery Park",
          date: "2026-02-10T10:02:00Z",
        },
      ],
      more: false,
      files: ["routes.txt", "map.png"],
      patch: command.action.path ? "@@ -1 +1 @@\n-Park\n+Park and lake" : null,
    };
  if (command.action.type === "clone") return root + "/" + command.action.folder;
});
const meta = preview.meta({
  title: "Workspace/Repository",
  component: Repository,
  args: { root, busy: false, cloneOnly: false, changed: fn() },
  beforeEach() {
    const previous = window.tuki;
    request.mockReset();
    Object.assign(window, { tuki: { remote: { request }, capabilities: localCapabilities } });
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
  play: async ({ args, mount, userEvent }) => {
    const report = fn();
    const previous = await mount(
      <HostContext.Provider value={{ ...localHost, report }}>
        <Repository {...args} target={{ threadId: "thread", id: "tracked" }} />
      </HostContext.Provider>,
    );
    request.mockResolvedValueOnce({ ...info, dirty: false, upstream: "origin/main" });
    await userEvent.click(previous.getByRole("button", { name: "Repository" }));
    const tracked = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(await tracked.findByRole("button", { name: "Pull" }));
    let reject!: (error: Error) => void;
    request.mockReturnValueOnce(
      new Promise<never>((_, fail) => {
        reject = fail;
      }),
    );
    await userEvent.click(tracked.getByRole("button", { name: "Confirm pull" }));
    const command = request.mock.calls.at(-1)?.[0];
    if (
      command?.type !== "repository" ||
      command.action.type !== "update" ||
      command.action.operation.type !== "pull"
    )
      throw new Error("Expected a pull");
    const { job } = command.action.operation;
    await expect(job).toEqual(expect.any(String));
    await userEvent.click(tracked.getByRole("button", { name: "Cancel Git operation" }));
    await expect(request).toHaveBeenLastCalledWith({ type: "cancelGit", job });
    const canvas = await mount(<Repository {...args} />);
    const partial = new Error("Git cancelled. Check the checkout before retrying.");
    reject(partial);
    await waitFor(() => expect(report).toHaveBeenCalledWith(partial));

    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    const fetch = await dialog.findByRole("button", { name: "Fetch" });
    request.mockRejectedValueOnce(new Error("The remote is unavailable."));
    await userEvent.click(fetch);
    await expect(await dialog.findByRole("alert")).toHaveTextContent("The remote is unavailable.");
    await expect(dialog.getByRole("button", { name: "Refresh" })).toBeEnabled();
    await expect(args.changed).not.toHaveBeenCalled();
    await expect(request).toHaveBeenCalledWith({
      type: "repository",
      root,
      action: {
        type: "update",
        snapshot: info.snapshot,
        operation: { type: "fetch", remote: "origin", job: expect.any(String) },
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
      action: { type: "clone", url: address, folder: "example", job: expect.any(String) },
    });
  },
});

export const SwitchScopes = meta.story({
  beforeEach() {
    Object.assign(window.tuki, { capabilities: localCapabilities });
  },
  render: () => (
    <div style={{ width: "min(420px, 100%)", height: 450 }}>
      <ChangeScopes root={root} threadId="trails" picker={null}>
        <p>Working changes</p>
      </ChangeScopes>
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const scope = canvas.getByRole("combobox", { name: "Change scope" });
    await expect(scope).toHaveValue("uncommitted");
    await expect(canvas.getByText("Working changes")).toBeVisible();
    await userEvent.selectOptions(scope, "turn");
    await expect(canvas.getByText("This turn snapshot is unavailable.")).toBeVisible();
    await expect(canvas.queryByText("Working changes")).toBeNull();
    await userEvent.selectOptions(scope, "branch");
    await expect(await canvas.findByRole("button", { name: "routes.txt" })).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Compare with" })).toHaveValue(
      "refs/remotes/origin/main",
    );
    await userEvent.selectOptions(scope, "commit");
    await userEvent.click(await canvas.findByRole("button", { name: /Add the lake path/ }));
    await expect(await canvas.findByRole("button", { name: "Back to commits" })).toBeVisible();
    await expect(canvas.queryByRole("combobox", { name: "Compare with" })).toBeNull();
    await expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "repository",
        root,
        action: expect.objectContaining({ type: "history", source: null, commit: "ab457ca" }),
      }),
    );
  },
});

export const LastTurn = meta.story({
  render: () => (
    <div className="ws-scope-body" style={{ width: "min(420px, 100%)", height: 450 }}>
      <TurnChanges root={root} threadId="trails" id="trail-turn" />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "View all diffs" }));
    const lines = canvas.getByRole("region", { name: "Changed lines" });
    await expect(await canvas.findByText("+Lake")).toBeVisible();
    await expect(lines).toHaveTextContent("-Park");
    await userEvent.click(canvas.getByRole("button", { name: "Back to changes" }));
    await userEvent.click(await canvas.findByRole("button", { name: /routes.txt Edited/ }));
    const diff = await canvas.findByLabelText("Changes to routes.txt");
    await expect(diff).toHaveTextContent("-Park");
    await expect(diff).toHaveTextContent("+Lake");
    await expect(request).toHaveBeenCalledWith({
      type: "codeCheckpoints",
      root,
      threadId: "trails",
      action: { type: "compare", id: "trail-turn", path: "routes.txt" },
    });
  },
});

export const CompareBranch = meta.story({
  render: () => (
    <div className="ws-repo" style={{ width: "min(420px, 100%)" }}>
      <BranchHistory
        root={root}
        info={{ ...info, dirty: false }}
        start="refs/heads/feature/sidebar"
        merge={fn()}
      />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Incoming" }));
    await userEvent.click(await canvas.findByRole("button", { name: "routes.txt" }));
    await expect(await canvas.findByText(/Park and lake/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Merge into main" })).toBeEnabled();
  },
});
export const ReviewMerge = meta.story({
  args: { from: "feature/sidebar" },
  beforeEach() {
    request.mockResolvedValueOnce({ ...info, dirty: false });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review merge" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(await dialog.findByRole("button", { name: "Merge into main" }));
    await expect(dialog.getByText(/Merge feature.* into main/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Confirm merge" })).toBeEnabled();
  },
});
export const Conflict = meta.story({
  args: { threadId: "trail" },
  beforeEach() {
    request.mockResolvedValueOnce({
      ...info,
      merge: {
        operation: "merge",
        markers: [],
        ready: false,
        canAbort: true,
        conflicts: [
          { path: "routes.txt", code: "UU", missing: false, binary: false, supported: true },
        ],
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByText("routes.txt")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Abort merge" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Complete merge" })).toBeDisabled();
    const file = dialog.getByRole("button", { name: /routes.txt/ });
    let finish!: () => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(undefined);
      }),
    );
    await userEvent.click(file);
    await expect(dialog.getByRole("status")).toHaveTextContent("Reading changes");
    await expect(dialog.queryByRole("button", { name: "Stage resolution" })).toBeNull();
    finish();
    await expect(await dialog.findByRole("alert")).toHaveTextContent("external merge tool");
    await expect(dialog.queryByRole("button", { name: /Keep .* version/ })).toBeNull();
    await userEvent.click(file);
    request.mockResolvedValueOnce({
      path: "routes.txt",
      review: "reviewed-saved-copy",
      current: "Park",
      incoming: "Lake",
      working: "Trail",
      binary: false,
    });
    await userEvent.click(file);
    await expect(
      await dialog.findByRole("region", { name: "Conflict in routes.txt" }),
    ).toHaveTextContent("Trail");
    await userEvent.click(dialog.getByText("Compare with incoming version"));
    await expect(dialog.getByRole("region", { name: "incoming version" })).toHaveTextContent(
      "Lake",
    );
    await userEvent.click(dialog.getByRole("button", { name: "Stage resolution" }));
    await expect(dialog.getByRole("button", { name: "Confirm stage resolution" })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await userEvent.click(file);
    file.blur();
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

export const PhoneRebase = meta.story({
  tags: ["phone"],
  beforeEach() {
    request.mockResolvedValueOnce({
      ...info,
      branch: null,
      merge: {
        operation: "rebase",
        markers: [],
        ready: false,
        canAbort: false,
        conflicts: [{ path: "map.bin", code: "UU", missing: false, binary: true, supported: true }],
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(await dialog.findByRole("button", { name: /map.bin/ }));
    await expect(await dialog.findByRole("button", { name: "Keep replayed commit" })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Keep replayed commit" }));
    await expect(dialog.getByText(/Compare bytes in hexadecimal/)).toHaveTextContent("00 02");
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    dialog.getByRole("button", { name: /map.bin/ }).focus();
    await expect(dialog.getByText("git rebase --continue")).toBeVisible();
    await expect(dialog.queryByRole("button", { name: "Abort merge" })).toBeNull();
  },
});

export const StagedMarkers = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({
      ...info,
      merge: {
        operation: "merge",
        markers: ["routes.txt"],
        ready: true,
        canAbort: true,
        conflicts: [],
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("routes.txt");
    await userEvent.click(dialog.getByRole("button", { name: "Review markers" }));
    await expect(dialog.getByRole("button", { name: "Confirm commit with markers" })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await expect(dialog.queryByRole("button", { name: "Complete merge" })).toBeNull();
  },
});

export const CommitFiles = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Repository" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(await dialog.findByRole("button", { name: "History" }));
    await userEvent.click(
      await dialog.findByRole("button", { name: /Add the lake path.*River Lane/ }),
    );
    await userEvent.click(await dialog.findByRole("button", { name: "routes.txt" }));
    await expect(await dialog.findByText(/Park and lake/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Back to commits" })).toBeEnabled();
  },
});

export const DeletedOnOneSide = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({
      path: "map.bin",
      review: "deleted-review",
      current: "00 01",
      incoming: null,
      working: "00 01",
      binary: true,
    });
  },
  render: () => (
    <div className="ws-repo" style={{ width: "min(520px,100%)" }}>
      <Conflicts
        root={root}
        branch="main"
        state={{
          operation: "merge",
          markers: [],
          ready: false,
          canAbort: true,
          conflicts: [
            { path: "map.bin", code: "UD", binary: true, missing: false, supported: true },
          ],
        }}
        reload={fn()}
        change={fn()}
        done={fn()}
      />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /map.bin/ }));
    await expect(await canvas.findByRole("button", { name: "Accept deletion" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Keep current version" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Keep incoming version" })).toBeNull();
  },
});
