import { expect, fn, spyOn } from "storybook/test";
import preview from "../../.storybook/preview";
import type { HostSettings } from "@tuki/protocol";
import type { Platform } from "../platform/platform";
import { LinkedHosts } from "./LinkedHosts";
import "./preferences.css";

const manage = fn<NonNullable<Platform["manageHosts"]>>();
const origin = "https://desk.example";
const invitation = origin + "/#host-link=studio.example";
const link = {
  id: "studio",
  control: false,
  revision: "first",
  origin: "https://studio.example",
  name: "Studio",
  status: "connected",
} as const;
const grant = { control: false, id: "sample-1", name: "Cabin", used: 10, connected: true };
const meta = preview.meta({
  title: "Preferences/Linked hosts",
  component: LinkedHosts,
  args: { manage },
  beforeEach() {
    let settings: HostSettings = { name: "Desk", origin, links: [link], grants: [grant] };
    manage.mockReset().mockImplementation(async (action) => {
      if (
        action.action === "invite" ||
        action.action === "inviteControl" ||
        action.action === "inviteManager"
      )
        return { ...settings, invitation };
      if (action.action === "revoke")
        settings = { ...settings, grants: settings.grants.filter((g) => g.id !== action.id) };
      if (action.action === "unlink")
        settings = {
          ...settings,
          links: settings.links.filter((l) => l.revision !== action.revision),
        };
      return settings;
    });
  },
  decorators: [
    (Story) => (
      <div className="prefs" style={{ display: "block", maxWidth: 680, overflow: "auto" }}>
        <div className="prefs-body">
          <Story />
        </div>
      </div>
    ),
  ],
});

export const AlreadyRevoked = meta.story({
  args: {
    manage: async (action) =>
      action.action === "revoke"
        ? { origin, links: [], grants: [{ ...grant, id: "sample-2" }], revoked: false }
        : { origin, links: [], grants: [grant] },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Revoke" }));
    await userEvent.click(canvas.getByRole("button", { name: "Confirm revoke" }));
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "That grant was already removed. Check for other grants.",
    );
    await expect(canvas.queryByText(/sample-1/)).toBeNull();
    await expect(canvas.getByText(/sample-2/)).toBeVisible();
  },
});

