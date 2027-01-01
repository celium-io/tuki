import { expect, fn, mocked, within, waitFor, type userEvent } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { localCapabilities, workspaceCapabilities } from "../platform/platform";
import type { GitAction, WorkspacePage, WorkspaceQuery } from "../platform/workspace";
import { FilePicker } from "../FilePicker";
import { useChats } from "../chat/store";
import { fileSessions } from "./fileTabs";
import { GitHelp } from "./GitHelp";
import { WorkspacePanel } from "./index";
import { CodeCheckpoints } from "./CodeCheckpoints";
import { TurnChanges } from "./TurnChanges";
import { PatchExcerpt } from "./PatchExcerpt";
import { DiffViewer } from "./DiffViewer";
import { turnDiffSources } from "./diffRows";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { FileActions, FileItems, FileOrigin } from "./FileActions";
import DocumentPreview, { MarkdownPreview } from "./DocumentPreview";
import { Csv, Grid } from "./Grid";

import { useState } from "react";
import { HostContext, localHost, createHost } from "../host/host";
import { hasUnsavedEdits } from "../host/editorDrafts";
import { reviewKey } from "./diffProgress";

const root = "D:/projects/garden";
const orchard = "D:/projects/orchard";
const snapshot = "b".repeat(64);
const working = {
  version: "routes",
  path: "routes.txt",
  revision: "working",
  status: "M",
} as const;
const extra = { version: "plan", path: "plan.txt", revision: "untracked", status: "?" } as const;
const changes: Extract<WorkspacePage, { type: "changes" }> = {
  type: "changes",
  branch: "main",
  changes: [working, extra],
};
let page = changes;
const html = "<h1>Garden plan</h1>";
let contents = html;
const initialPatch = "@@ -8,2 +8,2 @@\n park\n-lake\n+garden\n";
let patch = initialPatch;
const writeDraft = fn();
const request = fn(async (command: { text?: string; type?: string; action?: { type: string } }) => {
  if (command.action?.type === "reviewDiscard") return { version: snapshot, tracked: true };
  if (command.type === "codeCheckpoints") {
    if (command.action?.type === "turn")
      return {
        changes: [{ path: "garden.txt", created: false, deleted: false }],
        undo: [],
        interrupted: false,
      };
    if (command.action?.type === "reviewFiles")
      return {
        preview: "reviewed",
        remaining: 0,
        files: [
          {
            path: "garden.txt",
            before: "Mint\n",
            after: "Thyme\n",
            beforeSize: 5,
            afterSize: 6,
            beforeMode: 0,
            afterMode: 0,
            binary: false,
            lineEndings: null,
          },
        ],
      };
    if (command.action?.type === "list") return [{ id: "edit", path: "routes.txt" }];
    if (command.action?.type === "preview")
      return { preview: "proof", current: "Home\nGarden\n", restored: "Home\nLake\n" };
  }
  if (command.text !== undefined) contents = command.text;
});
const query = fn(async (_root: string, q: WorkspaceQuery): Promise<WorkspacePage> => {
  switch (q.type) {
    case "locate":
      return { type: "location", path: q.path, absolute: root + "/" + q.path, directory: false };
    case "archive":
    case "part":
      throw Error("No binary fixture for this file.");
    case "files":
      return {
        ...q,
        entries: q.path
          ? []
          : [
              { name: "notes", directory: true },
              { name: "index.html", directory: false },
            ],
      };
    case "document":
      return {
        ...q,
        text: q.revision ? patch : contents,
        version: q.revision ? snapshot : undefined,
        stageVersion: q.revision ? "open" : undefined,
      };
    case "diffVersion":
      return { ...q, version: snapshot };
    case "paths":
      return { ...q, paths: ["index.html"], truncated: true };
    case "changes":
      return page.changes.some((row) => row.revision === "staged") ? { ...page, snapshot } : page;
  }
});
const git = fn(async (_root: string, action: GitAction) => {
  page = {
    ...page,
    changes:
      action.type === "commit"
        ? page.changes.filter((file) => file.revision !== "staged")
        : page.changes.map((file) =>
            "path" in action && file.path === action.path
              ? { ...file, revision: action.type === "stage" ? "staged" : "working" }
              : file,
          ),
  };
});
const meta = preview.meta({
  title: "Workspace/Files and changes",
  component: WorkspacePanel,
  args: { root, tab: "changes", onPreview: fn(), onAttach: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: "min(100%, 420px)", height: 450 }}>
        <Story />
      </div>
    ),
  ],
  beforeEach({ id }) {
    for (const file of [working, { ...working, revision: "staged" as const }]) {
      localStorage.removeItem(reviewKey(JSON.stringify([root, null]), file));
    }
    const state = useChats.getState();
    useChats.setState({
      selected: id,
      threads: {
        [id]: {
          id,
          title: "Review",
          provider: "claude",
          workspace: root,
          draft: "Review this",
          updated: 1,
        },
      },
    });
    patch = "-Park\n+Garden";
    writeDraft.mockReset();
    const previous = window.tuki;
    const orchardSession = fileSessions(localHost).get(orchard);
    fileSessions(localHost).delete(orchard);
    const session = fileSessions(localHost).get(root);
    fileSessions(localHost).delete(root);
    page = changes;
    contents = html;
    request.mockReset();
    query.mockReset();
    git.mockReset();
    Object.assign(window, {
      tuki: {
        capabilities: localCapabilities,
        remote: { request, setDraft: writeDraft },
        workspace: { query, git },
      },
    });
    return () => {
      useChats.setState(state);
      Object.assign(window, { tuki: previous });
      if (orchardSession) fileSessions(localHost).set(orchard, orchardSession);
      else fileSessions(localHost).delete(orchard);
      if (session) fileSessions(localHost).set(root, session);
      else fileSessions(localHost).delete(root);
    };
  },
});

const body = () => within(document.body);
type Interaction = Pick<typeof userEvent, "click" | "type">;

const renderTurn = () => <TurnChanges threadId="thread" root={root} id="turn" />;

