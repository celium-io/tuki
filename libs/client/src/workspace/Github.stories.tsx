import { useState } from "react";
import { createHost, HostContext, localHost } from "../host/host";
import { expect, fn, spyOn, within } from "storybook/test";
import type { GithubItem, GithubRun, GithubTrends, WorkspaceCommand } from "@tuki/protocol";
import preview, { checked } from "../../.storybook/preview";
import { Github } from "./Github";
import { LineComment, ReviewThreads, useReviewReplies } from "./ReviewThreads";
import { useChats } from "../chat/store";
import { localCapabilities } from "../platform/platform";
import { browser } from "../browser/client";
import { GithubApproval, GithubReview } from "./GithubApproval";
import "./workspace.css";

const threadId = "thread";
const repo = "example/project";
const head = "a".repeat(40);
const item: GithubItem = {
  id: "12",
  title: "Fix search",
  head,
  branch: "topic",
  base: "main",
  state: "open",
  author: "eve",
  updatedAt: "2026-12-04",
  attempt: 1,
};
const change = { type: "merge", method: "squash", id: "12", head, base: "main" } as const;
const action = { type: "write", change } as const;
const run = { ...item, id: "41", title: "Build", state: "failure", attempt: 2 };
function workflowRun(
  id: string,
  title: string,
  state: string,
  durationSeconds: number | null,
  deploy = false,
): GithubRun {
  return {
    id,
    title,
    state,
    durationSeconds,
    head,
    workflow: deploy ? "Deploy" : "Checks",
    workflowId: deploy ? "26" : "25",
    branch: deploy ? "main" : "topic",
    attempt: id === "41" ? 2 : 1,
    startedAt: "2026-12-04T10:00:00Z",
    url:
      "https://github.com/" + repo + "/actions/runs/" + id + "/attempts/" + (id === "41" ? 2 : 1),
  };
}
const runs = [
  workflowRun("41", "Build", "failure", 83),
  workflowRun("40", "Publish the guide", "waiting", null, true),
  workflowRun("39", "Fix search", "success", 41),
  workflowRun("38", "Upload site", "cancelled", 8, true),
  workflowRun("37", "Update the map", "skipped", 0, true),
];
let pull = item;
let linkRevision = "initial";
const issue = { ...item, id: "7", title: "Workspace search", head: "", branch: "", base: "" };
let issueBody: string | undefined;
const root = "/projects/atlas";
let resolved = false;
let incomplete = false;
const discussion = {
  id: "501",
  updatedAt: "2026-12-04T12:00:00Z",
  path: "src/search.ts",
  line: 10,
  originalLine: 10,
  outdated: false,
  diffHunk: "@@ -9,2 +9,2 @@\n const term = input.trim();\n-return all;\n+return search(term);",
  comments: [
    {
      id: "501",
      author: "Robin",
      body: "How should an empty query behave?",
      createdAt: "2026-12-04",
      updatedAt: "2026-12-04T12:00:00Z",
    },
  ],
};
function comparison(days: number): GithubTrends {
  if (days === 30) throw new Error("Comparison unavailable.");
  if (days === 14)
    return {
      end: "2026-12-05T00:00:00Z",
      incomplete: true,
      current: {
        start: "2026-11-21T00:00:00Z",
        failureRate: 100,
        medianSeconds: null,
        runs: [{ ...runs[0]!, durationSeconds: null }],
      },
      previous: {
        start: "2026-11-07T00:00:00Z",
        failureRate: 0,
        medianSeconds: 60,
        runs: [workflowRun("36", "Map labels", "success", 60)],
      },
    };
  return {
    end: "2026-12-05T00:00:00Z",
    incomplete: false,
    current: {
      start: "2026-11-28T00:00:00Z",
      failureRate: 50,
      medianSeconds: 62,
      runs: [runs[0]!, runs[2]!],
    },
    previous: {
      start: "2026-11-21T00:00:00Z",
      failureRate: 0,
      medianSeconds: 60,
      runs: [workflowRun("36", "Map labels", "success", 60)],
    },
  };
}
let readiness: { draft: boolean; mergeable?: boolean } = { draft: false, mergeable: true };
let historyVisible = false;
let warnings = false;
const request = fn(async (cmd: WorkspaceCommand) => {
  if (cmd.type !== "github") return;
  if (cmd.threadId === "offline") throw new Error("Configure one GitHub origin.");
  switch (cmd.action.type) {
    case "defaultBranch":
      return "trunk";
    case "project":
      return { repo, head, branch: "topic", links: [] };
    case "list":
      return {
        items: cmd.action.kind === "issue" ? (issueBody === undefined ? [] : [issue]) : [pull],
        more: false,
      };
    case "trends":
      return comparison(cmd.action.days);
    case "conversation":
      return {
        entries: [
          {
            id: "first",
            author: "Mia",
            time: "2026-12-02",
            body: "Please test **spaces**.",
            state: "",
          },
        ],
      };
    case "reviewLines":
      return {
        rows: [discussion.path, "@@ -9,2 +9,2 @@", " const term = input.trim();", 0, 1],
        lines: [
          { path: discussion.path, line: 10, side: "LEFT", text: "return all;" },
          { path: discussion.path, line: 10, side: "RIGHT", text: "return search(term);" },
        ],
        partial: false,
      };
    case "history": {
      const { workflowId, branch, page } = cmd.action;
      const items = page === 1 ? runs : [workflowRun("36", "Map labels", "success", 60)];
      return {
        items: items.filter(
          (r) => (!workflowId || workflowId === r.workflowId) && (!branch || branch === r.branch),
        ),
        more: page === 1,
      };
    }
    case "read":
      if (cmd.action.kind === "issue")
        return {
          item: issue,
          body: issueBody,
          comments: ["Please assign this to me."],
          checks: [],
          issueRevision: "reviewed",
        };
      if (cmd.action.kind === "run")
        return {
          item: cmd.action.id === "36" ? { ...run, id: "36", title: "Map labels" } : run,
          checks: [],
          comments: [],
          body: "",
        };
      return {
        item: pull,
        ...readiness,
        conversation: historyVisible
          ? {
              entries: [
                {
                  id: "last",
                  author: "Chris",
                  time: "2026-12-03",
                  body: "Looks good.",
                  state: "APPROVED",
                },
              ],
              before: "last",
            }
          : { entries: [] },
        localChecks: [
          {
            repo,
            id: "1",
            linkRevision,
            actionId: "check",
            scope: "full",
            commit: head,
            checkout: "clean",
            exit: "passed",
            startedAt: Date.UTC(2026, 11, 4, 10),
          },
          {
            repo,
            id: "2",
            linkRevision,
            actionId: "search",
            scope: "focused",
            commit: "b".repeat(40),
            checkout: "modified",
            exit: "failed",
            startedAt: Date.UTC(2026, 11, 4, 9),
          },
        ],
        checks: [
          ...(warnings
            ? [
                { name: "Build", status: "failure" },
                { name: "Preview (commit status)", status: "pending" },
              ]
            : []),
          {
            name: "Tests",
            status: "success",
            url: "https://github.com/example/project/actions/runs/42",
          },
        ],
        comments: [],
        body: "Use a literal query.",
        moreReviewThreads: incomplete,
        reviewThreads: [
          {
            ...discussion,
            resolution: {
              nodeId: "discussion-501",
              revision: "first",
              resolved,
              canResolve: !resolved,
            },
          },
          {
            ...discussion,
            id: "503",
            line: null,
            outdated: true,
            comments: [
              {
                id: "503",
                author: "Sam",
                body: "Remove the old fallback.",
                createdAt: "2026-12-03",
                updatedAt: "2026-12-03T12:00:00Z",
              },
            ],
          },
        ],
      };
    case "diff":
      return "Outdated patch";
    case "logs":
      return "Build failed. Missing input file.";
    case "write":
      if (cmd.action.change.type === "resolveDiscussion") resolved = true;
      if (cmd.action.change.type === "merge" && cmd.action.change.id === pull.id)
        pull = { ...pull, state: "merged" };
      return { number: 12 };
    default:
      return;
  }
});
function delayedReply() {
  type Reply = Awaited<ReturnType<typeof request>>;
  let resolve!: (value: Reply) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Reply>((finish, fail) => {
    resolve = finish;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const meta = preview.meta({
  title: "Workspace/GitHub",
  component: Github,
  args: { threadId, disabled: false },
  beforeEach() {
    const previous = window.tuki;
    const state = useChats.getState();
    readiness = { draft: false, mergeable: true };
    historyVisible = false;
    warnings = false;
    pull = item;
    linkRevision = "initial";
    issueBody = undefined;
    resolved = false;
    incomplete = false;
    request.mockReset();
    Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
    return () => {
      useChats.setState(state);
      Object.assign(window, { tuki: previous });
    };
  },
});
const modal = async () => within(await within(document.body).findByRole("dialog"));

async function expectDescription(
  dialog: Awaited<ReturnType<typeof modal>>,
  text = "Use a literal query.",
) {
  // The loading fallback shows the same words without the Markdown layout.
  await expect(
    await dialog.findByText(text, { selector: ".gh-description .prose p" }),
  ).toBeVisible();
}

async function openReply(click: (button: HTMLElement) => Promise<void>) {
  const dialog = await openPull(click);
  await click(
    await dialog.findByText("How should an empty query behave?", { selector: "summary span" }),
  );
  await expect(dialog.getByText(/Outdated/)).toBeVisible();
  const lines = await dialog.findByLabelText("Reviewed lines", { selector: "details[open] pre" });
  await expect(lines).toHaveTextContent("+return search(term);");
  await click(within(lines.closest("details")!).getByRole("button", { name: "Reply" }));
  return dialog;
}

function ClosedReview() {
  const replies = useReviewReplies(repo);
  return (
    <div className="gh-panel">
      <ReviewThreads
        detail={{
          item: { ...item, state: "closed" },
          checks: [],
          comments: [],
          body: "",
          reviewThreads: [discussion],
        }}
        review={fn()}
        replies={replies}
      />
    </div>
  );
}

export const ClosedDiscussion = meta.story({
  render: () => <ClosedReview />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByText("How should an empty query behave?", { selector: "summary span" }),
    );
    await expect(await canvas.findByLabelText("Reviewed lines")).toHaveTextContent(
      "+return search(term);",
    );
    await expect(canvas.queryByRole("button", { name: "Reply" })).toBeNull();
  },
});

async function openPull(click: (button: HTMLElement) => Promise<void>) {
  await click(within(document.body).getByRole("button", { name: "GitHub" }));
  const dialog = await modal();
  await click(await dialog.findByRole("button", { name: /Fix search/ }));
  await dialog.findByRole("button", { name: "View diff" });
  await expectDescription(dialog);
  return dialog;
}

export const DiscussionLines = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openPull(userEvent.click);
    await userEvent.click(dialog.getByRole("button", { name: "View diff" }));
    await userEvent.click(
      await dialog.findByRole("button", { name: /Comment on .*added line 10/ }),
    );
    const input = dialog.getByRole("textbox", { name: "Line comment" });
    await expect(dialog.getByRole("button", { name: "Review comment" })).toBeDisabled();
    await userEvent.type(input, "Can we reuse this result?");
    await expect(input).toHaveValue("Can we reuse this result?");
    await expect(dialog.getByRole("button", { name: "Review comment" })).toBeEnabled();
  },
});

