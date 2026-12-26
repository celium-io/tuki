import { expect, fn, within } from "storybook/test";
import type { SessionPreview, WorkspaceCommand } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { InitialOptions } from "./InitialOptions";
import { ConfigChoices } from "./ConfigChoices";
import { SessionSetup } from "./SessionDialogs";
import { useChats } from "./store";

const thread = {
  id: "sample",
  provider: "codex",
  workspace: "/example/notes",
  title: "Review outline",
  updated: 0,
  draft: "",
};
const extra = "/example/shared";
const report: SessionPreview = {
  legacyMode: null,
  commands: [{ name: "outline", description: "Outline the changes", hint: "Skill" }],
  options: [
    {
      id: "model",
      name: "Model",
      boolean: false,
      value: "basic",
      choices: [
        { id: "basic", name: "Basic", group: "Standard" },
        { id: "plus", name: "Plus", group: "Standard" },
      ],
    },
    {
      id: "fast",
      name: "Fast responses",
      boolean: true,
      value: "false",
      choices: [
        { id: "false", name: "Off" },
        { id: "true", name: "On" },
      ],
    },
  ],
};
const request = fn(async (command: WorkspaceCommand) =>
  command.type === "sessionOptions" ? report : undefined,
);
const close = fn();
const ui = () => within(document.body);
const load = () => ui().findByRole("button", { name: "Preview agent settings" });

const meta = preview.meta({
  title: "Workspace/Session setup",
  beforeEach() {
    const oldPlatform = window.tuki;
    const oldChats = useChats.getState();
    request.mockReset();
    close.mockReset();
    Object.assign(window, { tuki: { remote: { request } } });
    useChats.setState({ projects: [thread.workspace, extra] });
    return () => {
      window.tuki = oldPlatform;
      useChats.setState(oldChats, true);
    };
  },
  render: () => <SessionSetup thread={thread} canPreview close={close} />,
});

export const Settings = meta.story({
  play: async ({ userEvent }) => {
    await userEvent.click(await ui().findByRole("checkbox", { name: /Give the agent/ }));
    await userEvent.click(await load());
    await expect(request).toHaveBeenCalledWith({
      type: "sessionOptions",
      target: { provider: thread.provider, workspace: thread.workspace },
      threadId: thread.id,
      directories: [extra],
    });
    await expect(await ui().findByText(/Suggested commands and skills/)).toHaveTextContent(
      "/outline",
    );
    const model = await ui().findByRole("combobox", { name: "Model" });
    await expect(model.querySelector("optgroup")).toHaveAttribute("label", "Standard");
    await userEvent.selectOptions(model, "plus");
    const fast = within(ui().getByRole("group", { name: "Fast responses" }));
    for (const name of ["Fast", "Agent default", "Standard"]) {
      const button = fast.getByRole("button", { name });
      await userEvent.click(button);
      await expect(button).toHaveAttribute("aria-pressed", "true");
    }
    await userEvent.click(ui().getByText("Save session setup"));
    await expect(request).toHaveBeenLastCalledWith({
      type: "thread",
      threadId: thread.id,
      action: {
        type: "setSetup",
        target: { provider: thread.provider, workspace: thread.workspace },
        setup: {
          instructions: "",
          replace: false,
          directories: [extra],
          initial: JSON.stringify([
            { configId: "model", value: "plus" },
            { configId: "fast", type: "boolean", value: false },
          ]),
        },
      },
    });
    await expect(close).toHaveBeenCalledOnce();
    const form = ui().getByRole("dialog").querySelector("form")!;
    await expect(form.scrollWidth).toBe(form.clientWidth);
    await expect(ui().getByRole("checkbox", { name: /Give the agent/ }).offsetWidth).toBeLessThan(
      40,
    );
  },
});

export const Unavailable = meta.story({
  play: async ({ userEvent }) => {
    request.mockRejectedValueOnce(new Error("This agent does not offer a settings preview."));
    await userEvent.click(await load());
    await expect(await ui().findByRole("alert")).toHaveTextContent(/does not offer/);
    await expect(ui().queryByRole("combobox")).toBeNull();
  },
});

export const CheckingSettings = meta.story({
  play: async ({ userEvent }) => {
    request.mockReturnValueOnce(new Promise(() => {}));
    await userEvent.click(await load());
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "sessionOptions",
      threadId: thread.id,
      target: { provider: thread.provider, workspace: thread.workspace },
      directories: [],
    });
    await expect(ui().getByRole("button", { name: "Checking agent settings..." })).toBeDisabled();
    await expect(ui().queryByRole("combobox", { name: "Model" })).toBeNull();
  },
});

