import { expect, fn, spyOn, waitFor, within } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { PromptTools } from "./PromptTools";
import { useDictation } from "./dictation";
import { DictationButton } from "./DictationButton";
import { pressDictation } from "./dictationKey";
import type { WorkspaceCommand } from "@tuki/protocol";
import { localHost } from "../host/host";
import { dictationReviews } from "./dictationReview";
import { localCapabilities, type SpeechAction, type SpeechSettings } from "../platform/platform";
import { Composer } from "./Composer";
import { type Conversation, useChats } from "./store";
import type { Thread } from "./history";

const thread: Thread = {
  id: "writing",
  workspace: "D:/projects/shop",
  provider: "claude",
  draft: "Review this",
  draftGeneration: 0,
  updated: Date.now(),
  title: "Review",
};
const chat: Conversation = {
  status: "ready",
  entries: [],
  permissions: [],
  options: [],
  commands: [],
  queue: [],
  images: [],
  paused: false,
  browserAccess: false,
  stash: [{ id: "one", text: "List the open issues" }],
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => (resolve = finish));
  return { resolve, promise };
}
const request = fn(async (command: WorkspaceCommand) => {
  if (command.type !== "thread" || command.action.type !== "insertDraftText") return;
  const {
    insertion: { draft, at },
    text,
  } = command.action;
  useChats.setState({
    threads: { [thread.id]: { ...thread, draft: draft.slice(0, at) + text + draft.slice(at) } },
  });
});
const setDraft = fn();
const close = fn();
function Editor() {
  const current = useChats((s) => s.threads[thread.id]!);
  return <Composer thread={current} chat={chat} onFiles={fn()} onAgents={fn()} />;
}
const meta = preview.meta({
  title: "Workspace/Prompt tools",
  component: PromptTools,
  args: { thread, inputId: "prompt", stash: chat.stash!, close },
  render: () => <Editor />,
  beforeEach() {
    const previous = window.tuki;
    const state = useChats.getState();
    request.mockClear();
    setDraft.mockClear();
    close.mockClear();
    Object.assign(window, {
      tuki: {
        capabilities: localCapabilities,
        remote: { request, setDraft, syncDraft: async () => {} },
      },
    });
    useChats.setState({
      threads: { [thread.id]: thread },
      chats: { [thread.id]: chat },
      selected: thread.id,
    });
    return () => {
      dictationReviews(localHost).clear(thread.id);
      Object.assign(window, { tuki: previous });
      useChats.setState(state, true);
    };
  },
});

