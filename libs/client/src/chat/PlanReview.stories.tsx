import { useLayoutEffect, type ReactElement } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { flushSync } from "react-dom";
import { createStore, useStore } from "zustand";
import { expect, fn, waitFor, within, type userEvent } from "storybook/test";
import type { PlanComment } from "@tuki/protocol";
import preview, { checked } from "../../.storybook/preview";
import {
  chat,
  entry,
  request,
  setupWorkspace,
  thread,
  workspaceFrame,
} from "../../.storybook/workspace";
import { Chat } from "../app/WorkArea";
import { UpdateSettings } from "../app/DesktopUpdates";
import { editSource, UnsavedEdits, usePlanDraft } from "../host/UnsavedEdits";
import { ViewerEdits } from "../host/HostSwitcher";
import { CommentForm, useCommentForm } from "./CommentForm";
import { setInstalled } from "../agents/agents";
import { createHost, HostContext } from "../host/host";
import { useChats } from "./state";
import type { Plan } from "./planComments";

const plan: Plan = {
  ...entry,
  type: "plan",
  planVersion: "original",
  entries: [
    { content: "Inspect the current branch", priority: "high", status: "completed" },
    { content: "Run the Rust tests", priority: "high", status: "in_progress" },
    { content: "Summarize the results", priority: "medium", status: "pending" },
  ],
};
const original = { ...thread, draft: "Keep the report short." };
const other = { ...thread, id: "another", draft: "Another draft" };
let host: ReturnType<typeof createHost>;
function Conversation() {
  const selected = useChats((s) => s.selected);
  const target = useChats((s) => s.threads[selected]!);
  const conversation = useChats((s) => s.chats[selected]!);
  return <Chat key={selected} thread={target} chat={conversation} />;
}
const meta = preview.meta({
  title: "Chat/Plan review",
  beforeEach() {
    const restore = setupWorkspace();
    host = createHost("", () => window.tuki);
    setInstalled(host, [], ["codex"]);
    host.chats.setState({
      selected: original.id,
      threads: { demo: original, another: other },
      chats: { demo: { ...chat, entries: [plan] }, another: chat },
    });
    return () => {
      host.lifetime.abort();
      restore();
    };
  },
  decorators: [workspaceFrame],
  render: () => (
    <HostContext.Provider value={host}>
      <Conversation />
    </HostContext.Provider>
  ),
});
const ui = () => within(document.body);
const button = (name: string) => ui().getByRole("button", { name });
async function add(user: Pick<typeof userEvent, "click" | "type">, index: number, comment: string) {
  await user.click(button("Comment on step " + index));
  await user.type(ui().getByRole("textbox", { name: "Comment" }), comment);
  await user.click(button("Add comment"));
}
async function review(user: Pick<typeof userEvent, "click" | "type">) {
  await add(user, 2, "Include the integration tests.");
  await user.click(button("Review comments (1)"));
}
function holdTyping() {
  let release!: () => void;
  const saving = new Promise<void>((resolve) => {
    release = resolve;
  });
  window.tuki.remote.syncDraft = () => saving;
  return release;
}
function UnfinishedComment() {
  const discard = useCommentForm();
  return (
    <Dialog.Root open>
      <CommentForm
        form={discard.form}
        threadId={original.id}
        quote="Run the Rust tests"
        save={fn()}
      />
    </Dialog.Root>
  );
}

