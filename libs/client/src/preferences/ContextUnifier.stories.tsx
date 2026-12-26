import { expect, fn, waitFor, within } from "storybook/test";
import type { ContextPreview, ContextUnifier as Review, WorkspaceCommand } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { setInstalled, useAgents } from "../agents/agents";
import { useChats } from "../chat/state";
import { ContextUnifier } from "./ContextUnifier";
import "./preferences.css";
import { localHost } from "../host/host";

const review: Review = {
  revision: "original",
  directory: "C:/Users/demo/.tuki/contexts",
  agents: ["claude", "codex"],
  accounts: [],
  automatic: true,
  enabled: false,
  warnings: ["Check global memories for references to other projects."],
  items: [
    {
      id: "shared",
      name: "review",
      kind: "Skill",
      scope: "Global",
      source: "C:/Users/demo/.agents/skills/review/SKILL.md",
      selected: false,
      blocked: false,
      detail: "Shared with Claude Code through an existing link.",
    },
    {
      id: "notes",
      name: "MEMORY.md",
      kind: "Memory",
      scope: "Shop",
      source: "C:/Users/demo/.claude/projects/D--projects-shop/memory/MEMORY.md",
      selected: false,
      blocked: false,
      detail: "",
    },
    {
      id: "conflict",
      name: "release",
      kind: "Skill",
      scope: "Global",
      source: "C:/Users/demo/.claude/skills/release/SKILL.md",
      selected: false,
      blocked: true,
      detail: "A different skill already uses this name.",
    },
  ],
};
const request = fn(async (command: WorkspaceCommand): Promise<Review | ContextPreview> => {
  switch (command.type) {
    case "reviewContexts":
      return review;
    case "previewImport":
      if (command.id !== "shared") throw new Error("File changed. Refresh the list.");
      return { text: "Inspect <script> tags.", truncated: true };
    case "syncContexts":
      return {
        ...review,
        revision: "updated",
        accounts: command.agents.filter((id) => id.includes("~")),
        agents: command.agents,
        automatic: command.automatic,
        enabled: true,
        items: review.items.map((item) => ({ ...item, selected: command.items.includes(item.id) })),
      };
    case "disableContextSync":
      return { ...review, revision: "stopped" };
    default:
      throw new Error("Unexpected request.");
  }
});

const meta = preview.meta({
  title: "Preferences/Context Unifier",
  component: ContextUnifier,
  decorators: [
    (Story) => (
      <div className="prefs" style={{ display: "block" }}>
        <div className="prefs-body">
          <Story />
        </div>
      </div>
    ),
  ],
  beforeEach() {
    const previous = window.tuki;
    const state = useChats.getState();
    request.mockClear();
    Object.assign(window, { tuki: { remote: { request } } });
    useChats.setState({ disconnected: false });
    return () => {
      Object.assign(window, { tuki: previous });
      useChats.setState(state, true);
    };
  },
});

export const ExtraAccounts = meta.story({
  beforeEach() {
    const previous = useAgents.getState();
    const id = "claude~1a2b3c4d";
    const account = { agent: "claude", agentName: "Claude Code", revision: "account-1" };
    setInstalled(
      localHost,
      ["Personal", "Work"].map((name) => ({
        id: name === "Work" ? id : "claude",
        name: "Claude Code · " + name,
        version: "1.4.0",
        enabled: true,
        account: { ...account, name },
      })),
      [],
    );
    request.mockResolvedValueOnce({ ...review, accounts: [id] });
    return () => useAgents.setState(previous, true);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review contexts" }));
    const dialog = within(document.body);
    const work = await dialog.findByRole("checkbox", { name: "Claude Code · Work" });
    await expect(work).not.toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "Claude Code · Personal" })).toBeChecked();
    await userEvent.click(work);
    await userEvent.click(dialog.getByRole("button", { name: "Enable and sync" }));
    await expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ agents: ["claude", "codex", "claude~1a2b3c4d"] }),
    );
    await expect(await dialog.findByText(/Sync complete/)).toBeVisible();
  },
});

