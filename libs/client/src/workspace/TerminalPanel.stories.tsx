import { expect, fn, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import type { TerminalCommand, TerminalEvent } from "../platform/workspace";
import { TerminalPanel } from "./index";

const root = "D:/projects/trails";
const listeners = new Map<string, (event: TerminalEvent) => void>();
const terminal = fn((command: TerminalCommand) => {
  if (command.type === "open") {
    listeners.get(command.id)?.({ data: "Check paths\r\nCheck links\r\nCheck labels\r\n" });
  }
});

const meta = preview.meta({
  title: "Workspace/Terminal",
  component: TerminalPanel,
  args: { root, onClose: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: 520, height: 210 }}>
        <Story />
      </div>
    ),
  ],
  beforeEach() {
    const previous = window.tuki;
    terminal.mockClear();
    const onTerminal = (id: string, receive: (event: TerminalEvent) => void) => {
      listeners.set(id, receive);
      return () => listeners.delete(id);
    };
    Object.assign(window, { tuki: { workspace: { terminal, onTerminal } } });
    return () => {
      listeners.clear();
      Object.assign(window, { tuki: previous });
    };
  },
});

async function output() {
  await waitFor(() =>
    expect(document.querySelector(".xterm-rows")).toHaveTextContent("Check labels"),
  );
}

// xterm paints the selection in a layer over the matching row.
async function selectedRow(row: number) {
  await waitFor(() => {
    const selection = document.querySelector(".xterm-selection > div");
    const line = document.querySelectorAll(".xterm-rows > div")[row]!;
    expect(selection).toBeVisible();
    expect(selection!.getBoundingClientRect().top).toBeCloseTo(line.getBoundingClientRect().top, 0);
  });
}

export const Search = meta.story({
  play: async ({ canvas, userEvent }) => {
    await output();
    const shell = canvas.getByRole("button", { name: "Terminal 1" });
    const [receive] = listeners.values();
    receive?.({ data: "\x1b]0;Garden check\x07" });
    await waitFor(() => expect(shell).toHaveTextContent("Garden check"));
    receive?.({ data: "\x1b]0;\x07" });
    await waitFor(() => expect(shell).toHaveTextContent("1"));
    const toggle = canvas.getByRole("button", { name: "Find in terminal" });
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const search = canvas.getByRole("searchbox", { name: "Search terminal" });
    await expect(search).toHaveFocus();
    await userEvent.type(search, "Check");
    await selectedRow(0);
    await userEvent.click(canvas.getByRole("button", { name: "Next match" }));
    await selectedRow(1);
    await userEvent.click(canvas.getByRole("button", { name: "Previous match" }));
    await selectedRow(0);
    await expect(search).toHaveValue("Check");
    await expect(canvas.queryByText("No matches")).toBeNull();
  },
});

export const NoMatches = meta.story({
  play: async ({ canvas, userEvent }) => {
    await output();
    await userEvent.click(canvas.getByRole("button", { name: "Find in terminal" }));
    const search = canvas.getByRole("searchbox", { name: "Search terminal" });
    await userEvent.type(search, "missing");
    await expect(canvas.getByRole("status")).toHaveTextContent("No matches");
    await expect(search).toHaveValue("missing");
    await expect(document.querySelector(".xterm-selection > div")).toBeNull();
  },
});

export const SearchClosed = meta.story({
  play: async ({ canvas, userEvent }) => {
    await output();
    const toggle = canvas.getByRole("button", { name: "Find in terminal" });
    await userEvent.click(toggle);
    await userEvent.type(canvas.getByRole("searchbox"), "missing");
    await expect(canvas.getByText("No matches")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Close search" }));
    await expect(canvas.queryByRole("searchbox")).toBeNull();
    await expect(canvas.queryByText("No matches")).toBeNull();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(document.querySelector(".xterm-helper-textarea")).toHaveFocus();
    await userEvent.click(toggle);
    await expect(canvas.getByRole("searchbox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("searchbox")).toBeNull();
    await expect(document.querySelector(".xterm-helper-textarea")).toHaveFocus();
  },
});

export const Reconnecting = meta.story({
  play: async ({ canvas }) => {
    await output();
    const shell = terminal.mock.calls[0]![0].id;
    listeners.get(shell)!({ queued: true });
    await expect(await canvas.findByRole("status")).toHaveTextContent("Reconnecting to shell");
    await expect(canvas.queryByRole("button", { name: "Restart shell" })).toBeNull();
    await expect(document.querySelector(".xterm-rows")).toHaveTextContent("Check labels");
  },
});

export const ShellExited = meta.story({
  play: async ({ canvas, userEvent }) => {
    await output();
    await expect(getComputedStyle(document.querySelector(".xterm-viewport")!).backgroundColor).toBe(
      getComputedStyle(document.querySelector(".ws-term-host")!).backgroundColor,
    );
    const first = terminal.mock.calls[0]![0].id;
    listeners.get(first)!({ exitCode: 1 });
    await userEvent.click(await canvas.findByRole("button", { name: "Restart shell" }));
    await waitFor(() => expect(terminal).toHaveBeenCalledWith({ type: "close", id: first }));
    await output();
    await expect(canvas.queryByRole("button", { name: "Restart shell" })).toBeNull();
    const [second] = listeners.keys();
    await expect(second).not.toBe(first);
    listeners.get(second!)!({ exitCode: 1 });
    await waitFor(() =>
      expect(document.querySelector(".xterm-rows")).toHaveTextContent("Shell exited with code 1"),
    );
    await expect(canvas.getByRole("button", { name: "Restart shell" })).toBeEnabled();
  },
});
