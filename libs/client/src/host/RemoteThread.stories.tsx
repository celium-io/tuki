import { expect, fn, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { thread, setupWorkspace } from "../../.storybook/workspace";
import { sampleHosts } from "../../.storybook/hosts";
import { patchHosts } from "../model/linkedHosts";
import { HostSwitcher } from "./HostSwitcher";
import { HostContext, createHost } from "./host";
import type { Platform } from "../platform/platform";
import { RemoteThread } from "./RemoteThread";

const request = fn(async ({ type }: { type: string }) =>
  type === "remoteChoices"
    ? { agents: { claude: [], codex: ["small", "medium"] }, tools: ["cargo", "git", "xcodebuild"] }
    : {
        host: "studio",
        threadId: "survey",
        branch: "review/trails",
        commit: "abcd1234",
        status: "running",
      },
);
let home: ReturnType<typeof createHost>;
const meta = preview.meta({
  title: "Hosts/Remote thread",
  component: RemoteThread,
  beforeEach() {
    request.mockClear();
    return setupWorkspace();
  },
  args: { thread: { ...thread, workspace: "/trails" }, close: fn() },
  render(args) {
    home = createHost(
      "",
      () => ({ capabilities: { manageHost: true }, remote: { request } }) as unknown as Platform,
    );
    home.chats.setState({
      hosts: patchHosts(sampleHosts("survey", "/trails"), {
        execution: true,
        name: "Desk",
        linked: {
          studio: { origin: "https://studio.example", status: "connected", control: "first" },
          cabin: { origin: "https://cabin.example", status: "offline", control: "second" },
          archive: { origin: "https://archive.example", name: "Archive", status: "connected" },
        },
      }),
    });
    return (
      <HostContext value={home}>
        <HostSwitcher>
          <RemoteThread {...args} />
        </HostSwitcher>
      </HostContext>
    );
  },
});

export const Computer = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    const button = dialog.getByRole("button", { name: "Start thread" });
    await expect(button).toBeDisabled();
    await expect(dialog.getByRole("option", { name: /Cabin/ })).toBeDisabled();
    await expect(dialog.queryByRole("option", { name: /Archive/ })).toBeNull();
    await userEvent.selectOptions(dialog.getByLabelText("Run on"), "studio");
    await userEvent.selectOptions(await dialog.findByLabelText("Agent"), "claude");
    await expect(dialog.queryByRole("option", { name: "medium" })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Enter IDs manually" }));
    await expect(dialog.getByLabelText("Agent ID")).toHaveValue("claude");
    await userEvent.click(dialog.getByRole("button", { name: "Use available choices" }));
    await userEvent.selectOptions(dialog.getByLabelText("Agent"), "codex");
    await userEvent.type(dialog.getByLabelText("New branch"), "review/trails");
    await userEvent.type(dialog.getByLabelText("Title"), "Review trails");
    await userEvent.type(dialog.getByLabelText("Task"), "Check the trail guide.");
    await expect(button).toBeEnabled();
  },
});

export const Requirements = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await userEvent.selectOptions(dialog.getByLabelText("Run on"), "auto");
    await userEvent.selectOptions(dialog.getByLabelText("System"), "macos");
    await userEvent.click(await dialog.findByRole("checkbox", { name: "xcodebuild" }));
    await userEvent.type(dialog.getByLabelText("Free memory (MiB)"), "4096");
    await userEvent.selectOptions(dialog.getByLabelText("Model"), "medium");
    await userEvent.type(dialog.getByLabelText("New branch"), "review/trails");
    await userEvent.type(dialog.getByLabelText("Title"), "Review trails");
    await userEvent.type(dialog.getByLabelText("Task"), "Build the trail guide.");
    await userEvent.click(dialog.getByRole("button", { name: "Enter IDs manually" }));
    await expect(dialog.getByLabelText("Model ID")).toHaveValue("medium");
    await expect(dialog.getByLabelText("Required tools")).toHaveValue("xcodebuild");
    await userEvent.click(dialog.getByRole("button", { name: "Use available choices" }));
    const hosts = home.chats.getState().hosts!;
    request.mockResolvedValueOnce({ agents: { claude: [], codex: ["small"] }, tools: ["git"] });
    home.chats.setState({
      hosts: patchHosts(hosts, {
        linked: {
          cabin: {
            origin: "https://cabin.example",
            status: "connected",
            control: "second",
          },
        },
      }),
    });
    await expect(await dialog.findByText(/Some choices are no longer available/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Start thread" })).toBeDisabled();
    home.chats.setState({ hosts });
    await expect(await dialog.findByRole("option", { name: "medium" })).toBeDefined();
    await expect(dialog.getByLabelText("Model")).toHaveValue("medium");
    await expect(dialog.getByRole("checkbox", { name: "xcodebuild" })).toBeChecked();
    request.mockRejectedValueOnce(new Error("No eligible computer."));
    await userEvent.click(dialog.getByRole("button", { name: "Start thread" }));
    await expect(request).toHaveBeenCalledWith({
      type: "runRemote",
      threadId: "demo",
      run: {
        host: "auto",
        os: "macos",
        tools: ["xcodebuild"],
        minMemoryMb: 4096,
        provider: "codex",
        model: "medium",
        branch: "review/trails",
        title: "Review trails",
        message: "Build the trail guide.",
      },
    });
    await expect(await dialog.findByRole("alert")).toHaveTextContent("No eligible computer.");
  },
});

export const Started = meta.story({
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    request.mockRejectedValueOnce(new Error("Older worker"));
    await userEvent.selectOptions(dialog.getByLabelText("Run on"), "studio");
    await userEvent.type(dialog.getByLabelText("New branch"), "review/trails");
    await userEvent.type(dialog.getByLabelText("Title"), "Review trails");
    await expect(await dialog.findByLabelText("Agent ID")).toHaveValue("codex");
    await userEvent.type(dialog.getByLabelText("Task"), "Review the guide.");
    await userEvent.click(dialog.getByRole("button", { name: "Start thread" }));
    await expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "runRemote",
        run: expect.objectContaining({ host: "studio", branch: "review/trails" }),
      }),
    );
    await expect(await dialog.findByRole("button", { name: "Open thread" })).toBeEnabled();
    await expect(dialog.getByText(/Studio .*review\/trails at abcd1234/)).toBeVisible();
  },
});
