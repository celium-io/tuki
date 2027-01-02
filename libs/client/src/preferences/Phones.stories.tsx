import { expect, fn, spyOn, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { LinkedClients, Phones } from "./Phones";
import { useChats } from "../chat/store";
import type { Platform } from "../platform/platform";
import "./preferences.css";

const origin = "https://workshop.example";
const phone = { id: "sample-1", name: "Workshop phone" };
const manage = fn<NonNullable<Platform["managePhones"]>>();
const meta = preview.meta({
  title: "Preferences/Phones",
  component: Phones,
  args: { manage },
  beforeEach() {
    let devices = [phone];
    manage.mockReset().mockImplementation(async (action) => {
      if (action.action === "revoke") devices = devices.filter(({ id }) => id !== action.id);
      return { origin, devices, pair: action.action === "pair" ? "a".repeat(43) : undefined };
    });
  },
  decorators: [
    (Story) => (
      <div className="prefs" style={{ display: "block", maxWidth: 680 }}>
        <div className="prefs-body">
          <Story />
        </div>
      </div>
    ),
  ],
});
export const PairAndRevoke = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Revoke" }));
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(manage).not.toHaveBeenCalledWith({ action: "revoke", id: "sample-1" });
    await userEvent.click(canvas.getByRole("button", { name: "Revoke" }));
    await userEvent.click(canvas.getByRole("button", { name: "Confirm revoke" }));
    await expect(manage).toHaveBeenCalledWith({ action: "revoke", id: "sample-1" });
    await expect(await canvas.findByText("No paired devices.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Refresh devices" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "list" });
    await expect(canvas.getByText("No paired devices.")).toBeVisible();
    const message = "Check the private HTTPS address.";
    useChats.setState({ hostWarning: { kind: "phone", reason: "invalidOrigin", message } });
    await expect(await canvas.findByRole("alert")).toHaveTextContent(message);
    await expect(canvas.queryByRole("button", { name: "Pair a phone" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Pair web browser" })).toBeNull();
    const local = { origin: "http://127.0.0.1:4321", devices: [], pair: "a".repeat(43) };
    const copy = { name: "Copy private link" };
    const pairLocal = { name: "Pair local browser" };
    async function restartWeb() {
      useChats.setState({ hostWarning: { kind: "web", message: "Reconnecting…" } });
      await expect(await canvas.findByText("Reconnecting…")).toBeVisible();
      await expect(canvas.queryByRole("button", pairLocal)).toBeNull();
      await expect(canvas.queryByRole("button", copy)).toBeNull();
      useChats.setState({ hostWarning: undefined });
      await canvas.findByRole("button", pairLocal);
    }
    manage.mockResolvedValueOnce(local);
    await userEvent.click(canvas.getByRole("button", pairLocal));
    await expect(await canvas.findByRole("button", copy)).toBeEnabled();
    await restartWeb();
    await expect(canvas.queryByRole("button", copy)).toBeNull();
    let finish!: (reply: typeof local) => void;
    manage.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await userEvent.click(canvas.getByRole("button", pairLocal));
    await expect(canvas.getByRole("button", pairLocal)).toBeDisabled();
    await restartWeb();
    finish(local);
    await waitFor(() => expect(canvas.getByRole("button", pairLocal)).toBeEnabled());
    await expect(canvas.queryByRole("button", copy)).toBeNull();
    await userEvent.click(await canvas.findByRole("button", { name: "Pair a phone" }));
    const code = await canvas.findByRole("img", { name: "Private phone pairing code" });
    await expect(code).toBeVisible();
    await expect(code.getBoundingClientRect()).toMatchObject({ width: 208, height: 208 });
    await expect(canvas.getByRole("button", { name: "Copy private link" })).toBeEnabled();
    await expect(canvas.queryByText(phone.name)).toBeNull();
  },
});

export const AlreadyRevoked = meta.story({
  args: {
    manage: async (action) =>
      action.action === "revoke"
        ? { origin, devices: [{ ...phone, id: "sample-2" }], revoked: false }
        : { origin, devices: [phone] },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Revoke" }));
    await userEvent.click(canvas.getByRole("button", { name: "Confirm revoke" }));
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "That pairing was already removed. Check for other pairings.",
    );
    await expect(canvas.queryByText(/sample-1/)).toBeNull();
    await expect(canvas.getByText(/sample-2/)).toBeVisible();
  },
});