export const Share = meta.story({
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("checkbox", { name: "Manage clients" })).not.toBeChecked();
    await userEvent.click(await canvas.findByRole("button", { name: "Create private link" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "invite" });
    const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      await userEvent.click(await canvas.findByRole("button", { name: "Copy host link" }));
      await expect(copy).toHaveBeenCalledExactlyOnceWith(invitation);
      await expect(await canvas.findByRole("button", { name: "Link copied" })).toBeEnabled();
      await expect(canvas.getByRole("status")).toHaveTextContent("once for five minutes");
    } finally {
      copy.mockRestore();
    }
  },
});
export const Link = meta.story({
  beforeEach() {
    let name: string | undefined;
    manage.mockImplementation(async (action) => {
      if (action.action === "rename") name = action.name;
      return { name, links: action.action === "link" ? [link] : [], grants: [] };
    });
  },
  play: async ({ canvas, userEvent }) => {
    const input = await canvas.findByLabelText("This host’s name");
    const button = canvas.getByRole("button", { name: "Link host" });
    await expect(button).toBeDisabled();
    await userEvent.type(input, "Desk");
    await userEvent.click(canvas.getByRole("button", { name: "Save name" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "rename", name: "Desk" });
    const paste = canvas.getByLabelText("Private host link");
    await userEvent.type(paste, "https://studio.example/#host-link=studio.sample");
    await userEvent.click(button);
    await expect(manage).toHaveBeenLastCalledWith({
      action: "link",
      invitation: "https://studio.example/#host-link=studio.sample",
    });
    await expect(await canvas.findByText("Studio")).toBeVisible();
    await expect(paste).toHaveValue("");
    await expect(canvas.queryByText("Create private link")).toBeNull();
  },
});
export const ManagementInvitation = meta.story({
  play: async ({ canvas, userEvent }) => {
    const manager = await canvas.findByRole("checkbox", { name: "Manage clients" });
    await expect(manager).not.toBeChecked();
    await userEvent.click(manager);
    await userEvent.click(canvas.getByRole("button", { name: "Create management link" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "inviteManager", control: false });
    await expect(await canvas.findByRole("button", { name: "Copy host link" })).toBeEnabled();
    await userEvent.click(manager);
    await expect(canvas.queryByRole("button", { name: "Copy host link" })).toBeNull();
    await expect(canvas.getByText(/Previous link still active/)).toBeVisible();
  },
});
export const ControlInvitation = meta.story({
  play: async ({ canvas, userEvent }) => {
    const check = await canvas.findByRole("checkbox", { name: /Allow control/ });
    await expect(check).not.toBeChecked();
    await userEvent.click(check);
    await userEvent.click(canvas.getByRole("button", { name: "Create control link" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "inviteControl" });
    await expect(await canvas.findByRole("button", { name: "Copy host link" })).toBeEnabled();
    await expect(canvas.getByText(/Terminal access stays off/)).toBeVisible();
  },
});
export const UnlinkConfirmation = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Unlink" }));
    await expect(canvas.getByRole("button", { name: "Confirm unlink" })).toBeEnabled();
    await expect(canvas.getByText("Studio")).toBeVisible();
  },
});
export const RevokeConfirmation = meta.story({
  tags: ["phone"],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Revoke" }));
    await expect(canvas.getByRole("button", { name: "Confirm revoke" })).toBeEnabled();
    await expect(canvas.getByText("Cabin")).toBeVisible();
  },
});
export const RemoveAccess = meta.story({
  play: async ({ canvas, userEvent }) => {
    for (const action of ["Unlink", "Revoke"]) {
      await userEvent.click(await canvas.findByRole("button", { name: action }));
      await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    }
    await expect(manage).toHaveBeenLastCalledWith({ action: "list" });
    await userEvent.click(canvas.getByRole("button", { name: "Unlink" }));
    await userEvent.click(canvas.getByRole("button", { name: "Confirm unlink" }));
    await expect(manage).toHaveBeenLastCalledWith({
      action: "unlink",
      id: "studio",
      revision: "first",
    });
    await expect(canvas.queryByText("Studio")).toBeNull();
    await expect(canvas.getByText("Cabin")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Revoke" }));
    await userEvent.click(canvas.getByRole("button", { name: "Confirm revoke" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "revoke", id: "sample-1" });
    await expect(canvas.queryByText("Cabin")).toBeNull();
  },
});
export const Connecting = meta.story({
  args: {
    manage: async (action) =>
      action.action === "link"
        ? new Promise<HostSettings>(() => {})
        : { name: "Desk", origin, links: [], grants: [] },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(await canvas.findByLabelText("Private host link"), invitation);
    await userEvent.click(canvas.getByRole("button", { name: "Link host" }));
    await expect(canvas.getByRole("button", { name: "Updating…" })).toBeDisabled();
    await expect(canvas.getByLabelText("Private host link")).toHaveValue("");
    await expect(canvas.getByRole("button", { name: "Link host" })).toBeDisabled();
  },
});
export const Rejected = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(await canvas.findByLabelText("Private host link"), invitation);
    manage.mockRejectedValueOnce(new Error("This link expired. Create a new one."));
    await userEvent.click(canvas.getByRole("button", { name: "Link host" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("This link expired");
    await expect(canvas.getByLabelText("Private host link")).toHaveValue("");
    await expect(canvas.getByText("Studio")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Refresh hosts" })).toBeEnabled();
  },
});

export const Disabled = meta.story({
  beforeEach() {
    manage.mockRejectedValue(
      Object.assign(new Error("Enable links on both hosts."), { code: "linkedHostsDisabled" }),
    );
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Enable links on both hosts.");
    manage.mockRejectedValueOnce(
      new Error("Linked hosts are off. Start both servers with TUKI_LINKED_HOSTS=1."),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Refresh hosts" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("TUKI_LINKED_HOSTS=1");
  },
});
