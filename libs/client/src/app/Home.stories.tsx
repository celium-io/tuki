import { expect, fn, waitFor, within } from "storybook/test";
import type { HomePlacement } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { chat, request, root, setupWorkspace, thread } from "../../.storybook/workspace";
import { ReplyLost } from "../platform/platform";
import { useChats } from "../chat/store";
import { createHost, HostContext } from "../host/host";
import { arrangeHome } from "../model/home";
import type { Thread } from "../model/model";
import { Phone } from "../phone/PhoneView";
import { usePreferences } from "../preferences/store";
import { App } from "./App";
import { ThreadList } from "./AttentionList";
import { Home } from "./Home";
import { ScheduleRuns } from "./ScheduleRuns";

const coast = "D:/projects/coast";
const minutes = (count: number) => Date.now() - count * 60_000;
const threads: Record<string, Thread> = {
  demo: { ...thread, updated: minutes(4) },
  crossing: {
    ...thread,
    id: "crossing",
    title: "Approve the river crossing",
    updated: minutes(2),
    waiting: true,
  },
  tides: {
    ...thread,
    id: "tides",
    title: "Compare tide tables",
    workspace: coast,
    provider: "claude",
    updated: minutes(1),
    waiting: true,
    sideChat: true,
  },
  markers: {
    ...thread,
    id: "markers",
    title: "Update trail markers",
    workspace: coast,
    updated: minutes(12),
    busy: true,
  },
  map: {
    ...thread,
    id: "map",
    title: "Redraw the map legend so every symbol stays readable on a small screen",
    provider: "claude",
    updated: minutes(95),
    unread: true,
  },
  old: { ...thread, id: "old", title: "Archived survey", archived: true, waiting: true },
};
const back = fn();
const openThread = (threadId: string) => ({
  type: "thread",
  threadId,
  action: { type: "selectThread" },
  handoffPosition: undefined,
});
const requests = () => request.mock.calls.map(([command]) => command);