export const RecoverComment = meta.story({
  tags: ["phone"],
  play: async ({ mount, userEvent }) => {
    async function recover(text: string) {
      await mount(
        <HostContext value={host}>
          <UnfinishedComment />
        </HostContext>,
      );
      await userEvent.type(ui().getByRole("textbox", { name: "Comment" }), text);
      host.chats.setState({ threads: { demo: { ...original, title: "Plan step 2" } } });
      await mount(
        <HostContext value={host}>
          <ViewerEdits />
        </HostContext>,
      );
      await userEvent.click(await ui().findByRole("button", { name: "Unsaved edits" }));
    }
    await recover("Remove this copy");
    await userEvent.click(
      button("Discard local copy · Unsaved edits · Unfinished comment · Plan step 2"),
    );
    await userEvent.click(button("Discard changes"));
    const pending = ui().queryByRole("button", { name: "Unsaved edits" });
    await checked(expect(pending).toBeNull(), { discarded: !pending });
    await recover("Check the report");
    const copy = ui().getByRole<HTMLTextAreaElement>("textbox", {
      name: "Unfinished comment · Plan step 2",
    });
    await checked(expect(copy).toHaveAttribute("readonly"), { readOnly: copy.readOnly });
    await userEvent.click(
      button("Discard local copy · Unsaved edits · Unfinished comment · Plan step 2"),
    );
    const cancel = button("Keep editing");
    await checked(expect(cancel).toBeVisible(), { confirmation: cancel.textContent });
    await userEvent.click(cancel);
    await checked(expect(copy).toHaveValue("Check the report"), { kept: copy.value });
    const discard = button("Discard local copy · Unsaved edits · Unfinished comment · Plan step 2");
    await checked(expect(discard).toBeEnabled(), { canDiscard: !discard.matches(":disabled") });
  },
});

export const AddComment = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    await userEvent.click(await ui().findByRole("button", { name: "Comment on step 2" }));
    const input = ui().getByRole("textbox", { name: "Comment" });
    await expect(input).toHaveFocus();
    const paste = "駅".repeat(11000);
    await userEvent.paste(paste);
    await expect(input).toHaveValue(paste);
    await expect(input).toHaveAccessibleDescription(/Shorten this comment/);
    await expect(button("Add comment")).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, "Include the integration tests.");
    await expect(button("Add comment")).toBeEnabled();
    await expect(ui().getByRole("dialog")).toHaveTextContent("Run the Rust tests");
    await expect(request).not.toHaveBeenCalled();
  },
});
const oversized = "Check the route. ".repeat(2000);
function EarlierReview() {
  const [, write] = usePlanDraft(original.id);
  useLayoutEffect(() => {
    write({
      source: editSource(host, original.id),
      notes: [{ plan, index: 1, comment: oversized, id: crypto.randomUUID(), revision: 0 }],
    });
  }, [write]);
  return <Conversation />;
}