export const EmptyDiscussionLines = meta.story({
  render: () => (
    <div className="gh-panel">
      <LineComment
        root="/example/project"
        item={item}
        changes={{ rows: [], lines: [], partial: true }}
        review={fn()}
        setDraft={fn()}
        refreshRequired={false}
      />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No changed lines available.")).toBeVisible();
    await expect(canvas.getByText(/Open GitHub for the full diff/)).toBeVisible();
    await expect(canvas.queryByRole("textbox", { name: "Line comment" })).toBeNull();
  },
});

export const ConfirmDiscussion = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openPull(userEvent.click);
    await userEvent.click(dialog.getByRole("button", { name: "View diff" }));
    await userEvent.click(
      await dialog.findByRole("button", { name: /Comment on .*removed line 10/ }),
    );
    await userEvent.type(
      dialog.getByRole("textbox", { name: "Line comment" }),
      "Is this branch still needed?",
    );
    await userEvent.click(dialog.getByRole("button", { name: "Review comment" }));
    await expect(dialog.getByText("Removed", { selector: "dd" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Start discussion" })).toBeEnabled();
  },
});

const updateLink = (status: string) =>
  useChats.setState({
    threads: {
      [threadId]: {
        id: threadId,
        title: "Review",
        provider: "claude",
        workspace: "D:/project",
        draft: "",
        updated: 1,
        githubLinks: [
          {
            id: "12",
            repo,
            kind: "pull",
            title: item.title,
            revision: linkRevision,
            watching: linkRevision === "initial",
            status,
          },
        ],
      },
    },
  });

