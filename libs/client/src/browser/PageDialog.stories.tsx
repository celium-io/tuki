import { expect, fn } from "storybook/test";
import type { BrowserTab, PageDialogKind } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { PageDialog } from "./PageDialog";
import "./browser.css";

function tab(kind: PageDialogKind, message: string): BrowserTab {
  return {
    id: "store",
    kind: "web",
    title: "Workshop",
    url: "https://example.org/workshop",
    loading: false,
    error: null,
    canGoBack: true,
    canGoForward: false,
    agentOwned: false,
    matches: null,
    dialog: { id: "request", origin: "https://example.org", kind, message, defaultPrompt: "Guest" },
  };
}

const meta = preview.meta({
  title: "Workspace/Page Dialog",
  component: PageDialog,
  args: { onError: fn() },
  decorators: [
    (Story) => (
      <div className="tuki-browser" style={{ width: "min(440px,100vw)", height: 340 }}>
        <div className="bp-stage">
          <Story />
        </div>
      </div>
    ),
  ],
});

export const Alert = meta.story({
  args: { tab: tab("alert", "Your order is ready.") },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("dialog")).toHaveTextContent("https://example.org");
    await expect(canvas.getByRole("button", { name: "OK" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  },
});

export const Confirm = meta.story({
  args: { tab: tab("confirm", "Submit this order?") },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("dialog")).toHaveTextContent("Submit this order?");
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});

export const Prompt = meta.story({
  args: { tab: tab("prompt", "Name for collection") },
  tags: ["phone"],
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("textbox", { name: "Your answer" })).toHaveValue("Guest");
    await expect(canvas.getByRole("button", { name: "OK" })).toBeEnabled();
  },
});

export const UnsavedChanges = meta.story({
  args: { tab: tab("beforeunload", "Replace the unsaved changes warning") },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("dialog")).toHaveTextContent("Unsaved changes may be lost");
    await expect(canvas.getByRole("dialog")).not.toHaveTextContent("Replace");
    await expect(canvas.getByRole("button", { name: "Stay" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Leave" })).toBeEnabled();
  },
});