const meta = preview.meta({
  title: "Workspace/Home",
  component: Home,
  args: { onChat: back },
  decorators: [
    (Story) => (
      <div className="workspace-view" style={{ height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
  beforeEach() {
    const preferences = usePreferences.getState();
    const cleanup = setupWorkspace();
    back.mockClear();
    request.mockReset();
    usePreferences.setState({ labHome: true, homeLayout: arrangeHome() });
    useChats.setState({ projects: [root, coast], threads, error: undefined, disconnected: false });
    return () => {
      cleanup();
      usePreferences.setState(preferences, true);
    };
  },
});

export const Projects = meta.story({
  render: () => <App />,
  decorators: [(Story) => <Story />],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Update trail markers/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Home" }));
    const prompt = await canvas.findByRole("textbox", { name: "New prompt" });
    await userEvent.type(prompt, "Plan a walk");
    // The earlier sidebar selection arrives after Home opened.
    useChats.setState({ selected: "markers", chats: { demo: chat, markers: chat } });
    await expect(
      await canvas.findByRole("button", { name: /^Update trail markers/, current: "page" }),
    ).toBeVisible();
    await expect(prompt).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Project" })).toHaveDisplayValue("trails");
    await userEvent.clear(prompt);
    const first = within(canvas.getByRole("region", { name: "Recent work" }));
    await userEvent.click(first.getByRole("button", { name: /Review changes/ }));
    await expect(request).toHaveBeenLastCalledWith(openThread("demo"));
    useChats.setState({ selected: "demo" });
    await waitFor(() => expect(prompt).not.toBeInTheDocument());
    await userEvent.click(canvas.getByRole("button", { name: "Home" }));
    await expect(await canvas.findByRole("textbox", { name: "New prompt" })).toBeVisible();
    const attention = within(canvas.getByRole("region", { name: "Needs attention" }));
    const names = attention.getAllByRole("button").map((row) => row.textContent);
    await expect(names).toEqual([
      expect.stringContaining("Compare tide tables"),
      expect.stringContaining("Approve the river crossing"),
    ]);
    await expect(attention.getAllByRole("button")[0]).toHaveTextContent("coast · Side chat");
    const running = canvas.getByRole("region", { name: "Running" });
    await expect(running).toHaveTextContent("Update trail markers");
    const recent = canvas.getByRole("region", { name: "Recent work" });
    await expect(recent).toHaveTextContent(/Review changes.*4m.*Redraw the map legend/);
    const run = {
      ...thread,
      title: "Weather",
      scheduleId: "forecast",
      scheduleStatus: "completed" as const,
    };
    useChats.setState({
      threads: {
        ...threads,
        early: { ...run, id: "early", scheduleStartedAt: 10 },
        late: { ...run, id: "late", scheduleStartedAt: 20 },
      },
    });
    const group = await within(recent).findByRole("button", { name: /Weather.*2 runs/ });
    await userEvent.click(group);
    const runs = within(recent).getAllByRole("button", { name: /Weather.*completed/ });
    await expect(runs).toHaveLength(2);
    await userEvent.click(runs[1]!);
    await expect(request).toHaveBeenLastCalledWith(openThread("early"));
    await expect(canvas.queryByText("Archived survey")).toBeNull();
    await userEvent.click(attention.getAllByRole("button")[0]!);
    await expect(request).toHaveBeenLastCalledWith(openThread("tides"));
    useChats.setState({ threads });
  },
});

export const TurnedOff = meta.story({
  render: () => <App />,
  decorators: [(Story) => <Story />],
  beforeEach: () => usePreferences.setState({ labHome: false }),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("button", { name: "Home" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: /^Inbox/ }));
    const inbox = within(canvas.getByRole("region", { name: "Needs attention" }));
    await expect(inbox.getAllByRole("button")).toHaveLength(2);
    await expect(inbox.getByRole("button", { name: /Approve the river crossing/ })).toBeVisible();
  },
});

export const NoProjects = meta.story({
  beforeEach: () => useChats.setState({ projects: [], threads: {}, selected: "" }),
  play: async ({ canvas, userEvent }) => {
    request.mockResolvedValueOnce("scratch");
    await expect(canvas.getByText("Nothing needs your attention.")).toBeVisible();
    await expect(canvas.getByText("No threads are running.")).toBeVisible();
    await expect(canvas.getByText(/Threads you finish/)).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Project" })).toHaveDisplayValue(
      "No Project",
    );
    const open = canvas.getByRole("button", { name: "Open thread" });
    await expect(open).toBeDisabled();
    await userEvent.type(canvas.getByRole("textbox", { name: "New prompt" }), "Plan a walk");
    await userEvent.click(open);
    await expect(requests()).toEqual([
      { type: "openHomeDraft", requestId: expect.any(String), root: null, draft: "Plan a walk" },
    ]);
  },
});

export const PromptInProject = meta.story({
  play: async ({ canvas, userEvent }) => {
    request.mockResolvedValueOnce("new-thread");
    const prompt = canvas.getByRole("textbox", { name: "New prompt" });
    const project = canvas.getByRole("combobox", { name: "Project" });
    await expect(project).toHaveDisplayValue("trails");
    await userEvent.selectOptions(project, "coast");
    await userEvent.type(prompt, "Check tides{Shift>}{Enter}{/Shift}and wind");
    useChats.setState({ projects: [root] });
    await userEvent.type(prompt, "{Enter}");
    await expect(request).not.toHaveBeenCalled();
    await expect(canvas.getByRole("button", { name: "Open thread" })).toBeDisabled();
    await expect(canvas.getByRole("alert")).toHaveTextContent("Choose another project");
    await expect(prompt).toHaveValue("Check tides\nand wind");
    await userEvent.selectOptions(project, "trails");
    await expect(canvas.queryByRole("alert")).toBeNull();
    useChats.setState({ projects: [root, coast] });
    await userEvent.selectOptions(project, await canvas.findByRole("option", { name: "coast" }));
    await expect(request).not.toHaveBeenCalled();
    await userEvent.type(prompt, "{Enter}");
    await expect(requests()).toEqual([
      {
        type: "openHomeDraft",
        root: coast,
        requestId: expect.any(String),
        draft: "Check tides\nand wind",
      },
    ]);
    await waitFor(() => expect(prompt).toHaveValue(""));
  },
});