export const ReviewComments = meta.story({
  play: async ({ mount, userEvent }) => {
    await mount(
      <HostContext.Provider value={host}>
        <EarlierReview />
      </HostContext.Provider>,
    );
    await add(userEvent, 3, "List any skipped tests.");
    await userEvent.click(button("Review comments (2)"));
    await expect(ui().getByRole("heading", { name: "Review comments" })).toHaveFocus();
    await expect(button("Add to draft")).toBeDisabled();
    await expect(ui().getByRole("alert")).toHaveTextContent("Shorten this comment");
    await userEvent.click(button("Edit comment on step 2, comment 1 of 2"));
    const input = ui().getByRole("textbox", { name: "Comment" });
    await expect(input).toHaveValue(oversized);
    await expect(button("Save comment")).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, "Include the integration tests.");
    await userEvent.click(button("Save comment"));
    await expect(ui().getByRole("heading", { name: "Review comments" })).toHaveFocus();
    await userEvent.click(button("Back"));
    await userEvent.click(button("Review comments (2)"));
    await expect(ui().getByText("Include the integration tests.")).toBeVisible();
    await expect(button("Add to draft")).toBeEnabled();
    await expect(ui().getByText("List any skipped tests.")).toBeVisible();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const RemoveComment = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    await add(userEvent, 2, "Include the integration tests.");
    await add(userEvent, 2, "List any skipped tests.");
    await userEvent.click(button("Review comments (2)"));
    await userEvent.click(button("Remove comment 2 on step 2"));
    await expect(ui().getByRole("dialog")).toHaveAccessibleDescription("List any skipped tests.");
    await expect(button("Keep comment")).toHaveFocus();
    await expect(button("Remove comment")).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const ChangedPlan = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    await review(userEvent);
    host.chats.setState({ threads: { demo: { ...original, restoredThrough: plan.position } } });
    await waitFor(() => expect(button("Add to draft")).toBeDisabled());
    host.chats.setState({ threads: { demo: original } });
    await waitFor(() => expect(button("Add to draft")).toBeEnabled());
    const release = holdTyping();
    await userEvent.click(button("Add to draft"));
    await expect(button("Adding…")).toBeDisabled();
    host.chats.setState({
      chats: { demo: { ...chat, entries: [{ ...plan, entries: [...plan.entries].reverse() }] } },
    });
    release();
    await waitFor(() =>
      checked(expect(button("Add to draft")).toBeDisabled(), {
        staleStepDisabled: button("Add to draft").hasAttribute("disabled"),
      }),
    );
    await expect(ui().getByRole("heading", { name: "Review comments" })).toHaveFocus();
    await expect(ui().getByRole("checkbox").getBoundingClientRect().width).toBe(16);
    await expect(ui().getByRole("dialog")).toHaveTextContent("Run the Rust tests");
    await checked(expect(request).not.toHaveBeenCalled(), {
      staleRequests: request.mock.calls.length,
    });
  },
});
export const Adding = meta.story({
  play: async ({ userEvent }) => {
    await review(userEvent);
    request.mockImplementationOnce(() => new Promise<void>(() => {}));
    await userEvent.click(button("Add to draft"));
    await expect(button("Adding…")).toBeDisabled();
    await expect(button("Remove comment 1 on step 2")).toBeDisabled();
  },
});
export const Retry = meta.story({
  play: async ({ userEvent }) => {
    await review(userEvent);
    for (const [error, notice] of [
      [new Error("Plan review expired."), "This review expired"],
      [new Error("Keep the draft within 32 KB."), "Shorten the draft"],
      [new Error("The plan changed."), "Review the original steps"],
      [
        Object.assign(new Error("Updated steps."), { code: "planChanged" }),
        "Review the original steps",
      ],
      [
        Object.assign(new Error("The plan changed."), { code: "planReviewExpired" }),
        "This review expired",
      ],
      [Object.assign(new Error("Too long."), { code: "commentDraftLimit" }), "Shorten the draft"],
      [Object.assign(new Error("The plan changed."), { code: "futureError" }), "Could not confirm"],
    ] as const) {
      request.mockRejectedValueOnce(error);
      await userEvent.click(button("Add to draft"));
      await expect(await ui().findByRole("alert")).toHaveTextContent(notice);
      await expect(button("Add to draft")).toBeEnabled();
    }
    request.mockRejectedValueOnce(new Error("Draft changed"));
    await userEvent.click(button("Add to draft"));
    await expect(await ui().findByRole("alert")).toHaveTextContent("Check your draft");
    await expect(button("Add to draft")).toBeEnabled();
    await expect(ui().getByText("Include the integration tests.")).toBeVisible();
  },
});
export const Added = meta.story({
  play: async ({ mount, userEvent }) => {
    const restart = fn(async () => {});
    const updates = (
      <UpdateSettings
        updates={{
          watch(listener) {
            listener({
              current: "1",
              chromium: "156.0.8078.159",
              version: "2",
              status: "ready",
              automatic: false,
              supported: true,
            });
            return () => {};
          },
          run: restart,
        }}
      />
    );
    const view = (
      <HostContext.Provider value={host}>
        <Conversation />
      </HostContext.Provider>
    );
    // Remounting the story clears its interaction log. Switch the viewer inside it.
    const screen = createStore<ReactElement>(() => view);
    function Preview() {
      return useStore(screen);
    }
    function show(next: ReactElement) {
      flushSync(() => screen.setState(next, true));
    }
    await mount(<Preview />);
    const entries = plan.entries.map((step) => ({ ...step, status: "pending" }));
    host.chats.setState({ chats: { demo: { ...chat, entries: [{ ...plan, entries }] } } });
    await add(userEvent, 2, "Include the integration tests.");
    const second = createHost("second", () => window.tuki);
    second.chats.setState(host.chats.getState());
    show(
      <HostContext.Provider key="second" value={second}>
        <UnsavedEdits />
        {updates}
      </HostContext.Provider>,
    );
    await expect(ui().queryByRole("button", { name: "Unsaved edits" })).toBeNull();
    await userEvent.click(await ui().findByRole("button", { name: "Restart to update" }));
    await expect(ui().getByRole("alert")).toHaveTextContent("Save or discard");
    await checked(expect(restart).not.toHaveBeenCalled(), { blockedRestart: restart.mock.calls });
    show(
      <HostContext.Provider key="second" value={second}>
        <Conversation />
      </HostContext.Provider>,
    );
    await add(userEvent, 1, "Only on the second computer.");
    await userEvent.click(button("Review comments (1)"));
    const finishSync = holdTyping();
    await userEvent.click(button("Add to draft"));
    await expect(button("Adding…")).toBeDisabled();
    show(view);
    second.lifetime.abort();
    finishSync();
    await userEvent.click(button("Review comments (1)"));
    await expect(ui().queryByText("Only on the second computer.")).toBeNull();
    await expect(request).not.toHaveBeenCalled();
    const release = holdTyping();
    const draft =
      original.draft + "\n\nPlan step 2\n> Run the Rust tests\nInclude the integration tests.";
    request.mockImplementationOnce(async () => {
      host.chats.setState({ threads: { demo: { ...original, draft } } });
    });
    await userEvent.click(button("Add to draft"));
    host.chats.setState({ chats: { demo: { ...chat, entries: [plan] } } });
    release();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await checked(
      expect(request).toHaveBeenCalledExactlyOnceWith({
        type: "thread",
        threadId: original.id,
        handoffPosition: undefined,
        action: {
          type: "appendPlanComments",
          draft: original.draft,
          comments: [
            {
              id: expect.any(String),
              revision: 0,
              source: { type: "current", position: plan.position, version: plan.planVersion },
              feedback: "Plan step 2\n> Run the Rust tests\nInclude the integration tests.",
            },
          ],
        },
      }),
      { append: request.mock.calls },
    );
    await expect(ui().queryByRole("dialog")).toBeNull();
    await expect(ui().queryByRole("button", { name: /Review comments/ })).toBeNull();
    await expect(ui().getByRole("textbox", { name: "Message" })).toHaveValue(draft);
    show(updates);
    await userEvent.click(await ui().findByRole("button", { name: "Restart to update" }));
    await checked(expect(restart).toHaveBeenCalledExactlyOnceWith("restart", "2"), {
      allowedRestart: restart.mock.calls,
    });
    show(view);
    await expect(ui().getByRole("textbox", { name: "Message" })).toHaveValue(draft);
  },
});
export const LostReply = meta.story({
  play: async ({ userEvent }) => {
    const long = "Include the integration tests.\n\nList failures.";
    const saved = original.draft + "\n\nPlan step 2\n> Run the Rust tests\n" + long;
    await add(userEvent, 2, long);
    await userEvent.click(button("Review comments (1)"));
    request.mockImplementationOnce(async () => {
      host.chats.setState({ threads: { demo: { ...original, draft: saved, planRevision: 1 } } });
      throw new Error("Connection lost after saving");
    });
    await userEvent.click(button("Add to draft"));
    await expect(request).toHaveBeenCalledTimes(1);
    await expect(await ui().findByRole("alert")).toHaveTextContent("Check your draft");
    const submitted = (index: number) =>
      (request.mock.calls[index]![0] as { action: { comments: PlanComment[] } }).action.comments;
    const first = submitted(0)[0]!;
    await userEvent.click(button("Back"));
    await add(userEvent, 2, "Include the integration tests.");
    await userEvent.click(button("Review comments (2)"));
    const feedback = "Plan step 2\n> Run the Rust tests\nInclude the integration tests.";
    request.mockRejectedValueOnce(
      Object.assign(new Error("Too long."), { code: "commentDraftLimit" }),
    );
    await userEvent.click(button("Add to draft"));
    await expect(await ui().findByRole("alert")).toHaveTextContent("Shorten the draft");
    await expect(ui().getAllByRole("button", { name: /Edit comment on step 2/ })).toHaveLength(1);
    await expect(button("Edit comment on step 2, comment 2 of 2")).toBeEnabled();
    // The first paragraph already occurs in the draft. A failed save must
    // still allow a retry of this shorter note.
    request.mockRejectedValueOnce(new Error("Disconnected before saving"));
    await userEvent.click(button("Add to draft"));
    await expect(await ui().findByRole("alert")).toHaveTextContent("Could not confirm");
    await expect(request).toHaveBeenCalledTimes(3);
    const second = submitted(1)[1]!;
    await expect(second.id).not.toBe(first.id);
    const comments = [first, { id: second.id, revision: 1, source: first.source, feedback }];
    await expect(submitted(1)).toEqual(comments);
    await expect(submitted(2)).toEqual(comments);
    // The server appends only the new note. A different viewer then edits
    // both ends of the draft and changes the earlier copy.
    const earlier = saved.replace("integration tests", "unit tests");
    const draft = "For tomorrow: " + earlier + "\n\n" + feedback + " Keep the summary brief.";
    request.mockImplementationOnce(async () => {
      host.chats.setState({ threads: { demo: { ...original, draft, planRevision: 2 } } });
      throw new Error("Connection lost after saving");
    });
    await userEvent.click(button("Add to draft"));
    await ui().findByRole("alert");
    await expect(request).toHaveBeenLastCalledWith({
      type: "thread",
      threadId: original.id,
      handoffPosition: undefined,
      action: { type: "appendPlanComments", draft: saved, comments },
    });
    await userEvent.click(button("Add to draft"));
    await expect(request).toHaveBeenCalledTimes(5);
    await expect(request).toHaveBeenLastCalledWith({
      type: "thread",
      threadId: original.id,
      handoffPosition: undefined,
      action: { type: "appendPlanComments", draft, comments },
    });
    await expect(ui().queryByRole("dialog")).toBeNull();
    await expect(ui().getByRole("textbox", { name: "Message" })).toHaveValue(draft);
  },
});
export const OtherThread = meta.story({
  play: async ({ userEvent }) => {
    await add(userEvent, 2, "Include the integration tests.");
    await userEvent.click(button("Review comments (1)"));
    const release = holdTyping();
    await userEvent.click(button("Add to draft"));
    host.chats.setState({ selected: other.id });
    release();
    await ui().findByDisplayValue(other.draft);
    await expect(request).not.toHaveBeenCalled();
    await expect(
      ui().queryByRole("button", { name: /Review comments|Comment on step/ }),
    ).toBeNull();
    host.chats.setState({ selected: original.id });
    await userEvent.click(await ui().findByRole("button", { name: "Review comments (1)" }));
    await expect(ui().getByText("Include the integration tests.")).toBeVisible();
    await userEvent.click(button("Remove comment 1 on step 2"));
    await expect(button("Keep comment")).toHaveFocus();
    await userEvent.click(button("Remove comment"));
    await expect(ui().queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(ui().getByRole("textbox", { name: "Message" })).toHaveFocus());
    await expect(ui().getByRole("textbox", { name: "Message" })).toHaveValue(original.draft);
    await expect(request).not.toHaveBeenCalled();
  },
});
