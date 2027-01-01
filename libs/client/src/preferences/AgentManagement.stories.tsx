import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { chat as pausedChat } from "../../.storybook/workspace";
import { Agents } from "./Agents";
import { setInstalled, useAgents } from "../agents/agents";
import type { AgentAccountStatus, WorkspaceCommand } from "@tuki/protocol";
import type { AccountRequest, InstalledAgent } from "../platform/session";
import type { DetectedAgent } from "../platform/agentRegistry";
import { useChats } from "../chat/store";
import "./preferences.css";
import { localHost } from "../host/host";

const agent = {
  id: "registry-example",
  revision: "revision-1",
  installId: "install-1",
  name: "Example",
  version: "1.0.0",
  enabled: true,
};
const work = "claude~1a2b3c4d";
const thread = {
  id: "demo",
  workspace: "C:/Users/demo/project",
  provider: "codex",
  title: "Example thread",
  updated: 0,
  draft: "",
};
const claude = (id: string, name: string, revision: string | null): InstalledAgent => ({
  id,
  name: "Claude Code · " + name,
  version: "1.4.0",
  enabled: true,
  revision: "revision-1",
  installId: id === "claude" ? "install-1" : null,
  account: { agent: "claude", agentName: "Claude Code", name, revision },
});
const accounts = [
  claude("claude", "Personal", "account-1"),
  claude(work, "Work", "account-2"),
  {
    id: "codex",
    name: "Codex",
    version: "Local",
    enabled: true,
    revision: "revision-1",
    account: { agent: "codex", agentName: "Codex", name: "Default", revision: null },
  },
] satisfies InstalledAgent[];
const status = (id: string, fields: Partial<AgentAccountStatus>): AgentAccountStatus => ({
  id,
  folder: null,
  managed: false,
  state: null,
  quota: [],
  sameAs: null,
  ...fields,
});
const statuses = [
  status("claude", {
    state: "authenticated / Example Max (active) - sam@example.com",
    quota: ["Session / tokens / 38% used", "Weekly / tokens / 12% used"],
  }),
  status(work, {
    folder: "C:/Users/demo/.tuki/agent-accounts/1a2b3c4d",
    managed: true,
    state: "unauthenticated",
  }),
  status("codex", {}),
];
const request = fn(async (command: WorkspaceCommand): Promise<unknown> => {
  if (command.type === "agentAccounts") return statuses;
  if (command.type === "addAgentAccount") return work;
  return null;
});
const remove = fn(async (_id: string, _revision: string) => [] as (typeof agent)[]);
const clean = fn(async () => ({ removed: 2, retained: 1 }));
const meta = preview.meta({
  title: "Workspace/Agent management",
  component: Agents,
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
    const confirm = window.confirm;
    const previousAgents = useAgents.getState();
    useAgents.setState(useAgents.getInitialState(), true);
    clean.mockClear();
    remove.mockClear();
    request.mockClear();
    let enabled = false;
    Object.assign(window, {
      tuki: {
        remote: { request },
        release: async () => {},
        chooseFolder: async () => "C:/Users/demo/.claude-studio",
        agents: {
          canInstall: true,
          account: fn(async (_input: unknown, _operation: AccountRequest) => ({
            type: "account",
            state: "unauthenticated",
            methods: [],
            terminals: [{ id: "login", name: "Sign in via terminal" }],
            canLogout: false,
            quota: [],
          })),
          clean,
          uninstall: remove,
          automatic: async (_key: string, next?: boolean) => (enabled = next ?? enabled),
          catalog: async () => [
            {
              name: "Example",
              id: "example",
              version: "1.2.0",
              description: "",
              source: "example@1.2.0",
              kind: "npm",
            },
          ],
          install: async () => [
            { ...agent, revision: "revision-2", installId: "install-2", version: "1.2.0" },
          ],
        },
      },
    });
    setInstalled(localHost, [agent], previousAgents.builtinProviders);
    const chats = useChats.getState();
    useChats.setState({
      threads: { demo: thread },
      projects: [thread.workspace],
      selected: "demo",
    });
    window.confirm = () => true;
    return () => {
      useChats.setState(chats, true);
      window.confirm = confirm;
      Object.assign(window, { tuki: previous });
      useAgents.setState(previousAgents, true);
    };
  },
});

