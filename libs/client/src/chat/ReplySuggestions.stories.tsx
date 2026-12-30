import { expect, within, type userEvent } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import {
  chat,
  entry,
  request,
  root,
  setupWorkspace,
  thread,
  workspaceFrame,
} from "../../.storybook/workspace";
import { setInstalled } from "../agents/agents";
import { createHost, HostContext } from "../host/host";
import { ReplySuggestions, type ReplyList } from "./ReplySuggestions";
import { useChats } from "./state";

const items = [
  "1. Add bike routes",
  "2. Show nearby parks",
  "3. Highlight hills",
  "4. Mark water stops",
  "5. Save favorite walks",
].map((original, index) => ({ line: index + 1, original }));
const list: ReplyList = {
  items,
  entry: { ...entry, type: "agent", text: items.map((i) => i.original).join("\n") },
};
let host: ReturnType<typeof createHost>;
function ListReview() {
  const current = useChats((state) => state.chats[thread.id]!);
  return <ReplySuggestions list={list} chat={current} thread={thread} close={() => {}} />;
}
const meta = preview.meta({
  title: "Chat/Reply suggestions",
  beforeEach() {
    const restore = setupWorkspace();
    host = createHost("", () => window.tuki);
    setInstalled(host, [], ["codex"]);
    host.chats.setState({
      selected: thread.id,
      chats: { [thread.id]: { ...chat, entries: [list.entry] } },
      projects: [root, "/projects/maps", "/trees/old-route"],
      projectFolders: [
        {
          root: "/trees/old-route",
          primary: false,
          id: "trails",
          name: "Trail map",
          kind: "worktree",
        },
        { root, primary: true, id: "trails", name: "Trail map", kind: "external" },
        { root: "/projects/maps", primary: true, id: "maps", name: "Maps", kind: "external" },
      ],
    });
    return restore;
  },
  decorators: [workspaceFrame],
  render: () => (
    <HostContext.Provider value={host}>
      <ListReview />
    </HostContext.Provider>
  ),
});
const ui = () => within(document.body);
async function review(user: Pick<typeof userEvent, "click">) {
  await user.click(await ui().findByRole("checkbox", { name: "1. Add bike routes" }));
  await expect(ui().getByLabelText("Prompt")).toHaveValue(
    `Add bike routes\n\nSuggested in the conversation “${thread.title}”.`,
  );
  await expect(ui().getByRole("button", { name: "Start 1 thread" })).toBeDisabled();
  const dialog = ui().getByRole("dialog");
  const label = await ui().findByText("Add bike routes", { selector: "p" });
  await expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(
    dialog.getBoundingClientRect().right,
  );
  await expect(label.getBoundingClientRect().width).toBeGreaterThan(100);
  await user.click(ui().getByLabelText(/I reviewed the selected/));
}
export const Review = meta.story({
  play: async ({ userEvent }) => {
    await review(userEvent);
    const project = ui().getByLabelText("Project");
    await checked(expect(project).not.toHaveTextContent("/trees/old-route"), {
      roots: Array.from(project.querySelectorAll("option"), (option) => option.value).filter(
        Boolean,
      ),
    });
    await expect(ui().getByRole("button", { name: "Start 1 thread" })).toBeEnabled();
    const original = host.chats.getState().chats;
    const second = ui().getByRole("checkbox", { name: "2. Show nearby parks" });
    await userEvent.click(second);
    const bulk = ui().getByLabelText("Model for selected");
    host.chats.setState({
      chats: {
        [thread.id]: {
          ...original[thread.id]!,
          options: [
            { ...chat.options[0]!, value: "mixed", choices: [{ id: "mixed", name: "Forest" }] },
          ],
        },
      },
    });
    await ui().findAllByRole("option", { name: "Forest" });
    await expect(bulk).toHaveDisplayValue("meadow");
    const models = ui().getAllByLabelText("Model");
    for (const model of models) await expect(model).toHaveValue("meadow");
    await userEvent.selectOptions(models[0]!, "mixed");
    await expect(bulk).toHaveDisplayValue("Mixed models");
    await userEvent.selectOptions(bulk, "Forest");
    await expect(bulk).toHaveDisplayValue("Forest");
    for (const model of models) await expect(model).toHaveValue("mixed");
    host.chats.setState({ chats: original });
    await userEvent.selectOptions(
      bulk,
      await within(bulk).findByRole("option", { name: "GPT-7.2 Meadow" }),
    );
    await userEvent.click(second);
    await userEvent.click(ui().getByLabelText(/Isolated checkout/));
    await userEvent.type(ui().getByLabelText("Branch name"), "river-paths");
    await userEvent.click(ui().getByLabelText(/I reviewed the selected/));
    host.chats.setState({ chats: { [thread.id]: { ...chat, entries: [] } } });
    await expect(await ui().findByRole("alert")).toHaveTextContent("The reply changed");
    await expect(ui().getByRole("button", { name: "Start 1 thread" })).toBeDisabled();
    await userEvent.click(ui().getByLabelText("Prompt"));
    await expect(ui().getByLabelText("Prompt")).toHaveFocus();
    await expect(ui().getByLabelText("Prompt")).toHaveAttribute("readonly");
    const branch = ui().getByLabelText("Your unsent branch name");
    await expect(branch).toHaveValue("river-paths");
    await expect(branch).toHaveAttribute("readonly");
    host.chats.setState({ chats: original });
    await ui().findByLabelText("Model");
    await userEvent.selectOptions(ui().getByLabelText("Model"), "fern");
    await userEvent.selectOptions(ui().getByLabelText("Project"), "/projects/maps");
    await expect(ui().getByLabelText("Model")).toHaveValue("");
    await expect(ui().getByLabelText(/I reviewed the selected/)).not.toBeChecked();
    await userEvent.selectOptions(ui().getByLabelText("Project"), root);
    await userEvent.click(ui().getByLabelText(/I reviewed the selected/));
    await expect(request).not.toHaveBeenCalled();
  },
});
export const Pending = meta.story({
  play: async ({ userEvent }) => {
    await review(userEvent);
    request.mockImplementationOnce(() => new Promise(() => {}));
    await userEvent.click(ui().getByRole("button", { name: "Start 1 thread" }));
    await expect(ui().getByRole("heading")).toHaveFocus();
    await expect(ui().getByRole("button", { name: "Starting…" })).toBeDisabled();
  },
});
export const Retry = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    await review(userEvent);
    request.mockRejectedValueOnce(new Error("The project changed. Choose it again."));
    await userEvent.click(ui().getByRole("button", { name: "Start 1 thread" }));
    await expect(await ui().findByRole("alert")).toHaveTextContent("The project changed");
    await expect(ui().getByRole("button", { name: "Retry failed" })).toBeEnabled();
    await expect(ui().getByLabelText("Prompt")).toHaveValue(
      `Add bike routes\n\nSuggested in the conversation “${thread.title}”.`,
    );
  },
});

export const Reopened = meta.story({
  render: () => (
    <HostContext.Provider value={host}>
      <ReplySuggestions
        list={list}
        chat={{ ...chat, status: "idle", options: [], entries: [list.entry] }}
        thread={{ ...thread, lastModel: "GPT-7.2 Meadow", lastModelId: "meadow" }}
        close={() => {}}
      />
    </HostContext.Provider>
  ),
  play: async ({ userEvent }) => {
    await review(userEvent);
    await expect(ui().getByLabelText("Model")).toHaveValue("meadow");
    await userEvent.click(ui().getByLabelText(/Isolated checkout/));
    await userEvent.type(ui().getByLabelText("Branch name"), "bike-lanes");
    await expect(ui().getByRole("button", { name: "Start 1 thread" })).toBeDisabled();
    await userEvent.click(ui().getByLabelText(/I reviewed the selected/));
    request.mockImplementationOnce(() => new Promise(() => {}));
    await userEvent.click(ui().getByRole("button", { name: "Start 1 thread" }));
    await expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "launchSuggestion",
        suggestion: expect.objectContaining({
          model: "meadow",
          branch: "bike-lanes",
          isolated: true,
        }),
      }),
    );
  },
});