async function previewTurnRestore(user: Interaction) {
  await user.click(await body().findByLabelText("Restore garden.txt"));
  await user.click(body().getByRole("button", { name: "Preview restore (1)" }));
  const diff = await body().findByLabelText("Changes to garden.txt");
  await expect(diff).toHaveTextContent("-Mint");
  await expect(diff).toHaveTextContent("+Thyme");
  await waitFor(() => expect(body().getByRole("button", { name: "Restore files" })).toBeEnabled());
}

export const RestoreTurnPreview = meta.story({
  render: renderTurn,
  play: async ({ canvas, userEvent }) => {
    await previewTurnRestore(userEvent);
    await expect(canvas.getByText(/Your branch, commits and staged changes/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});

export const RestoreTurnPending = meta.story({
  render: renderTurn,
  play: async ({ canvas, userEvent }) => {
    await previewTurnRestore(userEvent);
    request.mockReturnValueOnce(new Promise(() => {}));
    const confirm = canvas.getByRole("button", { name: "Restore files" });
    await userEvent.click(confirm);
    await expect(await canvas.findByRole("status")).toHaveTextContent("Checking files");
    await expect(confirm).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await expect(request.mock.lastCall?.[0].action).toEqual({
      type: "applyFiles",
      id: "turn",
      preview: "reviewed",
    });
  },
});

export const RestoreTurn = meta.story({
  render: renderTurn,
  play: async ({ canvas, userEvent }) => {
    await previewTurnRestore(userEvent);
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(canvas.getByLabelText("Restore garden.txt")).toBeChecked();
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: expect.objectContaining({ type: "applyFiles" }) }),
    );
  },
});

async function commentOnGarden(user: Interaction) {
  patch = initialPatch;
  await user.click(await body().findByText("routes.txt"));
  const add = await body().findByRole("button", { name: "Comment on added line 9" });
  await expect(document.querySelector(".cm-lineNumbers")).toHaveTextContent(/899$/);
  await expect(add.closest(".cm-line")).toHaveClass("tok-inserted");
  await user.click(add);
  await user.type(await body().findByLabelText("Comment"), "Keep the old route as an alias.");
}
async function reviewGarden(user: Interaction) {
  await commentOnGarden(user);
  await user.click(body().getByRole("button", { name: "Add comment" }));
  await user.click(await body().findByRole("button", { name: "Review comments (1)" }));
  await expect(await body().findByText("+garden", { selector: "code" })).toBeVisible();
}

async function previewCheckpoint(user: Interaction) {
  await user.click(await body().findByRole("button", { name: "Code checkpoints" }));
  await user.click(await body().findByRole("button", { name: "routes.txt Preview" }));
  await expect(await body().findByLabelText("Restore preview")).toHaveTextContent("-Garden");
  await expect(body().getByLabelText("Restore preview")).toHaveTextContent("+Lake");
  await expect(
    getComputedStyle(body().getByLabelText("Restore preview")).fontVariantLigatures,
  ).toBe("none");
}

export const EmptyCheckpoints = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce([]);
  },
  render: () => <CodeCheckpoints threadId="thread" root={root} disabled={false} restored={fn()} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Code checkpoints" }));
    await expect(
      await body().findByText(/Direct agent edits, shell commands and new files/),
    ).toBeVisible();
    await expect(body().queryByRole("button", { name: "Restore file" })).toBeNull();
  },
});

export const TurnComparison = meta.story({
  tags: ["phone"],
  render: () => (
    <div className="ws-panel" style={{ height: 480 }}>
      <DiffViewer
        root={root}
        scope="Turn 1"
        files={turnDiffSources("Turn 1", [working, extra], async (path) => ({
          path,
          binary: false,
          before:
            path === working.path
              ? "Directions for visitors to the lakeside garden and the accessible entrance\nLake\n"
              : null,
          after:
            path === working.path
              ? "Directions for visitors to the lakeside garden and the accessible entrance\nGarden\n"
              : "Add directions\n",
        }))}
      />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const diff = canvas.getByRole("region", { name: "Changed lines" });
    await expect(await within(diff).findByText("+Garden")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Split" }));
    await expect(await within(diff).findByText("+Add directions")).toBeVisible();
    await waitFor(() => {
      const context = within(diff).getByText(/Directions for visitors/);
      const change = within(diff).getByText("+Garden");
      expect(change.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        context.getBoundingClientRect().bottom - 1,
      );
    });
  },
});

export const PatchLines = meta.story({
  tags: ["phone"],
  render: () => <PatchExcerpt label="Reviewed lines" text={initialPatch} />,
  play: async ({ canvas }) => {
    const lines = canvas.getByRole("region", { name: "Reviewed lines" });
    await expect(lines).toHaveAttribute("tabindex", "0");
    await expect(getComputedStyle(lines).fontVariantLigatures).toBe("none");
    await expect(within(lines).getByText("-lake")).toHaveAttribute("data-sign", "-");
    await expect(within(lines).getByText("+garden")).toHaveAttribute("data-sign", "+");
  },
});

export const RestorePreview = meta.story({
  play: async ({ userEvent }) => {
    await previewCheckpoint(userEvent);
    await expect(body().getByRole("button", { name: "Restore file" })).toBeEnabled();
    await expect(request.mock.calls.some(([cmd]) => cmd.action?.type === "restore")).toBe(false);
  },
});
export const ChangedCheckpoint = meta.story({
  play: async ({ userEvent }) => {
    await userEvent.click(await body().findByRole("button", { name: "Code checkpoints" }));
    const preview = await body().findByRole("button", { name: "routes.txt Preview" });
    const current = "Home\nGarden\n";
    const restored = "Lake\n".repeat(599);
    request.mockResolvedValueOnce({ current, restored, preview: "reviewed" });
    await userEvent.click(preview);
    const after = await body().findByRole("region", { name: "After restore" });
    await expect(after.textContent).toBe(restored);
    await expect(body().getByRole("region", { name: "Current file" }).textContent).toBe(current);
    await expect(getComputedStyle(after).fontVariantLigatures).toBe("none");
    request.mockRejectedValueOnce(new Error("The file or checkout changed."));
    await userEvent.click(body().getByRole("button", { name: "Restore file" }));
    await expect(request.mock.lastCall?.[0].action).toEqual({
      type: "restore",
      id: "edit",
      preview: "reviewed",
    });
    await expect(await body().findByRole("alert")).toHaveTextContent("checkout changed");
    await expect(body().queryByRole("region", { name: "After restore" })).toBeNull();
    await expect(body().queryByRole("button", { name: "Restore file" })).toBeNull();
  },
});

export const AddDiffComment = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
  },
  play: async ({ userEvent }) => {
    await commentOnGarden(userEvent);
    await expect(body().getByRole("dialog")).toHaveTextContent(
      "routes.txt · working · added line 9",
    );
    await expect(body().getByLabelText("Comment")).toHaveValue("Keep the old route as an alias.");
    await expect(writeDraft).not.toHaveBeenCalled();
  },
});