function SuggestionEditor() {
  return (
    <div style={{ paddingTop: 210 }}>
      <Editor />
    </div>
  );
}
export const FileSuggestions = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    let finishSearch!: (paths: string[]) => void;
    const otherFiles = new Promise<string[]>((resolve) => (finishSearch = resolve));
    Object.assign(window.tuki, {
      workspace: {
        query: async (workspace: string) => ({
          type: "paths",
          paths:
            workspace === thread.workspace
              ? ["src/filters.ts", "tests/filters.test.ts", "docs/help.md"]
              : await otherFiles,
        }),
      },
    });
    const input = canvas.getByRole("textbox", { name: "Message" });
    await userEvent.type(input, " @fil");
    await expect(await canvas.findByRole("option", { name: /filters.ts/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(input).toHaveValue('Review this @"tests/filters.test.ts" ');
    await expect(request).not.toHaveBeenCalled();
    // userEvent caches the text from before the native completion.
    // Continue at the actual browser caret and verify both references.
    document.execCommand("insertText", false, "@fil");
    await expect(input).toHaveValue('Review this @"tests/filters.test.ts" @fil');
    await expect(await canvas.findByRole("option", { name: /filters.ts/ })).toBeVisible();
    await expect(input).toHaveFocus();
    const row = canvas.getByRole("option", { name: /filters.ts/ }).getBoundingClientRect();
    await expect(row.top).toBeGreaterThanOrEqual(0);
    await expect(row.bottom).toBeLessThan(innerHeight);

    const current = useChats.getState().threads[thread.id]!;
    useChats.setState({ threads: { [thread.id]: { ...current, workspace: "D:/projects/docs" } } });
    await expect(await canvas.findByText("Reading project…")).toBeVisible();
    await expect(canvas.queryByRole("option", { name: /filters.ts/ })).toBeNull();
    await expect(input).not.toHaveAttribute("aria-activedescendant");
    finishSearch(["files.md"]);
    await expect(await canvas.findByRole("option", { name: /files.md/ })).toBeVisible();

    useChats.setState({ threads: { [thread.id]: current } });
    await expect(await canvas.findByRole("option", { name: /filters.ts/ })).toBeVisible();
    await expect(canvas.queryByRole("option", { name: /files.md/ })).toBeNull();
  },
});
export const ReadingProject = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const query = fn(() => new Promise(() => {}));
    Object.assign(window.tuki, { workspace: { query } });
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " @map");
    await expect(query).toHaveBeenCalledExactlyOnceWith(thread.workspace, { type: "paths" });
    await expect(canvas.getByRole("status")).toHaveTextContent("Reading project…");
    await expect(input).not.toHaveAttribute("aria-activedescendant");
    await expect(canvas.queryByRole("option")).toBeNull();
  },
});
export const FileSearchFailed = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    Object.assign(window.tuki, {
      workspace: {
        query: async () => {
          throw new Error("File service unavailable");
        },
      },
    });
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " @map");
    await expect(await canvas.findByText("Could not read project files.")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect(input).toHaveValue("Review this @map");
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: expect.objectContaining({ type: "submit", text: "Review this @map" }),
      }),
    );
  },
});
export const NoMatchingFiles = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    Object.assign(window.tuki, {
      workspace: { query: async () => ({ type: "paths", paths: ["guide.md"], truncated: true }) },
    });
    await userEvent.type(canvas.getByLabelText("Message"), " @map");
    await expect(await canvas.findByText("No matching files or chats")).toBeVisible();
    await expect(canvas.getByText(/Partial list/)).toBeVisible();
    await expect(canvas.queryByRole("option")).toBeNull();
  },
});
export const PullRequestSuggestions = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const firstSelection = deferred<{ repo: string }>();
    const query = fn()
      .mockResolvedValueOnce({ repo: "example/trails" })
      .mockResolvedValueOnce({
        items: [
          { id: "120", title: "Update the map" },
          { id: "12", title: "Previous title" },
        ],
      })
      .mockResolvedValueOnce({ id: "12", title: "Mark the new trail", state: "open" })
      .mockReturnValueOnce(firstSelection.promise)
      .mockResolvedValueOnce({ repo: "example/trails" });
    Object.assign(window.tuki.remote, { request: query });
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " #12");
    await expect(await canvas.findByRole("option", { name: /Mark the new trail/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(canvas.getAllByRole("option")).toHaveLength(2);
    await expect(canvas.queryByRole("option", { name: /Previous title/ })).toBeNull();
    await expect(query).toHaveBeenLastCalledWith({
      type: "github",
      threadId: thread.id,
      repo: "example/trails",
      action: { type: "lookupPull", id: "12" },
    });
    await userEvent.keyboard("{Enter}{ArrowDown}");
    firstSelection.resolve({ repo: "example/trails" });
    await userEvent.keyboard("{ArrowUp}");
    await expect(input).toHaveValue("Review this #12");
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(input).toHaveValue("Review this https://github.com/example/trails/pull/12 "),
    );
    await expect(query).toHaveBeenCalledTimes(5);
    await expect(query).toHaveBeenLastCalledWith({
      type: "github",
      threadId: thread.id,
      repo: "",
      action: { type: "project" },
    });
  },
});
const olderPull = { id: "42", title: "Restore keyboard shortcuts", state: "open" };
function pullSearch() {
  const query = fn()
    .mockResolvedValueOnce({ repo: "example/trails" })
    .mockResolvedValueOnce({ items: [{ id: "420", title: "Update the map" }] });
  Object.assign(window.tuki.remote, { request: query });
  return query;
}
export const PullTitleSearch = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const delayed = deferred<(typeof olderPull)[]>();
    const priorChoice = deferred<{ repo: string }>();
    const query = pullSearch()
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce([olderPull])
      .mockReturnValueOnce(priorChoice.promise)
      .mockResolvedValueOnce([olderPull, { ...olderPull, id: "72" }]);
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " #");
    const box = await canvas.findByRole("textbox", { name: "Search open pull requests by title" });
    await userEvent.tab({ shift: true });
    await expect(box).toHaveFocus();
    await userEvent.keyboard("key");
    await waitFor(() => expect(query).toHaveBeenCalledTimes(3));
    await userEvent.keyboard("board shortcuts");
    await expect(canvas.getByRole("status")).toHaveTextContent("Searching GitHub…");
    await userEvent.keyboard("{Enter}");
    await expect(canvas.queryByRole("option")).toBeNull();
    await expect(
      await canvas.findByRole("option", { name: /#42 Restore keyboard shortcuts/ }),
    ).toBeVisible();
    await expect(query).toHaveBeenLastCalledWith({
      type: "github",
      threadId: thread.id,
      repo: "example/trails",
      action: { type: "searchPulls", title: "keyboard shortcuts" },
    });
    delayed.resolve([{ ...olderPull, id: "11" }]);
    await userEvent.keyboard("{Enter}");
    await expect(query).toHaveBeenCalledTimes(5);
    await userEvent.clear(box);
    priorChoice.resolve({ repo: "example/trails" });
    await userEvent.keyboard("keyboard");
    const first = await canvas.findByRole("option", { name: /#42 Restore keyboard shortcuts/ });
    await userEvent.keyboard("{ArrowDown}");
    await expect(
      canvas.getByRole("option", { name: /#72 Restore keyboard shortcuts/ }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(first).toBeVisible();
    await expect(canvas.getAllByRole("option")).toHaveLength(2);
    await expect(input).toHaveValue("Review this #");
    await expect(box).toHaveFocus();
  },
});
export const PullTitleUnavailable = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    pullSearch()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("Private CLI output"))
      .mockResolvedValueOnce({ repo: "example/trails" });
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " #");
    const box = await canvas.findByRole("textbox", { name: "Search open pull requests by title" });
    await userEvent.type(box, "rivers");
    await expect(await canvas.findByText("No matching open pull requests")).toBeVisible();
    await userEvent.keyboard("ide");
    await expect(await canvas.findByText(/Could not search GitHub/)).toBeVisible();
    await expect(canvas.queryByText(/Private CLI output/)).toBeNull();
    await expect(canvas.queryByRole("option")).toBeNull();
    await expect(input).toHaveValue("Review this #");
  },
});
export const ExactPullRequest = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const query = pullSearch().mockResolvedValueOnce(olderPull);
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " #42");
    await expect(
      await canvas.findByRole("option", { name: /Restore keyboard shortcuts/ }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(query).toHaveBeenLastCalledWith({
      type: "github",
      threadId: thread.id,
      repo: "example/trails",
      action: { type: "lookupPull", id: "42" },
    });
    await expect(input).toHaveValue("Review this #42");
    await expect(canvas.getAllByRole("option")).toHaveLength(2);
  },
});
export const CheckingPullRequest = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const pending = new Promise(() => {});
    const query = pullSearch().mockReturnValueOnce(pending).mockResolvedValue(undefined);
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " #42");
    await expect(await canvas.findByText("Checking #42…")).toBeVisible();
    await waitFor(() =>
      expect(query).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: { type: "lookupPull", id: "42" } }),
      ),
    );
    await userEvent.keyboard("{Enter}");
    await expect(query).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: expect.objectContaining({ type: "submit", text: "Review this #42" }),
      }),
    );
    await expect(input).toHaveValue("Review this #42");
    await expect(canvas.queryByRole("option")).toBeNull();
    await expect(input).not.toHaveAttribute("aria-activedescendant");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Send message" })).toBeEnabled());

    // Reopen the pending lookup for the visual check.
    pullSearch().mockReturnValueOnce(pending);
    await userEvent.keyboard("{End}");
    await expect(await canvas.findByText("Checking #42…")).toBeVisible();
  },
});
export const ChangedPullRequest = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const first = deferred<typeof olderPull>();
    const second = deferred<typeof olderPull>();
    const query = pullSearch()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce({ repo: "example/maps" })
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce(null);
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " #42");
    await waitFor(() => expect(query).toHaveBeenCalledTimes(3));
    await userEvent.keyboard("3");
    await waitFor(() => expect(query).toHaveBeenCalledTimes(4));
    first.resolve(olderPull);
    await expect(await canvas.findByText("Checking #423…")).toBeVisible();
    const current = useChats.getState().threads[thread.id]!;
    useChats.setState({ threads: { [thread.id]: { ...current, workspace: "D:/projects/maps" } } });
    await expect(await canvas.findByText("No matching open pull requests")).toBeVisible();
    second.resolve({ ...olderPull, id: "423" });
    await expect(query).toHaveBeenLastCalledWith({
      type: "github",
      threadId: thread.id,
      repo: "example/maps",
      action: { type: "lookupPull", id: "423" },
    });
    query.mockResolvedValueOnce(undefined);
    await userEvent.keyboard("{Enter}");
    await expect(query).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: expect.objectContaining({ type: "submit", text: "Review this #423" }),
      }),
    );
    await expect(canvas.queryByRole("option")).toBeNull();
    await expect(input).toHaveValue("Review this #423");
  },
});
export const PullRequestUnavailable = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    pullSearch()
      .mockRejectedValueOnce(new Error("Private CLI output"))
      .mockResolvedValueOnce({ repo: "example/trails" });
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " #44");
    await expect(await canvas.findByText(/Could not check #44/)).toBeVisible();
    await expect(canvas.queryByText(/Private CLI output/)).toBeNull();
    await expect(input).toHaveValue("Review this #44");
  },
});
export const SavedText = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByLabelText("Attach"));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Stash, 1 saved" }),
    );
    await userEvent.click(canvas.getByText("Stash text"));
    await expect(request).toHaveBeenLastCalledWith({
      type: "thread",
      threadId: thread.id,
      action: { type: "stashPrompt", draft: thread.draft },
    });
    await expect(canvas.getByLabelText("Message")).toHaveFocus();
    const pending = deferred<void>();
    request.mockImplementationOnce(() => pending.promise);
    const add = canvas.getByText("Add to draft");
    await userEvent.click(add);
    await expect(request).toHaveBeenLastCalledWith({
      type: "thread",
      threadId: thread.id,
      action: { type: "restoreStashedPrompt", id: "one", draft: thread.draft },
    });
    await expect(add).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(request).toHaveBeenCalledTimes(2);
    await userEvent.tab({ shift: true });
    await userEvent.tab();
    await expect(add).toHaveFocus();
    pending.resolve();
    await waitFor(() => expect(add).not.toHaveAttribute("aria-disabled"));
    await expect(add).toHaveFocus();
    const second = deferred<void>();
    request.mockImplementationOnce(() => second.promise);
    await userEvent.click(add);
    // An activation can change the preview without moving DOM focus.
    canvas.getByRole("button", { name: "List the open issues" }).click();
    const preview = await canvas.findByRole("button", { expanded: true, name: "Hide prompt" });
    await expect(add).toHaveFocus();
    second.resolve();
    await waitFor(() => expect(add).not.toHaveAttribute("aria-disabled"));
    await expect(preview).toHaveAttribute("aria-expanded", "true");
    await expect(add).toHaveFocus();
    await userEvent.click(canvas.getByLabelText("Delete stashed prompt 1"));
    await expect(request).toHaveBeenCalledTimes(3);
    const deletion = deferred<void>();
    request.mockImplementationOnce(async () => {
      await deletion.promise;
      throw new Error("The prompt has already been removed.");
    });
    await userEvent.click(canvas.getByText("Delete"));
    await expect(request).toHaveBeenLastCalledWith({
      type: "thread",
      threadId: thread.id,
      action: { type: "deleteStashedPrompt", id: "one" },
    });
    await userEvent.click(canvas.getByText("Cancel"));
    deletion.resolve();
    await waitFor(() =>
      expect(canvas.getByText("Add to draft")).not.toHaveAttribute("aria-disabled"),
    );
    await expect(canvas.getByLabelText("Delete stashed prompt 1")).toHaveFocus();
    await userEvent.click(canvas.getByLabelText("Message"));
  },
});