export const SelectSources = meta.story({
  play: async ({ canvas, userEvent }) => {
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Review contexts" }));
    const dialog = within(document.body);
    const button = (name: string) => dialog.getByRole("button", { name });
    const check = (name: string) => dialog.getByRole("checkbox", { name });
    await expect(await dialog.findByText("0 of 3 selected")).toBeVisible();
    await expect(check("release · Global")).toBeDisabled();
    await expect(button("Preview release")).toBeDisabled();
    await userEvent.click(button("Select all"));
    await expect(dialog.getByText("2 of 3 selected")).toBeVisible();
    await userEvent.click(button("Clear selection"));
    const filter = dialog.getByRole("searchbox");
    await userEvent.type(filter, "shop");
    await userEvent.click(button("Select matches"));
    await userEvent.clear(filter);
    await expect(check("MEMORY.md · Shop")).toBeChecked();
    await expect(check("review · Global")).not.toBeChecked();
    await userEvent.click(button("Preview review"));
    await expect(await dialog.findByText("Inspect <script> tags.")).toBeVisible();
    await expect(dialog.getByText(/Only the beginning/)).toBeVisible();
    await expect(request).toHaveBeenLastCalledWith({
      type: "previewImport",
      id: "shared",
      revision: "original",
    });
    await userEvent.click(check("Automatic updates"));
    await userEvent.click(check("Codex"));
    await userEvent.click(check("Claude Code"));
    await expect(button("Enable and sync")).toBeDisabled();
    await userEvent.click(check("Other compatible Tuki agents"));
    await userEvent.click(button("Enable and sync"));
    await expect(await dialog.findByText(/Sync complete/)).toBeVisible();
    await expect(dialog.queryByText("Inspect <script> tags.")).toBeNull();
    await expect(request).toHaveBeenLastCalledWith({
      type: "syncContexts",
      items: ["notes"],
      revision: "original",
      agents: ["other"],
      automatic: false,
    });
    await userEvent.click(button("Stop syncing"));
    await userEvent.click(button("Cancel"));
    await expect(button("Sync now")).toBeEnabled();
    await userEvent.click(button("Stop syncing"));
    await userEvent.click(button("Confirm stop"));
    await expect(await dialog.findByText("Sync stopped.")).toBeVisible();
    await expect(request).toHaveBeenLastCalledWith({
      type: "disableContextSync",
      revision: "updated",
    });
    await expect(button("Enable and sync")).toBeEnabled();
  },
});