export const RecoverPrompt = meta.story({
  render: () => <App />,
  decorators: [(Story) => <Story />],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Home" }));
    const prompt = await canvas.findByRole("textbox", { name: "New prompt" });
    await userEvent.type(prompt, "Check tides{Shift>}{Enter}{/Shift}and wind");
    await userEvent.click(canvas.getByRole("button", { name: "Back to chat" }));
    await userEvent.click(canvas.getByRole("button", { name: "Unsaved edits" }));
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Unsaved edits" }),
    );
    await expect(dialog.getByRole("textbox", { name: "Home prompt · trails" })).toHaveValue(
      "Check tides\nand wind",
    );
    await expect(
      dialog.getByRole("button", {
        name: "Discard local copy · Unsaved edits · Home prompt · trails",
      }),
    ).toBeEnabled();
  },
});

export const OpeningPrompt = meta.story({
  beforeEach() {
    let answer = () => {};
    request.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
    return answer;
  },
  play: async ({ canvas, userEvent }) => {
    const prompt = canvas.getByRole("textbox", { name: "New prompt" });
    await userEvent.type(prompt, "Check tides{Enter}{Enter}");
    await expect(canvas.getByRole("button", { name: "Opening…" })).toBeDisabled();
    await expect(prompt).toHaveValue("Check tides");
    await expect(request).toHaveBeenCalledOnce();
  },
});

export const ReopenedPrompt = meta.story({
  render: () => <App />,
  decorators: [(Story) => <Story />],
  play: async ({ canvas, userEvent }) => {
    let refuse = (_reason: Error) => {};
    request.mockReturnValue(new Promise<void>((_resolve, reject) => (refuse = reject)));
    const home = canvas.getByRole("button", { name: "Home" });
    await userEvent.click(home);
    const name = { name: "New prompt" };
    await userEvent.type(await canvas.findByRole("textbox", name), "Check tides{Enter}");
    await userEvent.click(canvas.getByRole("button", { name: "Back to chat" }));
    await userEvent.click(home);
    await expect(await canvas.findByRole("button", { name: "Opening…" })).toBeDisabled();
    await userEvent.type(canvas.getByRole("textbox", name), " and wind{Enter}");
    const opened = expect.objectContaining({ type: "openHomeDraft" });
    await expect(requests().filter((command) => opened.asymmetricMatch(command))).toHaveLength(1);
    await userEvent.click(canvas.getByRole("button", { name: "Back to chat" }));
    refuse(new Error("This project is closed."));
    await userEvent.click(home);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("This project is closed.");
    await expect(canvas.getByRole("textbox", name)).toHaveValue("Check tides");
    await expect(canvas.getByRole("button", { name: "Open thread" })).toBeEnabled();
  },
});

