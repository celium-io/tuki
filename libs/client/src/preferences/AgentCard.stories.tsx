import type { WorkspaceCommand } from "@tuki/protocol";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { AddAccount, RemoveAccount, RenameAccount } from "./AccountDialogs";
import { AgentCard } from "./AgentCard";
import "./preferences.css";
import "./agents.css";

const main = {
  id: "claude",
  name: "Claude Code · Default",
  version: "1.4.0",
  enabled: true,
  revision: "revision-1",
  installId: "install-1",
  account: { agent: "claude", agentName: "Claude Code", name: "Default", revision: null },
};
const studio = {
  ...main,
  id: "claude~1a2b3c4d",
  name: "Claude Code · Studio",
  installId: null,
  account: { ...main.account, name: "Studio", revision: "account-1" },
};
const status = {
  id: studio.id,
  folder: "C:/Users/demo/.claude-studio",
  managed: false,
  state: null,
  quota: [],
  sameAs: null,
};
const request = fn(async (_command: WorkspaceCommand): Promise<unknown> => null);
const close = fn();
const meta = preview.meta({
  title: "Workspace/Agent accounts",
  beforeEach() {
    const previous = window.tuki;
    request.mockClear();
    close.mockClear();
    Object.assign(window, {
      tuki: { remote: { request }, agents: { automatic: async () => false } },
    });
    return () => void Object.assign(window, { tuki: previous });
  },
});

export const AgentInUse = meta.story({
  render: () => (
    <div className="prefs" style={{ display: "block" }}>
      <div className="prefs-body agent-list">
        <AgentCard
          group={{ agent: { ...main, inUse: true }, accounts: [main, studio] }}
          statuses={[status]}
          update="1.5.0"
          desktop
          busy={false}
          feedback={null}
          run={fn()}
          onUpdate={fn()}
          onToggle={fn()}
          onRemove={fn()}
          onAccount={fn()}
          onThread={fn()}
        />
      </div>
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Update" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Claude Code options" }));
    const page = within(document.body);
    const uninstall = await page.findByRole("menuitem", { name: "Uninstall" });
    await waitFor(() => expect(uninstall).toBeVisible());
    await expect(uninstall).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText("Disconnect its threads to update or uninstall it.")).toBeVisible();
  },
});

const previewAccount = {
  ...main.account,
  agent: "registry-kiro",
  agentName: "Kiro CLI",
  preview: true,
};

export const IncompatibleUpdate = meta.story({
  render: () => {
    const account = { ...previewAccount, unavailable: true };
    const primary = {
      ...main,
      id: account.agent,
      account,
      name: account.agentName,
      version: "4.0.0",
    };
    const extra = {
      ...studio,
      id: account.agent + "~1a2b3c4d",
      enabled: false,
      account: { ...account, name: "Studio" },
    };
    return (
      <div className="prefs" style={{ display: "block" }}>
        <div className="prefs-body agent-list">
          <AgentCard
            group={{ agent: primary, accounts: [primary, extra] }}
            statuses={[]}
            desktop
            busy={false}
            feedback={null}
            run={fn()}
            onUpdate={fn()}
            onToggle={fn()}
            onRemove={fn()}
            onAccount={fn()}
            onThread={fn()}
          />
        </div>
      </div>
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/can’t run added accounts/)).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: /Add account|New thread with Studio/ }),
    ).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Manage Studio" }));
    await expect(
      await within(document.body).findByRole("menuitem", { name: "Remove account" }),
    ).toBeVisible();
  },
});

export const PreviewWarning = meta.story({
  render: () => <AddAccount agent={previewAccount} onAdded={close} close={close} />,
  play: async () => {
    const page = within(document.body);
    await expect(page.getByText(/tested with simulated accounts only/)).toBeVisible();
    await userEvent.type(page.getByRole("textbox", { name: "Name" }), "Work{Enter}");
    await expect(page.getByRole("checkbox")).not.toBeChecked();
    await expect(page.getByRole("button", { name: "Add and sign in" })).toBeDisabled();
    await expect(request).not.toHaveBeenCalled();
  },
});

export const PreviewChildSettings = meta.story({
  render: () => (
    <AddAccount
      agent={{ ...previewAccount, agent: "registry-kilo", agentName: "Kilo Code", layout: "xdg" }}
      onAdded={close}
      close={close}
    />
  ),
  play: async () => {
    const page = within(document.body);
    await expect(page.getByText(/Commands the agent runs inherit/)).toBeVisible();
    await expect(page.getByRole("checkbox")).not.toBeChecked();
  },
});

export const PreviewHomeFolder = meta.story({
  render: () => (
    <AddAccount
      agent={{
        ...previewAccount,
        agent: "registry-gemini",
        agentName: "Gemini CLI",
        layout: "gemini",
      }}
      onAdded={close}
      close={close}
    />
  ),
  play: async () => {
    const page = within(document.body);
    await expect(page.getByText(/folder containing \.gemini/)).toBeVisible();
    await expect(page.getByRole("checkbox")).not.toBeChecked();
  },
});

export const PreviewAccepted = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  render: () => <AddAccount agent={previewAccount} onAdded={close} close={close} />,
  play: async () => {
    const page = within(document.body);
    await userEvent.type(page.getByRole("textbox", { name: "Name" }), "Work");
    await userEvent.click(page.getByRole("checkbox", { name: /Try multiple accounts/ }));
    await userEvent.click(page.getByRole("button", { name: "Add and sign in" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "addAgentAccount",
      agent: "registry-kiro",
      name: "Work",
      folder: null,
      preview: true,
    });
    await expect(page.getByRole("checkbox")).toBeChecked();
  },
});

export const AddPending = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(new Promise(() => {}));
  },
  render: () => <AddAccount agent={main.account} onAdded={close} close={close} />,
  play: async () => {
    const page = within(document.body);
    await expect(page.getByRole("radio", { name: /Create a new folder/ })).toBeChecked();
    await userEvent.type(page.getByRole("textbox", { name: "Name" }), " Studio {Enter}");
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "addAgentAccount",
      agent: "claude",
      name: "Studio",
      folder: null,
    });
    await expect(page.getByRole("button", { name: "Adding…" })).toBeDisabled();
    await expect(page.getByRole("textbox", { name: "Name" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect(close).not.toHaveBeenCalled();
  },
});

export const RenameFirst = meta.story({
  render: () => <RenameAccount account={main} close={close} />,
  play: async () => {
    const page = within(document.body);
    await expect(
      page.getByText("This account uses the regular Claude Code settings on this computer."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.type(page.getByRole("textbox", { name: "Name" }), " account");
    await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});

export const RemoveWithOwnFolder = meta.story({
  render: () => <RemoveAccount account={studio} status={status} close={close} />,
  play: async () => {
    const page = within(document.body);
    await expect(page.getByText("Its folder stays on this computer.")).toBeVisible();
    await expect(page.queryByRole("checkbox")).toBeNull();
    await expect(page.getByText("C:/Users/demo/.claude-studio")).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove account" })).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