export const EmptyStash = meta.story({
  render: (args) => (
    <PromptTools {...args} panel="Stash" stash={[]} thread={{ ...thread, draft: "" }} />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Stash" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Stash text" })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: /^Add to draft/ })).toBeNull();
    await expect(canvas.queryByRole("button", { name: /^Delete stashed prompt/ })).toBeNull();
  },
});

export const ReviewStashDeletion = meta.story({
  render: function Review(args) {
    const stash = useChats((state) => state.chats[thread.id]!.stash!);
    return <PromptTools {...args} panel="Stash" stash={stash} />;
  },
  play: async ({ canvas, userEvent }) => {
    const toggle = canvas.getByRole("button", { name: "List the open issues" });
    // A remote insertion and removal may arrive in one patch.
    const prepend = (id: string) =>
      useChats.setState({
        chats: { [thread.id]: { ...chat, stash: [{ id, text: id }, ...chat.stash!] } },
      });
    prepend("Review the map");
    (await canvas.findByRole("button", { name: "Review the map" })).focus();
    prepend("Check the route");
    await waitFor(() => expect(toggle).toHaveFocus());
    useChats.setState({ chats: { [thread.id]: chat } });
    await waitFor(() => expect(canvas.queryByText("Check the route")).toBeNull());
    await userEvent.keyboard("{Enter}");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(canvas.getByText("List the open issues", { selector: "pre" })).toBeVisible();
    await userEvent.keyboard(" ");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(setDraft).not.toHaveBeenCalled();
    const review = () => userEvent.click(canvas.getByLabelText("Delete stashed prompt 1"));
    await review();
    await expect(canvas.getByText("Cancel")).toHaveFocus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Escape}");
    await expect(canvas.getByLabelText("Delete stashed prompt 1")).toHaveFocus();
    await review();
    await userEvent.click(canvas.getByText("Cancel"));
    await expect(canvas.getByText("Add to draft")).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
    useChats.setState({ error: "Another task failed." });
    for (const rejected of [true, false]) {
      const held = deferred<void>();
      request.mockImplementationOnce(async () => {
        await held.promise;
        if (rejected) throw new Error("Old review failed.");
      });
      await review();
      await userEvent.click(canvas.getByText("Delete"));
      await expect(canvas.getByText("Delete")).toHaveAttribute("aria-disabled", "true");
      await userEvent.click(canvas.getByText("Cancel"));
      const preview = canvas.getByRole("button", { name: "List the open issues" });
      await userEvent.click(preview);
      held.resolve();
      await waitFor(() =>
        expect(canvas.getByText("Add to draft")).not.toHaveAttribute("aria-disabled"),
      );
      await expect(preview).toHaveAttribute("aria-expanded", "true");
      await expect(canvas.queryByRole("alert")).toBeNull();
      await userEvent.click(preview);
    }
    request.mockRejectedValueOnce(new Error("Could not delete the prompt."));
    await review();
    await userEvent.click(canvas.getByText("Delete"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not delete the prompt.",
    );
    await userEvent.click(canvas.getByText("Cancel"));
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(useChats.getState().error).toBe("Another task failed.");
    await review();
    await expect(canvas.getByText("List the open issues")).toBeVisible();
    await expect(canvas.getByText("Delete")).toBeEnabled();
    await expect(canvas.getByText("Cancel")).toBeEnabled();
    await expect(request).toHaveBeenCalledTimes(3);
  },
});

