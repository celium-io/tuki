import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { PinnedPhrase } from "@tuki/protocol";
import preview from "../../.storybook/preview";
import { localCapabilities } from "../platform/platform";
import { usePreferences } from "../preferences/store";
import { Composer } from "./Composer";
import type { Thread } from "./history";
import { PinnedPhrases } from "./PinnedPhrases";
import { type Conversation, useChats } from "./store";

const thread: Thread = {
  id: "trails",
  workspace: "D:/projects/trails",
  provider: "claude",
  draft: "",
  updated: Date.now(),
  title: "Trail map",
};
const chat: Conversation = {
  status: "ready",
  entries: [],
  permissions: [],
  options: [],
  commands: ["review", "side", "/btw"].map((name) => ({ name, description: name, hint: "" })),
  queue: [],
  images: [],
  paused: false,
  browserAccess: false,
};
const phrase = (slot: number, content: Partial<PinnedPhrase["content"]>): PinnedPhrase => ({
  id: "phrase-" + slot,
  revision: "revision-" + slot,
  content: { slot, text: "", icon: "message-square", color: "default", ...content },
});
const sentence = "What have we done so far?";
const tests = "Run the tests and fix failures";
const shortcut = navigator.platform.startsWith("Mac") ? "⌥1" : "Alt+1";
const phrases = [
  phrase(1, { text: sentence, icon: "rotate-ccw-clock", color: "blue" }),
  phrase(2, { text: "Review the current changes for bugs", icon: "eye" }),
  phrase(4, { text: tests, icon: "flask-conical", color: "green" }),
];
const request = fn(async (_command: unknown) => {});
function Editor() {
  const current = useChats((s) => s.threads[thread.id]!);
  return (
    <div className="chat">
      <div style={{ paddingTop: 440 }}>
        <Composer thread={current} chat={chat} onFiles={fn()} onAgents={fn()} />
      </div>
    </div>
  );
}
const meta = preview.meta({
  title: "Workspace/Pinned phrases",
  component: PinnedPhrases,
  args: { draft: "", action: () => "Send" as const, onUse: fn() },
  render: () => <Editor />,
  beforeEach() {
    const previous = window.tuki;
    const state = useChats.getState();
    const preferences = usePreferences.getState();
    request.mockReset();
    request.mockResolvedValue(undefined);
    Object.assign(window, {
      tuki: { capabilities: localCapabilities, remote: { request, setDraft: fn() } },
    });
    usePreferences.setState({ labPinnedPhrases: true, pinnedPhrases: phrases });
    useChats.setState({
      disconnected: false,
      threads: { [thread.id]: thread },
      chats: { [thread.id]: chat },
      selected: thread.id,
    });
    return () => {
      Object.assign(window, { tuki: previous });
      useChats.setState(state, true);
      usePreferences.setState(preferences, true);
    };
  },
});
const pickIcon = async (trigger: HTMLElement, name: string, color: string) => {
  await userEvent.click(trigger);
  const picker = within(
    await within(document.body).findByRole("dialog", { name: "Choose an icon" }),
  );
  await userEvent.click(picker.getByRole("radio", { name: color }));
  await userEvent.type(picker.getByRole("combobox"), name);
  // A suggested icon can match before search reuses its grid cell for another result.
  await picker.findByRole("gridcell", { name: "Results" });
  await userEvent.click(picker.getByRole("gridcell", { name }));
};
const manager = async () =>
  within(await within(document.body).findByRole("dialog", { name: "Pinned phrases" }));

async function confirmPhrase(action: "Insert" | "Send") {
  const review = within(
    await within(document.body).findByRole("dialog", { name: "Pinned phrase 1" }),
  );
  await expect(request).not.toHaveBeenCalled();
  await userEvent.click(review.getByRole("button", { name: action + " phrase" }));
}

export const Send = meta.story({
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: sentence });
    await expect(button).toHaveAttribute("aria-keyshortcuts", "Alt+1");
    await expect(button).toHaveAttribute("data-tooltip", sentence + " (" + shortcut + ")");
    await expect(button).toHaveTextContent("");
    const box = document.querySelector(".composer")!.getBoundingClientRect();
    await expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(box.left);
    await userEvent.click(button);
    await confirmPhrase("Send");
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "thread",
        threadId: thread.id,
        action: expect.objectContaining({ type: "submit", text: sentence, emptyDraft: true }),
      }),
    );
    await userEvent.unhover(button);
  },
});

