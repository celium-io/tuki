import { expect, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { useChats } from "../chat/store";
import { Terminals } from "./WorkArea";
import { App } from "./App";
import { AgentIcon } from "../agents/AgentIcon";
import claudeIcon from "../agents/registryIcons/claude-acp.svg?inline";
import codexIcon from "../agents/registryIcons/codex-acp.svg?inline";
import { providerColor } from "../agents/agents";
import { Palette } from "./Palette";
import { FilePicker } from "../FilePicker";
import { BrowserPanel } from "../browser/BrowserPanel";
import { WorkspacePanel, TerminalPanel } from "../workspace";
import { Commit, StageButton } from "../workspace/SourceControl";
import {
  setupWorkspace,
  workspaceFrame,
  root,
  thread,
  changes,
  noop,
  findThread,
  chooseFile,
  actions,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const SearchCommands = meta.story({
  render: () => <Palette actions={actions} close={noop} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    const input = await ui.findByRole("combobox");
    await userEvent.type(input, "find{Enter}");
    await expect(findThread).not.toHaveBeenCalled();
    await expect(ui.queryByRole("option")).toBeNull();
    await userEvent.type(input, " in thread");
    await expect(ui.getByText("Find in thread", { selector: "mark" })).toBeVisible();
    await expect(ui.queryByText(thread.title)).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect(findThread).toHaveBeenCalledOnce();
  },
});
export const OpenFile = meta.story({
  render: () => <FilePicker workspace={root} action="open" choose={chooseFile} close={noop} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await userEvent.type(await ui.findByRole("combobox"), "app");
    await userEvent.click(await ui.findByText("src/app.ts"));
    await expect(chooseFile).toHaveBeenCalledWith("src/app.ts");
    await expect(ui.queryByText("src/test.ts")).toBeNull();
  },
});
export const AttachFile = meta.story({
  render: () => <FilePicker workspace={root} action="attach" choose={chooseFile} close={noop} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    const input = await ui.findByPlaceholderText(/Reference a project file/);
    await userEvent.type(input, "missing");
    await expect(await ui.findByText("No matching files")).toBeVisible();
    await userEvent.clear(input);
    await userEvent.click(await ui.findByText("src/test.ts"));
    await expect(chooseFile).toHaveBeenCalledWith("src/test.ts");
  },
});
export const Files = meta.story({
  render: () => <WorkspacePanel root={root} tab="files" onAttach={noop} onPreview={noop} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("README.md")).toBeVisible();
    useChats.setState({
      projectFolders: [{ id: null, kind: "scratch", primary: true, name: "No Project", root }],
    });
    await expect(await canvas.findByText("No Project")).toHaveAttribute("title", "No Project");
    useChats.setState({ projectFolders: undefined });
    await expect(await canvas.findByText("trails")).toBeVisible();
  },
});
export const Code = meta.story({
  render: () => (
    <WorkspacePanel
      root={root}
      tab="files"
      initialPath="src/app.ts"
      onAttach={noop}
      onPreview={noop}
    />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("export const ready = true;")).toBeVisible();
    await expect(canvas.getByText("src/app.ts")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Quote selection" })).toBeVisible();
  },
});
export const Changes = meta.story({
  render: () => <WorkspacePanel root={root} tab="changes" onAttach={noop} onPreview={noop} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Commit staged" })).toBeVisible();
  },
});
export const Staging = meta.story({
  render: () => (
    <>
      <StageButton path="src/app.ts" revision="working" busy={false} run={noop} />
      <Commit page={changes} message="Update tests" setMessage={noop} busy={false} run={noop} />
    </>
  ),
  play: async ({ canvas, userEvent }) => {
    const stage = canvas.getByRole("button", { name: "Stage src/app.ts" });
    await expect(stage.getBoundingClientRect().width).toBeGreaterThanOrEqual(24);
    await userEvent.click(canvas.getByRole("button", { name: "Commit staged" }));
    await expect(await within(document.body).findByRole("dialog")).toBeVisible();
  },
});
export const AgentIcons = meta.story({
  render: () => (
    <div className="row">
      <AgentIcon provider="claude" />
      <span>Claude Code</span>
      <AgentIcon provider="codex" />
      <span>Codex</span>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const icons = canvasElement.querySelectorAll<SVGElement>("svg.agent-icon");
    await expect(icons).toHaveLength(2);
    for (const [i, src] of [claudeIcon, codexIcon].entries()) {
      const icon = icons[i]!;
      await expect(icon).toHaveAttribute("aria-hidden", "true");
      await expect(icon.querySelector("rect")).toBeVisible();
      await expect(getComputedStyle(icon).maskImage).toBe(`url("${src}")`);
      const image = new Image();
      image.src = src;
      await image.decode();
    }
    await expect(getComputedStyle(icons[0]!).color).not.toBe(getComputedStyle(icons[1]!).color);
    for (const id of ["registry-claude-acp", "registry-claude-agent-acp"]) {
      await expect(providerColor(id, [])).toBe(icons[0]!.style.color);
    }
    await expect(providerColor("registry-codex-acp", [])).toBe(icons[1]!.style.color);
    await expect(icons[0]!.getBoundingClientRect().width).toBe(16);
  },
});

