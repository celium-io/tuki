import { createHost, HostContext } from "../host/host";
import { expect, fn, mocked, within } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { setInstalled } from "../agents/agents";
import { localCapabilities } from "../platform/platform";
import type { Thread } from "../model/model";
import { useChats } from "../chat/state";
import { PanelTabs, SideChatFeedback, ThreadDetails, useSidePanel } from "./SidePanel";

const thread: Thread = {
  id: "route",
  title: "Plan a new trail",
  workspace: "D:/projects/garden",
  updated: 1,
  provider: "codex",
  draft: "",
};
function Details() {
  const panel = useSidePanel(thread.id);
  return (
    <div className="side-view" style={{ width: 360, height: 480 }}>
      <PanelTabs panel={panel} />
      <SideChatFeedback panel={panel} />
      <ThreadDetails panel={panel} />
    </div>
  );
}
const meta = preview.meta({
  title: "Workspace/Thread details",
  component: Details,
  beforeEach() {
    const previous = window.tuki;
    const state = useChats.getState();
    const saved = sessionStorage.getItem("panelTabs");
    sessionStorage.setItem(
      "panelTabs",
      JSON.stringify({ [thread.id]: { tabs: ["details"], active: "details" } }),
    );
    Object.assign(window, {
      tuki: { capabilities: localCapabilities, remote: { request: fn(async () => {}) } },
    });
    useChats.setState({ selected: thread.id, threads: { [thread.id]: thread } });
    return () => {
      if (saved === null) sessionStorage.removeItem("panelTabs");
      else sessionStorage.setItem("panelTabs", saved);
      Object.assign(window, { tuki: previous });
      useChats.setState(state, true);
    };
  },
});

let linked: ReturnType<typeof createHost>;

export const Empty = meta.story({
  beforeEach() {
    const platform = {
      ...window.tuki,
      remote: {
        ...window.tuki.remote,
        request: fn(async () => {
          throw new Error("Cannot create side chat");
        }),
      },
    };
    linked = createHost("orchard", () => platform);
    setInstalled(linked, [], ["codex"]);
    linked.chats.setState(useChats.getState());
    linked.preferences.setState({ labThreadProfiler: false });
    useChats.setState({ error: "Local error" });
    const saved = sessionStorage.getItem("orchard:panelTabs");
    sessionStorage.setItem(
      "panelTabs",
      JSON.stringify({ route: { tabs: ["timeline"], active: "timeline" } }),
    );
    sessionStorage.setItem(
      "orchard:panelTabs",
      JSON.stringify({ route: { tabs: ["details", "timeline"], active: "details" } }),
    );
    return () => {
      if (saved === null) sessionStorage.removeItem("orchard:panelTabs");
      else sessionStorage.setItem("orchard:panelTabs", saved);
    };
  },
  render: () => (
    <HostContext value={linked}>
      <Details />
    </HostContext>
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(JSON.parse(sessionStorage.getItem("panelTabs")!)).toEqual({
      route: { tabs: ["timeline"], active: "timeline" },
    });
    await expect(JSON.parse(sessionStorage.getItem("orchard:panelTabs")!)).toEqual({
      route: { tabs: ["details"], active: "details" },
    });
    await expect(canvas.getByText("Idle")).toBeVisible();
    await expect(canvas.getByText("Codex")).toBeVisible();
    await expect(canvas.getByText("No linked pull requests or issues.")).toBeVisible();
    await expect(canvas.getByText("No side chats yet.")).toBeVisible();
    const create = canvas.getByRole("button", { name: "New side chat" });
    await expect(create).toBeEnabled();
    await userEvent.click(create);
    await checked(
      expect(linked.platform.remote.request).toHaveBeenCalledExactlyOnceWith({
        type: "newSideChat",
        parentId: thread.id,
        handoffPosition: undefined,
        draft: "",
        command: null,
      }),
      { linked: mocked(linked.platform.remote.request).mock.calls },
    );
    await checked(expect(window.tuki.remote.request).not.toHaveBeenCalled(), {
      local: mocked(window.tuki.remote.request).mock.calls,
    });
    const alert = await canvas.findByRole("alert");
    await checked(expect(alert).toHaveTextContent("Error: Cannot create side chat"), {
      linkedError: alert.textContent,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss side chat notice" }));
    await expect(canvas.queryByRole("alert")).toBeNull();
    await checked(expect(useChats.getState().error).toBe("Local error"), {
      localError: useChats.getState().error,
    });
    const details = canvas.getByRole("tab", { name: "Thread details" });
    await userEvent.click(details);
    await userEvent.unhover(details);
    await expect(details).toHaveFocus();
    const github = canvas.getByRole("button", { name: "GitHub" });
    await expect(github).toBeEnabled();
    await expect(github.getBoundingClientRect().width).toBeGreaterThanOrEqual(24);
  },
});

export const Archived = meta.story({
  beforeEach() {
    useChats.setState({ threads: { [thread.id]: { ...thread, archived: true } } });
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Archived")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "GitHub" })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: "New side chat" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Add tab" }));
    await expect(
      await within(document.body).findByRole("menuitem", { name: /New side chat/ }),
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await expect(await canvas.findByRole("tab", { name: "Thread details" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  },
});