export const NarrowWindow = meta.story({
  render: () => (
    <div style={{ width: 560 }}>
      <Editor />
    </div>
  ),
  play: async ({ canvas }) => {
    const box = document.querySelector(".composer")!.getBoundingClientRect();
    const button = canvas.getByRole("button", { name: sentence }).getBoundingClientRect();
    await expect(button.bottom).toBeLessThanOrEqual(box.top);
    await expect(button.left).toBeGreaterThanOrEqual(box.left);
    await expect(canvas.getByRole("button", { name: sentence })).toBeVisible();
  },
});

export const AddToDraft = meta.story({
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByRole("textbox", { name: "Message" });
    await userEvent.type(input, "Fix the route");
    request.mockClear();
    const button = canvas.getByRole("button", { name: sentence });
    await userEvent.click(button);
    await confirmPhrase("Insert");
    await expect(input).toHaveValue("Fix the route " + sentence);
    await expect(input).toHaveFocus();
    await expect(request).not.toHaveBeenCalled();
    await userEvent.unhover(button);
  },
});

export const Offline = meta.story({
  beforeEach() {
    useChats.setState({ disconnected: true });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: sentence }));
    await confirmPhrase("Insert");
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue(sentence);
    await expect(request).not.toHaveBeenCalled();
    await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
  },
});

export const SideChatCommand = meta.story({
  beforeEach() {
    usePreferences.setState({ pinnedPhrases: [phrase(1, { text: "/side Explain this" })] });
  },
  play: async ({ canvas, userEvent }) => {
    const editor = canvas.getByRole("textbox", { name: "Message" });
    await userEvent.type(editor, "/");
    await expect(await canvas.findByRole("option", { name: /\/review/ })).toBeVisible();
    await expect(canvas.queryByRole("option", { name: /\/(side|btw)/ })).toBeNull();
    await userEvent.clear(editor);
    await userEvent.click(canvas.getByRole("button", { name: "/side Explain this" }));
    await confirmPhrase("Insert");
    await expect(editor).toHaveValue("/side Explain this");
    await expect(canvas.getByText(/Remove \/side to send here/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await expect(editor).toHaveValue("/side Explain this");
    await expect(request).not.toHaveBeenCalled();
  },
});

export const FirstPhrase = meta.story({
  beforeEach() {
    usePreferences.setState({ pinnedPhrases: [] });
    useChats.setState({ threads: { [thread.id]: { ...thread, draft: sentence } } });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Pin a phrase" }));
    const form = await manager();
    await expect(form.getByLabelText("Phrase")).toHaveValue(sentence);
    await pickIcon(
      form.getByRole("button", { name: "Icon: Message square" }),
      "Banknote",
      "Purple",
    );
    await userEvent.selectOptions(form.getByLabelText("Shortcut"), "3");
    await userEvent.click(form.getByRole("button", { name: "Pin phrase" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "pinPhrase",
      content: { slot: 3, text: sentence, icon: "banknote", color: "purple" },
    });
    await expect(await form.findByRole("button", { name: "New phrase" })).toBeEnabled();
    await expect(canvas.getByRole("textbox", { name: "Message", hidden: true })).toHaveValue(
      sentence,
    );
  },
});

export const Manage = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Manage pinned phrases" }));
    const list = await manager();
    await expect(list.getAllByRole("button", { name: /^Edit / })).toHaveLength(3);
    // A shared popup style once stacked each row's controls.
    const edit = list.getByRole("button", { name: "Edit " + sentence }).getBoundingClientRect();
    const remove = list.getByRole("button", { name: "Delete " + sentence }).getBoundingClientRect();
    await expect(edit.top).toBe(remove.top);
    const color = (name: string) =>
      getComputedStyle(canvas.getByRole("button", { name, hidden: true }).querySelector("svg")!)
        .color;
    await expect(color(sentence)).not.toBe(color(tests));
    await expect(list.getByRole("button", { name: "New phrase" })).toBeEnabled();
  },
});