function withChanges() {
  const saved = sessionStorage.getItem("panelTabs");
  sessionStorage.setItem(
    "panelTabs",
    JSON.stringify({ demo: { tabs: ["changes"], active: "changes" } }),
  );
  window.tuki.workspace.onTerminal = (_, receive) => {
    receive({ data: "$ node --test\r\n✔ Check paths\r\n✔ Check links\r\n2 tests passed\r\n" });
    return noop;
  };
  return () => {
    if (saved === null) sessionStorage.removeItem("panelTabs");
    else sessionStorage.setItem("panelTabs", saved);
  };
}

export const TwoToolPanels = meta.story({
  beforeEach: withChanges,
  render: () => <App />,
  play: async ({ canvas, userEvent, canvasElement }) => {
    const ui = within(document.body);
    await userEvent.click(await canvas.findByRole("button", { name: "Add tab" }));
    await userEvent.click(await ui.findByRole("menuitem", { name: /^Terminal/ }));
    await waitFor(() =>
      expect(canvasElement.querySelector(".xterm-rows")).toHaveTextContent("2 tests passed"),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Tab actions" }));
    await userEvent.click(await ui.findByRole("menuitem", { name: "Move to bottom" }));
    await expect(await canvas.findByRole("tablist", { name: "Bottom panel" })).toHaveTextContent(
      "Terminal",
    );
    await expect(canvas.getByRole("tablist", { name: "Right panel" })).toHaveTextContent("Changes");
    await expect(await canvas.findByRole("region", { name: "Git changes" })).toBeVisible();
    await expect(canvasElement.querySelector(".xterm-rows")).toHaveTextContent("2 tests passed");
    await userEvent.click(canvas.getByRole("region", { name: "Terminal" }));
  },
});

export const RightTerminal = meta.story({
  render: () => {
    const host = document.createElement("div");
    return (
      <div
        className="terminal-host"
        ref={(node) => {
          node?.append(host);
        }}
      >
        <Terminals host={host} terminal workspace={root} toggleTerminal={noop} />
      </div>
    );
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "New terminal" })).toBeVisible();
  },
});
export const Terminal = meta.story({
  render: () => <TerminalPanel root={root} onClose={noop} />,
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() => expect(document.querySelectorAll(".xterm").length).toBeGreaterThan(0));
    await expect(canvas.getByRole("button", { name: "Find in terminal" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(canvasElement.querySelector(".xterm-helper-textarea")).toHaveFocus();
  },
});
export const Browser = meta.story({
  render: () => <BrowserPanel onCapture={noop} onClose={noop} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Paste HTML" }));
    await expect(canvas.getByLabelText("HTML source")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Show preview" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
});
