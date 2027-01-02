import { expect, fn, waitFor, within } from "storybook/test";
import { useState } from "react";
import { ViewInspector } from "./VisualDesigner";
import { AppComposer, appAgent, type Recipient } from "./AppAgent";
import { ChatMessage } from "../chat/Message";
import { AppChatPanel } from "./AppChatPanel";
import { AppBuilder } from "./AppBuilder";
import type { AppDesign, AppChat, AppCommand, AppView, AppScreen } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { request, setupWorkspace } from "../../.storybook/workspace";
import { useChats } from "../chat/store";
import { usePreferences } from "../preferences/store";
import { App } from "../app/App";
import PersonalApps from "./PersonalApps";
import { DataSource } from "./DataSource";
import { NewApp } from "./NewApp";
import { Records, sampleLayout } from "./Records";
import { fieldsFor, screenView } from "./design";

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
    await expect(canvas.getByRole("navigation", { name: "Projects" })).toBeVisible();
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
      .mockResolvedValueOnce(
        ["12345678-a", "12345678-b"].map((id) => ({
          id,
          name: "Weekend kit",
          hasDraft: true,
          draftName: "Weekend kit",
          fieldLabels: ["Name", "Artwork"],
          revision: 3,
          published: null,
        })),
      )
      .mockResolvedValueOnce({ name: "Weekend kit", views: [view] })
      .mockReturnValue(new Promise(() => {}));
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole("button", { name: /Weekend kit.*Name.*Artwork.*#12345678-a/ }),
    ).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: /Weekend kit.*Name.*Artwork.*#12345678-b/ }),
    );
    const publish = await canvas.findByRole("button", { name: "Publish app" });
    await expect(request).toHaveBeenLastCalledWith({
      type: "apps",
      action: { type: "open", app: "12345678-b", revision: 3, draft: true },
    });
    await userEvent.click(publish);
    await expect(request).toHaveBeenLastCalledWith({
      type: "apps",
      action: { type: "publish", app: "12345678-b", revision: 3 },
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
  play: async ({ mount, userEvent }) => {
    const target = { app: "kit", published: 1, view: view.id };
    const state = { source: null, revision: "", checked: null, next: null, status: "" };
    request.mockResolvedValueOnce({ state, preview: null, ticket: null });
    const source = await mount(<DataSource view={view} target={target} disabled={false} />);
    await userEvent.click(source.getByRole("button", { name: "Data source" }));
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Data source" }),
    );
    await userEvent.selectOptions(await dialog.findByLabelText("Source"), "feed");
    await userEvent.type(dialog.getByLabelText("Feed address"), "https://example.org/items.json");
    await expect(dialog.getByLabelText("Refresh")).toHaveValue("manual");
    await userEvent.selectOptions(dialog.getByLabelText("Refresh"), "hourly");
    request.mockResolvedValueOnce({
      state,
      ticket: "review",
      preview: {
        changes: [{ key: "A", before: null, fields: { title: "Enamel mug" } }],
        unchanged: 0,
        skipped: 0,
      },
    });
    await userEvent.click(dialog.getByRole("button", { name: "Preview changes" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "apps",
      action: {
        type: "source",
        target,
        action: {
          type: "preview",
          revision: "",
          document: null,
          source: {
            url: "https://example.org/items.json",
            key: "id",
            columns: { title: "name" },
            refresh: "hourly",
          },
        },
      },
    });
    await expect(await dialog.findByText(/without asking again/)).toBeVisible();
    request.mockRejectedValueOnce(Error("Preview expired."));
    await userEvent.click(dialog.getByRole("button", { name: "Import and schedule" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "apps",
      action: { type: "source", target, action: { type: "apply", ticket: "review" } },
    });
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Preview expired.");
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await expect(dialog.getByLabelText("Refresh")).toHaveValue("hourly");
    await userEvent.click(dialog.getByRole("button", { name: "Close data source" }));
    const canvas = await mount(collection(view));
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
      if (action.type === "list") {
        const kit = {
          id: "kit",
          name: "Weekend kit",
          published: 1,
          revision: 2,
          hasDraft: false,
          draftName: null,
          fieldLabels: ["Name", "Artwork"],
        };
        if (!opens) return [kit];
        if (!action.after)
          return Array.from({ length: 50 }, (_, i) => ({ ...kit, id: "app-" + i }));
        return action.after === "app-49" ? [{ ...kit, revision: 3 }] : [];
      }
      if (action.type === "open") {
        opens++;
        if (action.revision !== 3) throw Error("App changed.");
        if (opens === 3) throw Error("Could not refresh app.");
        return { name: "Weekend kit", views: [{ ...view, layout: "list" }] };
      }
      if (action.type === "records" && action.change.type === "list") return page;
      throw Error("Record changed. Reload before editing.");
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Weekend kit/ }));
    await userEvent.click(await canvas.findByRole("button", { name: "Open latest" }));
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
    useChats.setState({ disconnected: true });
    await userEvent.click(await dialog.findByRole("button", { name: "Keep edits and close" }));
    const retained = await canvas.findByText(/Unsaved record/);
    await userEvent.click(retained);
    await userEvent.click(canvas.getByRole("button", { name: "Discard record edits" }));
    const review = await within(document.body).findByRole("dialog", { name: "Discard changes?" });
    await expect(review).toHaveTextContent("Enamel mug");
    await expect(review).toHaveTextContent("Row #mug · Revision 1 · Gallery · App version 1");
    await userEvent.click(within(review).getByRole("button", { name: "Keep editing" }));
    useChats.setState({ disconnected: false });
    const edit = canvas.getByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    await userEvent.click(edit);
    const reopened = within(await within(document.body).findByRole("dialog"));
    await expect(reopened.getByLabelText("Name")).toHaveValue("Enamel mug set");
    const retry = reopened.getByRole("button", { name: "Save record" });
    await expect(retry).toBeEnabled();
    await userEvent.click(retry);
    await expect(await reopened.findByRole("alert")).toHaveTextContent("Record changed");
    await expect(reopened.getByLabelText("Name")).toHaveValue("Enamel mug set");
  },
});