async function choose(name: string, item: string, role = "menuitem") {
  const page = within(document.body);
  await userEvent.click(await page.findByRole("button", { name }));
  const option = await page.findByRole(role, { name: item });
  await waitFor(() => expect(option).toBeVisible());
  await userEvent.click(option);
  return option;
}

export const DetectedProviders = meta.story({
  beforeEach() {
    setInstalled(localHost, [], []);
    window.tuki.agents.detect = async () => [
      { id: "claude", name: "Claude Code", cli: true, adapter: false },
      { id: "codex", name: "Codex", cli: true, adapter: true },
    ];
    window.tuki.agents.useDetected = fn(async ({ id, name }: DetectedAgent) =>
      id === "claude"
        ? []
        : [{ id, name, version: "Local", revision: "revision-1", enabled: true }],
    );
  },
  play: async ({ canvas, userEvent }) => {
    const select = window.tuki.agents.useDetected;
    await expect(await canvas.findByText("Use Codex")).toBeEnabled();
    await expect(select).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByText("Install adapter"));
    await expect(select).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claude", cli: true, adapter: false }),
    );
    await expect(canvas.queryByText("New thread")).toBeNull();
    await userEvent.click(canvas.getByText("Use Codex"));
    await expect(await canvas.findByText("Local")).toBeVisible();
    await expect(canvas.getByText("Codex added.")).toBeVisible();
    await expect(canvas.queryByText("Use Codex")).toBeNull();
    await choose("Codex options", "Remove");
    await expect(remove).toHaveBeenCalledWith("codex", "revision-1");
    await expect(await canvas.findByText("Use Codex")).toBeVisible();
  },
});

export const AdapterRetry = meta.story({
  beforeEach() {
    setInstalled(localHost, [], []);
    window.tuki.agents.detect = async () => [
      { id: "codex", name: "Codex", cli: true, adapter: false },
    ];
    const install = fn(async () => [
      { id: "codex", name: "Codex", version: "1.0.0", enabled: true, revision: "revision-1" },
    ]);
    install.mockRejectedValueOnce(new Error("The registry is unavailable."));
    window.tuki.agents.useDetected = install;
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Install adapter" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The registry is unavailable.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(await canvas.findByText("Codex added.")).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Codex options" })).toBeEnabled();
  },
});

export const AutomaticUpdates = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Add an agent"));
    const option = await choose("Example options", "Automatic updates", "menuitemcheckbox");
    await waitFor(() => expect(option).not.toBeInTheDocument());
    await expect(await canvas.findByText(/Updates automatically/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await expect(await canvas.findByText(/^1\.2\.0/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Update" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Example options" }));
    await expect(
      await within(document.body).findByRole("menuitemcheckbox", { name: "Automatic updates" }),
    ).toBeChecked();
  },
});

