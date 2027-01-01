import { expect, fn, spyOn, waitFor, within } from "storybook/test";
import { setupWorkspace, thread } from "../../.storybook/workspace";
import { Sidebar } from "../app/Sidebar";
import { chatActions, useChats } from "../chat/store";
import Answer from "../chat/Answer";
import preview from "../../.storybook/preview";
import { sampleHosts } from "../../.storybook/hosts";
import { HostPicker, HostName, HostSwitcher } from "./HostSwitcher";
import { LinkedProjects, LocalHostLabel } from "./LinkedProjects";
import { createHost, HostContext } from "./host";
import type { Platform } from "../platform/platform";
import { alertKey } from "../transport/notifications";
import { patchHosts } from "../model/linkedHosts";

const platform = () =>
  ({ capabilities: {}, remote: { request: fn(async () => {}) } }) as unknown as Platform;
const external = fn(async (_url: string) => {});
let home: ReturnType<typeof createHost>;
let studio: ReturnType<typeof createHost>;
const select = fn(async ({ threadId }: { threadId: string }) => {
  studio.chats.setState({ selected: threadId });
});

function Projects() {
  const hasProjects = useChats((state) => state.projects.length > 0);
  return hasProjects ? (
    <Sidebar onOpenProject={fn()} onEdit={fn()} onPage={fn()} onSearch={fn()} />
  ) : (
    <>
      <LocalHostLabel />
      <LinkedProjects />
    </>
  );
}

function Example({ control }: { control: boolean }) {
  studio = createHost(
    "studio",
    () =>
      ({
        capabilities: {},
        remote: { request: select },
      }) as unknown as Platform,
  );
  const hosts = sampleHosts("survey", "/trails");
  studio.chats.setState({
    selected: "survey",
    threads: {
      survey: { ...thread, id: "survey" },
      detour: { ...thread, id: "detour", title: "Check the diversion" },
    },
  });
  home.chats.setState({
    hosts: control
      ? patchHosts(hosts, {
          name: "Desk",
          linked: {
            studio: { origin: "https://studio.example", status: "connected", control: "first" },
          },
        })
      : hosts,
  });
  home.openLink = () => ({ host: studio, ready: Promise.resolve(), close() {} });
  return (
    <HostContext value={home}>
      <HostSwitcher>
        <div style={{ width: 320, maxWidth: "100%" }}>
          <HostPicker />
          <Projects />
          <div className="permission-summary">
            <HostName />
          </div>
          <Answer text="[Trail guide](https://example.org/trail)" />
        </div>
      </HostSwitcher>
    </HostContext>
  );
}

const meta = preview.meta({
  title: "Hosts/Switcher",
  component: Example,
  beforeEach() {
    home = createHost("", platform);
    const restore = setupWorkspace();
    external.mockClear();
    window.tuki.openExternal = external;
    return restore;
  },
  args: { control: true },
});