export const Edit = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Manage pinned phrases" }));
    const list = await manager();
    await userEvent.click(list.getByRole("button", { name: "Edit " + sentence }));
    // Another phrase's shortcut stays out of the choices.
    await expect(list.getByRole("option", { name: shortcut })).toHaveValue("1");
    await expect(list.queryByRole("option", { name: /^(Alt\+|⌥)2$/ })).toBeNull();
    await expect(list.getByLabelText("Shortcut").querySelector('option[value="2"]')).toBeNull();
    // A different phrase can take the original number while this editor stays open.
    usePreferences.setState({
      pinnedPhrases: [{ ...phrase(1, { text: "Replacement" }), id: "replacement" }],
    });
    await expect(await list.findByRole("alert")).toHaveTextContent("Choose another shortcut");
    await expect(list.getByRole("button", { name: "Save phrase" })).toBeDisabled();
    list.getByLabelText<HTMLSelectElement>("Shortcut").form!.requestSubmit();
    await expect(request).not.toHaveBeenCalled();
    usePreferences.setState({ pinnedPhrases: phrases });
    await expect(await list.findByRole("option", { name: shortcut })).toBeEnabled();
    const icon = list.getByRole("button", { name: "Icon: Rotate ccw clock" });
    await pickIcon(icon, "Star", "Orange");
    await expect(icon).toHaveAccessibleName("Icon: Star");
    await expect(icon.querySelector("svg")).toHaveAttribute("data-color", "orange");
    let finish!: () => void;
    request.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    await userEvent.click(list.getByRole("button", { name: "Save phrase" }));
    usePreferences.setState({ labPinnedPhrases: false });
    await waitFor(() => expect(document.querySelector(".phrase-manager")).toBeNull());
    usePreferences.setState({ labPinnedPhrases: true });
    await userEvent.click(await canvas.findByRole("button", { name: "Manage pinned phrases" }));
    const reopened = await manager();
    await expect(reopened.getByLabelText("Phrase")).toHaveValue(sentence);
    await expect(reopened.getByLabelText("Phrase").closest("form")).toHaveAttribute("inert");
    finish();
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "editPhrase",
      id: "phrase-1",
      revision: "revision-1",
      content: { ...phrases[0]!.content, icon: "star", color: "orange" },
    });
    await userEvent.click(await reopened.findByRole("button", { name: "Edit " + sentence }));
    await expect(reopened.getByRole("button", { name: "Save phrase" })).toBeEnabled();
  },
});

export const SaveFailed = meta.story({
  play: async ({ canvas, userEvent }) => {
    request.mockRejectedValue(new Error("Another phrase uses this shortcut. Choose a free one."));
    await userEvent.click(canvas.getByRole("button", { name: "Manage pinned phrases" }));
    const form = await manager();
    await userEvent.click(form.getByRole("button", { name: "New phrase" }));
    await expect(form.getByRole("button", { name: "Pin phrase" })).toBeDisabled();
    await userEvent.type(form.getByLabelText("Phrase"), "Plan the next step");
    await userEvent.click(form.getByRole("button", { name: "Pin phrase" }));
    await expect(await form.findByRole("alert")).toHaveTextContent(
      "Another phrase uses this shortcut",
    );
    await expect(form.getByLabelText("Phrase")).toHaveValue("Plan the next step");
    // The rejection can arrive before the list showing the competing save.
    usePreferences.setState({ pinnedPhrases: [...phrases, phrase(3, { text: "Other" })] });
    await form.findByText(/Choose another shortcut/);
    usePreferences.setState({ pinnedPhrases: phrases });
    await form.findByRole("option", { name: /^(Alt\+|⌥)3$/ });
    await expect(form.queryByRole("alert")).toBeNull();
    await userEvent.click(form.getByRole("button", { name: "Pin phrase" }));
    await expect(await form.findByRole("alert")).toHaveTextContent(
      "Another phrase uses this shortcut",
    );
    const popup = document.querySelector(".phrase-manager")!.getBoundingClientRect();
    const save = form.getByRole("button", { name: "Pin phrase" });
    await expect(form.getByRole("alert").getBoundingClientRect().bottom).toBeLessThanOrEqual(
      save.getBoundingClientRect().top,
    );
    await expect(save.getBoundingClientRect().bottom).toBeLessThanOrEqual(popup.bottom);
    await expect(form.getByRole("button", { name: "Pin phrase" })).toBeEnabled();
  },
});

export const DeleteConfirmation = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Manage pinned phrases" }));
    const list = await manager();
    await userEvent.click(list.getByRole("button", { name: "Delete " + sentence }));
    await userEvent.click(list.getByRole("button", { name: "Cancel" }));
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(list.getByRole("button", { name: "Delete " + sentence }));
    // Even an identical-looking revision needs a new confirmation.
    usePreferences.setState({
      pinnedPhrases: [{ ...phrases[0]!, revision: "updated" }, ...phrases.slice(1)],
    });
    await expect(await list.findByRole("alert")).toHaveTextContent("Deletion canceled");
    await expect(list.queryByRole("button", { name: "Delete" })).toBeNull();
    usePreferences.setState({ pinnedPhrases: phrases });
    await userEvent.click(await list.findByRole("button", { name: "Delete " + sentence }));
    await expect(list.queryByRole("alert")).toBeNull();
    await expect(request).not.toHaveBeenCalled();
    await expect(list.getByRole("button", { name: "Delete" })).toBeEnabled();
  },
});