export const PromptRejected = meta.story({
  play: async ({ canvas, userEvent }) => {
    request
      .mockRejectedValueOnce(new ReplyLost())
      .mockRejectedValueOnce(new Error("The original thread was deleted."))
      .mockRejectedValueOnce(new Error("This project is closed."));
    const prompt = canvas.getByRole("textbox", { name: "New prompt" });
    await userEvent.type(prompt, "Check tides{Enter}");
    await expect(await canvas.findByRole("alert")).toHaveTextContent("couldn’t confirm");
    await expect(prompt).toHaveValue("Check tides");
    await expect(request).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole("button", { name: "Retry opening" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("deleted");
    await expect(requests()[1]).toEqual(requests()[0]);
    await userEvent.click(canvas.getByRole("button", { name: "Use as a new prompt" }));
    await expect(prompt).toHaveValue("Check tides");
    await expect(request).toHaveBeenCalledTimes(2);
    await userEvent.type(prompt, "{Enter}");
    await expect(await canvas.findByRole("alert")).toHaveTextContent("This project is closed.");
    await expect(requests()[2]).not.toEqual(requests()[0]);
    await expect(prompt).toHaveValue("Check tides");
    await expect(canvas.getByRole("button", { name: "Open thread" })).toBeEnabled();
  },
});

export const AnsweredElsewhere = meta.story({
  play: async ({ canvas, userEvent }) => {
    const workflows: import("@tuki/protocol").Workflow[] = [
      {
        id: "survey",
        root,
        revision: "one",
        enabled: true,
        nextRunAt: null,
        definition: {
          name: "Field survey",
          trigger: { type: "manual" },
          steps: [{ id: "publish", run: { type: "approval", question: "Share the map?" } }],
        },
        pendingDeliveries: [],
        runs: [
          {
            id: "first",
            source: "Manual",
            startedAt: Date.now(),
            status: "waiting",
            steps: [{ id: "publish", status: "waiting", tasks: [] }],
          },
        ],
      },
    ];
    useChats.setState({ workflows });
    const workflow = await canvas.findByRole("button", { name: /Field survey.*Workflow approval/ });
    await expect(workflow).toHaveTextContent("trails");
    workflow.addEventListener("click", () => useChats.setState({ workflows: [] }), {
      capture: true,
      once: true,
    });
    await userEvent.click(workflow);
    await expect(useChats.getState().openWorkflow).toBeUndefined();
    const row = canvas.getByRole("button", { name: /Approve the river crossing/ });
    // The other viewer's answer reaches this one before React removes the row.
    row.addEventListener(
      "click",
      () =>
        useChats.setState({
          threads: { ...threads, crossing: { ...threads.crossing!, waiting: false } },
        }),
      { capture: true, once: true },
    );
    await userEvent.click(row);
    await expect(request).not.toHaveBeenCalled();
    const attention = within(canvas.getByRole("region", { name: "Needs attention" }));
    await waitFor(() => expect(attention.getAllByRole("button")).toHaveLength(1));
    await expect(canvas.getByRole("region", { name: "Recent work" })).toHaveTextContent(
      "Approve the river crossing",
    );
  },
});

export const PausedAutomation = meta.story({
  play: async ({ canvas, userEvent }) => {
    const paused = "‘Check’ needs your approval. Review it in Project actions.";
    const flow: import("@tuki/protocol").Workflow = {
      id: "nightly",
      root,
      revision: "one",
      enabled: false,
      nextRunAt: null,
      paused,
      definition: {
        name: "Nightly check",
        trigger: { type: "schedule", timing: { type: "interval", minutes: 60 } },
        steps: [{ id: "check", run: { type: "projectAction", actionId: "check" } }],
      },
      pendingDeliveries: [],
      runs: [
        {
          id: "stopped",
          source: "Scheduled",
          startedAt: Date.now(),
          status: "interrupted",
          steps: [{ id: "check", status: "interrupted", tasks: [], message: paused }],
        },
      ],
    };
    useChats.setState({ workflows: [flow] });
    const row = await canvas.findByRole("button", { name: /Nightly check.*Review and resume/ });
    await expect(row).toHaveTextContent(paused);
    await userEvent.click(row);
    await expect(useChats.getState().openWorkflow).toEqual({
      workflowId: "nightly",
      runId: "stopped",
      stepId: "check",
    });
    await expect(request).not.toHaveBeenCalled();
    // A one-time run whose moment has passed can only be reviewed and dismissed.
    const trigger = { type: "schedule", timing: { type: "once", at: 1 } } as const;
    useChats.setState({ workflows: [{ ...flow, definition: { ...flow.definition, trigger } }] });
    await waitFor(() => expect(row).toHaveTextContent("Review stopped run"));
    await expect(row).not.toHaveTextContent("resume");
    useChats.setState({ workflows: [{ ...flow, paused: undefined }] });
    await waitFor(() => expect(row).not.toBeInTheDocument());
    useChats.setState({ openWorkflow: undefined, workflows: [flow] });
    await expect(await canvas.findByText(paused)).toBeVisible();
  },
});

export const Customize = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Customize Home" }));
    await expect(canvas.getByRole("group", { name: "Customize Home" })).toHaveFocus();
    await expect(canvas.getByRole("button", { name: "Move New prompt up" })).toBeDisabled();
    await userEvent.tab();
    const down = canvas.getByRole("button", { name: "Move New prompt down" });
    await expect(down).toHaveFocus();
    await userEvent.keyboard("{Enter}{Enter}");
    await expect(down).toHaveFocus();
    await expect(canvas.getByRole("status")).toHaveTextContent("New prompt, position 3 of 4");
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("button", { name: "Move New prompt up" })).toHaveFocus();
    await userEvent.click(canvas.getByRole("button", { name: "Hide Running" }));
    await expect(canvas.getByRole("button", { name: "Show Running" })).toHaveFocus();
    await expect(request).not.toHaveBeenCalled();
  },
});