export const ReviewAndRemove = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Add an agent"));
    await expect(await canvas.findByText(/1.2.0 available/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Update" })).toBeEnabled();
    window.confirm = () => false;
    await choose("Example options", "Uninstall");
    await userEvent.click(canvas.getByText("Clean up old versions"));
    await expect(remove).not.toHaveBeenCalled();
    await expect(clean).not.toHaveBeenCalled();
    window.confirm = () => true;
    await choose("Example options", "Uninstall");
    await expect(remove).toHaveBeenCalledWith(agent.id, agent.revision);
    await expect(canvas.queryByRole("button", { name: "Example options" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Install" })).toBeEnabled();
    await userEvent.click(canvas.getByText("Clean up old versions"));
    await expect(
      await canvas.findByText(/Removed 2 old installations.+1 could not be safely removed/),
    ).toBeVisible();
  },
});

export const StaleInstallation = meta.story({
  play: async ({ canvas }) => {
    remove.mockRejectedValueOnce(
      new Error("This installation changed. Review the current version and try again."),
    );
    await choose("Example options", "Uninstall");
    await expect(await canvas.findByRole("alert")).toHaveTextContent("This installation changed.");
    await expect(canvas.getByRole("button", { name: "Example options" })).toBeEnabled();
    await expect(clean).not.toHaveBeenCalled();
  },
});

const desktopHint =
  "Use the Tuki desktop app to install or update agents and to add, rename, or remove accounts.";

export const WebOnly = meta.story({
  beforeEach() {
    window.tuki.agents.canInstall = false;
    setInstalled(localHost, accounts, []);
  },
  play: async ({ canvas, userEvent }) => {
    const page = within(document.body);
    await expect(
      canvas.getByRole("button", { name: "About desktop app actions" }),
    ).toHaveAccessibleDescription(desktopHint);
    await expect(canvas.queryByText("Clean up old versions")).toBeNull();
    await expect(canvas.queryByText("Add account")).toBeNull();
    await expect(canvas.queryByRole("searchbox")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Claude Code options" }));
    await expect(await page.findByRole("menuitem", { name: "Disable" })).toBeVisible();
    await expect(page.queryByRole("menuitem", { name: "Uninstall" })).toBeNull();
    await expect(page.queryByRole("menuitemcheckbox")).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByRole("button", { name: "Sign in to Work" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Manage Personal" }));
    await expect(await page.findByRole("dialog")).toBeVisible();
    await expect(page.queryByRole("menu")).toBeNull();
    await expect(page.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    await expect(page.queryByRole("menuitem", { name: "Remove account" })).toBeNull();
  },
});

export const RegistryLoading = meta.story({
  beforeEach() {
    window.tuki.agents.catalog = fn(() => new Promise<never>(() => {}));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Add an agent"));
    await expect(await canvas.findByRole("status")).toHaveTextContent("Loading the ACP Registry…");
    await expect(window.tuki.agents.catalog).toHaveBeenCalledOnce();
    await expect(canvas.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await expect(canvas.getByRole("searchbox", { name: "Search agents" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Example options" })).toBeEnabled();
    await expect(canvas.queryByText("No agents found.")).toBeNull();
  },
});

export const RegistryFailed = meta.story({
  beforeEach() {
    window.tuki.agents.catalog = async () => {
      throw new Error("Offline");
    };
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Add an agent"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not check the ACP Registry.",
    );
    await expect(canvas.getByRole("button", { name: "Refresh" })).toBeEnabled();
    await expect(canvas.getByRole("searchbox", { name: "Search agents" })).toBeEnabled();
    await expect(canvas.queryByText("No agents found.")).toBeNull();
  },
});

export const NoMatchingProviders = meta.story({
  beforeEach() {
    const catalog = window.tuki.agents.catalog;
    window.tuki.agents.catalog = async () => [
      ...(await catalog()),
      { id: "harn", name: "Harn", version: "1.0.0", kind: "binary", description: "" },
    ];
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Add an agent"));
    await expect(await canvas.findByRole("button", { name: "Update" })).toBeEnabled();
    const icon = canvas.getByText("Harn").querySelector<SVGElement>(".agent-icon")!;
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute("aria-hidden", "true");
    const image = new Image();
    image.src = getComputedStyle(icon).maskImage.slice(5, -2);
    await expect(image.src).toMatch(/^data:image\/svg\+xml/);
    await image.decode();
    await expect(canvas.getByText("Example").querySelector(".agent-icon circle")).toBeVisible();
    await userEvent.type(canvas.getByRole("searchbox"), "example");
    await expect(canvas.getByText("Example is already added.")).toBeVisible();
    await userEvent.clear(canvas.getByRole("searchbox"));
    await userEvent.type(canvas.getByRole("searchbox"), "unlisted");
    await expect(canvas.getByText("No agents found.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Update" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Refresh" })).toBeEnabled();
  },
});

export const NoLocalProviders = meta.story({
  beforeEach() {
    setInstalled(localHost, [], []);
    const scan = fn(async () => []);
    scan.mockRejectedValueOnce(new Error("Search interrupted"));
    window.tuki.agents.detect = scan;
    window.tuki.agents.useDetected = fn();
    window.tuki.agents.install = fn(window.tuki.agents.install).mockResolvedValueOnce("cancelled");
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not check local programs.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await expect(window.tuki.agents.detect).toHaveBeenCalledTimes(2);
    await expect(canvas.queryByRole("alert")).toBeNull();
    await userEvent.click(await canvas.findByRole("button", { name: "Install" }));
    await expect(window.tuki.agents.install).toHaveBeenCalledWith("example", "1.2.0");
    await expect(canvas.getByRole("button", { name: "Install" })).toBeEnabled();
    await expect(canvas.queryByText("Example 1.2.0 installed.")).toBeNull();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});

export const UpdateProgress = meta.story({
  beforeEach() {
    window.tuki.agents.install = fn(() => {
      useAgents.setState({
        installing: { id: agent.id, progress: { stage: "Downloading", percent: 37 } },
      });
      return new Promise<never>(() => {});
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Add an agent"));
    const update = await canvas.findByRole("button", { name: "Update" });
    await userEvent.click(update);
    await expect(window.tuki.agents.install).toHaveBeenCalledExactlyOnceWith(
      "example",
      "1.2.0",
      agent.revision,
    );
    const row = within(update.closest<HTMLElement>(".agent-card")!);
    await expect(row.getByRole("status")).toHaveTextContent("Downloading…");
    const bar = row.getByRole("progressbar", { name: "Updating Example…" });
    await expect(bar).toHaveAttribute("value", "37");
    await expect(row.getByText("37%")).toBeVisible();
    await expect(update).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Example options" }));
    const uninstall = await within(document.body).findByRole("menuitem", { name: "Uninstall" });
    await expect(uninstall).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
  },
});

export const BackgroundInstallation = meta.story({
  beforeEach() {
    window.tuki.agents.automatic = async () => true;
    window.tuki.agents.install = fn(() => {
      useAgents.setState({ installing: { id: agent.id, progress: { stage: "Installing" } } });
      return new Promise<never>(() => {});
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Add an agent"));
    const update = await canvas.findByRole("button", { name: "Update" });
    await expect(window.tuki.agents.install).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh" }));
    await expect(window.tuki.agents.install).toHaveBeenCalledExactlyOnceWith(
      "example",
      "1.2.0",
      agent.revision,
      agent.installId,
    );
    const row = within(update.closest<HTMLElement>(".agent-card")!);
    await expect(row.getByRole("status")).toHaveTextContent("Installing…");
    const bar = row.getByRole("progressbar", { name: "Installing agent" });
    await expect(bar).toBeVisible();
    await expect(bar).not.toHaveAttribute("value");
    await expect(update).toBeDisabled();
  },
});

export const UpdateRetry = meta.story({
  beforeEach() {
    window.tuki.agents.install = fn(window.tuki.agents.install)
      .mockResolvedValueOnce("cancelled")
      .mockRejectedValueOnce(new Error("The update was interrupted."));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Update" }));
    await expect(window.tuki.agents.install).toHaveBeenCalledExactlyOnceWith(
      "example",
      "1.2.0",
      agent.revision,
    );
    await expect(canvas.getByText(/1.2.0 available/)).toBeVisible();
    await expect(canvas.queryByText("Example 1.2.0 installed.")).toBeNull();
    await expect(canvas.queryByRole("alert")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Update" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("The update was interrupted.");
    await expect(canvas.getByText(/1.2.0 available/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Update" }));
    await expect(window.tuki.agents.install).toHaveBeenCalledTimes(3);
    await expect(window.tuki.agents.install).toHaveBeenLastCalledWith(
      "example",
      "1.2.0",
      agent.revision,
    );
    await expect(await canvas.findByRole("status")).toHaveTextContent("Example 1.2.0 installed.");
    await expect(canvas.queryByRole("button", { name: "Update" })).toBeNull();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});

export const Accounts = meta.story({
  beforeEach() {
    setInstalled(localHost, [...accounts, agent], []);
    useChats.setState({
      projects: ["D:/unavailable", "D:/garden"],
      unavailableFolders: new Set(["D:/unavailable"]),
      projectFolders: [],
      threads: { demo: { ...thread, provider: work, sessionId: "demo-session" } },
      chats: {
        demo: {
          ...pausedChat,
          status: "idle",
          paused: true,
          queueRevision: "paused",
          uncertainPrompt: undefined,
        },
      },
    });
    window.tuki.agents.account = fn(async () => ({
      type: "account" as const,
      state: "authenticated",
      methods: [],
      terminals: [{ id: "login", name: "Sign in via terminal" }],
      canLogout: false,
      quota: [],
    }));
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("button", { name: "About desktop app actions" })).toBeNull();
    await expect(canvas.getByText("Add an agent")).toBeVisible();
    const rows = within(canvas.getByRole("list", { name: "Claude Code accounts" }));
    await expect(await rows.findByText("Example Max · sam@example.com")).toBeVisible();
    await expect(rows.getByText("Session · tokens · 38% used")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /^New thread/ })).toBeNull();
    await expect(rows.getByText("Not signed in")).toBeVisible();
    await userEvent.click(rows.getByRole("button", { name: "Manage Work" }));
    const menu = within(await within(document.body).findByRole("menu"));
    await expect(menu.queryByRole("menuitem", { name: "New thread" })).toBeNull();
    await expect(menu.queryByRole("menuitem", { name: "Sign-in and usage" })).toBeNull();
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getAllByRole("button", { name: "Add account" })).toHaveLength(2);
    await expect(window.tuki.agents.account).not.toHaveBeenCalled();
    await userEvent.click(rows.getByRole("button", { name: "Sign in to Work" }));
    await expect(window.tuki.agents.account).toHaveBeenCalledWith(
      expect.objectContaining({ provider: work, workspace: "D:/garden" }),
      { type: "account", method: null, logout: false },
    );
    const page = within(document.body);
    await expect(await page.findByRole("button", { name: "Sign in via terminal" })).toBeVisible();
    await expect(page.queryByText("Model providers")).toBeNull();
    await expect(page.queryByRole("button", { name: "Resume queue" })).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Close" }));
    await expect(page.queryByRole("dialog")).toBeNull();
    await expect(rows.getByRole("button", { name: "Manage Work" })).toBeVisible();
  },
});

export const AccountsPhone = meta.story({
  tags: ["phone"],
  beforeEach: () => setInstalled(localHost, accounts, []),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText("Example Max · sam@example.com")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Manage Work" })).toBeVisible();
    await expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth);
  },
});

export const SameSignIn = meta.story({
  beforeEach() {
    setInstalled(localHost, accounts, []);
    request.mockResolvedValueOnce([
      { ...statuses[0]!, sameAs: "Work" },
      { ...statuses[1]!, state: statuses[0]!.state, sameAs: "Personal" },
    ]);
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/Same sign-in as Work/)).toBeVisible();
    await expect(canvas.getByText(/Same sign-in as Personal/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Manage Work" })).toBeEnabled();
  },
});

export const AddAccount = meta.story({
  beforeEach: () => setInstalled(localHost, accounts, []),
  play: async ({ canvas, userEvent }) => {
    request.mockImplementationOnce(async () => {
      throw new Error("Claude Code · Personal already uses this folder.");
    });
    await userEvent.click(canvas.getAllByRole("button", { name: "Add account" })[0]!);
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Add a Claude Code account" }),
    );
    const submit = dialog.getByRole("button", { name: "Add and sign in" });
    await expect(submit).toBeDisabled();
    await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Studio");
    await expect(submit).toBeEnabled();
    await userEvent.click(dialog.getByRole("radio", { name: /Use a folder I already have/ }));
    await expect(submit).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Choose folder" }));
    await expect(await dialog.findByText("C:/Users/demo/.claude-studio")).toBeVisible();
    await userEvent.click(submit);
    await expect(request).toHaveBeenLastCalledWith({
      type: "addAgentAccount",
      agent: "claude",
      name: "Studio",
      folder: "C:/Users/demo/.claude-studio",
    });
    await expect(await dialog.findByRole("alert")).toHaveTextContent("already uses this folder");
    await expect(submit).toBeEnabled();
  },
});

export const AddAndSignIn = meta.story({
  beforeEach: () => setInstalled(localHost, accounts, []),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getAllByRole("button", { name: "Add account" })[0]!);
    const page = within(document.body);
    await userEvent.type(await page.findByRole("textbox", { name: "Name" }), "Work{Enter}");
    await expect(request).toHaveBeenCalledWith({
      type: "addAgentAccount",
      agent: "claude",
      name: "Work",
      folder: null,
    });
    await expect(
      await page.findByRole("dialog", { name: "Claude Code · Work account" }),
    ).toBeVisible();
    await expect(await page.findByRole("button", { name: "Sign in via terminal" })).toBeEnabled();
  },
});

export const RenameAccount = meta.story({
  beforeEach: () => setInstalled(localHost, accounts, []),
  play: async ({ userEvent }) => {
    await choose("Manage Personal", "Rename");
    const page = within(document.body);
    const name = await page.findByRole("textbox", { name: "Name" });
    await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.clear(name);
    await userEvent.type(name, "Home{Enter}");
    await expect(request).toHaveBeenCalledWith({
      type: "renameAgentAccount",
      id: "claude",
      revision: "account-1",
      name: "Home",
    });
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    await choose("Manage Work", "Rename");
    await expect(await page.findByText(/agent-accounts/)).toBeVisible();
  },
});

export const RemoveAccountConfirmation = meta.story({
  beforeEach: () =>
    setInstalled(
      localHost,
      accounts.map((row) => (row.id === work ? claude(work, "Studio", "old") : row)),
      [],
    ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Manage Studio" }));
    const page = within(document.body);
    const item = await page.findByRole("menuitem", { name: "Remove account" });
    await waitFor(() => expect(item).toBeVisible());
    await userEvent.click(item);
    await expect(await page.findByRole("dialog", { name: "Remove Studio?" })).toBeVisible();
    await userEvent.click(page.getByRole("checkbox", { name: /Also delete its folder/ }));
    setInstalled(localHost, accounts, []);
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    await choose("Manage Work", "Remove account");
    await expect(await page.findByRole("dialog", { name: "Remove Work?" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /Also delete its folder/ })).not.toBeChecked();
    await expect(page.getByRole("button", { name: "Remove account" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "removeAgentAccount" }),
    );
  },
});

export const RemoveAccount = meta.story({
  beforeEach: () => setInstalled(localHost, accounts, []),
  play: async ({ canvas, userEvent }) => {
    const page = within(document.body);
    await userEvent.click(canvas.getByRole("button", { name: "Manage Personal" }));
    await expect(await page.findByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(page.queryByRole("menuitem", { name: "Remove account" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await choose("Manage Work", "Remove account");
    await userEvent.click(await page.findByRole("button", { name: "Cancel" }));
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "removeAgentAccount" }),
    );
    request.mockRejectedValueOnce(new Error("Disconnect this account’s live conversations first."));
    await choose("Manage Work", "Remove account");
    const folder = await page.findByRole("checkbox", { name: /Also delete its folder/ });
    await expect(folder).not.toBeChecked();
    await userEvent.click(folder);
    await userEvent.click(page.getByRole("button", { name: "Remove account" }));
    await expect(request).toHaveBeenCalledWith({
      type: "removeAgentAccount",
      id: work,
      revision: "account-2",
      deleteFolder: true,
    });
    await expect(await page.findByRole("alert")).toHaveTextContent("Disconnect");
    await expect(folder).toBeChecked();
  },
});

export const AccountInUse = meta.story({
  beforeEach: () =>
    setInstalled(
      localHost,
      accounts.map((row) => ({ ...row, inUse: row.id !== "codex" })),
      [],
    ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Manage Work" }));
    await expect(
      await within(document.body).findByRole("menuitem", { name: "Disconnect to remove" }),
    ).toHaveAttribute("aria-disabled", "true");
  },
});

export const DisabledAgent = meta.story({
  beforeEach() {
    const rows = (enabled: boolean) => accounts.map((row) => ({ ...row, enabled }));
    setInstalled(localHost, rows(false), []);
    window.tuki.agents.enable = fn(async (_id: string, enabled: boolean) => rows(enabled));
  },
  play: async ({ canvas, userEvent }) => {
    const card = within(canvas.getByRole("region", { name: "Claude Code" }));
    await expect(card.getByText(/Disabled/)).toBeVisible();
    await expect(card.queryByRole("button", { name: "New thread with Personal" })).toBeNull();
    await expect(card.queryByRole("button", { name: "Add account" })).toBeNull();
    await userEvent.click(card.getByRole("button", { name: "Enable" }));
    await expect(window.tuki.agents.enable).toHaveBeenCalledWith("claude", true, "revision-1");
    await expect(await card.findByRole("button", { name: "Add account" })).toBeEnabled();
    await choose("Claude Code options", "Disable");
    await expect(window.tuki.agents.enable).toHaveBeenLastCalledWith("claude", false, "revision-1");
    await expect(await card.findByRole("button", { name: "Enable" })).toBeEnabled();
    await expect(card.queryByRole("button", { name: "Sign in to Work" })).toBeNull();
  },
});
