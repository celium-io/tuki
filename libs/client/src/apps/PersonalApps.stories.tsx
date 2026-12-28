import { expect, fn, within } from "storybook/test";
import type { AppCommand, AppView } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { request, setupWorkspace } from "../../.storybook/workspace";
import { useChats } from "../chat/store";
import { usePreferences } from "../preferences/store";
import { App } from "../app/App";
import PersonalApps from "./PersonalApps";
import { NewApp } from "./NewApp";
import { Records } from "./Records";

const view: AppView = {
  id: "Gallery",
  collection: "items",
  layout: "gallery",
  actions: [
    { type: "create" },
    { type: "edit" },
    { type: "delete" },
    { type: "toggle", field: "star" },
  ],
  fields: [
    { id: "title", label: "Name", kind: { type: "text" }, required: true },
    { id: "art", label: "Artwork", kind: { type: "image" }, required: false },
    { id: "star", label: "Favorite", kind: { type: "boolean" }, required: false },
  ],
};
const page = {
  items: [{ id: "mug", revision: 1, fields: { title: "Enamel mug", art: "Coffee", star: true } }],
  next: null,
};
const meta = preview.meta({
  title: "Workspace/Personal apps",
  component: PersonalApps,
  decorators: [
    (Story) => (
      <div className="workspace-view" style={{ height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
  beforeEach() {
    const prefs = usePreferences.getState();
    const cleanup = setupWorkspace();
    useChats.setState({ disconnected: false });
    usePreferences.setState({ labApps: true });
    request.mockReset();
    request.mockResolvedValue([]);
    return () => {
      request.mockReset();
      cleanup();
      usePreferences.setState(prefs, true);
    };
  },
});

export const Library = meta.story({
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Apps" }));
    await expect(await canvas.findByText("Create your first app")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "New app" }));
    await expect(canvas.getByRole("button", { name: /^Shopping/ })).toBeEnabled();
  },
});
export const TurnedOff = meta.story({
  beforeEach() {
    usePreferences.setState({ labApps: false });
  },
  render: () => <App />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /^Inbox/ })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Apps" })).toBeNull();
  },
});
export const Loading = meta.story({
  beforeEach() {
    request.mockReturnValue(new Promise(() => {}));
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Loading");
  },
});
export const Retry = meta.story({
  beforeEach() {
    request.mockRejectedValueOnce(Error("Unable to load apps."));
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Unable to load apps.");
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(await canvas.findByText("Create your first app")).toBeVisible();
  },
});
export const Setup = meta.story({
  render: () => (
    <div className="personal-apps">
      <div className="apps-content">
        <NewApp busy={false} save={fn()} />
      </div>
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Inventory/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Add field" }));
    await expect(canvas.getByRole("button", { name: "Save draft" })).toBeDisabled();
    await userEvent.type(canvas.getByLabelText("Field 5", { exact: true }), "Notes");
    await expect(canvas.getByRole("button", { name: "Save draft" })).toBeEnabled();
  },
});
export const PublishPending = meta.story({
  beforeEach() {
    request
      .mockResolvedValueOnce([
        { id: "kit", name: "Weekend kit", hasDraft: true, revision: 3, published: null },
      ])
      .mockResolvedValueOnce({ name: "Weekend kit", views: [view] })
      .mockReturnValue(new Promise(() => {}));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Weekend kit/ }));
    const publish = await canvas.findByRole("button", { name: "Publish app" });
    await userEvent.click(publish);
    await expect(request).toHaveBeenLastCalledWith({
      type: "apps",
      action: { type: "publish", app: "kit", revision: 3 },
    });
    await expect(publish).toBeDisabled();
  },
});
function collection(definition: AppView) {
  return (
    <div className="personal-apps">
      <Records app="kit" published={1} view={definition} />
    </div>
  );
}
export const PhoneGallery = meta.story({
  tags: ["phone"],
  beforeEach() {
    request.mockResolvedValue(page);
  },
  render: () => collection(view),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Enamel mug")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Favorite" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
});
export const ReadOnly = meta.story({
  beforeEach() {
    request.mockResolvedValue(page);
  },
  render: () => collection({ ...view, layout: "table", actions: [] }),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Enamel mug")).toBeVisible();
    await expect(canvas.queryByRole("columnheader", { name: "Actions" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Edit" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Add record" })).toBeNull();
  },
});
export const RejectedEdit = meta.story({
  beforeEach() {
    let opens = 0;
    request.mockImplementation(async (command) => {
      const { action } = command as { action: AppCommand };
      if (action.type === "list")
        return [{ id: "kit", name: "Weekend kit", published: 1, revision: 2, hasDraft: false }];
      if (action.type === "open") {
        if (++opens === 2) throw Error("Could not refresh app.");
        return { name: "Weekend kit", views: [{ ...view, layout: "list" }] };
      }
      if (action.type === "records" && action.change.type === "list") return page;
      throw Error("Record changed. Reload before editing.");
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Weekend kit/ }));
    await userEvent.click(await canvas.findByRole("button", { name: "Edit" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    const title = dialog.getByLabelText("Name");
    await userEvent.type(title, " set");
    useChats.setState({ disconnected: true });
    await expect(await dialog.findByRole("status")).toHaveTextContent("Reconnecting");
    useChats.setState({ disconnected: false });
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Could not refresh app.");
    const save = dialog.getByRole("button", { name: "Save record" });
    await expect(save).toBeDisabled();
    await expect(title).toHaveValue("Enamel mug set");
    await userEvent.click(dialog.getByRole("button", { name: "Retry" }));
    await expect(save).toBeEnabled();
    await userEvent.click(save);
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Record changed");
    await expect(title).toHaveValue("Enamel mug set");
  },
});