const moved: HomePlacement[] = [
  { section: "attention", hidden: false },
  { section: "prompt", hidden: true },
  { section: "running", hidden: false },
  { section: "recent", hidden: false },
];

export const SavedLayout = meta.story({
  beforeEach: () =>
    void request.mockImplementation(async () => usePreferences.setState({ homeLayout: moved })),
  play: async ({ canvas, userEvent }) => {
    const customize = () => canvas.getByRole("button", { name: "Customize Home" });
    await userEvent.click(customize());
    await userEvent.click(canvas.getByRole("button", { name: "Move Recent work up" }));
    await userEvent.keyboard("{Escape}");
    await expect(customize()).toHaveFocus();
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(customize());
    await userEvent.click(canvas.getByRole("button", { name: "Move Needs attention up" }));
    await userEvent.click(canvas.getByRole("button", { name: "Hide New prompt" }));
    await userEvent.click(canvas.getByRole("button", { name: "Done" }));
    await expect(requests()).toEqual([
      { type: "preferences", changes: { homeLayout: moved, expectedHomeLayout: arrangeHome() } },
    ]);
    await waitFor(() => expect(customize()).toHaveFocus());
    await expect(canvas.queryByRole("textbox", { name: "New prompt" })).toBeNull();
    // A layout from another device replaces the one saved here.
    usePreferences.setState({
      homeLayout: arrangeHome([{ section: "recent", hidden: false }, ...moved]),
    });
    await waitFor(() =>
      expect(canvas.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
        "Recent work",
        "Needs attention2",
        "Running1",
      ]),
    );
  },
});