export const ReviewDiffComments = meta.story({
  play: async ({ userEvent }) => {
    await reviewGarden(userEvent);
    await expect(body().getByRole("heading", { name: "Review comments" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(body().getByText("Keep the old route as an alias.")).toBeVisible();
    await expect(body().getByRole("button", { name: "Add to draft" })).toBeEnabled();
    await expect(writeDraft).not.toHaveBeenCalled();
  },
});

export const RemoveDiffComment = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    await reviewGarden(userEvent);
    await userEvent.click(
      body().getByRole("button", { name: "Remove comment 1 on routes.txt added line 9" }),
    );
    const dialog = await body().findByRole("dialog", {
      name: "Remove comment 1 on routes.txt added line 9?",
    });
    await expect(dialog).toHaveTextContent("Keep the old route as an alias.");
    await expect(within(dialog).getByRole("button", { name: "Keep comment" })).toHaveFocus();
    await expect(writeDraft).not.toHaveBeenCalled();
  },
});

export const EditDiffComment = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    await commentOnGarden(userEvent);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(await body().findByRole("button", { name: "Keep editing" }));
    await expect(body().getByLabelText("Comment")).toHaveValue("Keep the old route as an alias.");
    await userEvent.click(body().getByLabelText("Comment"));
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect(
      await body().findByRole("button", { name: "Comment on added line 9" }),
    ).toHaveAttribute("aria-description", "1 comment");
    await userEvent.click(body().getByRole("button", { name: "Review comments (1)" }));
    await userEvent.click(body().getByRole("button", { name: /Edit comment 1 on/ }));
    await expect(body().getByLabelText("Comment")).toHaveFocus();
    await userEvent.clear(body().getByLabelText("Comment"));
    await userEvent.type(body().getByLabelText("Comment"), "Keep both routes.");
    await userEvent.click(body().getByRole("button", { name: "Save comment" }));
    await expect(body().getByText("Keep both routes.")).toBeVisible();
    await expect(body().queryByText("Keep the old route as an alias.")).toBeNull();
  },
});

export const MarkedDiff = meta.story({
  play: async ({ canvas, userEvent }) => {
    patch =
      "diff --git a/routes.txt b/routes.txt\nindex abcd..efab 100644\n--- a/routes.txt\n+++ b/routes.txt\n" +
      initialPatch;
    await userEvent.click(await canvas.findByText(working.path));
    const raw = await canvas.findByRole("button", { name: "Show Git headers" });
    await userEvent.click(raw);
    await expect(canvas.getByLabelText("File contents")).toHaveTextContent("diff --git");
    await userEvent.click(canvas.getByRole("button", { name: "Hide Git headers" }));
    await expect(canvas.getByLabelText("File contents")).not.toHaveTextContent("diff --git");
    await userEvent.click(canvas.getByRole("button", { name: "Comment on added line 9" }));
    await userEvent.type(body().getByLabelText("Comment"), "Keep both routes.");
    await userEvent.click(body().getByRole("button", { name: "Add comment" }));
    await expect(canvas.getByRole("button", { name: "Comment on added line 9" })).toHaveAttribute(
      "aria-description",
      "1 comment",
    );
    await expect(
      canvas.getByRole("button", { name: "Comment on removed line 9" }),
    ).not.toHaveAttribute("aria-description");
  },
});

export const StaleDiffComment = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
  },
  play: async ({ userEvent }) => {
    await reviewGarden(userEvent);
    patch = initialPatch.replace("lake", "pond");
    await userEvent.click(body().getByRole("button", { name: "Add to draft" }));
    await expect(await body().findByRole("alert")).toHaveTextContent("This change is out of date");
    await expect(writeDraft).not.toHaveBeenCalled();
    await expect(request).not.toHaveBeenCalled();
  },
});

export const CheckingDiff = meta.story({
  play: async ({ userEvent }) => {
    await reviewGarden(userEvent);
    query.mockReturnValueOnce(new Promise(() => {}));
    await userEvent.click(body().getByRole("button", { name: "Add to draft" }));
    await expect(await body().findByRole("button", { name: "Checking…" })).toBeDisabled();
    await expect(body().getByRole("button", { name: /Remove comment/ })).toBeDisabled();
    await expect(writeDraft).not.toHaveBeenCalled();
  },
});

export const CheckDiffFailed = meta.story({
  play: async ({ userEvent }) => {
    await reviewGarden(userEvent);
    query.mockRejectedValueOnce(new Error("Offline"));
    await userEvent.click(body().getByRole("button", { name: "Add to draft" }));
    await expect(await body().findByRole("alert")).toHaveTextContent("Could not check these files");
    await expect(body().getByText("Keep the old route as an alias.")).toBeVisible();
    await expect(body().getByRole("button", { name: "Add to draft" })).toBeEnabled();
    await expect(writeDraft).not.toHaveBeenCalled();
  },
});