const link = "https://workshop.example/#prompt=Review%20this";
export const PromptLinkCopied = meta.story({
  play: async ({ canvas, userEvent }) => {
    const origin = deferred<string>();
    const write = deferred<void>();
    window.tuki.promptOrigin = fn(async () => "https://workshop.example").mockReturnValueOnce(
      origin.promise,
    );
    const clipboard = spyOn(navigator.clipboard, "writeText")
      .mockImplementationOnce(async () => {
        await write.promise;
        throw new Error("Denied");
      })
      .mockResolvedValue(undefined);
    try {
      await userEvent.click(canvas.getByLabelText("Attach"));
      await userEvent.click(
        await within(document.body).findByRole("menuitem", { name: "Prompt link" }),
      );
      const copy = canvas.getByText("Copy prompt link");
      const input = canvas.getByRole("textbox", { name: "Message" });
      await userEvent.click(copy);
      await userEvent.type(input, " now");
      origin.resolve("https://workshop.example");
      await userEvent.click(input);
      await expect(clipboard).not.toHaveBeenCalled();

      await userEvent.click(copy);
      await expect(clipboard).toHaveBeenCalledExactlyOnceWith(link + "%20now");
      await userEvent.clear(input);
      await expect(copy).toBeDisabled();
      await userEvent.type(input, "Review this");
      await expect(clipboard).toHaveBeenCalledTimes(1);
      await userEvent.click(copy);
      await expect(await canvas.findByRole("status")).toHaveTextContent("Link copied.");
      await expect(clipboard).toHaveBeenLastCalledWith(link);
      write.resolve();
      await userEvent.unhover(copy);
      await expect(canvas.getByRole("status")).toHaveTextContent("Link copied.");
      await expect(canvas.queryByLabelText("Prompt URL")).toBeNull();
      await expect(clipboard).toHaveBeenCalledTimes(2);
      await expect(request).not.toHaveBeenCalled();
    } finally {
      clipboard.mockRestore();
    }
  },
});

export const ManualPromptLink = meta.story({
  render: (args) => <PromptTools {...args} panel="Prompt link" />,
  play: async ({ canvas, userEvent }) => {
    window.tuki.promptOrigin = async () => "https://workshop.example";
    const clipboard = spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("Denied"),
    );
    try {
      await userEvent.click(canvas.getByText("Copy prompt link"));
      await expect(await canvas.findByRole("status")).toHaveTextContent("Copy the link below.");
      await expect(clipboard).toHaveBeenCalledExactlyOnceWith(link);
      const url = canvas.getByLabelText("Prompt URL");
      await expect(url).toHaveValue(link);
      await expect(url).toHaveAttribute("readonly");
      await expect(request).not.toHaveBeenCalled();
    } finally {
      clipboard.mockRestore();
    }
  },
});

export const PromptLinkUnavailable = meta.story({
  render: (args) => <PromptTools {...args} panel="Prompt link" />,
  play: async ({ canvas, userEvent }) => {
    window.tuki.promptOrigin = async () => "file:///";
    const clipboard = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      await userEvent.click(canvas.getByText("Copy prompt link"));
      await expect(await canvas.findByRole("status")).toHaveTextContent("Open a Tuki host first.");
      await expect(canvas.queryByLabelText("Prompt URL")).toBeNull();
      await expect(clipboard).not.toHaveBeenCalled();
    } finally {
      clipboard.mockRestore();
    }
  },
});

export const DictationUnavailable = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(await within(document.body).findByRole("dialog", { name: "Dictation" }));
    await expect(popup.getByRole("status")).toHaveTextContent(
      "Speech recognition is unavailable here.",
    );
    await expect(popup.getByLabelText("Dismiss")).toBeEnabled();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

export const DictationOff = meta.story({
  beforeEach() {
    useDictation.setState({ enabled: false });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("textbox", { name: "Message" })).toBeEnabled();
    await expect(canvas.queryByLabelText("Dictate")).toBeNull();
  },
});