export const ActiveHost = meta.story({
  play: async ({ canvas, userEvent }) => {
    const picker = canvas.getByRole("combobox", { name: "Active host" });
    await expect(picker).toHaveValue("");
    await expect(canvas.getByText("1 waiting")).toBeVisible();
    await expect(canvas.getByRole("option", { name: /Cabin/ })).toBeDisabled();
    const connect = home.openLink!;
    // Deleting the first destination before the handshake returns a fallback.
    // The transport rejects that snapshot. The second click needs its own viewer.
    let deleted!: () => void;
    const stale = new Promise<void>((_, reject) => {
      deleted = () => reject(new Error("First thread removed"));
    });
    const close = fn();
    home.openLink = () => ({ host: createHost("studio", platform), ready: stale, close });
    await userEvent.click(canvas.getByRole("button", { name: /Detour options/ }));
    await expect(canvas.getByText("Opening…")).toBeVisible();
    const fresh = fn(connect);
    home.openLink = fresh;
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    deleted();
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    await expect(fresh).toHaveBeenCalledWith(
      { id: "studio", revision: "first" },
      "survey",
      expect.any(Function),
    );
    await expect(canvas.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue("studio"));
    await expect(studio.chats.getState().selected).toBe("survey");
    await expect(canvas.getByRole("button", { name: "Return to Desk" })).toBeVisible();
    await expect(canvas.getByText("Original host")).toBeVisible();
    // End that viewer, then change the local selection during a new handshake.
    fresh.mock.calls[0]![2]();
    await expect(
      await canvas.findByText(/Access to/, { selector: ".host-ended" }),
    ).toHaveTextContent("Access to Studio ended.");
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    await userEvent.selectOptions(canvas.getByRole("combobox"), "studio");
    await userEvent.click(await canvas.findByRole("button", { name: "Return to Desk" }));
    await userEvent.click(await canvas.findByText("Show hosts"));
    const visible = canvas.getByRole("checkbox", { name: "Studio" });
    await userEvent.click(visible);
    const cached = home.chats.getState().hosts!;
    const rowBefore = cached.linked.get("studio")!;
    home.chats.setState({
      hosts: patchHosts(cached, {
        linked: { studio: { origin: rowBefore.origin, status: "ended" } },
      }),
    });
    await waitFor(() => expect(canvas.getByRole("checkbox", { name: /Studio/ })).not.toBeChecked());
    await new Promise(requestAnimationFrame);
    await waitFor(() => expect(canvas.queryByText(/Access to/)).toBeNull());
    home.chats.setState({ hosts: cached });
    await userEvent.click(visible);
    await userEvent.click(canvas.getByText("Show hosts"));
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    let end!: () => void;
    home.openLink = (...args) => {
      end = args[2];
      return { ...connect(...args), ready };
    };
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    await expect(canvas.getByText("Opening…")).toBeVisible();
    home.chats.setState({ threads: { survey: { ...thread, id: "survey" } } });
    const local = chatActions(home).selectThread("survey");
    home.chats.setState({ selected: "survey" });
    await local;
    release();
    await waitFor(() => expect(canvas.queryByText("Opening…")).toBeNull());
    await expect(canvas.getByRole("combobox")).toHaveValue("");
    end();
    // Reversing the two clicks must reverse the winner. A late local
    // snapshot is not another click and must not cancel the host switch.
    home.chats.setState({ selected: "" });
    const oldClick = chatActions(home).selectThread("survey");
    let finish!: () => void;
    const opening = new Promise<void>((resolve) => {
      finish = resolve;
    });
    home.openLink = (...args) => ({ ...connect(...args), ready: opening });
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    await expect(canvas.getByText("Opening\u2026")).toBeVisible();
    home.chats.setState({ selected: "survey" });
    await oldClick;
    finish();
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue("studio"));
    home.chats.setState({ selected: "", threads: {} });
    home.openLink = connect;
    await expect(await canvas.findByText("Studio · https://studio.example")).toBeVisible();
    await expect(canvas.getByRole("combobox")).toHaveValue("studio");
    window.dispatchEvent(new Event("tuki-show-chat"));
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    select.mockClear();
    // Acknowledge the first click but hold its snapshot while the viewer
    // changes their mind and returns to the thread still in the cache.
    select.mockResolvedValueOnce(undefined);
    await userEvent.click(canvas.getByRole("button", { name: /Detour options/ }));
    await waitFor(() => expect(select).toHaveBeenCalledTimes(1));
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    studio.chats.setState({ selected: "detour" });
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue("studio"));
    await expect(studio.chats.getState().selected).toBe("survey");
    await expect(select.mock.calls.map(([command]) => command.threadId)).toEqual([
      "detour",
      "survey",
    ]);
    window.dispatchEvent(new Event("tuki-show-chat"));
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    // Leave Studio after an ordinary sidebar request is acknowledged but
    // before the new selection arrives. Explicitly reopen the cached thread.
    await userEvent.selectOptions(canvas.getByRole("combobox"), "studio");
    // The active viewer can disconnect while its directory entry still says connected.
    const resolved = studio.chats.getState().threads;
    studio.chats.setState({
      projects: [thread.workspace],
      threads: { ...resolved, survey: { ...resolved.survey!, waiting: true } },
    });
    await userEvent.click(await canvas.findByRole("button", { name: "Inbox 1" }));
    const inbox = canvas.getByRole("region", { name: "Needs attention" });
    await expect(within(inbox).queryByRole("button")).toBeVisible();
    studio.chats.setState({ disconnected: true });
    await waitFor(() => expect(inbox).toHaveTextContent(/Offline.*Studio/));
    await expect(within(inbox).queryByRole("button")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Inbox" })).toBeVisible();
    studio.chats.setState({ disconnected: false, threads: resolved });
    await waitFor(() => expect(inbox).not.toHaveTextContent("Studio"));
    await expect(within(inbox).queryByRole("button")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Inbox" }));
    select.mockClear();
    select.mockResolvedValueOnce(undefined);
    const detour = { name: /^Check the diversion/ };
    await userEvent.click(await canvas.findByRole("button", detour));
    await expect(
      canvas.getByRole("button", { name: "Actions for Check the diversion" }),
    ).toBeEnabled();
    await expect(select).toHaveBeenCalledTimes(1);
    await userEvent.selectOptions(canvas.getByRole("combobox"), "");
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    await expect(canvas.getByRole("combobox")).toHaveValue("");
    studio.chats.setState({ selected: "detour", projects: [] });
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue("studio"));
    await expect(select.mock.calls.map(([command]) => command.threadId)).toEqual([
      "detour",
      "survey",
    ]);
    await expect(studio.chats.getState().selected).toBe("survey");
    window.dispatchEvent(new Event("tuki-show-chat"));
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    // On the active host, opening an alert must not queue a selection
    // behind the sidebar snapshot and send it after New thread.
    await userEvent.selectOptions(canvas.getByRole("combobox"), "studio");
    studio.chats.setState({ projects: [thread.workspace] });
    const original = home.chats.getState().hosts!;
    const row = original.linked.get("studio")!;
    const survey = row.threads.get("survey")!;
    const previousMode = localStorage.getItem(alertKey);
    try {
      localStorage.setItem(alertKey, "attention");
      const quiet = patchHosts(original, {
        linked: {
          studio: {
            ...row,
            name: "NorthwestFieldSurveyStation",
            threads: { survey: { ...survey, waiting: false } },
          },
        },
      });
      home.chats.setState({ hosts: quiet });
      await canvas.findByRole("option", { name: "NorthwestFieldSurveyStation" });
      select.mockClear();
      select.mockResolvedValueOnce(undefined);
      await userEvent.click(canvas.getByRole("button", detour));
      home.chats.setState({
        hosts: patchHosts(quiet, {
          linked: { studio: { ...quiet.linked.get("studio")!, threads: { survey } } },
        }),
      });
      const open = await canvas.findByRole("button", { name: "Open thread" });
      const banner = open.closest<HTMLElement>('[role="status"]')!;
      banner.style.width = "296px";
      const fits = banner.scrollWidth <= banner.clientWidth;
      await userEvent.click(open);
      select.mockResolvedValueOnce(undefined);
      await userEvent.click(canvas.getByRole("button", { name: "New thread", exact: true }));
      studio.chats.setState({ selected: "new" });
      await waitFor(() => expect(canvas.queryByText("Opening\u2026")).toBeNull());
      await expect(select.mock.calls.map(([command]) => command.threadId)).toEqual([
        "detour",
        "survey",
        undefined,
      ]);
      await expect(select).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "newScratch" }),
      );
      await expect(studio.chats.getState().selected).toBe("new");
      await expect(fits).toBe(true);
    } finally {
      if (previousMode === null) localStorage.removeItem(alertKey);
      else localStorage.setItem(alertKey, previousMode);
      home.chats.setState({ hosts: original });
      studio.chats.setState({ selected: "survey", projects: [] });
    }
    await userEvent.selectOptions(canvas.getByRole("combobox"), "");
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    // Creating a thread also changes selection. Its snapshot can arrive
    // after leaving the host, but before the reply to the new explicit click.
    await userEvent.selectOptions(canvas.getByRole("combobox"), "studio");
    studio.chats.setState({ projects: [thread.workspace] });
    select.mockClear();
    select.mockResolvedValueOnce(undefined);
    await userEvent.click(await canvas.findByRole("button", { name: "New thread", exact: true }));
    await expect(select).toHaveBeenCalledWith(expect.objectContaining({ type: "newScratch" }));
    await userEvent.selectOptions(canvas.getByRole("combobox"), "");
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    let confirm!: () => void;
    select.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          confirm = resolve;
        }),
    );
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    await expect(select).toHaveBeenLastCalledWith(
      expect.objectContaining({
        threadId: "survey",
        action: { type: "selectThread" },
      }),
    );
    studio.chats.setState({ selected: "new", projects: [] });
    confirm();
    await expect(canvas.getByRole("combobox")).toHaveValue("");
    studio.chats.setState({ selected: "survey" });
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue("studio"));
    window.dispatchEvent(new Event("tuki-show-chat"));
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    // Expire only this navigation's deadline. The snapshot can still arrive.
    const clock = spyOn(window, "setTimeout");
    try {
      select.mockResolvedValueOnce(undefined);
      await userEvent.click(canvas.getByRole("button", { name: /Detour options/ }));
      const deadline = () => clock.mock.calls.find(([, delay]) => delay === 10000);
      await waitFor(() => expect(deadline()).toBeDefined());
      deadline()![0]();
      await expect(await canvas.findByRole("alert")).toBeVisible();
    } finally {
      clock.mockRestore();
    }
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    await expect(canvas.getByRole("combobox")).toHaveValue("");
    studio.chats.setState({ selected: "detour" });
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue("studio"));
    await expect(studio.chats.getState().selected).toBe("survey");
    await userEvent.click(canvas.getByRole("link", { name: "Trail guide" }));
    await expect(external).toHaveBeenCalledExactlyOnceWith("https://example.org/trail");
    window.dispatchEvent(new Event("tuki-show-chat"));
    await waitFor(() => expect(canvas.getByRole("combobox")).toHaveValue(""));
    // The old selection fails when another viewer deletes its destination.
    // That failure belongs to the old click, not the valid one waiting behind it.
    select.mockResolvedValueOnce(undefined);
    await userEvent.click(canvas.getByRole("button", { name: /Detour options/ }));
    await expect(canvas.getByText("Opening…")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    await expect(canvas.getByRole("combobox")).toHaveValue("");
    studio.chats.setState({ threads: { survey: { ...thread, id: "survey" } } });
    await expect(await canvas.findByText("Studio · https://studio.example")).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();
    const hosts = home.chats.getState().hosts;
    home.chats.setState({ disconnected: true, hosts: undefined });
    await waitFor(() => expect(canvas.queryByRole("combobox")).toBeNull());
    home.chats.setState({ disconnected: false, hosts });
    await expect(await canvas.findByRole("combobox")).toHaveValue("");
    await userEvent.click(canvas.getByRole("button", { name: /Survey the east trail/ }));
    await expect(await canvas.findByText("Studio · https://studio.example")).toBeVisible();
  },
});

export const ViewOnly = meta.story({
  args: { control: false },
  play: async ({ canvas, userEvent }) => {
    const hosts = home.chats.getState().hosts!;
    const studio = hosts.linked.get("studio")!;
    const survey = studio.threads.get("survey")!;
    home.chats.setState({
      hosts: patchHosts(hosts, {
        linked: {
          studio: {
            ...studio,
            threads: {
              survey: { ...survey, updated: 0 },
              detour: { ...studio.threads.get("detour")!, updated: 2 ** 63 },
            },
          },
        },
      }),
    });
    await waitFor(() => expect(canvas.getAllByRole("time")).toHaveLength(1));
    home.chats.setState({ hosts });
    await waitFor(() => expect(canvas.getAllByRole("time")).toHaveLength(3));
    await expect(canvas.getByRole("option", { name: /Studio/ })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: /Survey/ })).toBeNull();
    await userEvent.click(canvas.getByText("Show hosts"));
    await userEvent.click(canvas.getByRole("checkbox", { name: "Studio" }));
    await expect(canvas.queryByText("Survey the east trail")).toBeNull();
    await expect(canvas.getByText("Winter route")).toBeVisible();
  },
});
