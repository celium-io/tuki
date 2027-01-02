import { expect } from "storybook/test";
import preview from "../../.storybook/preview";
import { setupWorkspace, request } from "../../.storybook/workspace";
import { useAgents } from "../agents/agents";
import { useChats } from "../chat/store";
import { ImportChats } from "./ImportChats";
import "./preferences.css";

const meta = preview.meta({
  title: "Settings/Import chats",
  component: ImportChats,
  decorators: [
    (Story) => (
      <div className="prefs-body">
        <Story />
      </div>
    ),
  ],
  beforeEach() {
    const reset = setupWorkspace();
    const agents = useAgents.getState();
    useAgents.setState({ all: [{ id: "garden", name: "Garden", enabled: true, version: "1" }] });
    request.mockResolvedValueOnce({
      listingId: "garden",
      readOnly: false,
      truncated: false,
      chats: [
        { sessionId: "a", title: "Choose a planting date", saved: true },
        { sessionId: "b", title: "Build a greenhouse", saved: false },
      ],
    });
    return () => {
      request.mockReset();
      useAgents.setState(agents, true);
      reset();
    };
  },
});

export const Selection = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Find chats" }));
    await expect(await canvas.findByRole("checkbox", { name: /Already in Tuki/ })).toBeDisabled();
    await userEvent.click(canvas.getByRole("checkbox", { name: /Select all/ }));
    await expect(canvas.getByRole("button", { name: "Import selected (1)" })).toBeEnabled();
  },
});
export const ConnectionLost = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Find chats" }));
    await userEvent.click(await canvas.findByRole("checkbox", { name: /Select all/ }));
    const folder = canvas.getByRole<HTMLSelectElement>("combobox", { name: "Project folder" });
    const original = folder.value;
    const projects = Array.from({ length: 16 }, (_, i) => `D:/projects/plot-${i}`);
    useChats.setState({ projects: [original, ...projects] });
    await canvas.findByRole("option", { name: /plot-15/ });
    for (const root of projects.slice(0, 15)) {
      request.mockResolvedValueOnce({
        listingId: root,
        chats: [],
        readOnly: true,
        truncated: false,
      });
      await userEvent.selectOptions(folder, root);
      await userEvent.click(canvas.getByRole("button", { name: "Find chats" }));
    }
    await userEvent.selectOptions(folder, projects[15]!);
    await expect(canvas.getByRole("button", { name: "Find chats" })).toBeDisabled();
    await expect(canvas.getByRole("status")).toHaveTextContent("close and reopen");
    await userEvent.selectOptions(folder, original);
    await expect(canvas.getByRole("button", { name: "Refresh chats" })).toBeEnabled();
    request.mockImplementationOnce(async () => {
      useChats.setState({ disconnected: true });
      throw new Error("Connection lost");
    });
    await userEvent.click(canvas.getByRole("button", { name: "Import selected (1)" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Find chats again");
    await expect(canvas.queryByRole("checkbox")).toBeNull();
    await expect(canvas.queryByText(/-1 of/)).toBeNull();
  },
});