export const InvalidServers = meta.story({
  play: async ({ userEvent }) => {
    await userEvent.click(await ui().findByText("External tools and initial settings"));
    await userEvent.type(ui().getByLabelText("MCP servers"), "false");
    const save = ui().getByRole("button", { name: "Save session setup" });
    await userEvent.click(save);
    await expect(ui().getByRole("alert")).toHaveTextContent("Use a JSON array for MCP servers.");
    await expect(ui().getByLabelText("MCP servers")).toHaveValue("false");
    await expect(request).not.toHaveBeenCalled();
    await expect(close).not.toHaveBeenCalled();
    await document.fonts.ready;
    save.scrollIntoView({ block: "end" });
  },
});

export const Empty = meta.story({
  play: async ({ userEvent }) => {
    request.mockResolvedValueOnce({ options: [], commands: [], legacyMode: "plan" });
    await userEvent.click(await load());
    await expect(await ui().findByText(/no editable settings/)).toBeVisible();
    await expect(ui().getByText(/Reported mode/)).toHaveTextContent("plan");
  },
});

export const StaleReply = meta.story({
  play: async ({ userEvent }) => {
    let deliver: (reply: SessionPreview) => void;
    request.mockReturnValueOnce(
      new Promise<SessionPreview>((resolve) => {
        deliver = resolve;
      }),
    );
    await userEvent.click(await load());
    await expect(ui().getByRole("button", { name: /Checking agent/ })).toBeDisabled();
    await userEvent.click(ui().getByRole("checkbox", { name: /Give the agent/ }));
    deliver!(report);
    await expect(await load()).toBeEnabled();
    await expect(ui().queryByRole("combobox")).toBeNull();
  },
});

export const ManualOverrides = meta.story({
  render: () => (
    <SessionSetup
      canPreview
      thread={{
        ...thread,
        setup: {
          instructions: "",
          replace: false,
          directories: [],
          initial: '[{"configId":"model","value":"removed"},{"configId":"extra","value":"retain"}]',
        },
      }}
      close={close}
    />
  ),
  play: async ({ userEvent }) => {
    await userEvent.click(await load());
    await expect(await ui().findByText("Saved value unavailable")).toBeDisabled();
    await userEvent.selectOptions(ui().getByRole("combobox", { name: "Model" }), "");
    const raw = ui().getByLabelText("Initial session options");
    await expect(raw).toHaveValue('[{"configId":"extra","value":"retain"}]');
    await userEvent.clear(raw);
    await userEvent.type(raw, "malformed");
    await userEvent.click(ui().getByText("Save session setup"));
    await expect(ui().getByRole("combobox", { name: "Model" })).toBeDisabled();
    await expect(ui().getByText(/unique configId/)).toBeVisible();
    await expect(request).toHaveBeenCalledOnce();
    await expect(close).not.toHaveBeenCalled();
  },
});

const change = fn();
export const RetryDiscovery = meta.story({
  render: () => (
    <div className="question">
      <InitialOptions thread={thread} directories={[]} initial="" onChange={change} />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    change.mockClear();
    request.mockRejectedValueOnce(new Error("Could not preview settings from this agent."));
    await userEvent.click(await load());
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not preview");
    request.mockResolvedValueOnce({
      ...report,
      options: report.options.map((o) =>
        o.id === "fast"
          ? {
              ...o,
              boolean: false,
              value: "off",
              choices: [
                { id: "off", name: "Off" },
                { id: "on", name: "On" },
              ],
            }
          : o,
      ),
    });
    await userEvent.click(await load());
    await expect(await canvas.findByRole("button", { name: "Standard" })).toBeEnabled();
    await userEvent.click(await canvas.findByRole("button", { name: "Fast" }));
    await expect(change).toHaveBeenCalledWith('[{"configId":"fast","value":"on"}]');
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});

export const MixedChoices = meta.story({
  render: () => (
    <div className="question">
      <label>
        Starting model
        <select defaultValue="local">
          <ConfigChoices
            option={{
              id: "model",
              name: "Model",
              boolean: false,
              value: "local",
              choices: [
                { id: "local", name: "Local" },
                { id: "basic", name: "Basic", group: "Cloud" },
                { id: "large", name: "Large", group: "Cloud" },
              ],
            }}
          />
        </select>
      </label>
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const menu = canvas.getByRole("combobox", { name: /Starting model/ });
    await expect(menu).toHaveValue("local");
    await expect(menu.querySelectorAll("optgroup")).toHaveLength(1);
    await expect(menu.querySelector("optgroup")).toHaveAttribute("label", "Cloud");
    await userEvent.selectOptions(menu, "large");
    await expect(menu).toHaveValue("large");
  },
});

export const ChangedDuringSave = meta.story({
  play: async ({ userEvent }) => {
    const instructions = await ui().findByLabelText("Additional instructions");
    await userEvent.type(instructions, "Read the guide first.");
    request.mockRejectedValueOnce(
      new Error("The thread or agent changed. Review setup and try again."),
    );
    await userEvent.click(ui().getByText("Save session setup"));
    await expect(await ui().findByRole("alert")).toHaveTextContent("Review setup");
    await expect(instructions).toHaveValue("Read the guide first.");
    await expect(close).not.toHaveBeenCalled();
  },
});