export const PreparingMicrophone = meta.story({
  play: async ({ canvas, userEvent }) => {
    const start = fn(() => deferred<string>().promise);
    window.tuki.dictation = { local: true, start, cancel: fn() };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(document.body);
    await expect(await popup.findByRole("status")).toHaveTextContent("Preparing microphone…");
    await expect(start).toHaveBeenCalledOnce();
    await expect(popup.getByLabelText("Cancel dictation")).toBeEnabled();
    await expect(popup.queryByLabelText("Stop dictation")).toBeNull();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

export const Transcribing = meta.story({
  play: async ({ canvas, userEvent }) => {
    const finish = fn();
    window.tuki.dictation = {
      local: true,
      start: (report) => {
        report?.({ type: "level", value: 42 });
        return deferred<string>().promise;
      },
      finish,
      cancel: fn(),
    };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(document.body);
    await expect(await popup.findByText("Listening")).toBeVisible();
    await userEvent.click(canvas.getByLabelText("Finish recording"));
    await expect(finish).toHaveBeenCalledOnce();
    await expect(popup.getByRole("status")).toHaveTextContent("Transcribing…");
    await expect(popup.queryByLabelText("Stop dictation")).toBeNull();
    await expect(popup.getByLabelText("Cancel dictation")).toBeEnabled();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

export const SpeechFailure = meta.story({
  play: async ({ canvas, userEvent }) => {
    window.tuki.dictation = {
      local: true,
      start: async () => {
        throw new Error("Microphone access denied.");
      },
      cancel: fn(),
    };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(document.body);
    await expect(await popup.findByRole("status")).toHaveTextContent(
      "Could not dictate. Check microphone access and your speech model.",
    );
    await expect(popup.queryByText("Microphone access denied.")).toBeNull();
    await expect(popup.getByLabelText("Dismiss")).toBeEnabled();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

export const SpeechLostFocus = meta.story({
  play: async ({ canvas, userEvent }) => {
    const start = fn(async () => {
      throw new Error("Error invoking remote method 'dictation:start': Error: Focus Tuki first.");
    });
    window.tuki.dictation = { local: true, start, cancel: fn() };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(document.body);
    await expect(await popup.findByRole("status")).toHaveTextContent(
      "Keep Tuki in front while dictation starts, then try again.",
    );
    await expect(popup.queryByText(/microphone access/)).toBeNull();
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(start).toHaveBeenCalledTimes(2);
    await expect(popup.getByLabelText("Dismiss")).toBeEnabled();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

export const SpeechStillFinishing = meta.story({
  play: async ({ canvas, userEvent }) => {
    const start = fn(async () => {
      throw new Error(
        "Error invoking remote method 'dictation:start': Error: Dictation is already active.",
      );
    });
    window.tuki.dictation = { local: true, start, cancel: fn() };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(await within(document.body).findByRole("status")).toHaveTextContent(
      "The last recording is still finishing. Try again in a moment.",
    );
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

export const SpeechStoppedEarly = meta.story({
  play: async ({ canvas }) => {
    const popup = within(document.body);
    const ready = deferred<SpeechSettings>();
    const calls: string[] = [];
    window.tuki.dictation = {
      local: true,
      settings: () => ready.promise,
      start: () => {
        calls.push("start");
        return new Promise(() => {});
      },
      finish: () => calls.push("finish"),
      cancel: fn(),
    };
    canvas.getByLabelText("Message").focus();
    pressDictation("prompt");
    await expect(await popup.findByText("Preparing microphone…")).toBeVisible();
    pressDictation("prompt");
    await expect(await popup.findByText("Transcribing…")).toBeVisible();
    calls.length = 0;
    ready.resolve({ selected: "windows", language: "auto", models: [] });
    // The recorder opens after the second press and must still close.
    await waitFor(() => expect(calls).toEqual(["start", "finish"]));
    await expect(popup.getByText("Transcribing…")).toBeVisible();
    await expect(canvas.getByLabelText("Message")).toHaveFocus();
  },
});

export const NoSpeech = meta.story({
  play: async ({ canvas, userEvent }) => {
    window.tuki.dictation = { local: true, start: async () => "", cancel: fn() };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(document.body);
    await expect(await popup.findByRole("status")).toHaveTextContent(
      "No speech detected. Try again.",
    );
    await expect(popup.getByLabelText("Dismiss")).toBeEnabled();
    await expect(canvas.getByLabelText("Dictate")).toBeEnabled();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

export const TranscriptReady = meta.story({
  play: async ({ canvas, userEvent }) => {
    const pending = deferred<string>();
    window.tuki.dictation = {
      local: true,
      start: (report) => {
        report?.({ type: "transcribing", limit: true });
        return pending.promise;
      },
      cancel: fn(),
    };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(document.body);
    await expect(await popup.findByRole("status")).toHaveTextContent(
      "Two-minute limit reached. Transcribing…",
    );
    const input = canvas.getByLabelText("Message");
    await userEvent.type(input, " today");
    pending.resolve("Check the new route.");
    await expect(await canvas.findByText("Check the new route.")).toBeVisible();
    await checked(expect(input).toHaveValue("Review this today"), {
      pendingDraft: (input as HTMLTextAreaElement).value,
    });
    await expect(canvas.getByRole("button", { name: "Add to draft" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Discard" })).toBeEnabled();
    await expect(popup.queryByRole("dialog", { name: "Dictation" })).toBeNull();
    await checked(expect(request).not.toHaveBeenCalled(), { sends: request.mock.calls.length });
    await userEvent.click(canvas.getByRole("button", { name: "Add to draft" }));
    await expect(
      await canvas.findByDisplayValue("Review this today Check the new route."),
    ).toHaveFocus();
    await expect(canvas.queryByText("Dictation ready")).toBeNull();
  },
});

export const ReviewSpeech = meta.story({
  play: async ({ canvas, userEvent }) => {
    const pending = deferred<string>();
    const finish = fn(() => pending.resolve("all of"));
    window.tuki.dictation = {
      local: true,
      start: async (report) => {
        report?.({ type: "level", value: 38 });
        return pending.promise;
      },
      finish,
      cancel: fn(),
    };
    const input = canvas.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    input.setSelectionRange(6, 6);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(document.body);
    await expect(await popup.findByText("Listening")).toBeVisible();
    await expect(setDraft).not.toHaveBeenCalled();
    await userEvent.click(popup.getByLabelText("Stop dictation"));
    await expect(finish).toHaveBeenCalledOnce();
    await waitFor(() => expect(input).toHaveValue("Review all of this"));
    await expect(input).toHaveFocus();
    await expect(setDraft).not.toHaveBeenCalled();
    await expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        action: {
          type: "insertDraftText",
          insertion: { draft: thread.draft, at: 6, before: undefined },
          draftGeneration: 0,
          draftFiles: [],
          text: " all of",
        },
      }),
    );
  },
});

function speechPreview(...texts: string[]) {
  const pending = deferred<string>();
  window.tuki.dictation = {
    local: true,
    start: (report) => {
      report?.({ type: "level", value: 38 });
      for (const text of texts) report?.({ type: "preview", text });
      report?.({ type: "level", value: 52 });
      return pending.promise;
    },
    finish: fn(),
    cancel: fn(),
  };
  return pending;
}

export const SpeechPreview = meta.story({
  render: () => (
    <div style={{ paddingTop: 180 }}>
      <Editor />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const pending = speechPreview("Check the", "Check the tests, then");
    const popup = within(document.body);
    const input = canvas.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    input.setSelectionRange(input.value.length, input.value.length);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(await popup.findByText("Check the tests, then")).toBeVisible();
    // Early words can still change. Nothing reaches the message or a screen reader yet.
    await expect(popup.getByText("Check the tests, then")).toHaveAttribute("aria-hidden", "true");
    await expect(setDraft).not.toHaveBeenCalled();
    await userEvent.click(popup.getByLabelText("Stop dictation"));
    await expect(popup.getByRole("status")).toHaveTextContent("Transcribing…");
    await expect(popup.getByText("Check the tests, then")).toBeVisible();
    pending.resolve("Check the tests, then merge.");
    await expect(
      await canvas.findByDisplayValue("Review this Check the tests, then merge."),
    ).toHaveFocus();
    await expect(popup.queryByText("Check the tests, then")).toBeNull();
    // Leave a second recording on screen.
    speechPreview("Also update the guide");
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(await popup.findByText("Also update the guide")).toBeVisible();
    await expect(popup.getByText("Listening")).toBeVisible();
    // The message itself stays readable.
    await waitFor(() =>
      expect(
        input.closest(".composer")!.getBoundingClientRect().top -
          popup.getByRole("dialog", { name: "Dictation" }).getBoundingClientRect().bottom,
      ).toBeGreaterThan(0),
    );
  },
});

export const LongSpeechPreview = meta.story({
  render: () => (
    <div style={{ paddingTop: 180 }}>
      <Editor />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const sentence = "תבדוק את הבדיקות ואז תעדכן את המדריך. ";
    speechPreview(sentence.repeat(12) + "ועכשיו הסוף");
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const text = await popup.findByText(/ועכשיו הסוף$/);
    await expect(getComputedStyle(text).direction).toBe("rtl");
    // The newest words stay in view and the controls keep their place.
    const last = document.createRange();
    last.setStart(text.firstChild!, text.textContent!.length - 3);
    last.setEnd(text.firstChild!, text.textContent!.length);
    const box = text.getBoundingClientRect();
    await expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(box.bottom);
    await expect(last.getBoundingClientRect().top).toBeGreaterThanOrEqual(box.top);
    await expect(box.height).toBeLessThan(120);
    await expect(popup.getByLabelText("Stop dictation")).toBeVisible();
  },
});

export const TidiedSpeech = meta.story({
  render: () => (
    <div style={{ paddingTop: 180 }}>
      <Editor />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    useDictation.setState({ tidy: true, words: "Zustand" });
    // Windows speech recognition writes a line for each phrase.
    const start = async () => "Um, use zustand in the the store.\r\nUh, then test it.";
    const original = "Um, use zustand in the the store.\nUh, then test it.";
    const tidied = "Use Zustand in the store.\nThen test it.";
    window.tuki.dictation = { local: true, start, cancel: fn() };
    const popup = within(document.body);
    const input = canvas.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    input.setSelectionRange(input.value.length, input.value.length);
    const dictate = () => userEvent.click(canvas.getByLabelText("Dictate"));
    await dictate();
    await userEvent.click(await popup.findByRole("button", { name: "Use original" }));
    await expect(input).toHaveValue("Review this " + original);
    await expect(input).toHaveFocus();
    await expect(popup.queryByRole("dialog", { name: "Dictation" })).toBeNull();
    await dictate();
    await expect(await popup.findByText("Tidied up what you said")).toBeVisible();
    // Typing on accepts the result.
    await userEvent.type(input, "!");
    await expect(popup.queryByRole("dialog", { name: "Dictation" })).toBeNull();
    await expect(input).toHaveValue("Review this " + original + " " + tidied + "!");
    await userEvent.clear(input);
    await dictate();
    await expect(await popup.findByRole("button", { name: "Use original" })).toBeEnabled();
    await expect(input).toHaveValue(tidied);
    await expect(request).toHaveBeenCalledTimes(3);
  },
});

export const UntidiedSpeech = meta.story({
  play: async ({ canvas, userEvent }) => {
    useDictation.setState({ tidy: false, words: "Zustand" });
    const start = fn(async () => "Um, the the store");
    window.tuki.dictation = { local: true, start, cancel: fn() };
    await userEvent.clear(canvas.getByLabelText("Message"));
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(await canvas.findByDisplayValue("Um, the the store")).toHaveFocus();
    const popup = within(document.body);
    await expect(popup.queryByRole("dialog", { name: "Dictation" })).toBeNull();
    // Only a name changed. The exact words are still one click away.
    start.mockResolvedValue("Um, zustand");
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(await popup.findByText("Fixed the spelling")).toBeVisible();
    await expect(canvas.getByLabelText("Message")).toHaveValue("Um, the the store Um, Zustand");
  },
});

export const CancelSpeech = meta.story({
  play: async ({ canvas, userEvent }) => {
    const pending = deferred<string>();
    const cancel = fn();
    window.tuki.dictation = { local: false, start: () => pending.promise, cancel };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(canvas.getByLabelText("Finish recording")).toBeEnabled();
    await userEvent.click(await within(document.body).findByLabelText("Cancel dictation"));
    pending.resolve("Late speech");
    await expect(cancel).toHaveBeenCalledOnce();
    await expect(canvas.getByLabelText("Message")).toHaveValue("Review this");
    await expect(canvas.getByLabelText("Dictate")).toBeEnabled();
    await expect(within(document.body).queryByRole("dialog", { name: "Dictation" })).toBeNull();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

function speechSetup(installed = false): SpeechSettings {
  return {
    needsSetup: !installed,
    selected: installed ? "parakeet" : "windows",
    language: "auto",
    models: [
      {
        id: "parakeet",
        name: "Parakeet Unified English 0.6B",
        installed,
        size: 501350460,
      },
      {
        id: "large-v3-turbo-q5_0",
        name: "Whisper Large v3 Turbo · Q5",
        installed: false,
        size: 583209623,
      },
    ],
  };
}
function speechDownload(installing = false) {
  const state = speechSetup();
  const pending = deferred<SpeechSettings>();
  const settings = fn(async (action?: SpeechAction) => {
    if (action?.type === "install") {
      state.download = { id: action.id, percent: installing ? 100 : 42, installing };
      return pending.promise;
    }
    if (action?.type === "cancel") {
      state.download = undefined;
      pending.resolve(state);
    }
    return state;
  });
  const start = fn();
  window.tuki.dictation = { local: true, settings, start, cancel: fn() };
  return { settings, start };
}

export const DownloadSpeech = meta.story({
  render: () => <DictationButton inputId="prompt" />,
  play: async ({ canvas, userEvent }) => {
    const popup = within(document.body);
    const { settings, start } = speechDownload();
    // The shortcut works once the button has fully mounted.
    await waitFor(() => expect(pressDictation("prompt")).toBe(true));
    await expect(await popup.findByText("Choose how to dictate")).toBeVisible();
    await expect(settings).toHaveBeenCalledOnce();
    await expect(popup.getByRole("button", { name: /^System.*Nothing to download/ })).toBeEnabled();
    await expect(popup.getByRole("button", { name: /^Multilingual.*557 MiB/ })).toBeEnabled();
    await userEvent.click(popup.getByText("Cancel"));
    await expect(settings).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await userEvent.click(await popup.findByRole("button", { name: /^English only/ }));
    await expect(settings).toHaveBeenCalledWith({ type: "install", id: "parakeet" });
    await expect(await popup.findByText("Downloading 42%")).toBeVisible();
    await expect(popup.getByRole("progressbar")).toHaveAttribute("value", "42");
    await userEvent.click(popup.getByLabelText("Cancel download"));
    await expect(settings).toHaveBeenCalledWith({ type: "cancel" });
    await expect(start).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(await popup.findByText("Choose how to dictate")).toBeVisible();
  },
});

export const DownloadSpeechByKeyboard = meta.story({
  play: async ({ canvas, userEvent }) => {
    const popup = within(document.body);
    const { settings, start } = speechDownload();
    canvas.getByLabelText("Message").focus();
    await expect(pressDictation("prompt")).toBe(true);
    const cancel = await popup.findByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await expect(popup.queryByText("Choose how to dictate")).toBeNull();
    await waitFor(() => expect(canvas.getByLabelText("Message")).toHaveFocus());
    pressDictation("prompt");
    await waitFor(() => expect(popup.getByRole("button", { name: "Cancel" })).toHaveFocus());
    const dialog = popup.getByRole("dialog", { name: "Dictation" });
    // Radix restores focus after removing the dialog.
    const restored = new Promise<void>((resolve) =>
      dialog.addEventListener("focusScope.autoFocusOnUnmount", () => resolve(), { once: true }),
    );
    await userEvent.click(document.body);
    await restored;
    await waitFor(() => expect(popup.queryByText("Choose how to dictate")).toBeNull());
    await expect(canvas.getByLabelText("Message")).not.toHaveFocus();
    pressDictation("prompt");
    await expect(await popup.findByText("Choose how to dictate")).toBeVisible();
    await expect(settings).not.toHaveBeenCalledWith({ type: "install", id: "parakeet" });
    await expect(start).not.toHaveBeenCalled();
  },
});

export const SystemSpeech = meta.story({
  render: () => (
    <div style={{ paddingTop: 180 }}>
      <Editor />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const { settings, start } = speechInstaller();
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await userEvent.click(await popup.findByRole("button", { name: /^System/ }));
    // Nothing to download, so the choice starts the recording.
    await expect(await popup.findByLabelText("Stop dictation")).toBeVisible();
    await expect(settings).toHaveBeenCalledWith({ type: "select", id: "windows" });
    await expect(settings).not.toHaveBeenCalledWith(expect.objectContaining({ type: "install" }));
    await expect(start).toHaveBeenCalledOnce();
  },
});

export const SpeechChoiceFailed = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const { settings, start } = speechInstaller();
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    settings.mockRejectedValueOnce(new Error("Storage unavailable."));
    await userEvent.click(await popup.findByRole("button", { name: /^System/ }));
    await expect(await popup.findByRole("status")).toHaveTextContent(
      "Could not save your choice. Try again.",
    );
    await expect(start).not.toHaveBeenCalled();
  },
});

export const SpeechChoiceCancelled = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const { settings, start } = speechInstaller();
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const saved = deferred<SpeechSettings>();
    settings.mockReturnValueOnce(saved.promise);
    await userEvent.click(await popup.findByRole("button", { name: /^System/ }));
    await userEvent.click(await popup.findByLabelText("Cancel dictation"));
    saved.resolve({ ...speechSetup(), needsSetup: false });
    await saved.promise;
    // The choice is saved. The microphone stays closed until the next press.
    await expect(settings).toHaveBeenCalledTimes(2);
    await expect(start).not.toHaveBeenCalled();
    await expect(popup.queryByRole("dialog", { name: "Dictation" })).toBeNull();
    await expect(canvas.getByLabelText("Dictate")).toBeEnabled();
  },
});

export const SpeechDownloading = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const { settings, start } = speechDownload();
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await userEvent.click(await popup.findByRole("button", { name: /^English only/ }));
    await expect(settings).toHaveBeenCalledWith({ type: "install", id: "parakeet" });
    await expect(await popup.findByText("Downloading 42%")).toBeVisible();
    await expect(popup.getByRole("progressbar", { name: "Speech model download" })).toHaveAttribute(
      "value",
      "42",
    );
    await expect(popup.getByLabelText("Cancel download")).toBeEnabled();
    await expect(start).not.toHaveBeenCalled();
  },
});
export const SpeechInstalling = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const { settings, start } = speechDownload(true);
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await userEvent.click(await popup.findByRole("button", { name: /^English only/ }));
    await expect(settings).toHaveBeenCalledWith({ type: "install", id: "parakeet" });
    await expect(await popup.findByText("Installing…")).toBeVisible();
    await expect(
      popup.getByRole("progressbar", { name: "Speech model download" }),
    ).not.toHaveAttribute("value");
    await expect(popup.getByLabelText("Cancel download")).toBeEnabled();
    await expect(start).not.toHaveBeenCalled();
  },
});
export const SpeechInstallInProgress = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const settings = fn(async (): Promise<SpeechSettings> => ({
      ...speechSetup(),
      download: { id: "parakeet", percent: 62 },
    }));
    const start = fn();
    window.tuki.dictation = { local: true, settings, start, cancel: fn() };
    await userEvent.click(canvas.getByLabelText("Dictate"));
    const popup = within(document.body);
    await expect(await popup.findByRole("status")).toHaveTextContent(
      "A speech model is installing. Check progress in Chat & dictation",
    );
    await expect(popup.getByLabelText("Dismiss")).toBeEnabled();
    await expect(settings).toHaveBeenCalledExactlyOnceWith();
    await expect(start).not.toHaveBeenCalled();
  },
});
export const SpeechDownloadFailed = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const settings = fn(async (action?: SpeechAction) => {
      if (action?.type === "install") throw new Error("Storage unavailable.");
      return speechSetup();
    });
    const start = fn();
    window.tuki.dictation = { local: true, settings, start, cancel: fn() };
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await userEvent.click(await popup.findByRole("button", { name: /^English only/ }));
    await expect(settings).toHaveBeenCalledWith({ type: "install", id: "parakeet" });
    await expect(await popup.findByRole("status")).toHaveTextContent(
      "Download failed. Check your connection and free space, then try again.",
    );
    await expect(popup.queryByText("Storage unavailable.")).toBeNull();
    await expect(popup.getByLabelText("Dismiss")).toBeEnabled();
    await expect(start).not.toHaveBeenCalled();
  },
});
function speechInstaller() {
  let state = speechSetup();
  const pending = deferred<string>();
  const start = fn<NonNullable<typeof window.tuki.dictation>["start"]>(async (report) => {
    for (const value of [4, 12, 20, 7, 2, 12, 82, 47, 21, 35, 2, 15, 55, 14, 5, 0])
      report?.({ type: "level", value });
    return pending.promise;
  });
  const settings = fn(async (action?: SpeechAction) => {
    if (action?.type === "install") state = speechSetup(true);
    if (action?.type === "select") state = { ...state, needsSetup: false, selected: action.id };
    return state;
  });
  window.tuki.dictation = {
    local: true,
    start,
    settings,
    cancel: () => pending.resolve(""),
    finish: () => pending.resolve("Spoken text"),
  };
  return { settings, start };
}
export const SpeechReady = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const { settings, start } = speechInstaller();
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await userEvent.click(await popup.findByRole("button", { name: /^English only/ }));
    await expect(settings).toHaveBeenCalledWith({ type: "install", id: "parakeet" });
    await expect(await popup.findByRole("status")).toHaveTextContent(
      "Ready. Press the microphone to dictate.",
    );
    await expect(popup.getByLabelText("Dismiss")).toBeEnabled();
    await expect(start).not.toHaveBeenCalled();
  },
});