export const LayoutRejected = meta.story({
  render: () => <App />,
  decorators: [(Story) => <Story />],
  play: async ({ canvas, userEvent }) => {
    let refuse = (_reason: Error) => {};
    request.mockReturnValue(new Promise<void>((_resolve, reject) => (refuse = reject)));
    await userEvent.click(canvas.getByRole("button", { name: "Home" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Customize Home" }));
    await userEvent.click(canvas.getByRole("button", { name: "Hide Running" }));
    await userEvent.click(canvas.getByRole("button", { name: "Done" }));
    await expect(canvas.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByRole("button", { name: "Saving…" })).toBeDisabled();
    const home = canvas.getByRole("button", { name: "Home" });
    await userEvent.click(canvas.getByRole("button", { name: "Back to chat" }));
    await userEvent.click(home);
    await expect(await canvas.findByRole("button", { name: "Saving…" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Back to chat" }));
    refuse(new Error("Turn on Home in Settings → Lab."));
    await userEvent.click(home);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Turn on Home");
    await expect(canvas.getByRole("button", { name: "Show Running" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Done" })).toBeEnabled();
  },
});

export const EverythingHidden = meta.story({
  beforeEach: () =>
    usePreferences.setState({
      homeLayout: arrangeHome().map((placed) => ({ ...placed, hidden: true })),
    }),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Every section is hidden.")).toBeVisible();
    await expect(canvas.queryByRole("region")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Customize Home" })).toBeEnabled();
  },
});

export const Offline = meta.story({
  beforeEach: () => useChats.setState({ disconnected: true }),
  play: async ({ canvas, userEvent }) => {
    const prompt = canvas.getByRole("textbox", { name: "New prompt" });
    await userEvent.type(prompt, "Check tides{Enter}");
    await expect(prompt).toHaveValue("Check tides");
    await expect(canvas.getByRole("button", { name: "Open thread" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Customize Home" }));
    await expect(canvas.getByRole("button", { name: "Done" })).toBeDisabled();
    await expect(request).not.toHaveBeenCalled();
  },
});

let linked: ReturnType<typeof createHost>;
const linkedRequest = fn(async (_command: unknown) => "created");

export const AnotherHost = meta.story({
  beforeEach() {
    linkedRequest.mockClear();
    const platform = {
      ...window.tuki,
      remote: { ...window.tuki.remote, request: linkedRequest },
    } as typeof window.tuki;
    linked = createHost("orchard", () => platform);
    linked.chats.setState({
      ...useChats.getState(),
      threads: { ...threads, crossing: { ...threads.crossing!, title: "Prune the pear trees" } },
    });
    linked.preferences.setState({
      homeLayout: arrangeHome([{ section: "attention", hidden: false }]),
    });
  },
  render: (args) => (
    <HostContext value={linked}>
      <Home {...args} />
    </HostContext>
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByText("Approve the river crossing")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: /Prune the pear trees/ }));
    // The previous request has been acknowledged, but its snapshot has not arrived.
    await userEvent.click(canvas.getByRole("button", { name: /Review changes/ }));
    await userEvent.type(canvas.getByRole("textbox", { name: "New prompt" }), "Water{Enter}");
    await expect(canvas.queryByRole("button", { name: "Customize Home" })).toBeNull();
    await expect(linkedRequest.mock.calls.map(([command]) => command)).toEqual([
      openThread("crossing"),
      openThread("demo"),
      { type: "openHomeDraft", requestId: expect.any(String), root, draft: "Water" },
    ]);
    await expect(request).not.toHaveBeenCalled();
  },
});

const runningList = (
  <ThreadList
    label="Running"
    empty="No threads are running."
    items={[threads.markers!]}
    onOpen={back}
  />
);

export const RunningThreads = meta.story({
  render: () => runningList,
  play: async ({ mount, userEvent }) => {
    const history = await mount(
      <ScheduleRuns
        title="Weather"
        project="coast"
        runs={[
          { ...thread, id: "late", title: "Evening forecast", busy: true },
          { ...thread, id: "early", title: "Morning forecast", unread: true },
        ]}
        renderRun={(run) => <span key={run.id}>{run.title}</span>}
      />,
    );
    const group = history.getByRole("button", { name: /Weather.*coast.*2 runs.*Working.*Unread/ });
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(history.queryByText("Evening forecast")).toBeNull();
    await userEvent.click(group);
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await expect(history.getByText("Evening forecast")).toBeVisible();
    await expect(history.getByText("Morning forecast")).toBeVisible();
    await userEvent.click(group);
    await expect(history.queryByText("Morning forecast")).toBeNull();

    const canvas = await mount(runningList);
    const row = canvas.getByRole("button", { name: /Update trail markers/ });
    await expect(row).toHaveTextContent("coast");
    await expect(row).toHaveTextContent("12m");
    await userEvent.click(row);
    await expect(back).toHaveBeenCalledExactlyOnceWith("markers");
    await expect(requests()).toEqual([openThread("markers")]);
  },
});

export const PhoneHome = meta.story({
  tags: ["phone"],
  decorators: [(Story) => <Story />],
  render: () => (
    <div style={{ width: "min(100%, 320px)", margin: "auto" }}>
      <Phone origin="https://workshop.example" forget={async () => {}} />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    await userEvent.click(canvas.getByRole("button", { name: /Update trail markers/ }));
    await expect(request).toHaveBeenLastCalledWith(openThread("markers"));
    request.mockClear();
    await userEvent.click(canvas.getByRole("button", { name: "Home" }));
    const prompt = await canvas.findByRole("textbox", { name: "New prompt" });
    await userEvent.type(prompt, "Check tides");
    useChats.setState({ selected: "markers", chats: { demo: chat, markers: chat } });
    await expect(
      await canvas.findByRole("button", { name: /Update trail markers/, current: true }),
    ).toBeVisible();
    await expect(prompt).toHaveValue("Check tides");
    await expect(canvas.getByRole("combobox", { name: "Project" })).toHaveDisplayValue("trails");
    await userEvent.click(canvas.getByRole("button", { name: /Review changes/ }));
    await expect(request).toHaveBeenLastCalledWith(openThread("demo"));
    useChats.setState({ selected: "demo" });
    await waitFor(() => expect(prompt).not.toBeInTheDocument());
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    await userEvent.click(canvas.getByRole("button", { name: "Home" }));
    const reopened = await canvas.findByRole("textbox", { name: "New prompt" });
    await expect(reopened).toHaveValue("Check tides");
    await expect(
      await canvas.findByRole("button", { name: /Review changes/, current: true }),
    ).toBeVisible();
    const home = reopened.closest<HTMLElement>(".home")!;
    await expect(home.scrollWidth).toBeLessThanOrEqual(home.clientWidth);
    // Reassert the current row in case another selection is in flight.
    request.mockClear();
    await userEvent.click(canvas.getByRole("button", { name: /Review changes/ }));
    await expect(requests()).toEqual([openThread("demo")]);
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    await userEvent.click(canvas.getByRole("button", { name: "Home" }));
    await expect(await canvas.findByRole("textbox", { name: "New prompt" })).toHaveValue(
      "Check tides",
    );
  },
});

export const PhoneCustomize = meta.story({
  tags: ["phone"],
  decorators: [(Story) => <Story />],
  render: PhoneHome.input.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    await userEvent.click(canvas.getByRole("button", { name: "Home" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Customize Home" }));
    await userEvent.click(canvas.getByRole("button", { name: "Hide Running" }));
    await userEvent.click(canvas.getByRole("button", { name: "Show Running" }));
    usePreferences.setState({ homeLayout: moved });
    await userEvent.click(canvas.getByRole("button", { name: "Done" }));
    await expect(request).not.toHaveBeenCalled();
    await expect(canvas.queryByRole("textbox", { name: "New prompt" })).toBeNull();
    usePreferences.setState({ homeLayout: arrangeHome() });
    await userEvent.click(await canvas.findByRole("button", { name: "Customize Home" }));
    await userEvent.click(canvas.getByRole("button", { name: "Hide Recent work" }));
    await userEvent.click(canvas.getByRole("button", { name: "Done" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "preferences",
      changes: {
        expectedHomeLayout: arrangeHome(),
        homeLayout: arrangeHome().map((placed) => ({
          ...placed,
          hidden: placed.section === "recent",
        })),
      },
    });
    await userEvent.click(await canvas.findByRole("button", { name: "Customize Home" }));
    await userEvent.click(canvas.getByRole("button", { name: "Hide New prompt" }));
    const group = canvas.getByRole("group", { name: "Customize Home" });
    await expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth);
  },
});
