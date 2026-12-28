import { expect, fn, within } from "storybook/test";
import { AppChatPanel } from "./AppChatPanel";
import type { AppChat, AppCommand, AppView } from "@tuki/protocol";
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

const chat: AppChat = {
  agents: { Sample: ["Standard", "Quick"] },
  settings: { revision: 3, policy: { mode: "askFirst" } },
  history: [],
  older: false,
  pending: null,
  error: null,
  failedQuestion: null,
};
const picked = [{ id: "mug", label: "Enamel mug", revision: 1, view: view.id, published: 1 }];
function chatPanel(text: string = "") {
  return (
    <div className="personal-apps">
      <div className="apps-content" style={{ maxWidth: 460 }}>
        <AppChatPanel
          app="kit"
          published={1}
          views={[view]}
          view={view.id}
          picked={picked}
          pick={fn()}
          close={fn()}
          text={text}
          draft={fn()}
        />
      </div>
    </div>
  );
}

export const AgentUnavailable = meta.story({
  beforeEach() {
    request.mockResolvedValue({ ...chat, agents: {} });
  },
  render: () => chatPanel(),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/No verified agent/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Send app message" })).toBeNull();
    await expect(canvas.queryByRole("checkbox")).toBeNull();
    await expect(canvas.getByRole("button", { name: /Agent permissions/ })).toBeEnabled();
  },
});

export const CustomPermissions = meta.story({
  beforeEach() {
    request.mockResolvedValue(chat);
  },
  render: () => chatPanel(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Agent permissions/ }));
    await userEvent.selectOptions(canvas.getByLabelText("Access"), "Custom");
    await userEvent.selectOptions(canvas.getByLabelText("Move to bin"), "Never");
    await expect(canvas.getByLabelText("Edit")).toHaveValue("ask");
    await expect(canvas.getByLabelText("Move to bin")).toHaveValue("deny");
    await expect(canvas.getByRole("button", { name: "Save permissions" })).toBeEnabled();
  },
});

export const SelectedMessage = meta.story({
  beforeEach() {
    request.mockResolvedValue(chat);
  },
  render: () => chatPanel("Mark this as a favorite"),
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("button", { name: "Remove Enamel mug" })).toBeVisible();
    await userEvent.selectOptions(canvas.getByLabelText("App model"), "Quick");
    await userEvent.click(canvas.getByRole("button", { name: "Send app message" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "apps",
      action: {
        type: "chat",
        target: { app: "kit", view: "Gallery", published: 1 },
        action: {
          type: "send",
          agent: "Sample",
          model: "Quick",
          revision: 3,
          selection: [{ id: "mug", revision: 1 }],
          scope: "selected",
          text: "Mark this as a favorite",
        },
      },
    });
  },
});

export const PhoneReview = meta.story({
  tags: ["phone"],
  beforeEach() {
    request.mockResolvedValue({
      ...chat,
      pending: {
        type: "review",
        id: "review",
        expires: new Date(2026, 0, 1, 12, 30).getTime(),
        exchange: {
          id: "message",
          question: "Remove this from my favorites",
          answer: "I can remove the favorite flag from the enamel mug.",
          agent: "Sample",
          model: "Standard",
          scope: "selected",
          selected: 1,
          result: { type: "pending" },
        },
        changes: [
          {
            view: view.id,
            before: page.items[0]!,
            after: {
              fields: { ...page.items[0]!.fields, star: false },
              trashed: false,
            },
          },
        ],
      },
    } satisfies AppChat);
  },
  render: () => chatPanel(),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("article")).toHaveTextContent("FavoriteYes → No");
    await expect(canvas.queryByRole("textbox")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Decline" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Approve changes" })).toBeEnabled();
  },
});