export const UnconfirmedDiscussion = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openPull(userEvent.click);
    await userEvent.click(dialog.getByRole("button", { name: "View diff" }));
    await userEvent.click(
      await dialog.findByRole("button", { name: /Comment on .*added line 10/ }),
    );
    await userEvent.type(
      dialog.getByRole("textbox", { name: "Line comment" }),
      "Can we reuse this result?",
    );
    const review = dialog.getByRole("button", { name: "Review comment" });
    await userEvent.click(review);
    const pending = delayedReply();
    request.mockReturnValueOnce(pending.promise);
    await userEvent.click(dialog.getByRole("button", { name: "Start discussion" }));
    updateLink("checks passed");
    await dialog.findByRole("button", { name: "Stop watching" });
    await expect(dialog.getByRole("button", { name: "Review comment" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Close GitHub" })).toBeDisabled();
    pending.reject(new Error("Connection lost."));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Refresh");
    await expect(dialog.getByRole("button", { name: "Review comment" })).toBeDisabled();
    useChats.setState({ threads: {} });
    await dialog.findByRole("button", { name: "Watch checks" });
    await userEvent.click(dialog.getByRole("button", { name: "Review comment" }));
    request.mockRejectedValueOnce(new Error("Connection lost."));
    await userEvent.click(dialog.getByRole("button", { name: "Start discussion" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Refresh");
    incomplete = true;
    await userEvent.click(dialog.getByRole("button", { name: "Refresh" }));
    await expect(await dialog.findByRole("button", { name: "I checked GitHub" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Review comment" })).toBeDisabled();
    await expect(dialog.getByRole("textbox", { name: "Line comment" })).toHaveValue(
      "Can we reuse this result?",
    );
  },
});

async function openResolution(click: (button: HTMLElement) => Promise<void>) {
  const dialog = await openPull(click);
  await click(dialog.getByText("How should an empty query behave?", { selector: "summary span" }));
  await click(dialog.getByRole("button", { name: "Review resolution" }));
  return dialog;
}

export const ResolveDiscussion = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openResolution(userEvent.click);
    await expect(dialog.getByText("501", { selector: "dd" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Resolve discussion" })).toBeEnabled();
  },
});

export const ResolvedDiscussion = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openResolution(userEvent.click);
    await userEvent.click(dialog.getByRole("button", { name: "Resolve discussion" }));
    await expect(await dialog.findByText(/Resolved/)).toBeVisible();
    const question = dialog.getByText("How should an empty query behave?", {
      selector: "summary span",
    });
    const thread = question.closest("details")!;
    if (!thread.open) await userEvent.click(question);
    await expect(await within(thread).findByLabelText("Reviewed lines")).toBeVisible();
    await expect(within(thread).queryByRole("button", { name: "Review resolution" })).toBeNull();
    await userEvent.click(question);
    await expect(thread).not.toHaveAttribute("open");
  },
});

export const InlineDiscussion = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openReply(userEvent.click);
    await expect(dialog.getByRole("button", { name: "Review reply" })).toBeDisabled();
    await userEvent.type(
      dialog.getByLabelText("Reply to discussion"),
      "It returns an empty list. I added a test.",
    );
    await expect(dialog.getByRole("button", { name: "Review reply" })).toBeEnabled();
  },
});

export const ConfirmReply = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openReply(userEvent.click);
    await userEvent.type(dialog.getByLabelText("Reply to discussion"), "Added a test.");
    await userEvent.click(dialog.getByRole("button", { name: "Review reply" }));
    await expect(dialog.getByText("501", { selector: "dd" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Post reply" })).toBeEnabled();
    await expect(
      request.mock.calls.some(([cmd]) => cmd.type === "github" && cmd.action.type === "write"),
    ).toBe(false);
  },
});

export const Loading = meta.story({
  beforeEach() {
    request.mockReturnValueOnce(new Promise<never>(() => {}));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "GitHub" }));
    const dialog = await modal();
    await expect(dialog.getByRole("status")).toHaveTextContent("Contacting GitHub…");
    await expect(dialog.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Close GitHub" })).toBeEnabled();
  },
});

