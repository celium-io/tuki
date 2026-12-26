import { expect, fn, waitFor } from "storybook/test";
import type {
  ContextCatalog,
  ContextPreview,
  ProjectContext,
  WorkspaceCommand,
} from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { localCapabilities } from "../platform/platform";
import { App } from "../app/App";
import { browser } from "../browser/client";
import { ContextsPanel } from "./ContextsPanel";
import { ProjectEditor } from "../projects/ProjectEditor";
import { usePreferences } from "../preferences/store";
import { useChats, type Conversation } from "../chat/store";
import type { Thread } from "../model/model";

const thread: Thread = {
  id: "context-demo",
  title: "Review changes",
  workspace: "D:/projects/shop",
  provider: "claude",
  sessionId: "root",
  draft: "",
  updated: Date.now(),
};
const chat: Conversation = {
  status: "ready",
  permissions: [],
  entries: [],
  options: [],
  commands: [],
  queue: [],
  images: [],
  paused: false,
  browserAccess: false,
};
const skill = {
  id: "review",
  name: "review",
  description: "Check a pull request for regressions.",
  path: "C:/Users/demo/.claude/skills/review/SKILL.md",
  resolvedPath: "C:/Users/demo/.agents/skills/review/SKILL.md",
  source: "User",
};
const catalog: ContextCatalog = {
  skillsReported: true,
  skills: [
    skill,
    {
      name: "explain",
      description: "Explain a file.",
      source: "Agent",
      path: null,
      resolvedPath: null,
      id: null,
    },
  ],
  instructions: [
    {
      name: "AGENTS.md",
      description: "Imported by CLAUDE.md",
      source: "Import",
      path: thread.workspace + "/AGENTS.md",
      resolvedPath: null,
      id: "rules",
    },
  ],
  memory: [
    {
      name: "MEMORY.md",
      description: "",
      source: "Project index",
      path: "C:/Users/demo/.claude/projects/D--projects-shop/memory/MEMORY.md",
      resolvedPath: null,
      id: "index",
    },
  ],
  limited: false,
};
const request = fn(
  async (
    command: WorkspaceCommand,
  ): Promise<ContextCatalog | ContextPreview | ProjectContext | undefined> => {
    if (command.type === "projectContext")
      return {
        revision: "v1",
        instructions: "Be precise",
        applied: true,
        memory: "",
        notes: "Review order totals",
        directory: "D:/workspace/projects/shop/context",
      };
    if (command.type === "saveProjectContext")
      return {
        revision: "v2",
        instructions: command.instructions,
        memory: command.memory,
        notes: command.notes,
        applied: false,
        directory: "D:/workspace/projects/shop/context",
      };
    if (command.type === "contexts")
      return command.provider === "claude"
        ? catalog
        : { skills: [], skillsReported: false, instructions: [], memory: [], limited: false };
    if (command.type === "readContext") {
      if (command.id === "rules") throw new Error("File changed. Refresh contexts.");
      return command.id === "index"
        ? { text: "Run targeted tests first.", truncated: true }
        : { text: "<button>Run</button>", truncated: false };
    }
  },
);
const meta = preview.meta({
  title: "Workspace/Contexts",
  component: ContextsPanel,
  args: { thread },
  beforeEach() {
    const previous = window.tuki;
    const old = useChats.getState();
    const { onShow } = browser;
    browser.onShow = () => () => {};
    request.mockReset();
    Object.assign(window, {
      tuki: {
        capabilities: localCapabilities,
        remote: { request, setDraft: fn() },
        chooseFolder: async () => "D:/projects/shop-tests",
      },
    });
    useChats.setState({
      selected: thread.id,
      projects: [thread.workspace],
      threads: { [thread.id]: thread },
      chats: { [thread.id]: chat },
    });
    return () => {
      Object.assign(window, { tuki: previous });
      browser.onShow = onShow;
      useChats.setState(old, true);
    };
  },
  decorators: [
    (Story) => (
      <div style={{ height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
});

export const EditProject = meta.story({
  render: () => <ProjectEditor projectId="shop" thread={thread} />,
  beforeEach() {
    useChats.setState({
      projectFolders: [
        { id: "shop", name: "Shop", root: thread.workspace, primary: true, kind: "external" },
      ],
    });
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByText("The current agent accepted these instructions."),
    ).toBeVisible();
    const save = canvas.getByRole("button", { name: "Save context" });
    await expect(save).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Add memory to draft" })).toBeDisabled();
    await userEvent.type(canvas.getByLabelText("Instructions"), ".");
    await userEvent.type(canvas.getByLabelText("Memory"), "Two locales");
    await userEvent.click(save);
    await expect(request).toHaveBeenCalledWith({
      type: "saveProjectContext",
      projectId: "shop",
      threadId: thread.id,
      revision: "v1",
      instructions: "Be precise.",
      memory: "Two locales",
      notes: "Review order totals",
    });
    await expect(await canvas.findByText("Context saved")).toBeVisible();
    await expect(canvas.getByText(/Reconnect an existing agent/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Add notes to draft" }));
    await expect(window.tuki.remote.setDraft).toHaveBeenCalledWith(
      thread.id,
      "Review order totals",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Link folder" }));
    await expect(request).toHaveBeenCalledWith({
      type: "linkFolder",
      threadId: thread.id,
      projectId: "shop",
      root: "D:/projects/shop-tests",
    });
    await userEvent.click(
      canvas.getByRole("button", { name: "New thread in " + thread.workspace }),
    );
    await expect(request).toHaveBeenCalledWith({
      type: "newThread",
      root: thread.workspace,
      draft: "",
      provider: null,
      parentId: null,
    });
  },
});

export const Searching = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Looking for contexts");
    await expect(canvas.queryByText("No matches")).toBeNull();
    await waitFor(() =>
      expect(request).toHaveBeenCalledExactlyOnceWith({
        type: "contexts",
        provider: thread.provider,
        threadId: thread.id,
      }),
    );
  },
});

export const DiscoveryFailed = meta.story({
  args: { thread: { ...thread, provider: "registry-claude-acp~12345678" } },
  beforeEach() {
    request.mockResolvedValueOnce(catalog);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("review")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Instructions 1" }));
    await expect(canvas.getByText(/Tuki can detect files on disk/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Skills 2" }));
    request.mockRejectedValueOnce(new Error("Could not read the project folder."));
    await userEvent.click(canvas.getByRole("button", { name: "Refresh contexts" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not read the project folder.",
    );
    await expect(canvas.queryByText("review")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Refresh contexts" })).toBeEnabled();
  },
});

export const NoMatches = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByText("review"));
    await expect(await canvas.findByText("<button>Run</button>")).toBeVisible();
    await userEvent.type(canvas.getByRole("searchbox"), "unknown");
    await expect(canvas.getByRole("status")).toHaveTextContent("No matches");
    await expect(canvas.queryByText("<button>Run</button>")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Skills 2" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
});

export const EmptyPreview = meta.story({
  play: async ({ canvas, userEvent }) => {
    const item = await canvas.findByText("review");
    request.mockResolvedValueOnce({ text: "", truncated: false });
    await userEvent.click(item);
    await expect(await canvas.findByText("This file is empty.")).toBeVisible();
    await expect(canvas.queryByRole("status")).toBeNull();
  },
});

export const PreviewFailed = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Instructions 1" }));
    await userEvent.click(canvas.getByText("AGENTS.md"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "File changed. Refresh contexts.",
    );
    await expect(request).toHaveBeenLastCalledWith({
      type: "readContext",
      threadId: thread.id,
      provider: thread.provider,
      id: "rules",
    });
  },
});

export const ProjectLoading = meta.story({
  render: () => <ProjectEditor projectId="reading" thread={thread} />,
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Loading project context");
    await expect(canvas.queryByLabelText("Instructions")).toBeNull();
  },
});

export const ProjectSaveFailed = meta.story({
  render: () => <ProjectEditor projectId="unsaved" thread={thread} />,
  play: async ({ canvas, userEvent }) => {
    const memory = await canvas.findByLabelText("Memory");
    await userEvent.clear(memory);
    await userEvent.type(memory, "Keep both translations");
    request.mockRejectedValueOnce(new Error("Could not save project context."));
    const save = canvas.getByRole("button", { name: "Save context" });
    await userEvent.click(save);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not save project context.",
    );
    await expect(memory).toHaveValue("Keep both translations");
    await expect(save).toBeEnabled();
    await expect(canvas.queryByText("Context saved")).toBeNull();
  },
});

export const ProjectConflict = meta.story({
  render: () => <ProjectEditor projectId="conflict" thread={thread} />,
  play: async ({ canvas, userEvent }) => {
    const notes = await canvas.findByLabelText("Notes");
    await userEvent.clear(notes);
    await userEvent.type(notes, "Review taxes");
    request.mockResolvedValueOnce({
      revision: "v2",
      instructions: "",
      memory: "",
      notes: "Other edit",
      directory: "D:/workspace/projects/shop/context",
      applied: false,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Refresh project context" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("The saved context changed");
    await expect(notes).toHaveValue("Review taxes");
    await expect(canvas.getByRole("button", { name: "Save context" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Discard edits" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "saveProjectContext" }),
    );
  },
});

export const Explorer = meta.story({
  render: () => <App />,
  beforeEach() {
    const prior = usePreferences.getState();
    usePreferences.setState({ labContexts: true });
    useChats.setState({
      threads: { [thread.id]: { ...thread, sessionId: undefined, title: "New thread" } },
    });
    return () => usePreferences.setState(prior, true);
  },
  play: async ({ canvas, userEvent }) => {
    const target = { threadId: thread.id, provider: thread.provider };
    await userEvent.click(canvas.getByRole("button", { name: "Contexts" }));
    await expect(canvas.getByRole("button", { name: "Contexts" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(canvas.getByRole("navigation", { name: "Projects" })).toBeVisible();
    await expect(canvas.getByRole("main")).toContainElement(
      canvas.getByRole("region", { name: "Contexts" }),
    );
    await expect(canvas.queryByRole("textbox", { name: "Message" })).toBeNull();
    await expect(await canvas.findByText("review")).toBeVisible();
    await expect(request).toHaveBeenCalledWith({ type: "contexts", ...target });
    await userEvent.click(canvas.getByText("explain"));
    await expect(canvas.getByText("The agent provided no local file.")).toBeVisible();
    await expect(request.mock.calls.map(([command]) => command)).toEqual([
      { type: "preloadModels", threadId: thread.id, provider: "claude" },
      { type: "preloadModels", threadId: thread.id, provider: "codex" },
      { type: "contexts", ...target },
    ]);
    await userEvent.type(canvas.getByRole("searchbox", { name: "Search skills" }), ".agents");
    await expect(canvas.queryByText("explain")).toBeNull();
    await userEvent.click(canvas.getByText("review"));
    await expect(request).toHaveBeenLastCalledWith({
      type: "readContext",
      ...target,
      id: "review",
    });
    await expect(await canvas.findByText("<button>Run</button>")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Run" })).toBeNull();
    await expect(canvas.getByText(skill.resolvedPath)).toBeVisible();
    await expect(canvas.getByText(skill.path)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Instructions 1" }));
    await userEvent.click(canvas.getByText("AGENTS.md"));
    await expect(await canvas.findByText("File changed. Refresh contexts.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh contexts" }));
    await expect(request).toHaveBeenLastCalledWith({ type: "contexts", ...target });
    await userEvent.click(await canvas.findByRole("button", { name: "Memory 1" }));
    await userEvent.click(canvas.getByText("MEMORY.md"));
    await expect(await canvas.findByText("Run targeted tests first.")).toBeVisible();
    await expect(canvas.getByText(/Showing the beginning/)).toBeVisible();
    // The first session can finish connecting after a local preview opens.
    useChats.setState({ threads: { [thread.id]: thread } });
    await waitFor(() =>
      expect(canvas.getByRole("navigation", { name: "Projects" })).toHaveTextContent(thread.title),
    );
    await expect(request).toHaveBeenLastCalledWith({ type: "readContext", ...target, id: "index" });
    await expect(canvas.getByText("Run targeted tests first.")).toBeVisible();
    useChats.setState({ disconnected: true });
    await expect(await canvas.findByText(/Waiting for Tuki to reconnect/)).toBeVisible();
    await expect(canvas.queryByText("Run targeted tests first.")).toBeNull();
    useChats.setState({ disconnected: false });
    await expect(await canvas.findByText("MEMORY.md")).toBeVisible();
    useChats.setState({
      threads: { [thread.id]: { ...thread, provider: "codex", handoffPosition: 4 } },
    });
    await expect(await canvas.findByText(/Codex hasn’t reported/)).toBeVisible();
    await expect(canvas.queryByText("MEMORY.md")).toBeNull();
    const toggle = canvas.getByRole("button", { name: "Contexts" });
    await userEvent.click(toggle);
    await userEvent.unhover(toggle);
    await expect(canvas.queryByRole("region", { name: "Contexts" })).toBeNull();
    await expect(canvas.getByRole("navigation", { name: "Projects" })).toBeVisible();
  },
});

export const Unavailable = meta.story({
  args: { thread: { ...thread, provider: "registry-example" } },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/hasn’t reported a skill list/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Memory 0" }));
    await expect(canvas.getByText(/can’t detect local memory files/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Instructions 0" }));
    await expect(canvas.getByText(/can’t detect local instruction files/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Skills 0" }));
    request.mockResolvedValueOnce({ ...catalog, skills: [] });
    useChats.setState({ chats: { [thread.id]: { ...chat, contextRevision: "changed" } } });
    await expect(await canvas.findByText(/advertises no skills/)).toBeVisible();
    await expect(request).toHaveBeenCalledTimes(2);
  },
});

export const LocalSkills = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({
      ...catalog,
      skillsReported: false,
      skills: [{ ...skill, description: "" }],
    });
    request.mockResolvedValueOnce({
      text: "# Review changes\nCheck each patch for regressions.\nInclude a failing example for each finding.",
      truncated: false,
    });
    useChats.setState({
      chats: {
        [thread.id]: { ...chat, commands: [{ name: "$review", description: "Inspect patches" }] },
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("On disk")).toBeVisible();
    await expect(canvas.getByText(/Commands match by name only/)).toBeVisible();
    await expect(canvas.getByText("Command match")).toBeVisible();
    await userEvent.type(canvas.getByRole("searchbox", { name: "Search skills" }), "patches");
    await expect(canvas.getByText("review")).toBeVisible();
    await userEvent.clear(canvas.getByRole("searchbox", { name: "Search skills" }));
    await userEvent.click(canvas.getByText("review"));
    await expect(canvas.getByText("$review")).toBeVisible();
    await expect(await canvas.findByText(/Check each patch/)).toBeVisible();
  },
});

export const ReplacedSkills = meta.story({
  render: () => (
    <div style={{ width: 310, height: "100%" }}>
      <ContextsPanel thread={thread} />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const row = await canvas.findByText("review");
    let finish!: (data: ContextPreview) => void;
    request.mockImplementationOnce(
      () =>
        new Promise<ContextPreview>((resolve) => {
          finish = resolve;
        }),
    );
    await userEvent.click(row);
    await expect(await canvas.findByText(/Loading preview/)).toBeVisible();
    request.mockResolvedValueOnce({ ...catalog, skills: [], limited: true });
    useChats.setState({ chats: { [thread.id]: { ...chat, contextRevision: "replaced" } } });
    await expect(await canvas.findByText(/scan limit/)).toBeVisible();
    finish({ text: "Expired skill", truncated: false });
    await userEvent.click(canvas.getByRole("button", { name: "Refresh contexts" }));
    await userEvent.click(await canvas.findByText("review"));
    await expect(await canvas.findByText("<button>Run</button>")).toBeVisible();
    await expect(canvas.queryByText("Expired skill")).toBeNull();
  },
});