const chat: AppChat = {
  conversations: [],
  agents: { Sample: ["Standard", "Quick"] },
  settings: { revision: 3, policy: { mode: "askFirst" } },
  history: [],
  older: false,
  pending: null,
  error: null,
  failedQuestion: null,
};
const picked = [{ id: "mug", label: "Enamel mug", revision: 1, view: view.id, published: 1 }];
function ChatPanel({ text = "" }: { text?: string }) {
  const [recipient, choose] = useState<Recipient>();
  return (
    <div className="personal-apps">
      <div className="apps-content" style={{ maxWidth: 460 }}>
        <AppChatPanel
          app="kit"
          switchChat={fn()}
          published={1}
          views={[view]}
          view={view.id}
          picked={picked}
          pick={fn()}
          rejected={false}
          rejectSelection={fn()}
          close={fn()}
          text={text}
          recipient={recipient}
          draft={(_, next) => choose(next)}
        />
      </div>
    </div>
  );
}

export const AgentUnavailable = meta.story({
  beforeEach() {
    request.mockResolvedValue({ ...chat, agents: {} });
  },
  render: () => <ChatPanel />,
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
  render: () => <ChatPanel />,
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
  render: () => <ChatPanel text="Mark this as a favorite" />,
  play: async ({ mount, userEvent }) => {
    // A draft must not go to the first available model if its own model disappeared.
    const send = fn();
    const recipient = appAgent(chat.agents, { agent: "Sample", model: "Previous" }, fn());
    const unavailable = await mount(
      <>
        <ChatMessage type="agent" text="The mug is in your kit." />
        <AppComposer
          recipient={recipient}
          disabled={false}
          canSend={recipient.valid}
          onSend={send}
          sendLabel="Send app message"
          aria-label="Message app agent"
          value="Mark this as a favorite"
          onChange={fn()}
        />
      </>,
    );
    await expect(unavailable.getByRole("article")).toHaveTextContent("The mug is in your kit.");
    await expect(unavailable.getByText("Choose an available model.")).toBeVisible();
    await expect(unavailable.getByLabelText("Send app message")).toBeDisabled();
    await userEvent.click(unavailable.getByRole("textbox"));
    await userEvent.keyboard("{Enter}");
    await expect(send).not.toHaveBeenCalled();

    const canvas = await mount(<ChatPanel text="Mark this as a favorite" />);
    await expect(
      await canvas.findByRole("button", { name: /Remove Enamel mug .*Row #mug/ }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /Select model, Standard/ }));
    const menu = within(await within(document.body).findByRole("dialog", { name: "Select model" }));
    await expect(menu.queryByRole("button", { name: "Sort by coding score" })).toBeNull();
    await expect(menu.queryByText("Agent default")).toBeNull();
    await expect(menu.queryByText("Load models")).toBeNull();
    await userEvent.click(menu.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(canvas.getByLabelText("Message app agent")).toHaveFocus());
    await userEvent.click(canvas.getByRole("button", { name: /Select model, Standard/ }));
    const reopened = within(
      await within(document.body).findByRole("dialog", { name: "Select model" }),
    );
    await userEvent.click(await reopened.findByRole("option", { name: /Quick/ }));
    await waitFor(() => expect(canvas.getByLabelText("Message app agent")).toHaveFocus());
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
      conversations: [
        { id: null, title: "Favorites", agent: "Sample", model: "Standard", pending: true },
        { id: "other", title: "Compare prices", agent: "Sample", model: "Quick", pending: false },
      ],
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
  render: () => <ChatPanel />,
  play: async ({ canvas }) => {
    const change = (
      await canvas.findByText(/Row #mug · Revision 1$/, { selector: "small" })
    ).closest("article");
    await expect(change).toHaveTextContent("FavoriteYes → No");
    await expect(canvas.getByText("Changes limited to 1 selected record")).toBeVisible();
    await expect(canvas.getByText("Next message")).toBeVisible();
    await expect(canvas.queryByRole("textbox")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Decline" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Approve changes" })).toBeEnabled();
  },
});

const design: AppDesign = {
  format: 1,
  name: "Weekend kit",
  collections: [{ id: "items", fields: view.fields }],
  views: [{ ...view, fields: view.fields.map((f) => f.id) }],
};
const original: AppDesign = { ...design, views: [{ ...design.views[0]!, layout: "list" }] };
function builderScreen() {
  return (
    <div className="personal-apps">
      <div className="apps-content">
        <AppBuilder
          setup={fn()}
          initial={{ id: "kit", revision: 3, published: 1 }}
          library={fn()}
          open={fn()}
        />
      </div>
    </div>
  );
}
export const BuilderPreview = meta.story({
  beforeEach() {
    request.mockResolvedValueOnce({
      current: original,
      draft: null,
      agents: { Sample: ["Standard"] },
    });
  },
  render: builderScreen,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Builder chat" }));
    await userEvent.type(
      await canvas.findByLabelText("Message builder"),
      "Show the kit as a gallery",
    );
    let finish!: (value: unknown) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Send to builder" }));
    const { action } = request.mock.calls.at(-1)![0] as { action: AppCommand };
    if (action.type !== "builder" || action.action.type !== "suggest")
      throw Error("Expected builder request");
    const { id } = action.action;
    useChats.setState({ builderPreview: { id, definition: design } });
    await expect(await canvas.findByText("Previewing changes…")).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Live preview" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Save draft" })).toBeNull();
    finish({
      answer:
        "I changed the opening layout to a gallery. Each item keeps its name and favorite button.",
      definition: design,
    });
    await expect(await canvas.findByText("Simulated data")).toBeVisible();
    await expect(await canvas.findByText(/I changed the opening layout/)).toBeVisible();
    await expect(useChats.getState().builderPreview).toBeUndefined();
    await expect(canvas.queryByText(/Save or reset the changes/)).toBeNull();
    await expect(canvas.getByRole("button", { name: "Save draft" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Publish app" })).toBeNull();
  },
});
export const EditDesign = meta.story({
  beforeEach() {
    request.mockResolvedValue({ current: design, draft: null, agents: {} });
  },
  render: builderScreen,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Add field" }));
    const field = canvas.getByLabelText("Field 4", { exact: true });
    await userEvent.type(field, "S");
    useChats.setState({ disconnected: true });
    await expect(await canvas.findByText("Reconnecting…")).toBeVisible();
    await userEvent.keyboard("tore");
    await expect(field).toHaveValue("Store");
    await expect(canvas.getByRole("button", { name: "Save draft" })).toBeDisabled();
    useChats.setState({ disconnected: false });
    await expect(await canvas.findByText("Store 1")).toBeVisible();
    await expect(canvas.getByText("Add Store (text)")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Save draft" })).toBeEnabled();
  },
});
export const VisualDesigner = meta.story({
  beforeEach() {
    request.mockResolvedValue({ current: design, draft: null, agents: {} });
  },
  render: builderScreen,
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(await canvas.findByLabelText("Layout for Gallery"), "phone");
    const artwork = canvas.getByRole("checkbox", { name: "Show Artwork" });
    await userEvent.click(artwork);
    await expect(artwork).not.toBeChecked();
    await expect(canvas.getByLabelText("View type")).toHaveValue("list");
    await expect(canvas.queryByRole("button", { name: "Arrange Artwork in sample 1" })).toBeNull();
    await userEvent.selectOptions(canvas.getByLabelText("Spacing"), "relaxed");
    await userEvent.selectOptions(canvas.getByLabelText("Spacing"), "");
    await expect(canvas.queryByText(/Phone · Spacing/)).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Desktop" }));
    await expect(canvas.getByRole("button", { name: "Arrange Artwork in sample 1" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Phone" }));
    await userEvent.click(canvas.getByRole("button", { name: "Reset Phone layout" }));
    await expect(canvas.queryByRole("button", { name: "Save draft" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Shared" }));
    await userEvent.click(
      await canvas.findByRole("button", { name: "Arrange Favorite in sample 1 · Yes" }),
    );
    await userEvent.click(canvas.getByLabelText("Pin at top right"));
    await userEvent.selectOptions(canvas.getByLabelText("Artwork size"), "large");
    await userEvent.selectOptions(canvas.getByLabelText("Spacing"), "compact");
    await userEvent.click(canvas.getByRole("button", { name: "Undo" }));
    await expect(canvas.getByLabelText("Spacing")).toHaveValue("normal");
    await userEvent.click(canvas.getByRole("button", { name: "Redo" }));
    await expect(canvas.getByLabelText("Spacing")).toHaveValue("compact");
    await expect(canvas.getByText("Gallery · Pin Favorite at top right")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Save draft" })).toBeEnabled();
  },
});
function NarrowInspector() {
  const [screen, customize] = useState<AppScreen>();
  const [app, setApp] = useState(design);
  const [field, pick] = useState("title");
  const active = app.views.at(-1)!;
  return (
    <div className="personal-apps">
      <div className="apps-content apps-builder">
        <div className="apps-main">
          <h3>{active.id} · Simulated data</h3>
          {sampleLayout(screenView({ ...active, fields: fieldsFor(app, active) }, screen))}
        </div>
        <div className="apps-inspector">
          <ViewInspector
            screen={screen}
            customize={customize}
            key={active.id}
            design={app}
            view={active}
            field={field}
            pick={pick}
            edit={(next) => setApp(next)}
            busy={false}
            ask={fn()}
          />
        </div>
      </div>
    </div>
  );
}

export const PhoneArrange = meta.story({
  tags: ["phone"],
  render: () => <NarrowInspector />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Move up Name" }));
    await expect(canvas.getByRole("button", { name: "Move up Name" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Start section here" }));
    await expect(canvas.getByLabelText("Section 1")).toHaveValue("Section 1");
    const name = canvas.getByLabelText("New view name");
    await userEvent.type(name, "Gallery");
    await expect(canvas.getByRole("button", { name: "New list" })).toBeDisabled();
    await userEvent.clear(name);
    await userEvent.type(name, "Packing");
    await userEvent.click(canvas.getByRole("button", { name: "New list" }));
    await expect(canvas.getByText("Packing · Simulated data")).toBeVisible();
    await expect(canvas.getByLabelText("New view name")).toHaveValue("");
    await expect(canvas.getByLabelText("View type")).toHaveValue("list");
    await expect(canvas.queryByLabelText("Section 1")).toBeNull();
  },
});

export const RecoverDesign = meta.story({
  beforeEach() {
    request
      .mockResolvedValueOnce({ current: design, draft: original, agents: {} })
      .mockResolvedValue({
        drafts: [{ name: "Weekend kit", revision: 2 }],
        versions: [{ version: 1, created: 1704196800000 }],
      });
  },
  render: builderScreen,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "History" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Recover" }));
    await expect(canvas.getByText(/Recover draft 2/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Recover draft" })).toBeEnabled();
  },
});

export const BuilderUnavailable = meta.story({
  beforeEach() {
    request.mockResolvedValue({ current: null, draft: null, agents: {} });
  },
  render: () => (
    <div className="personal-apps">
      <div className="apps-content">
        <AppBuilder initial={null} library={fn()} open={fn()} setup={fn()} />
      </div>
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/No verified builder agent/)).toBeVisible();
    await expect(canvas.queryByLabelText("Message builder")).toBeNull();
    await expect(
      canvas.getByRole("button", { name: "Start with fields or a template" }),
    ).toBeEnabled();
  },
});
export const BuilderFailure = meta.story({
  beforeEach() {
    request
      .mockResolvedValueOnce({ current: design, draft: null, agents: { Sample: ["Standard"] } })
      .mockRejectedValueOnce(Error("Builder request failed. Your draft is unchanged."));
  },
  render: builderScreen,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Builder chat" }));
    const composer = await canvas.findByLabelText("Message builder");
    await userEvent.type(composer, "Add a price");
    await userEvent.click(canvas.getByRole("button", { name: "Send to builder" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Your draft is unchanged");
    await expect(composer).toHaveValue("Add a price");
    await expect(canvas.queryByRole("button", { name: "Save draft" })).toBeNull();
  },
});
export const PhoneRestore = meta.story({
  tags: ["phone"],
  beforeEach() {
    request
      .mockResolvedValueOnce({ current: design, draft: null, agents: {} })
      .mockResolvedValueOnce({
        drafts: [],
        versions: [
          { version: 2, created: 1704283200000 },
          { version: 1, created: 1704196800000 },
        ],
      })
      .mockResolvedValueOnce(original);
  },
  render: () => (
    <div className="personal-apps">
      <div className="apps-content">
        <AppBuilder
          initial={{ id: "kit", revision: 4, published: 2 }}
          library={fn()}
          open={fn()}
          setup={fn()}
        />
      </div>
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "History" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Review version 1" }));
    await expect(await canvas.findByText(/All records and newer fields/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Restore as new version" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});