export const Listening = meta.story({
  render: () => (
    <div style={{ paddingTop: 180 }}>
      <Editor />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const { start } = speechInstaller();
    const popup = within(document.body);
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await userEvent.click(await popup.findByRole("button", { name: /^English only/ }));
    await expect(await popup.findByText(/Ready. Press the microphone/)).toBeVisible();
    await expect(start).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByLabelText("Dictate"));
    await expect(await popup.findByLabelText("Stop dictation")).toBeVisible();
    await expect(popup.getByRole("status")).toHaveTextContent("Listening");
    await expect(popup.getByLabelText("Cancel dictation")).toBeEnabled();
    await expect(setDraft).not.toHaveBeenCalled();
    await expect(start).toHaveBeenCalledOnce();
  },
});

export const UntrustedLink = meta.story({
  render: (args) => <PromptTools {...args} hash="#prompt=%3Cimg%20src%3Dx%3E" />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("<img src=x>")).toBeVisible();
    await expect(canvas.queryByRole("img")).toBeNull();
    await userEvent.click(canvas.getByText("Discard"));
    await expect(close).toHaveBeenCalledOnce();
    await expect(setDraft).not.toHaveBeenCalled();
  },
});

export const InvalidLink = meta.story({
  render: (args) => <PromptTools {...args} hash="#prompt=%" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(/invalid/);
    await expect(canvas.queryByText("Add to draft")).toBeNull();
  },
});

export const References = meta.story({
  render: () => <SuggestionEditor />,
  play: async ({ canvas, userEvent }) => {
    const sibling = { ...thread, id: "sibling", title: 'Release review @"notes.md"' };
    const hidden = { ...sibling, id: "hidden", workspace: "D:/projects/other" };
    useChats.setState({ threads: { writing: thread, sibling, hidden } });
    Object.assign(window.tuki, {
      workspace: { query: async () => ({ type: "paths", paths: [] }) },
    });
    const input = canvas.getByRole("textbox", { name: "Message" });
    await userEvent.type(input, " @release");
    await expect(await canvas.findByRole("option", { name: /Release review/ })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect(input).toHaveValue('Review this Thread sibling (Release review @\\"notes.md") ');
    await expect(request).not.toHaveBeenCalled();
    // Keep the native caret and completed text, as in FileSuggestions.
    document.execCommand("insertText", false, "#12");
    await expect(await canvas.findByText(/Check GitHub access/)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(input).toHaveValue(
      'Review this Thread sibling (Release review @\\"notes.md") #12',
    );
  },
});
