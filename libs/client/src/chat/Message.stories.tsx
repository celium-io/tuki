import { expect, fn, spyOn, waitFor, within } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { sampleHosts } from "../../.storybook/hosts";
import { HostSwitcher } from "../host/HostSwitcher";
import { createHost, HostContext } from "../host/host";
import { patchHosts } from "../model/linkedHosts";
import { localCapabilities } from "../platform/platform";
import { Message } from "./Message";

const base = { threadId: "example", position: 0, time: new Date(2026, 11, 17, 9, 24).getTime() };
const meta = preview.meta({
  title: "Chat/Message",
  component: Message,
  args: { onFile: fn(), reuse: fn() },
  beforeEach() {
    const previous = window.tuki;
    Object.assign(window, { tuki: { capabilities: localCapabilities } });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
  decorators: [
    (Story) => (
      <div className="transcript" style={{ fontSize: "var(--chat-size)" }}>
        <Story />
      </div>
    ),
  ],
});
export const UserMessage = meta.story({
  args: { entry: { ...base, type: "user", text: "Show me the changes to the workspace picker." } },
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Reuse prompt" }));
    await expect(args.reuse).toHaveBeenCalledWith(args.entry);
  },
});
const reply = { ...base, type: "agent" as const, text: "The **trail map** is ready." };
async function copyReply(
  canvas: ReturnType<typeof within>,
  click: (target: HTMLElement) => Promise<void>,
) {
  await canvas.findByText("trail map");
  const button = canvas.getByRole("button", { name: "Copy" });
  button.focus();
  await waitFor(() => expect(button).toBeVisible());
  const clipboard = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const timers: Window = window;
  const schedule = timers.setTimeout.bind(timers);
  let reset: (() => void) | undefined;
  // Hold just the feedback timer so axe and the screenshot see the same state.
  const timeout = spyOn(timers, "setTimeout").mockImplementation((handler, delay, ...args) => {
    if (delay !== 1400 || typeof handler !== "function") return schedule(handler, delay, ...args);
    reset = () => handler();
    return 0;
  });
  try {
    await click(button);
    await expect(clipboard).toHaveBeenCalledExactlyOnceWith(reply.text);
    await canvas.findByRole("button", { name: "Copied" });
    await checked(expect(button).toHaveAccessibleName("Copied"), {
      clipboard: clipboard.mock.calls,
      feedback: button.getAttribute("aria-label"),
    });
    await expect(reset).toBeDefined();
    return reset!;
  } finally {
    timeout.mockRestore();
    clipboard.mockRestore();
  }
}
export const Copied = meta.story({
  args: { entry: reply },
  play: async ({ canvas, userEvent }) => {
    await copyReply(canvas, userEvent.click);
    await expect(canvas.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect(await canvas.findByText("trail map")).toBeVisible();
  },
});
export const CopyReset = meta.story({
  args: { entry: reply },
  play: async ({ canvas, userEvent }) => {
    const reset = await copyReply(canvas, userEvent.click);
    reset();
    await expect(await canvas.findByRole("button", { name: "Copy" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Copied" })).toBeNull();
    await expect(await canvas.findByText("trail map")).toBeVisible();
  },
});
export const Handoff = meta.story({
  args: { entry: { ...base, type: "handoff", from: "claude", to: "codex" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Claude Code → Codex")).toBeVisible();
  },
});
let home: ReturnType<typeof createHost>;
const studio = { origin: "https://studio.example", status: "connected", control: "first" } as const;
export const RemoteThread = meta.story({
  args: {
    entry: {
      ...base,
      type: "notice",
      text: "Remote thread started",
      remoteThread: { host: "studio", threadId: "survey" },
    },
  },
  beforeEach() {
    localStorage.setItem("tuki.hiddenHosts", JSON.stringify(["cabin"]));
    return () => localStorage.removeItem("tuki.hiddenHosts");
  },
  render(args) {
    home = createHost("", () => window.tuki);
    home.openLink = fn(() => ({
      host: createHost("studio", () => window.tuki),
      ready: new Promise<void>(() => {}),
      close: fn(),
    }));
    home.chats.setState({
      hosts: patchHosts(sampleHosts("survey", "/trails"), {
        linked: {
          studio,
          cabin: { origin: "https://cabin.example", status: "connected", control: "second" },
        },
      }),
    });
    return (
      <HostContext value={home}>
        <HostSwitcher>
          <div style={{ width: 280, maxWidth: "100%", display: "grid", gap: 12, padding: 12 }}>
            <Message {...args} />
            <Message
              reuse={args.reuse}
              entry={{
                ...base,
                position: 1,
                type: "notice",
                text: "Remote thread started",
                remoteThread: { host: "cabin", threadId: "survey" },
              }}
            />
          </div>
        </HostSwitcher>
      </HostContext>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const hosts = home.chats.getState().hosts!;
    const survey = hosts.linked.get("studio")!.threads.get("survey")!;
    const link = { name: /Studio .*Survey the east trail/ };
    await expect(canvas.getByText("Remote thread unavailable")).toBeVisible();
    await expect(canvas.queryByText("Winter route")).toBeNull();
    for (const change of [
      { status: "offline" },
      { control: undefined },
      { threads: { survey: { ...survey, archived: true } } },
    ] as const) {
      await expect(await canvas.findByRole("button", link)).toBeVisible();
      home.chats.setState({
        hosts: patchHosts(hosts, { linked: { studio: { ...studio, ...change } } }),
      });
      await waitFor(() => expect(canvas.getAllByText("Remote thread unavailable")).toHaveLength(2));
      await expect(canvas.queryByRole("button")).toBeNull();
      await expect(canvas.queryByText(survey.title)).toBeNull();
      home.chats.setState({ hosts });
    }
    await userEvent.click(await canvas.findByRole("button", link));
    await expect(home.openLink).toHaveBeenCalledWith(
      { id: "studio", revision: "first" },
      "survey",
      expect.any(Function),
    );
  },
});
export const RichAnswer = meta.story({
  args: {
    entry: {
      ...base,
      type: "agent",
      text: "The **workspace picker** now remembers the last project.\n\n| Check | Result |\n| --- | --- |\n| File references | Passed |\n| Draft restore | Passed |\n\n~~~rust\nlet workspace = projects.last();\n~~~\n\n[View implementation](apps/server/src/lib.rs:1)",
    },
  },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(await canvas.findByText("View implementation"));
    await expect(args.onFile).toHaveBeenCalledWith("apps/server/src/lib.rs:1");
  },
});
export const Plan = meta.story({
  args: {
    onComment: fn(),
    entry: {
      ...base,
      type: "plan",
      entries: [
        { content: "Inspect the current branch", priority: "high", status: "completed" },
        { content: "Run the Rust tests", priority: "high", status: "in_progress" },
        { content: "Summarize the results", priority: "medium", status: "pending" },
      ],
    },
  },
  play: async ({ canvas }) => {
    const steps = canvas.getAllByRole("listitem");
    await expect(canvas.getByRole("list")).toBeVisible();
    await expect(steps.map((step) => [step.textContent, step.dataset.status])).toEqual([
      ["Inspect the current branch", "completed"],
      ["Run the Rust tests", "in_progress"],
      ["Summarize the results", "pending"],
    ]);
  },
});
export const ToolProgress = meta.story({
  args: {
    entry: {
      ...base,
      type: "tool",
      id: "check",
      title: "Run cargo test",
      status: "in_progress",
      detail: "Compiling tuki-server…",
    },
  },
  play: async ({ canvas, userEvent }) => {
    const icon = canvas.getByRole("img", { name: "in progress" });
    await expect(icon.querySelector("svg")).toHaveClass("spin");
    await userEvent.click(canvas.getByText("Run cargo test"));
    await expect(await canvas.findByText(/Compiling tuki-server/)).toBeVisible();
  },
});
export const CancelledTool = meta.story({
  args: {
    entry: {
      ...base,
      type: "tool",
      id: "check",
      title: "Check trail markers",
      status: "cancelled",
      detail: "",
    },
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("img", { name: "cancelled" })).toBeVisible();
    await userEvent.click(canvas.getByText("Check trail markers"));
    await expect(await canvas.findByText("No additional output.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Copy" })).toBeNull();
  },
});
export const UnsupportedMedia = meta.story({
  args: { entry: { ...base, type: "media", mimeType: "application/zip", data: "b2s=" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Unsupported attachment (application/zip)")).toBeVisible();
    await expect(canvas.queryByRole("link")).toBeNull();
    await expect(canvas.queryByRole("img")).toBeNull();
  },
});
export const FailedTool = meta.story({
  args: {
    entry: {
      ...base,
      type: "tool",
      id: "check",
      title: "Run cargo test",
      status: "failed",
      detail: "One test failed in websocket.rs",
    },
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("img", { name: "failed" }).querySelector("svg")).toHaveClass(
      "danger",
    );
    await userEvent.click(canvas.getByText("Run cargo test"));
    await expect(await canvas.findByText("One test failed in websocket.rs")).toBeVisible();
  },
});
export const CompletedTool = meta.story({
  args: {
    entry: {
      ...base,
      type: "tool",
      id: "query",
      title: "Inspect files",
      status: "completed",
      detail: 'Results\n{"names":["<b>notes</b>"],"ok":true}\n{"id":9007199254740993}\nDone',
    },
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("img", { name: "completed" }).querySelector("svg")).toHaveClass(
      "tool-done",
    );
    await expect(canvas.queryByRole("code")).toBeNull();
    await userEvent.click(canvas.getByText("Inspect files"));
    const block = await canvas.findByRole("code");
    await expect(block.textContent).toBe(
      'Results\n{\n  "names": [\n    "<b>notes</b>"\n  ],\n  "ok": true\n}\n{"id":9007199254740993}\nDone',
    );
    await expect(block.childElementCount).toBe(0);
    await expect(canvas.getByRole("button", { name: "Copy" })).toBeVisible();
  },
});