export const DiffQuoteTooLong = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    patch = initialPatch.replace("garden", "山".repeat(11_000));
    await userEvent.click(await body().findByText("routes.txt"));
    await userEvent.click(await body().findByRole("button", { name: "Comment on added line 9" }));
    await expect(await body().findByRole("alert")).toHaveTextContent("line by number");
    const comment = body().getByLabelText("Comment");
    await waitFor(() => expect(comment).toHaveFocus());
    await waitFor(() => expect(body().getByRole("code")).toHaveAttribute("tabindex", "0"));
    await userEvent.tab({ shift: true });
    await expect(body().getByRole("code")).toHaveFocus();
    await userEvent.tab();
    await userEvent.type(comment, "Keep it.");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect(comment).toHaveValue("Keep it.");
    await expect(body().getByRole("button", { name: "Add comment" })).toBeDisabled();
    await expect(request).not.toHaveBeenCalled();
  },
});

export const DiffMessageTooLong = meta.story({
  play: async ({ userEvent, id }) => {
    await reviewGarden(userEvent);
    const thread = useChats.getState().threads[id]!;
    useChats.setState({ threads: { [id]: { ...thread, draft: "🌿".repeat(8000) } } });
    await expect(await body().findByRole("alert")).toHaveTextContent("Shorten the draft");
    await expect(body().getByRole("button", { name: "Add to draft" })).toBeDisabled();
    await expect(writeDraft).not.toHaveBeenCalled();
  },
});

export const RejectedDiffComments = meta.story({
  play: async ({ id, userEvent }) => {
    await reviewGarden(userEvent);
    query.mockImplementationOnce(async () => {
      const thread = useChats.getState().threads[id]!;
      useChats.setState({ threads: { [id]: { ...thread, draft: "Newer draft" } } });
      return { type: "document", path: "routes.txt", text: initialPatch };
    });
    request.mockRejectedValueOnce(new Error("Draft changed"));
    await userEvent.click(body().getByRole("button", { name: "Add to draft" }));
    await expect(await body().findByRole("alert")).toHaveTextContent("Check your draft");
    await expect(body().getByText("Keep the old route as an alias.")).toBeVisible();
    await expect(body().getByRole("button", { name: "Add to draft" })).toBeEnabled();
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "thread",
      threadId: id,
      handoffPosition: undefined,
      action: {
        type: "appendDiffComments",
        draft: "Review this",
        feedback: {
          comments: [
            {
              id: expect.any(String),
              revision: 0,
              feedback: "routes.txt:9 (working, added)\n> +garden\nKeep the old route as an alias.",
            },
          ],
        },
      },
    });
    await expect(useChats.getState().threads[id]?.draft).toBe("Newer draft");
    await expect(writeDraft).not.toHaveBeenCalled();
  },
});

export const AppendDiffComments = meta.story({
  play: async ({ id, canvas, userEvent }) => {
    await reviewGarden(userEvent);
    await userEvent.click(body().getByRole("button", { name: "Add to draft" }));
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Added comments to your draft",
    );
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "thread",
      threadId: id,
      handoffPosition: undefined,
      action: {
        type: "appendDiffComments",
        draft: "Review this",
        feedback: {
          comments: [
            {
              id: expect.any(String),
              revision: 0,
              feedback: "routes.txt:9 (working, added)\n> +garden\nKeep the old route as an alias.",
            },
          ],
        },
      },
    });
    await expect(git).not.toHaveBeenCalled();
    await expect(writeDraft).not.toHaveBeenCalled();
  },
});

export const Loading = meta.story({
  beforeEach() {
    query.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent("Loading…");
    await expect(canvas.getByRole("button", { name: "Repository" })).toBeDisabled();
    await expect(canvas.queryByText("No local changes.")).toBeNull();
  },
});