export const Delete = meta.story({
  play: async ({ canvas, userEvent }) => {
    request.mockImplementation(async () => {
      usePreferences.setState({ pinnedPhrases: phrases.slice(1) });
    });
    await userEvent.click(canvas.getByRole("button", { name: "Manage pinned phrases" }));
    const list = await manager();
    await userEvent.click(list.getByRole("button", { name: "Delete " + sentence }));
    await userEvent.click(list.getByRole("button", { name: "Delete" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "unpinPhrase",
      id: "phrase-1",
      revision: "revision-1",
    });
    await expect(list.queryByText(sentence)).toBeNull();
    await expect(list.queryByRole("alert")).toBeNull();
    // The remaining phrases keep their own keys.
    await expect(canvas.getByRole("button", { name: tests, hidden: true })).toHaveAttribute(
      "aria-keyshortcuts",
      "Alt+4",
    );
  },
});

export const AllShortcutsUsed = meta.story({
  beforeEach() {
    usePreferences.setState({
      pinnedPhrases: Array.from({ length: 9 }, (_, i) =>
        phrase(i + 1, { text: "Check section " + (i + 1), icon: "list-checks" }),
      ),
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Manage pinned phrases" }));
    const list = await manager();
    await expect(list.getByRole("button", { name: "New phrase" })).toBeDisabled();
    await expect(list.getByText("Delete a phrase to free up a shortcut.")).toBeVisible();
    // The column keeps its height and scrolls to the rest. Managing stays in reach.
    const column = canvas.getByRole("group", { name: "Pinned phrases", hidden: true });
    const scroll = column.querySelector(".phrase-list")!;
    await expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    await expect(column.getBoundingClientRect().height).toBeLessThan(200);
    const last = canvas.getByRole("button", {
      name: "Pinned phrase 9, Check section 9",
      hidden: true,
    });
    last.scrollIntoView({ block: "nearest" });
    await expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      scroll.getBoundingClientRect().bottom,
    );
    scroll.scrollTo(0, 0);
  },
});

export const TurnedOff = meta.story({
  beforeEach() {
    usePreferences.setState({ labPinnedPhrases: false });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("textbox", { name: "Message" })).toBeVisible();
    await expect(canvas.queryByRole("group", { name: "Pinned phrases" })).toBeNull();
  },
});

export const PairedWorkspace = meta.story({
  beforeEach() {
    window.tuki.capabilities = { browseProject: true };
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: "Manage pinned phrases" })).toBeNull();
    const button = canvas.getByRole("button", { name: sentence });
    await expect(button).toHaveAttribute("data-tooltip", sentence + " (" + shortcut + ")");
    await expect(button).toHaveAttribute("aria-keyshortcuts", "Alt+1");
  },
});

export const Phone = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
  },
  render: () => (
    <div className="phone">
      <Editor />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByRole("group", { name: "Pinned phrases" });
    await expect(canvas.queryByRole("button", { name: "Manage pinned phrases" })).toBeNull();
    await expect(canvas.queryByText(/^(Alt\+|⌥)1$/)).toBeNull();
    await expect(canvas.getByRole("button", { name: sentence })).not.toHaveAttribute(
      "aria-keyshortcuts",
    );
    await expect(canvas.getByRole("button", { name: sentence })).toHaveAttribute(
      "data-tooltip",
      sentence,
    );
    const box = document.querySelector(".composer")!.getBoundingClientRect();
    await expect(row.getBoundingClientRect().bottom).toBeLessThanOrEqual(box.top);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
    const button = canvas.getByRole("button", { name: sentence });
    await userEvent.click(button);
    await confirmPhrase("Send");
    await expect(request).toHaveBeenCalledOnce();
    // Focus returns to the icon. Enter may reopen the preview, never repeat the send.
    await waitFor(() => expect(button).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    const preview = await within(document.body).findByRole("dialog", { name: "Pinned phrase 1" });
    await expect(preview).toHaveTextContent(sentence);
    await userEvent.click(row);
    await expect(preview).not.toBeInTheDocument();
    await expect(request).toHaveBeenCalledOnce();
  },
});