async function openIssue(
  click: (button: HTMLElement) => Promise<void>,
  body: string,
  linked = false,
) {
  issueBody = body;
  useChats.setState({
    threads: {
      [threadId]: {
        id: threadId,
        workspace: root,
        title: "Search",
        provider: "claude",
        draft: "Keep this",
        updated: 1,
        githubLinks: linked
          ? [
              {
                repo,
                id: issue.id,
                kind: "issue",
                title: issue.title,
                status: "open",
                revision: "old",
                watching: false,
              },
            ]
          : [],
      },
    },
  });
  await click(within(document.body).getByRole("button", { name: "GitHub" }));
  const dialog = await modal();
  await dialog.findByRole("button", { name: /Fix search/ });
  await click(dialog.getByRole("button", { name: "Issues" }));
  await click(await dialog.findByRole("button", { name: /Workspace search/ }));
  await dialog.findByText("Please assign this to me.");
  return dialog;
}

export const IssueDraft = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openIssue(
      userEvent.click,
      "Searching for a folder with spaces in its name returns no results.",
    );
    await userEvent.click(dialog.getByRole("button", { name: "Draft thread" }));
    await expect(dialog.getByLabelText("Thread title")).toHaveValue(issue.title);
    await expect(dialog.getByText(root)).toBeVisible();
    await expect(dialog.getByText("https://github.com/example/project/issues/7")).toBeVisible();
    await expect(dialog.getByLabelText("Description")).toHaveValue(issueBody);
    await expect(dialog.getByRole("button", { name: "Open draft" })).toBeEnabled();
  },
});

export const StaleIssue = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openIssue(userEvent.click, "a".repeat(3999) + "\u{1f33f}");
    await userEvent.click(dialog.getByRole("button", { name: "Draft thread" }));
    const field = dialog.getByLabelText("Description");
    await expect(field).toHaveValue("a".repeat(3999));
    await expect(dialog.getByText(/Long description/)).toBeVisible();
    await userEvent.clear(field);
    await userEvent.type(field, "Edited");
    request.mockRejectedValueOnce(
      new Error("The GitHub item changed. Refresh and review the current version."),
    );
    await userEvent.click(dialog.getByRole("button", { name: "Open draft" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Refresh");
    await expect(field).toHaveValue("Edited");
    await expect(request).toHaveBeenLastCalledWith({
      type: "draftIssue",
      draft: {
        threadId,
        root,
        repo,
        id: "7",
        revision: "reviewed",
        title: issue.title,
        description: "Edited",
        trackedId: undefined,
      },
    });
  },
});

export const IssueLinkedDuringReview = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openIssue(userEvent.click, "Handle spaces");
    await userEvent.click(dialog.getByRole("button", { name: "Draft thread" }));
    await userEvent.type(dialog.getByLabelText("Description"), " first");
    const current = useChats.getState().threads[threadId]!;
    useChats.setState({
      threads: {
        [threadId]: current,
        second: {
          ...current,
          id: "second",
          githubLinks: [
            {
              repo,
              id: issue.id,
              kind: "issue",
              title: issue.title,
              status: "open",
              revision: "new",
              watching: false,
            },
          ],
        },
      },
    });
    await expect(await dialog.findByRole("status")).toHaveTextContent("already linked");
    await expect(dialog.getByLabelText("Description")).toHaveValue("Handle spaces first");
    await expect(dialog.getByRole("button", { name: "Open draft" })).toBeDisabled();
  },
});

export const LinkedIssue = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openIssue(userEvent.click, "Handle spaces", true);
    await expectDescription(dialog, "Handle spaces");
    await expect(dialog.queryByRole("button", { name: "Draft thread" })).toBeNull();
    await expect(dialog.getByRole("button", { name: "Back to linked thread" })).toBeEnabled();
  },
});

export const EmptyIssues = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "GitHub" }));
    const dialog = await modal();
    await userEvent.click(await dialog.findByRole("button", { name: /Fix search/ }));
    await dialog.findByRole("button", { name: "View diff" });
    const replacement = { repo: "example/replacement", head, branch: "topic", links: [] };
    request.mockResolvedValueOnce(replacement).mockResolvedValueOnce(replacement);
    await userEvent.click(dialog.getByRole("button", { name: "Refresh" }));
    await expect(await dialog.findByRole("button", { name: /Fix search/ })).toBeEnabled();
    await expect(
      request.mock.calls.some(
        ([cmd]) =>
          cmd.type === "github" && cmd.repo === replacement.repo && cmd.action.type === "read",
      ),
    ).toBe(false);
    await userEvent.click(dialog.getByRole("button", { name: "Linked" }));
    await expect(await dialog.findByText(/Link an issue or watch a pull request/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Issues" }));
    await expect(await dialog.findByText("No items on this page.")).toBeVisible();
    await expect(dialog.queryByRole("button", { name: /Fix search/ })).toBeNull();
    await expect(dialog.getByRole("button", { name: "New issue" })).toBeEnabled();
  },
});

async function openActions(click: (button: HTMLElement) => Promise<void>) {
  await click(within(document.body).getByRole("button", { name: "GitHub" }));
  const dialog = await modal();
  await dialog.findByRole("button", { name: /Fix search/ });
  await click(dialog.getByRole("button", { name: "Actions" }));
  await dialog.findByRole("button", { name: /#41 Build/ });
  return dialog;
}

export const RunHistory = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openActions(userEvent.click);
    await expect(dialog.getByText("50% pass rate · 1 passed, 1 failed")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /#41 Build/ })).toHaveTextContent(
      "Failed · Attempt 2 · 1m 23s",
    );
    await expect(dialog.getByRole("link", { name: "Open run #41 on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/example/project/actions/runs/41/attempts/2",
    );
    await expect(dialog.queryByRole("button", { name: "Compare failure rates" })).toBeNull();
    await expect(dialog.getByText("Blocked (waiting)")).toBeVisible();
    await expect(dialog.getByText("Cancelled")).toBeVisible();
    await expect(dialog.getByText("Skipped")).toBeVisible();
    await expect(request).toHaveBeenLastCalledWith({
      type: "github",
      threadId,
      repo,
      action: { type: "history", workflowId: "", branch: "", page: 1 },
    });
  },
});

async function scopedActions(user: {
  click: (element: HTMLElement) => Promise<void>;
  selectOptions: (element: HTMLElement, value: string) => Promise<void>;
}) {
  const dialog = await openActions(user.click);
  await user.selectOptions(dialog.getByRole("combobox", { name: "Workflow" }), "25");
  await user.selectOptions(dialog.getByRole("combobox", { name: "Branch" }), "topic");
  return dialog;
}

export const FailureTrends = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await scopedActions(userEvent);
    await userEvent.click(dialog.getByRole("button", { name: "Compare failure rates" }));
    await expect(await dialog.findByText("Failure rate up 50 percentage points")).toBeVisible();
    await expect(request).toHaveBeenLastCalledWith({
      type: "github",
      threadId,
      repo,
      action: { type: "trends", workflowId: "25", branch: "topic", days: 7 },
    });
    await expect(dialog.getByText("Median 1m 2s")).toBeVisible();
    await userEvent.click(dialog.getByText("Latest runs (2)"));
    await expect(dialog.getByRole("link", { name: /#41 · Attempt 2/ })).toHaveAttribute(
      "href",
      "https://github.com/example/project/actions/runs/41/attempts/2",
    );
  },
});