export const SetupReview = meta.story({
  beforeEach() {
    const url = location.href;
    history.replaceState(history.state, "", "#review-contexts");
    return () => history.replaceState(history.state, "", url);
  },
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await expect(await dialog.findByText("0 of 3 selected")).toBeVisible();
    await expect(location.hash).toBe("");
    await userEvent.click(dialog.getByRole("button", { name: "Preview MEMORY.md" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("File changed.");
    await userEvent.click(dialog.getByRole("button", { name: "Close review" }));
    await expect(dialog.queryByRole("dialog")).toBeNull();
    await expect(request.mock.calls.map(([command]) => command.type)).toEqual([
      "reviewContexts",
      "previewImport",
    ]);
  },
});

export const LostConnection = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review contexts" }));
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole("button", { name: "Select all" }));
    request.mockRejectedValueOnce(new Error("Contexts changed. Refresh the list."));
    await userEvent.click(dialog.getByRole("button", { name: "Enable and sync" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Contexts changed.");
    await userEvent.click(dialog.getByRole("button", { name: "Refresh list" }));
    await expect(await dialog.findByText("0 of 3 selected")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Preview review" }));
    await expect(await dialog.findByText("Inspect <script> tags.")).toBeVisible();
    useChats.setState({ disconnected: true });
    await expect(await dialog.findByText(/Disconnected/)).toBeVisible();
    await expect(dialog.queryByText("Inspect <script> tags.")).toBeNull();
    useChats.setState({ disconnected: false });
    await waitFor(() => expect(dialog.getByText("0 of 3 selected")).toBeVisible());
    await expect(
      request.mock.calls.filter(([command]) => command.type === "syncContexts"),
    ).toHaveLength(1);
    useChats.setState({ disconnected: true });
    await expect(await dialog.findByText(/Disconnected/)).toBeVisible();
    await expect(dialog.queryByRole("button", { name: "Enable and sync" })).toBeNull();
  },
});

export const RetryScan = meta.story({
  beforeEach() {
    request.mockRejectedValueOnce(new Error("Could not read the context folder."));
    request.mockResolvedValueOnce({ ...review, warnings: [], items: [] });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review contexts" }));
    const dialog = within(document.body);
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Could not read");
    await expect(dialog.queryByRole("button", { name: "Enable and sync" })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Refresh list" }));
    await expect(await dialog.findByText(/No sources found/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Enable and sync" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Select all" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(dialog.queryByRole("dialog")).toBeNull());
    await expect(canvas.getByRole("button", { name: "Review contexts" })).toHaveFocus();
    request.mockResolvedValueOnce({ ...review, warnings: [], items: [] });
    await userEvent.keyboard("{Enter}");
    await expect(await dialog.findByText(/No sources found/)).toBeVisible();
  },
});

export const Scanning = meta.story({
  beforeEach() {
    request.mockImplementationOnce(() => new Promise(() => {}));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review contexts" }));
    const dialog = within(document.body);
    await expect(await dialog.findByRole("status")).toHaveTextContent("Looking for contexts");
    await expect(dialog.getByRole("button", { name: "Refresh list" })).toBeDisabled();
    await expect(dialog.queryByRole("button", { name: "Enable and sync" })).toBeNull();
  },
});

export const SyncPending = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review contexts" }));
    const dialog = within(document.body);
    const source = await dialog.findByRole("checkbox", { name: "review · Global" });
    await userEvent.click(source);
    request.mockImplementationOnce(() => new Promise(() => {}));
    const sync = dialog.getByRole("button", { name: "Enable and sync" });
    await userEvent.click(sync);
    await expect(request).toHaveBeenLastCalledWith({
      type: "syncContexts",
      revision: review.revision,
      agents: review.agents,
      items: ["shared"],
      automatic: true,
    });
    await userEvent.keyboard("{Escape}");
    const status = await dialog.findByRole("status");
    await expect(status).toHaveTextContent("Applying changes");
    await expect(source).toBeChecked();
    await expect(source).toBeDisabled();
    await expect(sync).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Close review" })).toBeDisabled();
    status.scrollIntoView({ block: "nearest" });
  },
});

export const PreviewPending = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review contexts" }));
    const dialog = within(document.body);
    const preview = await dialog.findByRole("button", { name: "Preview review" });
    request.mockImplementationOnce(() => new Promise(() => {}));
    await userEvent.click(preview);
    await expect(request).toHaveBeenLastCalledWith({
      type: "previewImport",
      id: "shared",
      revision: review.revision,
    });
    await expect(preview).toHaveAttribute("aria-expanded", "true");
    const status = await dialog.findByRole("status");
    await expect(status).toHaveTextContent("Reading preview");
    status.scrollIntoView({ block: "nearest" });
  },
});

export const StopConfirmation = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({ ...review, enabled: true });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review contexts" }));
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole("button", { name: "Stop syncing" }));
    await expect(dialog.getByText(/Remove unchanged links/)).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: "Automatic updates" })).toBeDisabled();
    await expect(request).toHaveBeenCalledExactlyOnceWith({ type: "reviewContexts" });
    const confirm = dialog.getByRole("button", { name: "Confirm stop" });
    await expect(confirm).toBeEnabled();
    confirm.scrollIntoView({ block: "nearest" });
  },
});