export const NotRepository = meta.story({
  beforeEach() {
    query.mockRejectedValueOnce(new Error("This folder is not a Git repository."));
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("not a Git repository");
    await expect(canvas.getByRole("button", { name: "Initialize Git" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Clone" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "GitHub" })).toBeDisabled();
  },
});

export const EmptyFolder = meta.story({
  args: { tab: "files" },
  play: async ({ id, args, mount, userEvent }) => {
    const folder = await mount(
      <Menu.Root defaultOpen>
        <Menu.Content>
          <FileItems root={root} path="notes" folder />
        </Menu.Content>
      </Menu.Root>,
    );
    await expect(await folder.findByRole("menuitem", { name: "Copy path" })).toBeVisible();
    await expect(folder.queryByRole("menuitem", { name: /Download|Attach/ })).toBeNull();
    await userEvent.keyboard("{Escape}");
    const file = await mount(
      <FileOrigin value={id}>
        <FileActions root={root} path="guide.md" line={40} />
      </FileOrigin>,
    );
    const trigger = file.getByRole("button", { name: "File actions for guide.md" });
    await userEvent.click(trigger);
    await expect(await body().findByRole("menuitem", { name: "Attach" })).toBeVisible();
    await expect(body().getByRole("menuitem", { name: "Download" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    const canvas = await mount(<WorkspacePanel {...args} />);
    const filter = await canvas.findByRole("searchbox", { name: "Filter files" });
    await userEvent.type(filter, "missing");
    await expect(canvas.getByText("No matching files.")).toBeVisible();
    await userEvent.clear(filter);
    await userEvent.click(canvas.getByRole("button", { name: "notes" }));
    await expect(await canvas.findByText("This folder is empty.")).toBeVisible();
    await expect(query).toHaveBeenLastCalledWith(root, { type: "files", path: "notes" }, undefined);
    await expect(canvas.getByRole("button", { name: "Go back" })).toBeEnabled();
  },
});

export const HtmlLink = meta.story({
  args: { tab: "files", initialPath: "index.html", chooseHtml: true, onRunProject: fn() },
  tags: ["phone"],
  play: async ({ args, canvas, userEvent }) => {
    const dialog = within(await body().findByRole("dialog", { name: "Open HTML" }));
    await expect(dialog.getByText("index.html")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^Offline preview/ })).toBeEnabled();
    await expect(args.onPreview).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: /^View source/ }));
    await expect(await canvas.findByLabelText("File contents")).toHaveTextContent(html);
    await userEvent.click(canvas.getByRole("button", { name: "Open HTML" }));
    await userEvent.click(body().getByRole("button", { name: /^Run project/ }));
    await checked(expect(args.onRunProject).toHaveBeenCalledOnce(), {
      launches: mocked(args.onRunProject!).mock.calls.length,
      previews: mocked(args.onPreview!).mock.calls.length,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Open HTML" }));
    await expect(await body().findByRole("dialog", { name: "Open HTML" })).toBeVisible();
  },
});

function ProjectSwitch(props: React.ComponentProps<typeof WorkspacePanel>) {
  const [linked] = useState(() =>
    createHost("linked", () => ({
      ...window.tuki,
      workspace: {
        ...window.tuki.workspace,
        query: async () => ({ type: "document", path: "index.html", text: "Linked garden" }),
      },
    })),
  );
  const [step, setStep] = useState(0);
  const host = step === 1 ? linked : localHost;
  return (
    <>
      {step < 3 && <button onClick={() => setStep(step + 1)}>Switch workspace</button>}
      <HostContext key={host.id} value={host}>
        <WorkspacePanel
          {...props}
          root={step === 2 ? orchard : root}
          initialPath={step === 1 ? "index.html" : undefined}
        />
      </HostContext>
    </>
  );
}

export const PreviewFile = meta.story({
  render: (args) => <ProjectSwitch {...args} />,
  args: { tab: "files" },
  play: async ({ args, mount, userEvent }) => {
    const choose = fn();
    const grid = await mount(
      <Grid
        label="Beds"
        count={2}
        row={(i) => [String(i + 1), i ? "Tulips" : "Roses"]}
        choose={choose}
      />,
    );
    await userEvent.click(await grid.findByRole("button", { name: "Tulips" }));
    await expect(choose).toHaveBeenCalledWith("Beds · row 2, column 2\nTulips");
    const bytes = new TextEncoder().encode('Name,Color\n"Rose, wild",pink');
    const csv = await mount(<Csv bytes={bytes} choose={choose} />);
    await userEvent.click(await csv.findByRole("button", { name: "Rose, wild" }));
    await expect(choose).toHaveBeenCalledWith("CSV · row 2, column 1\nRose, wild");
    await userEvent.click(csv.getByText("View source"));
    await expect(await csv.findByText('"Rose, wild",pink')).toBeVisible();

    const text = "# Beds\n\n![Map](https://example.org/map.png)";
    const markdown = await mount(<MarkdownPreview text={text} />);
    await expect(markdown.getByRole("heading", { name: "Beds" })).toBeVisible();
    await expect(markdown.queryByRole("img")).toBeNull();
    const preview = await mount(
      <DocumentPreview root={root} page={{ type: "document", path: "guide.md", text }} />,
    );
    window.getSelection()?.selectAllChildren(preview.getByRole("heading"));
    await userEvent.click(preview.getByText("Comment on selection"));
    await expect(await preview.findByLabelText("Document comment")).toBeVisible();
    await expect(preview.getByText("Add to draft")).toBeDisabled();
    await userEvent.type(preview.getByLabelText("Document comment"), "Review these beds");
    await expect(preview.getByText("Add to draft")).toBeEnabled();
    await userEvent.click(preview.getByText("Cancel"));
    await expect(preview.queryByLabelText("Document comment")).toBeNull();
    await expect(query).not.toHaveBeenCalled();
    await expect(request).not.toHaveBeenCalled();
    await expect(writeDraft).not.toHaveBeenCalled();
    const paragraphs = Array.from({ length: 50000 }, (_, i) => ["Paragraph " + (i + 1)]);
    const report = await mount(
      <DocumentPreview
        root={root}
        page={{
          type: "archive",
          path: "report.pptx",
          version: snapshot,
          entries: [],
          sections: [
            ["Slide 1", paragraphs],
            ["Slide 2", [["Details"]]],
          ],
        }}
      />,
    );
    await expect(report.getByText("Paragraph 1")).toBeVisible();
    await expect(report.getAllByRole("paragraph")).toHaveLength(250);
    await userEvent.selectOptions(report.getByLabelText("Paragraphs"), "Paragraphs 49751–50000");
    await expect(report.getByText("Paragraph 50000")).toBeInTheDocument();
    await expect(report.queryByText("Paragraph 1")).toBeNull();
    await userEvent.selectOptions(report.getByLabelText("Document section"), "Slide 2");
    await expect(report.getByText("Details")).toBeVisible();
    await expect(report.queryByLabelText("Paragraphs")).toBeNull();
    await userEvent.selectOptions(report.getByLabelText("Document section"), "Slide 1");
    await expect(report.getByText("Paragraph 1")).toBeVisible();
    const canvas = await mount(<ProjectSwitch {...args} />);
    await userEvent.click(await canvas.findByRole("button", { name: "index.html" }));
    await expect(await canvas.findByLabelText("File contents")).toHaveTextContent(html);
    await expect(canvas.getByRole("button", { name: "File tab index.html" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    let reviewed!: () => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        reviewed = () => resolve(undefined);
      }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Rename file" }));
    await expect(request).toHaveBeenCalledWith({
      type: "file",
      root,
      action: { type: "review", path: "index.html" },
    });
    await expect(canvas.getByRole("button", { name: "Delete file" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Browse files" }));
    await expect(await canvas.findByRole("button", { name: "index.html" })).toBeVisible();
    reviewed();
    await waitFor(() => expect(canvas.getByRole("button", { name: "New file" })).toBeEnabled());
    const dialog = body().queryByRole("dialog");
    await checked(expect(dialog).toBeNull(), { staleDialog: !!dialog });
    await userEvent.click(canvas.getByRole("button", { name: "File tab index.html" }));
    await expect(await canvas.findByLabelText("File contents")).toHaveTextContent(html);
    let reject!: (reason: Error) => void;
    query.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await checked(
      expect(query).toHaveBeenLastCalledWith(
        root,
        { type: "document", path: "index.html" },
        undefined,
      ),
      { refresh: query.mock.lastCall },
    );
    await userEvent.click(canvas.getByRole("button", { name: "Switch workspace" }));
    const linked = await canvas.findByLabelText("File contents");
    await checked(expect(linked).toHaveTextContent("Linked garden"), {
      linked: linked.textContent?.includes("Linked garden"),
    });
    reject(new Error("Old host unavailable"));
    await new Promise(requestAnimationFrame);
    const error = canvas.queryByRole("alert");
    await checked(expect(error).toBeNull(), { staleError: !!error });
    await userEvent.click(canvas.getByRole("button", { name: "Switch workspace" }));
    await expect(await canvas.findByRole("button", { name: "index.html" })).toBeVisible();
    await checked(
      expect(query).toHaveBeenLastCalledWith(orchard, { type: "files", path: "" }, undefined),
      { browse: query.mock.lastCall },
    );
    await expect(canvas.queryByRole("button", { name: "File tab index.html" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Switch workspace" }));
    await expect(await canvas.findByLabelText("File contents")).toHaveTextContent(html);
    await checked(
      expect(query).toHaveBeenLastCalledWith(
        root,
        { type: "document", path: "index.html" },
        undefined,
      ),
      { returned: query.mock.lastCall },
    );
    await userEvent.click(canvas.getByRole("button", { name: "Attach file" }));
    await checked(expect(args.onAttach).toHaveBeenCalledExactlyOnceWith("index.html"), {
      attachments: mocked(args.onAttach!).mock.calls,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Open HTML" }));
    await userEvent.click(within(document.body).getByRole("button", { name: /^Offline preview/ }));
    await checked(expect(args.onPreview).toHaveBeenCalledExactlyOnceWith(html, "index.html"), {
      previews: mocked(args.onPreview!).mock.calls,
    });
  },
});

const documentArgs = { tab: "files", initialPath: "index.html" } as const;
const savedText = "Updated " + html;
async function insertText() {
  const dialog = within(await within(document.body).findByRole("dialog"));
  const editor = await dialog.findByLabelText("Edit file contents");
  editor.focus();
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "Updated ");
  editor.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
  );
  await expect(editor).toHaveTextContent(savedText);
  return dialog;
}
export const EditFile = meta.story({
  args: documentArgs,
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = workspaceCapabilities;
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit file" }));
    const dialog = await insertText();
    await expect(dialog.getByRole("button", { name: "Save changes" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const SaveFile = meta.story({
  args: documentArgs,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit file" }));
    const dialog = await insertText();
    await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "saveDocument",
      root,
      path: "index.html",
      expected: html,
      text: savedText,
    });
    await expect(await canvas.findByLabelText("File contents")).toHaveTextContent(savedText);
    await expect(canvas.getByRole("status")).toHaveTextContent("Saved index.html");
    await expect(within(document.body).queryByRole("dialog")).toBeNull();
  },
});
export const StaleFile = meta.story({
  args: documentArgs,
  beforeEach() {
    request.mockImplementationOnce(async () => {
      contents = "Newer contents";
      throw new Error("File changed.");
    });
    request.mockRejectedValueOnce(new Error("File changed. Refresh and try again."));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit file" }));
    const dialog = await insertText();
    await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await userEvent.click(await dialog.findByRole("button", { name: "Compare" }));
    await expect(dialog.getByLabelText("Latest on disk")).toHaveTextContent("Newer contents");
    await expect(dialog.getByLabelText("Edit file contents")).toHaveTextContent(savedText);
    await expect(dialog.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Reload latest" }));
    contents = html;
    await userEvent.click(await body().findByRole("button", { name: "Discard changes" }));
    await expect(await dialog.findByRole("button", { name: "Save changes" })).toBeEnabled();
    await insertText();
    await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("File changed.");
    await expect(dialog.getByLabelText("Edit file contents")).toHaveTextContent(savedText);
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});
export const SavingFile = meta.story({
  args: documentArgs,
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Edit file" }));
    const dialog = await insertText();
    await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await expect(await dialog.findByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  },
});
export const FilePickerFailed = meta.story({
  render: () => <FilePicker workspace={root} action="open" choose={fn()} close={fn()} />,
  beforeEach() {
    query.mockRejectedValueOnce(new Error("The project folder is unavailable."));
  },
  play: async () => {
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "project folder is unavailable",
    );
    await expect(dialog.queryByRole("listbox")).toBeNull();
    await expect(dialog.queryByRole("option")).toBeNull();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeEnabled();
  },
});

export const FilePickerPartial = meta.story({
  render: () => <FilePicker workspace={root} action="open" choose={fn()} close={fn()} />,
  play: async () => {
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(
      await dialog.findByText("Partial list · Use Files to browse all folders"),
    ).toBeVisible();
    await expect(dialog.getByRole("option", { name: "index.html" })).toBeVisible();
  },
});

export const Staging = meta.story({
  beforeEach() {
    git.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Stage routes.txt" }));
    await expect(canvas.getByRole("status")).toHaveTextContent("Updating the index…");
    await expect(canvas.getByRole("button", { name: "Stage plan.txt" })).toBeDisabled();
    await expect(
      canvas.queryByRole("button", { name: "Commit, push and open pull request" }),
    ).toBeNull();
    await expect(canvas.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await expect(git).toHaveBeenCalledExactlyOnceWith(
      root,
      { type: "stage", path: working.path, version: working.version },
      undefined,
    );
  },
});

export const CommitBlocked = meta.story({
  beforeEach() {
    query.mockResolvedValueOnce({
      ...changes,
      blocked: "Resolve the merge conflicts before committing.",
      changes: [{ ...working, status: "U" }, extra],
    });
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("routes.txt")).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent("Resolve the merge conflicts");
    await expect(canvas.queryByRole("button", { name: "Stage routes.txt" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Commit staged" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Stage plan.txt" })).toBeEnabled();
  },
});

export const CommitConfirmation = meta.story({
  decorators: [
    (Story) => (
      <HostContext value={{ ...localHost, id: "studio" }}>
        <Story />
      </HostContext>
    ),
  ],
  beforeEach() {
    page = { ...changes, changes: [{ ...working, revision: "staged" }, extra] };
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(await canvas.findByLabelText("Commit message"), "Update paths");
    await expect(canvas.getByText(/Push the branch from there/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Commit staged" }));
    const review = within(await within(document.body).findByRole("dialog"));
    await expect(review.getByText("Update paths")).toBeVisible();
    await expect(review.getByText(working.path)).toBeVisible();
    await expect(review.queryByText(extra.path)).toBeNull();
    await expect(review.getByRole("button", { name: "Confirm commit" })).toBeEnabled();
    await expect(review.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(git).not.toHaveBeenCalled();
  },
});

export const DraftFix = meta.story({
  render: (_, { id }) => (
    <GitHelp
      root="D:/projects/East/Orchard"
      target={{ threadId: id, id: "east" }}
      threadId={id}
      failure="routes.ts line 2"
      done={fn()}
    />
  ),
  play: async ({ canvas, userEvent, id }) => {
    const fix = canvas.getByRole("button", { name: "Ask agent to fix" });
    const { preferences } = localHost;
    const { trackedRepositories } = preferences.getState();
    const east = { id: "east", path: "D:/projects/East/Orchard" };
    try {
      useChats.setState({ selected: "another" });
      await userEvent.click(fix);
      await expect(canvas.getByRole("alert")).toHaveTextContent("Select this thread first");
      useChats.setState({ selected: id });
      preferences.setState({ trackedRepositories: { [root]: [{ ...east, id: "replacement" }] } });
      await userEvent.click(fix);
      await expect(canvas.getByRole("alert")).toHaveTextContent("Select the repository again");
      await expect(request).not.toHaveBeenCalled();
      preferences.setState({ trackedRepositories: { [root]: [east] } });
      request.mockRejectedValueOnce(new Error("Draft changed"));
      await userEvent.click(fix);
      await expect(canvas.getByRole("alert")).toHaveTextContent("Check your current draft");
      await userEvent.click(fix);
      await expect(canvas.queryByRole("alert")).toBeNull();
      await expect(request).toHaveBeenCalledTimes(2);
      await expect(request).toHaveBeenLastCalledWith({
        type: "thread",
        threadId: id,
        handoffPosition: undefined,
        action: {
          type: "appendDiffComments",
          trackedId: "east",
          draft: "Review this",
          feedback: expect.stringMatching(
            /^Investigate the failed commit in .*"\.\.\/East\/Orchard".*\n> routes.ts line 2$/,
          ),
        },
      });
    } finally {
      preferences.setState({ trackedRepositories });
    }
  },
});
export const CommitFailed = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Stage routes.txt" }));
    await expect(await canvas.findByText("Staged routes.txt")).toBeVisible();
    const commit = await canvas.findByRole("button", { name: "Commit staged" });
    await expect(commit).toBeDisabled();
    await expect(getComputedStyle(commit).opacity).toBe("1");
    const message = canvas.getByLabelText("Commit message");
    await expect(canvas.queryByText(/Push the branch from there/)).toBeNull();
    await userEvent.type(message, "Update paths");
    await userEvent.click(commit);
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByText("routes.txt")).toBeVisible();
    await expect(dialog.queryByText("plan.txt")).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect(git).toHaveBeenCalledTimes(1);
    await userEvent.click(commit);
    git.mockRejectedValueOnce(
      new Error(
        "The staged files changed. Refresh and review them.\nroutes.ts:42:8 unexpected character",
      ),
    );
    await userEvent.click(
      await within(document.body).findByRole("button", { name: "Confirm commit" }),
    );
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("The staged files changed.");
    await userEvent.click(canvas.getByText("Show output"));
    const output = canvas.getByText(/unexpected character/);
    await expect(output).toBeVisible();
    const line = document.createRange();
    line.selectNodeContents(output);
    await expect(line.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      alert.getBoundingClientRect().bottom,
    );
    await expect(git).toHaveBeenLastCalledWith(
      root,
      { type: "commit", message: "Update paths", snapshot, job: expect.any(String) },
      undefined,
    );
    await expect(message).toHaveValue("Update paths");
    await expect(canvas.getByRole("button", { name: "Unstage routes.txt" })).toBeEnabled();
    const stage = canvas.getByRole("button", { name: "Stage plan.txt" });
    await expect(stage).toBeEnabled();
    stage.focus();
    await expect(stage).toHaveFocus();
    const style = getComputedStyle(stage);
    const outline = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
    const row = stage.getBoundingClientRect();
    for (const region of [
      stage.closest(".ws-list")!,
      canvas.getByRole("region", { name: "Git changes" }),
    ]) {
      const bounds = region.getBoundingClientRect();
      await expect(row.top - outline).toBeGreaterThanOrEqual(bounds.top);
      await expect(row.bottom + outline).toBeLessThanOrEqual(bounds.bottom);
    }
  },
});

export const Clean = meta.story({
  beforeEach() {
    query.mockRejectedValueOnce(
      new Error(
        "Git blocked this repository because it belongs to another user. Only if you trust this folder and its owner, run this in the terminal, then refresh Changes:\ngit config --global --add safe.directory '%(prefix)///wsl.localhost/Example/home/demo/garden'",
      ),
    );
    page = { ...changes, changes: [{ ...working, revision: "staged" }] };
  },
  play: async ({ canvas, userEvent }) => {
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent(
      "git config --global --add safe.directory '%(prefix)///wsl.localhost/Example/home/demo/garden'",
    );
    await expect(alert.scrollWidth).toBeLessThanOrEqual(alert.clientWidth);
    await expect(canvas.queryByText("No local changes.")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await userEvent.type(await canvas.findByLabelText("Commit message"), "Update paths");
    await userEvent.click(canvas.getByRole("button", { name: "Commit staged" }));
    await userEvent.click(
      await within(document.body).findByRole("button", { name: "Confirm commit" }),
    );
    await expect(git).toHaveBeenCalledExactlyOnceWith(
      root,
      { type: "commit", message: "Update paths", snapshot, job: expect.any(String) },
      undefined,
    );
    await expect(await canvas.findByText("No local changes.")).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent("Created local commit.");
    await expect(
      canvas.queryByRole("button", { name: "Commit, push and open pull request" }),
    ).toBeNull();
    await expect(canvas.queryByLabelText("Commit message")).toBeNull();
    await expect(hasUnsavedEdits()).toBe(false);
  },
});

export const ReviewProgress = meta.story({
  beforeEach() {
    page = { ...changes, changes: [{ ...working, revision: "staged" }, working, extra] };
    patch = initialPatch;
  },
  play: async ({ canvas, userEvent }) => {
    const next = await canvas.findByRole("button", { name: "Next unread" });
    await expect(query).toHaveBeenCalledTimes(1);
    await userEvent.click(next);
    const viewed = await canvas.findByRole("checkbox", { name: "Viewed" });
    let finish!: () => void;
    query.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ type: "diffVersion", path: working.path, version: snapshot });
      }),
    );
    await userEvent.click(viewed);
    await expect(viewed).toBeDisabled();
    await expect(query).toHaveBeenLastCalledWith(
      root,
      { type: "diffVersion", path: working.path, revision: "working" },
      undefined,
    );
    await userEvent.click(canvas.getByRole("button", { name: "Go back" }));
    await expect(await canvas.findByText("0/3 reviewed")).toBeVisible();
    finish();
    await expect(await canvas.findByText("1/3 reviewed")).toBeVisible();
    // Open a diff while a different viewer's index edit is refreshing the list.
    const previous = page;
    let releaseList!: () => void;
    query.mockClear();
    query.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseList = () => resolve(previous);
      }),
    );
    useChats.setState({ gitRevisions: { [root]: "changed" } });
    await waitFor(() =>
      expect(query).toHaveBeenCalledWith(root, { type: "changes", staging: true }, undefined),
    );
    page = { ...changes, changes: [working] };
    await userEvent.click(canvas.getByRole("button", { name: /M routes.txt Viewed/ }));
    await expect(await canvas.findByRole("checkbox", { name: "Viewed" })).toBeChecked();
    await expect(await canvas.findByText("1/1 reviewed")).toBeVisible();
    releaseList();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Next unread" })).toBeDisabled());
    page = previous;
    useChats.setState({ gitRevisions: { [root]: "restored" } });
    await expect(await canvas.findByText("1/3 reviewed")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Next unread" }));
    await expect(await canvas.findByText("Staged / routes.txt")).toBeVisible();
    await expect(canvas.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
    await expect(canvas.getByText("1/3 reviewed")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Next unread" })).toBeEnabled();
    await expect(git).not.toHaveBeenCalled();
  },
});

export const StaleReview = meta.story({
  tags: ["phone"],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByText(working.path));
    const viewed = await canvas.findByRole("checkbox", { name: "Viewed" });
    let fail!: () => void;
    query.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = () => reject(new Error("Offline"));
      }),
    );
    await userEvent.click(viewed);
    await expect(viewed).toBeDisabled();
    await expect(canvas.getByText("0/2 reviewed")).toBeVisible();
    fail();
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not save");
    query.mockResolvedValueOnce({
      type: "diffVersion",
      path: working.path,
      version: "c".repeat(64),
    });
    await userEvent.click(viewed);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("This diff changed");
    await expect(canvas.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
    await expect(canvas.getByText("0/2 reviewed")).toBeVisible();
  },
});

export const PhoneDiff = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    patch = "@@ -1 +1 @@\n-Park\n+Garden\n";
  },
  play: async ({ canvas, userEvent, id }) => {
    const plan = () => canvas.findByRole("button", { name: "? plan.txt" });
    const menu = () => canvas.queryByRole("button", { name: "File actions for plan.txt" });
    await expect(await plan()).toBeDisabled();
    await expect(menu()).toBeNull();
    await expect(canvas.getByText("0/1 reviewed")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Repository" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Code checkpoints" })).toBeNull();
    // File access and repository mutations must stay independent at the same width.
    const refresh = canvas.getByRole("button", { name: "Refresh" });
    window.tuki.capabilities = { browseProject: true };
    await userEvent.click(refresh);
    await expect(await plan()).toBeEnabled();
    await expect(menu()).toBeVisible();
    await expect(await canvas.findByText("0/2 reviewed")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Stage routes.txt" })).toBeNull();
    window.tuki.capabilities = {};
    await userEvent.click(refresh);
    await expect(await plan()).toBeDisabled();
    await expect(menu()).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Stage routes.txt" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "M routes.txt" }));
    await expect(await canvas.findByLabelText("File contents")).toHaveTextContent("+Garden");
    await expect(canvas.getByText("0/1 reviewed")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Next unread" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Comment on removed line 1" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Comment on added line 1" }));
    await userEvent.type(await body().findByLabelText("Comment"), "Keep both routes.");
    await userEvent.click(body().getByRole("button", { name: "Add comment" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Review comments (1)" }));
    await userEvent.click(await body().findByRole("button", { name: "Add to draft" }));
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Added comments to your draft",
    );
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "thread",
      threadId: id,
      handoffPosition: undefined,
      action: {
        type: "appendDiffComments",
        draft: "Review this",
        feedback: {
          comments: [
            {
              id: expect.any(String),
              revision: 0,
              feedback: "routes.txt:1 (working, added)\n> +Garden\nKeep both routes.",
            },
          ],
        },
      },
    });
    await expect(query).toHaveBeenLastCalledWith(
      root,
      { type: "document", path: "routes.txt", revision: "working" },
      undefined,
    );
    await expect(canvas.queryByRole("button", { name: "Stage routes.txt" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Attach file" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Edit file" })).toBeNull();
    await expect(git).not.toHaveBeenCalled();
  },
});

export const DiscardReview = meta.story({
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("button", { name: "Stage all (2)" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Discard changes to routes.txt" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByText(/Staged changes stay intact/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Discard changes" })).toBeEnabled();
  },
});
export const CreateFile = meta.story({
  args: { tab: "files" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "New file" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByRole("button", { name: "Create file" })).toBeDisabled();
    await userEvent.type(dialog.getByLabelText("File name"), "garden.md");
    await expect(dialog.getByRole("button", { name: "Create file" })).toBeEnabled();
  },
});
export const ReadOnlyEncoding = meta.story({
  args: documentArgs,
  beforeEach() {
    query.mockResolvedValueOnce({
      type: "document",
      path: "index.html",
      text: "Garden",
      warning: "Read-only preview. This file is not UTF-8.",
    });
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/not UTF-8/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Edit file" })).toBeNull();
  },
});