export const IncompleteTrends = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    const dialog = await scopedActions(userEvent);
    await userEvent.click(dialog.getByRole("button", { name: "Compare failure rates" }));
    await userEvent.selectOptions(await dialog.findByRole("combobox", { name: "Period" }), "14");
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Incomplete results");
    await expect(dialog.getByText("0% failed")).toBeVisible();
    await expect(dialog.getByText("Median unavailable")).toBeVisible();
    await expect(dialog.queryByText(/Failure rate up/)).toBeNull();
  },
});

export const SparseTrends = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await scopedActions(userEvent);
    request
      .mockResolvedValueOnce({ repo, head, branch: "topic", links: [] })
      .mockResolvedValueOnce({
        end: "2026-12-05T00:00:00Z",
        incomplete: false,
        current: {
          start: "2026-11-28T00:00:00Z",
          failureRate: 0,
          medianSeconds: 41,
          runs: Array.from({ length: 21 }, (_, i) =>
            workflowRun(String(80 - i), "Check", "success", i === 0 ? null : 41),
          ),
        },
        previous: {
          start: "2026-11-21T00:00:00Z",
          failureRate: null,
          medianSeconds: null,
          runs: [],
        },
      });
    await userEvent.click(dialog.getByRole("button", { name: "Compare failure rates" }));
    await expect(await dialog.findByText("No counted runs")).toBeVisible();
    await expect(dialog.getByText("Median 41s · 1 missing")).toBeVisible();
    await userEvent.click(dialog.getByText("Latest runs (21)"));
    await expect(dialog.queryByRole("link", { name: /#60 · Attempt/ })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Show more runs" }));
    await expect(dialog.getByRole("link", { name: /#60 · Attempt/ })).toHaveAttribute(
      "href",
      "https://github.com/example/project/actions/runs/60/attempts/1",
    );
    await userEvent.click(dialog.getByText("Latest runs (21)"));
  },
});

export const ReplacedTrends = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await scopedActions(userEvent);
    let release!: (data: GithubTrends) => void;
    const held = new Promise<GithubTrends>((resolve) => {
      release = resolve;
    });
    request
      .mockResolvedValueOnce({ repo, head, branch: "topic", links: [] })
      .mockImplementationOnce(() => held);
    await userEvent.click(dialog.getByRole("button", { name: "Compare failure rates" }));
    await expect(await dialog.findByText("Contacting GitHub…")).toBeVisible();
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "Period" }), "14");
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Incomplete results");
    release(comparison(7));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await expect(dialog.getByRole("combobox", { name: "Period" })).toHaveValue("14");
    await expect(dialog.getByText("Median unavailable")).toBeVisible();
    await expect(dialog.queryByText("Median 1m 2s")).toBeNull();
  },
});

export const TrendsFailed = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await scopedActions(userEvent);
    await userEvent.click(dialog.getByRole("button", { name: "Compare failure rates" }));
    await userEvent.selectOptions(await dialog.findByRole("combobox", { name: "Period" }), "30");
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Comparison unavailable");
    await expect(dialog.queryByText(/Latest runs/)).toBeNull();
    await expect(dialog.getByRole("button", { name: "Back to run history" })).toBeEnabled();
  },
});

export const FilteredRuns = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openActions(userEvent.click);
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "Workflow" }), "25");
    await expect(dialog.queryByText("Blocked (waiting)")).toBeNull();
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "Branch" }), "topic");
    await userEvent.click(dialog.getByRole("button", { name: "Next" }));
    await userEvent.click(await dialog.findByRole("button", { name: /#36 Map labels/ }));
    await userEvent.click(await dialog.findByRole("button", { name: "Back to Actions" }));
    await expect(await dialog.findByText("100% pass rate · 1 passed, 0 failed")).toBeVisible();
    await expect(request).toHaveBeenLastCalledWith({
      type: "github",
      threadId,
      repo,
      action: { type: "history", workflowId: "25", branch: "topic", page: 2 },
    });
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "Branch" }), "");
    await expect(await dialog.findByText("50% pass rate · 1 passed, 1 failed")).toBeVisible();
    await expect(request).toHaveBeenLastCalledWith({
      type: "github",
      threadId,
      repo,
      action: { type: "history", workflowId: "25", branch: "", page: 1 },
    });
  },
});

export const InconclusiveRuns = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    const dialog = await openActions(userEvent.click);
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "Workflow" }), "26");
    await expect(await dialog.findByText("No pass or fail results on this page")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Update the map/ })).toHaveTextContent(
      "Skipped · Attempt 1 · 0s",
    );
    await expect(dialog.queryByText("Passed")).toBeNull();
  },
});

