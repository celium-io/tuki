import { expect, fn } from "storybook/test";
import preview from "../../.storybook/preview";
import { BrowserPanel } from "./BrowserPanel";
import { browser, type BrowserView } from "./client";
import { setupWorkspace, workspaceFrame, noop } from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

function browserTab(host: "desktop" | "headless", error: string | null = null) {
  browser.list = async () => ({
    host,
    activeId: "acp",
    tabs: [
      {
        id: "acp",
        kind: "web",
        title: "ACP Reference",
        url: "https://agentclientprotocol.com",
        loading: false,
        error,
        canGoBack: true,
        canGoForward: false,
        agentOwned: true,
        matches: null,
      },
    ],
  });
}
let publishNative: (state: BrowserView) => void;
export const NativeBrowser = meta.story({
  beforeEach() {
    browserTab("desktop");
    const list = browser.list;
    browser.list = async () => ({ ...(await list()), awaitingNative: true });
    browser.onChange = (listener) => {
      publishNative = listener;
      return noop;
    };
    window.tuki.browser.layout = fn(async () => {});
  },
  render: () => <BrowserPanel onCapture={noop} onClose={noop} />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Connecting to browser…")).toBeVisible();
    await expect(window.tuki.browser.layout).not.toHaveBeenCalled();
    publishNative({ ...(await browser.list()), awaitingNative: false });
    await userEvent.click(await canvas.findByRole("button", { name: /Find in page/ }));
    const search = await canvas.findByLabelText("Find in page");
    await userEvent.type(search, "session");
    await expect(search).toHaveValue("session");
    await expect(browser.find).toHaveBeenLastCalledWith("acp", "session");
  },
});
export const StreamedBrowser = meta.story({
  beforeEach() {
    browserTab("headless");
    const previous = browser.request;
    browser.request = fn(async () => undefined);
    return () => {
      browser.request = previous;
    };
  },
  render: () => <BrowserPanel onCapture={noop} onClose={noop} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByLabelText("Page")).toBeVisible();
    await expect(browser.request).toHaveBeenCalledWith(
      expect.objectContaining({ type: "viewport", id: "acp" }),
    );
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});
export const BrowserError = meta.story({
  beforeEach() {
    browserTab("headless", "Could not load this page.");
  },
  render: () => <BrowserPanel onCapture={noop} onClose={noop} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Could not load this page.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Try again" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Attach screenshot to draft" })).toBeNull();
    await expect(canvas.queryByLabelText("Page")).toBeNull();
  },
});
