import { expect, within, type userEvent } from "storybook/test";
import preview from "../../.storybook/preview";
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
const meta = preview.meta({
  title: "Chat/Reply suggestions",
  beforeEach() {
    const restore = setupWorkspace();
    host = createHost("", () => window.tuki);
    setInstalled(host, [], ["codex"]);
    host.chats.setState({
      selected: thread.id,
      projectFolders: [
        { root, primary: true, id: "trails", name: "Trail map", kind: "external" },
        { root: "/projects/maps", primary: true, id: "maps", name: "Maps", kind: "external" },
      ],
    });
    return restore;
  },
  decorators: [workspaceFrame],
  render: () => (
    <HostContext.Provider value={host}>
      <ReplySuggestions
        list={list}
        chat={{ ...chat, entries: [list.entry] }}
        thread={thread}
        close={() => {}}
      />
    </HostContext.Provider>
  ),
});
const ui = () => within(document.body);
async function review(user: Pick<typeof userEvent, "click">) {
  await user.click(await ui().findByRole("checkbox", { name: "1. Add bike routes" }));
  await expect(ui().getByLabelText("Prompt")).toHaveValue("1. Add bike routes");
  await expect(ui().getByRole("button", { name: "Start 1 thread" })).toBeDisabled();
  const dialog = ui().getByRole("dialog");
  const label = ui().getByText("1. Add bike routes", { selector: "span" });
  await expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(
    dialog.getBoundingClientRect().right,
  );
  await expect(label.getBoundingClientRect().width).toBeGreaterThan(100);
  await user.click(ui().getByLabelText("Reviewed"));
}
export const Review = meta.story({
  play: async ({ userEvent }) => {
    await review(userEvent);
    await expect(ui().getByRole("button", { name: "Start 1 thread" })).toBeEnabled();
    await userEvent.selectOptions(ui().getByLabelText("Model"), "fern");
    await userEvent.selectOptions(ui().getByLabelText("Project"), "/projects/maps");
    await expect(ui().getByLabelText("Model")).toHaveValue("");
    await expect(ui().getByLabelText("Reviewed")).not.toBeChecked();
    await userEvent.selectOptions(ui().getByLabelText("Project"), root);
    await userEvent.click(ui().getByLabelText("Reviewed"));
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
    await expect(ui().getByLabelText("Prompt")).toHaveValue("1. Add bike routes");
  },
});