export const CheckingDevices = meta.story({
  args: { manage: () => new Promise(() => {}) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Checking devices…")).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
});

export const ListFailed = meta.story({
  beforeEach() {
    manage.mockRejectedValue(new Error("Host disconnected"));
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Unable to list devices.");
    await expect(manage).toHaveBeenCalledWith({ action: "list" });
    await expect(canvas.queryByRole("button")).toBeNull();
  },
});

export const RevokeConfirmation = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Revoke" }));
    await expect(canvas.getByText(phone.name)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Confirm revoke" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(manage).not.toHaveBeenCalledWith({ action: "revoke", id: phone.id });
  },
});

export const RevokeFailed = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Revoke" }));
    manage.mockRejectedValueOnce(new Error("Host disconnected"));
    await userEvent.click(canvas.getByRole("button", { name: "Confirm revoke" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "revoke", id: phone.id });
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not update client access.",
    );
    await expect(canvas.getByText(phone.name)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Refresh devices" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Revoke" })).toBeEnabled();
  },
});

export const PairingLinkCopyFailed = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Pair a phone" }));
    const button = await canvas.findByRole("button", { name: "Copy private link" });
    const copy = spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Denied"));
    try {
      await userEvent.click(button);
      await expect(copy).toHaveBeenCalledOnce();
      await expect(await canvas.findByRole("alert")).toHaveTextContent(
        "Could not copy. Try again.",
      );
      await expect(canvas.getByRole("img", { name: "Private phone pairing code" })).toBeVisible();
      await expect(button).toHaveTextContent("Copy private link");
    } finally {
      copy.mockRestore();
    }
  },
});

export const PairingLinkCopied = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Pair a phone" }));
    const button = await canvas.findByRole("button", { name: "Copy private link" });
    const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      await userEvent.click(button);
      await expect(copy).toHaveBeenCalledExactlyOnceWith(origin + "/#pair=" + "a".repeat(43));
      await expect(await canvas.findByRole("button", { name: "Link copied" })).toBeVisible();
      await expect(canvas.queryByRole("alert")).toBeNull();
    } finally {
      copy.mockRestore();
    }
  },
});
export const Disabled = meta.story({
  args: { manage: async () => ({ origin: null, devices: [] }) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/Remote access off/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Pair a phone" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Refresh devices" })).toBeEnabled();
    await expect(canvas.getByText("No paired devices.")).toBeVisible();
  },
});
export const RevokeOffline = meta.story({
  beforeEach() {
    let devices = [phone, { id: "sample-2", name: "Garden laptop" }];
    manage.mockImplementation(async (action) => {
      if (action.action === "revoke") devices = devices.filter(({ id }) => id !== action.id);
      return { origin: null, devices };
    });
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(phone.name)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Pair a phone" })).toBeNull();
    await userEvent.click(canvas.getAllByRole("button", { name: "Revoke" })[0]!);
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(manage).not.toHaveBeenCalledWith({ action: "revoke", id: phone.id });
    await userEvent.click(canvas.getAllByRole("button", { name: "Revoke" })[0]!);
    await userEvent.click(canvas.getByRole("button", { name: "Confirm revoke" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "revoke", id: phone.id });
    await userEvent.click(canvas.getByRole("button", { name: "Refresh devices" }));
    await expect(manage).toHaveBeenLastCalledWith({ action: "list" });
    await expect(canvas.queryByText(phone.name)).toBeNull();
    await expect(canvas.getByText("Garden laptop")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Revoke" })).toBeEnabled();
  },
});

export const LinkedWorkspace = meta.story({
  render: () => <LinkedClients manage={manage} host="studio" revision="sample" name="Studio" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Pair web browser" }));
    await expect(manage).toHaveBeenLastCalledWith({
      action: "linked",
      host: "studio",
      revision: "sample",
      operation: { action: "pairWorkspace" },
    });
    await expect(canvas.queryByRole("button", { name: "Pair local browser" })).toBeNull();
    await expect(canvas.getByRole("heading", { name: "Studio" })).toBeVisible();
  },
});
