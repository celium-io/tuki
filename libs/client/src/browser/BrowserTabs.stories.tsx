import { useState } from "react";
import { expect, fn, mocked } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { BrowserPanel } from "./BrowserPanel";
import { browser, type BrowserView } from "./client";
import { setupWorkspace, workspaceFrame, noop } from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

function browserTab(host: "desktop" | "headless", error: string | null = null) {
  browser.state = {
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
  };
}
let publishNative: (state: BrowserView) => void;
export const NativeBrowser = meta.story({
  beforeEach() {
    browserTab("desktop");
    browser.state!.awaitingNative = true;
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
    browser.state = { ...browser.state!, awaitingNative: false };
    publishNative(browser.state);
    await userEvent.click(await canvas.findByRole("button", { name: /Find in page/ }));
    const search = await canvas.findByLabelText("Find in page");
    await userEvent.type(search, "session");
    await expect(search).toHaveValue("session");
    await expect(browser.find).toHaveBeenLastCalledWith("acp", "session");
  },
});
function ReopenBrowser() {
  const [open, setOpen] = useState(true);
  return open ? (
    <>
      <button onClick={() => setOpen(false)}>
        {browser.state ? "Close panel" : "Close while connecting"}
      </button>
      <BrowserPanel onCapture={noop} onClose={() => setOpen(false)} />
    </>
  ) : (
    <button onClick={() => setOpen(true)}>Reopen browser</button>
  );
}
const stopWatch = fn();
const unsubscribe = fn();
const subscribe = fn(() => unsubscribe);
export const StreamedBrowser = meta.story({
  beforeEach() {
    browser.state = undefined;
    stopWatch.mockClear();
    unsubscribe.mockClear();
    browser.watch = fn(() => stopWatch);
    subscribe.mockClear();
    browser.onChange = subscribe;
    const previous = browser.request;
    browser.request = fn(async () => undefined);
    return () => {
      browser.request = previous;
    };
  },
  render: () => <ReopenBrowser />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Close while connecting" }));
    await checked(expect(unsubscribe).toHaveBeenCalledTimes(subscribe.mock.calls.length), {
      connecting: subscribe.mock.calls.length - unsubscribe.mock.calls.length,
    });
    await expect(browser.watch).not.toHaveBeenCalled();
    browserTab("headless");
    await userEvent.click(canvas.getByRole("button", { name: "Reopen browser" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Go back" }));
    await checked(expect(browser.request).toHaveBeenCalledWith({ type: "back", id: "acp" }), {
      back: mocked(browser.request).mock.calls.filter(([action]) => action.type === "back"),
    });
    await expect(canvas.getByRole("button", { name: "Go forward" })).toBeDisabled();
    const stops = stopWatch.mock.calls.length;
    const removals = unsubscribe.mock.calls.length;
    await userEvent.click(canvas.getByRole("button", { name: "Close panel" }));
    await checked(expect(stopWatch).toHaveBeenCalledTimes(stops + 1), {
      stopped: stopWatch.mock.calls.length - stops,
    });
    await checked(expect(unsubscribe).toHaveBeenCalledTimes(removals + 1), {
      removed: unsubscribe.mock.calls.length - removals,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Reopen browser" }));
    await expect(await canvas.findByRole("button", { name: "Go back" })).toBeEnabled();
    await checked(expect(browser.watch).toHaveBeenCalledTimes(stopWatch.mock.calls.length + 1), {
      active: mocked(browser.watch).mock.calls.length - stopWatch.mock.calls.length,
    });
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