export const HistoryFailed = meta.story({
  play: async ({ userEvent }) => {
    const open = spyOn(browser, "open").mockResolvedValue("example");
    try {
      const pull = await openPull(userEvent.click);
      await userEvent.click(pull.getByRole("link", { name: "Tests · success" }));
      await expect(open).toHaveBeenCalledExactlyOnceWith(
        "https://github.com/example/project/actions/runs/42",
      );
      await expect(within(document.body).queryByRole("dialog")).toBeNull();
      open.mockClear();
      const history = await openActions(userEvent.click);
      await userEvent.click(history.getByRole("link", { name: "Open run #41 on GitHub" }));
      await expect(open).toHaveBeenCalledExactlyOnceWith(
        "https://github.com/example/project/actions/runs/41/attempts/2",
      );
      await expect(within(document.body).queryByRole("dialog")).toBeNull();
    } finally {
      open.mockRestore();
    }
    const dialog = await openActions(userEvent.click);
    request
      .mockResolvedValueOnce({ repo, head, branch: "topic", links: [] })
      .mockRejectedValueOnce(new Error("History unavailable."));
    await userEvent.click(dialog.getByRole("button", { name: "Refresh" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("History unavailable.");
    await expect(dialog.queryByRole("button", { name: /#41 Build/ })).toBeNull();
    await expect(dialog.getByRole("button", { name: "Refresh" })).toBeEnabled();
  },
});

export const FailedRun = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "GitHub" }));
    const dialog = await modal();
    await dialog.findByRole("button", { name: /Fix search/ });
    await userEvent.click(dialog.getByRole("button", { name: "Actions" }));
    await userEvent.click(await dialog.findByRole("button", { name: /#41 Build/ }));
    await userEvent.click(await dialog.findByRole("button", { name: "Failed logs" }));
    await expect(await dialog.findByText("Build failed. Missing input file.")).toBeVisible();
    await expect(request).toHaveBeenLastCalledWith({
      type: "github",
      threadId,
      repo,
      action: { type: "logs", id: "41", attempt: 2 },
    });
    await userEvent.click(dialog.getByRole("button", { name: "Rerun failed jobs" }));
    await expect(dialog.getByRole("heading", { name: /Rerun failed jobs #41/ })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await expect(dialog.getByText("Build failed. Missing input file.")).toBeVisible();
    await expect(
      request.mock.calls.some(([cmd]) => cmd.type === "github" && cmd.action.type === "write"),
    ).toBe(false);
  },
});

export const LiveChecks = meta.story({
  play: async ({ canvas, userEvent }) => {
    updateLink("1 pending");
    await userEvent.click(canvas.getByRole("button", { name: "GitHub" }));
    const dialog = await modal();
    await dialog.findByRole("button", { name: /Fix search/ });
    await userEvent.click(dialog.getByRole("button", { name: "Linked" }));
    await expect(await dialog.findByText(/1 pending/)).toBeVisible();
    updateLink("checks passed");
    await expect(await dialog.findByText(/checks passed/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /Fix search/ }));
    await expect(await dialog.findByText("GitHub checks")).toBeVisible();
    await expect(dialog.getByText("Local project actions")).toBeVisible();
    await expect(dialog.getByText(/PR head .* Clean/)).toBeVisible();
    await expect(dialog.getByText(/Stale .* Local changes/)).toBeVisible();
    await expect(dialog.getByText(/Full suite .* Passed/)).toBeVisible();
    linkRevision = "second";
    updateLink("open");
    await expect(await dialog.findByRole("button", { name: "Watch checks" })).toBeVisible();
    await expect(await dialog.findByText(/Full suite .* Passed/)).toBeVisible();
    linkRevision = "initial";
    updateLink("checks passed");
    await dialog.findByRole("button", { name: "Stop watching" });
    await dialog.findByText(/Full suite .* Passed/);
    pull = { ...item, head: "c".repeat(40) };
    await userEvent.click(dialog.getByRole("button", { name: "Refresh" }));
    await expect(await dialog.findByText(/Stale .* Clean/)).toBeVisible();
    await expect(dialog.getByText(/Full suite .* Exited 0/)).toBeVisible();

    const revise = async (revision: string, next: GithubItem) => {
      pull = next;
      linkRevision = revision;
      updateLink("open");
      await dialog.findByRole("heading", { name: "#12 " + next.title });
    };
    const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const held = delayedReply();
    request.mockReturnValueOnce(held.promise);
    await userEvent.click(dialog.getByRole("button", { name: "View diff" }));
    await checked(
      expect(request).toHaveBeenLastCalledWith({
        type: "github",
        threadId,
        repo,
        action: { type: "reviewLines", id: item.id, head: pull.head, page: 1 },
      }),
      { lines: request.mock.lastCall },
    );
    await revise("lines", { ...item, title: "New head" });
    held.resolve({ rows: [], lines: [], partial: false });
    await paint();
    await expect(dialog.queryByText("No changed lines available.")).toBeNull();

    const raw = delayedReply();
    request.mockReturnValueOnce(raw.promise);
    await userEvent.click(dialog.getByRole("button", { name: "View raw diff" }));
    await revise("diff", { ...item, title: "New base", base: "release" });
    raw.resolve("Outdated patch");
    await paint();
    const diff = dialog.queryByLabelText("Pull request diff");
    await checked(expect(diff).toBeNull(), { staleDiff: !!diff });

    const question = dialog.getByText("How should an empty query behave?", {
      selector: "summary span",
    });
    await userEvent.click(question);
    const discussion = within(question.closest("details")!);
    await userEvent.click(await discussion.findByRole("button", { name: "Reply" }));
    await userEvent.type(dialog.getByLabelText("Reply to discussion"), "Check this branch");
    await userEvent.type(dialog.getByLabelText("Message"), "Keep this");
    await userEvent.selectOptions(dialog.getByLabelText("Review type"), "APPROVE");
    await userEvent.click(dialog.getByRole("button", { name: "Review message" }));
    await expect(dialog.getByRole("button", { name: "Submit review" })).toBeEnabled();
    await revise("approval", { ...item, title: "Retargeted" });
    await expect(dialog.queryByRole("button", { name: "Submit review" })).toBeNull();
    const reviewDraft = dialog.getByDisplayValue<HTMLTextAreaElement>("Keep this");
    const replyDraft = dialog.getByDisplayValue<HTMLTextAreaElement>("Check this branch");
    await checked(expect(reviewDraft).toHaveAttribute("readonly"), {
      reviewDraft: reviewDraft.readOnly && reviewDraft.value,
    });
    await checked(expect(replyDraft).toHaveAttribute("readonly"), {
      replyDraft: replyDraft.readOnly && replyDraft.value,
    });
    await expect(dialog.queryByLabelText("Reply to discussion")).toBeNull();
    await expect(dialog.getByLabelText("Message")).toHaveValue("");
    const reviewType = dialog.getByLabelText<HTMLSelectElement>("Review type");
    await checked(expect(reviewType).toHaveValue("comment"), { reviewType: reviewType.value });

    await userEvent.type(dialog.getByLabelText("Message"), "First");
    await userEvent.click(dialog.getByRole("button", { name: "Review message" }));
    const write = delayedReply();
    request.mockReturnValueOnce(write.promise);
    await userEvent.click(dialog.getByRole("button", { name: "Post comment" }));
    await checked(
      expect(request).toHaveBeenLastCalledWith({
        type: "github",
        threadId,
        repo,
        action: { type: "write", change: { type: "comment", id: item.id, body: "First" } },
      }),
      { write: request.mock.lastCall },
    );
    await revise("write", { ...item, title: "Next commit", head: "b".repeat(40) });
    await userEvent.type(dialog.getByLabelText("Message"), "Second");
    write.resolve({ number: 12 });
    await paint();
    const newer = dialog.getByLabelText<HTMLTextAreaElement>("Message");
    await checked(expect(newer).toHaveValue("Second"), { newer: newer.value });
    await expect(dialog.queryByText("GitHub accepted the action.")).toBeNull();

    const read = delayedReply();
    request
      .mockResolvedValueOnce({ repo, head, branch: "topic", links: [] })
      .mockReturnValueOnce(read.promise);
    await userEvent.click(dialog.getByRole("button", { name: "Refresh" }));
    await checked(
      expect(request).toHaveBeenLastCalledWith({
        type: "github",
        threadId,
        repo,
        action: { type: "read", kind: "pull", id: item.id },
      }),
      { read: request.mock.lastCall },
    );
    await revise("read", { ...item, title: "Current" });
    read.reject(new Error("Old read"));
    await paint();
    const staleError = dialog.queryByRole("alert");
    await checked(expect(staleError).toBeNull(), { staleError: !!staleError });
    await expect(dialog.getByLabelText("Message")).toHaveValue("");
    await userEvent.type(dialog.getByLabelText("Message"), "Sent");
    await userEvent.click(dialog.getByRole("button", { name: "Review message" }));
    request
      .mockResolvedValueOnce({ number: 12 })
      .mockResolvedValueOnce({ repo, head, branch: "topic", links: [] })
      .mockRejectedValueOnce(new Error("Refresh failed."));
    await userEvent.click(dialog.getByRole("button", { name: "Post comment" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Refresh failed.");
    const accepted = dialog.getByText("GitHub accepted the action.");
    await checked(expect(accepted).toBeVisible(), { accepted: accepted.textContent });
    linkRevision = "initial";
    updateLink("checks passed");
    await dialog.findByRole("button", { name: "Stop watching" });
    await expect(dialog.getByLabelText("Message")).toHaveValue("");
    await expect(dialog.queryByText("GitHub accepted the action.")).toBeNull();
    pull = item;
    await userEvent.click(dialog.getByRole("button", { name: "Linked" }));
    await dialog.findByRole("button", { name: /Fix search/ });
  },
});

export const Unavailable = meta.story({
  args: { threadId: "offline" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "GitHub" }));
    const dialog = await modal();
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Configure one GitHub origin");
    await expect(dialog.queryByRole("button", { name: "New pull request" })).toBeNull();
  },
});

async function openMergeReview(click: (button: HTMLElement) => Promise<void>) {
  await click(within(document.body).getByRole("button", { name: "GitHub" }));
  const dialog = await modal();
  await click(await dialog.findByRole("button", { name: /Fix search/ }));
  await click(await dialog.findByRole("button", { name: "Review merge" }));
  await expect(dialog.getByRole("heading", { name: "Merge pull request #12" })).toBeVisible();
  await expect(dialog.getByText(head)).toBeVisible();
  await expect(await dialog.findByRole("button", { name: "Refresh status" })).toBeEnabled();
  return dialog;
}

export const MergeConfirmation = meta.story({
  play: async ({ userEvent }) => {
    warnings = true;
    const dialog = await openMergeReview(userEvent.click);
    await expect(dialog.getByText("Fix search", { selector: ".gh-merge strong" })).toBeVisible();
    await expect(dialog.getByText(/At least 1 unresolved discussion/)).toBeVisible();
    await expect(
      dialog.getByText("Build", { selector: ".gh-merge bdi" }).parentElement,
    ).toHaveTextContent("failure");
    await expect(
      dialog.getByText("Preview (commit status)", { selector: ".gh-merge bdi" }).parentElement,
    ).toHaveTextContent("pending");
    await expect(dialog.getByText("squash")).toBeVisible();
    await expect(dialog.getByText("main")).toBeVisible();
    await expect(dialog.getByText("Target branch")).toBeVisible();
    await expect(dialog.getByText("Merge method")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Merge pull request" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Back" })).toBeEnabled();
    await expect(
      request.mock.calls.some(([cmd]) => cmd.type === "github" && cmd.action.type === "write"),
    ).toBe(false);
  },
});

export const ReviewMerge = meta.story({
  play: async ({ userEvent }) => {
    const dialog = await openMergeReview(userEvent.click);
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await expect(
      request.mock.calls.some(([cmd]) => cmd.type === "github" && cmd.action.type === "write"),
    ).toBe(false);
    await userEvent.click(dialog.getByRole("button", { name: "Review merge" }));
    await dialog.findByRole("button", { name: "Refresh status" });
    await userEvent.click(dialog.getByRole("button", { name: "Merge pull request" }));
    await expect(request).toHaveBeenCalledWith({ type: "github", threadId, repo, action });
    await expect(await dialog.findByText(/^merged ·/)).toBeVisible();
    await expectDescription(dialog);
    await expect(dialog.getByRole("status")).toHaveTextContent("GitHub accepted the action.");
    await expect(dialog.queryByRole("button", { name: "Review merge" })).toBeNull();
  },
});
export const DraftPull = meta.story({
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "GitHub" }));
    const dialog = await modal();
    await userEvent.click(await dialog.findByRole("button", { name: "New pull request" }));
    await expect(dialog.getByRole("button", { name: "Review changes" })).toBeDisabled();
    await userEvent.type(dialog.getByLabelText("Title"), "Fix search");
    await userEvent.click(dialog.getByLabelText("Draft pull request"));
    await userEvent.click(dialog.getByRole("button", { name: "Review changes" }));
    await expect(dialog.getByText("Yes")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Create pull request" }));
    await expectDescription(dialog);
    await expect(request).toHaveBeenCalledWith({
      type: "github",
      threadId,
      repo,
      action: {
        type: "write",
        change: {
          type: "createPull",
          title: "Fix search",
          body: "",
          base: "trunk",
          head,
          branch: "topic",
          draft: true,
        },
      },
    });
  },
});
export const AgentApproval = meta.story({
  render: () => <GithubApproval threadId={threadId} request={{ repo, requestId: "one", action }} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review request" }));
    const dialog = await modal();
    await expect(dialog.getByText(head)).toBeVisible();
    await dialog.findByRole("button", { name: "Refresh status" });
    await userEvent.click(dialog.getByRole("button", { name: "Approve once" }));
    await expect(request).toHaveBeenCalledWith({
      type: "answerGithub",
      threadId,
      requestId: "one",
      approve: true,
    });
  },
});
export const ExpiredApproval = meta.story({
  render: () => (
    <GithubApproval threadId={threadId} request={{ repo, requestId: "expired", action }} />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Review request" }));
    const dialog = await modal();
    await dialog.findByRole("button", { name: "Refresh status" });
    request.mockRejectedValueOnce(new Error("This request expired."));
    await userEvent.click(dialog.getByRole("button", { name: "Decline" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "answerGithub",
      threadId,
      requestId: "expired",
      approve: false,
    });
    await expect(await dialog.findByRole("alert")).toHaveTextContent("This request expired.");
    await expect(dialog.getByRole("button", { name: "Decline" })).toBeEnabled();
  },
});
export const DeclineLink = meta.story({
  render: () => (
    <div className="gh-panel">
      <GithubReview
        agent
        action={{ type: "link", kind: "pull", mode: "watching", id: "12", revision: null }}
        cancel={fn()}
        confirm={fn()}
      />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: /Watch pull request #12/ })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Decline" })).toBeEnabled();
  },
});

export const BlockedMerge = meta.story({
  tags: ["phone"],
  play: async ({ userEvent }) => {
    readiness = { draft: false };
    const dialog = await openMergeReview(userEvent.click);
    const merge = dialog.getByRole("button", { name: "Merge pull request" });
    await expect(dialog.getByText(/GitHub is checking for conflicts/)).toBeVisible();
    await expect(merge).toBeDisabled();
    readiness = { draft: true, mergeable: true };
    await userEvent.click(dialog.getByRole("button", { name: "Refresh status" }));
    await expect(await dialog.findByText(/Draft pull request/)).toBeVisible();
    await expect(merge).toBeDisabled();
    readiness = { draft: false, mergeable: false };
    await userEvent.click(dialog.getByRole("button", { name: "Refresh status" }));
    await expect(await dialog.findByText(/· Merge conflicts/)).toBeVisible();
    await expect(merge).toBeDisabled();
  },
});
let replaceHost: () => void;
function HostPanel() {
  const [host, setHost] = useState(localHost);
  replaceHost = () => setHost(createHost("", () => window.tuki));
  return (
    <HostContext value={host}>
      <Github threadId={threadId} disabled={false} />
    </HostContext>
  );
}

export const EarlierFeedback = meta.story({
  render: () => <HostPanel />,
  play: async ({ userEvent }) => {
    historyVisible = true;
    const dialog = await openPull(userEvent.click);
    const page = delayedReply();
    request.mockReturnValueOnce(page.promise);
    await userEvent.click(dialog.getByRole("button", { name: "Load earlier" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "github",
      threadId,
      repo,
      action: { type: "conversation", id: item.id, head, before: "last" },
    });
    replaceHost();
    await userEvent.click(await dialog.findByRole("button", { name: /Fix search/ }));
    await expect(await dialog.findByRole("button", { name: "Load earlier" })).toBeEnabled();
    page.resolve({
      entries: [{ id: "old", author: "Pat", body: "Other host", time: "2026-12-03", state: "" }],
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await expect(dialog.queryByText("Other host")).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Load earlier" }));
    const conversation = dialog.getByRole("region", { name: "Conversation" });
    await expect(await dialog.findByText("spaces", { selector: "strong" })).toBeVisible();
    await expect(conversation).toHaveTextContent(/Mia.*spaces.*Chris.*approved.*Looks good/);
    await expect(dialog.queryByRole("button", { name: "Load earlier" })).toBeNull();
    conversation.scrollIntoView({ block: "center" });
  },
});
