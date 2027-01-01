import { expect, fn } from "storybook/test";
import preview from "../../.storybook/preview";
import { Approval } from "./Approval";

const meta = preview.meta({
  title: "Chat/Approval",
  component: Approval,
  decorators: [
    (Story) => (
      <div className="transcript">
        <Story />
      </div>
    ),
  ],
  args: {
    request: {
      type: "permission",
      requestId: "1",
      title: "Write a file",
      detail: "apps/desktop/src/renderer/App.tsx",
      options: [
        { id: "no", kind: "reject_once", name: "Deny" },
        { id: "yes", kind: "allow_once", name: "Allow once" },
      ],
    },
    onAnswer: fn(),
  },
});
export const AwaitingDecision = meta.story({
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("Write a file")).toBeVisible();
    await expect(args.onAnswer).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Deny" }));
    await expect(args.onAnswer).toHaveBeenCalledWith("no");
    await expect(args.onAnswer).toHaveBeenCalledOnce();
  },
});
export const DenyWithNote = meta.story({
  args: { onDeny: fn().mockResolvedValue(undefined) },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Deny with a note" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Note to the agent" }), "Use a copy.");
    await userEvent.click(canvas.getByRole("button", { name: "Deny and send note" }));
    await expect(args.onDeny).toHaveBeenCalledWith("Use a copy.");
    await expect(args.onAnswer).not.toHaveBeenCalled();
  },
});
export const ApproveOnce = meta.story({
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Allow once" }));
    await expect(args.onAnswer).toHaveBeenCalledWith("yes");
  },
});
