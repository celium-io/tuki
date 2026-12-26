import { expect, fn } from "storybook/test";
import preview from "../../.storybook/preview";
import { SecretPrompt } from "./SecretPrompt";

const request = fn(async (_command: unknown) => {});
const thread = { id: "demo", provider: "claude" };
const details = {
  requestId: "demo-request",
  label: "Registry token",
  reason: "Sign in to the registry for this project with the local package manager.",
};
const meta = preview.meta({
  title: "Chat/Credential request",
  beforeEach() {
    const previous = window.tuki;
    request.mockReset();
    Object.assign(window, { tuki: { remote: { request } } });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
  render: () => (
    <SecretPrompt thread={thread} request={{ ...details, expiresAt: Date.now() + 50_000 }} />
  ),
});

export const ShareOnce = meta.story({
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByLabelText(details.label);
    const share = canvas.getByRole("button", { name: "Share once" });
    await expect(input).toHaveAttribute("type", "password");
    await expect(input).toHaveAttribute("autocomplete", "off");
    await expect(canvas.getByText(/Claude Code requests a credential/)).toBeVisible();
    await userEvent.click(share);
    await expect(request).not.toHaveBeenCalled();
    await userEvent.type(input, "test-only");
    await userEvent.click(share);
    await expect(input).toHaveValue("");
    await expect(share).toBeDisabled();
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "answerSecret",
      threadId: thread.id,
      requestId: details.requestId,
      value: "test-only",
    });
  },
});

export const Decline = meta.story({
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByLabelText(details.label);
    await userEvent.type(input, "discard-me");
    await userEvent.click(canvas.getByRole("button", { name: "Decline" }));
    await expect(input).toHaveValue("");
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "declineSecret",
      threadId: thread.id,
      requestId: details.requestId,
    });
  },
});

export const Expired = meta.story({
  render: () => <SecretPrompt thread={thread} request={{ ...details, expiresAt: 1 }} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Credential request expired.");
    await expect(canvas.queryByLabelText(details.label)).toBeNull();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
});

export const DeliveryFailure = meta.story({
  play: async ({ canvas, userEvent }) => {
    request.mockRejectedValueOnce(new Error("test-only"));
    const input = canvas.getByLabelText(details.label);
    await userEvent.type(input, "test-only");
    await userEvent.click(canvas.getByRole("button", { name: "Share once" }));
    await expect(await canvas.findByRole("alert")).not.toHaveTextContent("test-only");
    await expect(input).toHaveValue("");
    await expect(request).toHaveBeenCalledTimes(1);
  },
});
