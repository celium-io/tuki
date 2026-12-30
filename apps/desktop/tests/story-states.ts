import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import type { Call, ElementRef } from "storybook/internal/instrumenter";

type RecordedCall = Pick<Call, "id" | "storyId" | "status" | "method" | "path" | "args">;
type Recorder = { getState(id: string): { calls: RecordedCall[] } };

// Runs inside the story frame. Return only operation names and upload counts.
export function readStoryCalls(
  id: string,
  recorder = (
    window as typeof window & { __STORYBOOK_ADDON_INTERACTIONS_INSTRUMENTER__?: Recorder }
  ).__STORYBOOK_ADDON_INTERACTIONS_INSTRUMENTER__,
) {
  const methods: string[] = [];
  const mounts = new Set<string>();
  for (const call of recorder?.getState(id).calls ?? []) {
    if (call.storyId !== id || call.status !== "done") continue;
    const { method, args } = call;
    if (method === "expect") {
      const element = (args[0] as ElementRef | undefined)?.__element__;
      if (
        element &&
        (element.id === "storybook-root" || ["html", "body"].includes(element.localName))
      )
        mounts.add(call.id);
    }
    if (call.path.some((part) => typeof part !== "string" && mounts.has(part.__callId__))) continue;
    methods.push(
      method === "upload" ? "upload:" + (Array.isArray(args[1]) ? args[1].length : 1) : method,
    );
  }
  return methods;
}

const confirmations = new Map([
  ["workspace-client--dismiss-resource", "Dismiss"],
  ["workspace-client--disconnect-workspace", "Disconnect"],
  ["workspace-client--full-access-confirmation", "Allow full access"],
  ["workspace-client--review-session-deletion", "Permanently delete from agent"],
  ["workspace-client--review-rewind", "Confirm rewind"],
  ["workspace-client--steer-current-turn", "Send direction"],
  ["workspace-github--issue-draft", "Open draft"],
  ["workspace-github--merge-confirmation", "Merge pull request"],
  ["workspace-github--confirm-reply", "Post reply"],
  ["workspace-github--confirm-discussion", "Start discussion"],
  ["workspace-github--resolve-discussion", "Resolve discussion"],
  ["workspace-files-and-changes--restore-preview", "Restore file"],
  ["workspace-worktrees--removal-confirmation", "Remove checkout"],
  ["workspace-files-and-changes--commit-confirmation", "Confirm commit"],
  ["workspace-scheduled-tasks--delete-confirmation", "Confirm deletion"],
  ["workspace-prompt-tools--review-stash-deletion", "Delete"],
  ["workspace-pinned-phrases--delete-confirmation", "Delete"],
  ["workspace-workflows--delete-confirmation", "Confirm deletion"],
  ["preferences-phones--revoke-confirmation", "Confirm revoke"],
  ["preferences-linked-hosts--unlink-confirmation", "Confirm unlink"],
  ["preferences-linked-hosts--revoke-confirmation", "Confirm revoke"],
  ["preferences-settings--reset-confirmation", "Reset settings"],
  ["preferences-settings--backup-confirmation", "Restore to new profile"],
  ["preferences-context-unifier--stop-confirmation", "Confirm stop"],
  ["workspace-agent-management--remove-account-confirmation", "Remove account"],
]);

const phoneControls = new Set([
  "workspace-files-and-changes--html-link",
  "chat-reply-suggestions--retry",
  "chat-plan-review--add-comment",
  "chat-plan-review--recover-comment",
  "chat-plan-review--changed-plan",
  "workspace-client--edit-approval",
  "workspace-client--incomplete-approval",
  "workspace-client--optional-choices",
  "workspace-personal-apps--phone-restore",
  "workspace-personal-apps--phone-gallery",
  "workspace-personal-apps--phone-review",
  "workspace-home--phone-home",
  "workspace-home--phone-customize",
  "workspace-client--phone-approval",
  "workspace-client--steering-on-phone",
  "workspace-client--narrow-model",
  "workspace-client--narrow-coding-scores",
  "workspace-agent-management--accounts-phone",
  "workspace-client--phone-mixed-directions",
  "preferences-settings--project-display-rejected",
  "workspace-files-and-changes--edit-file",
  "workspace-client--empty-phone",
  "workspace-client--phone-project-menu",
  "workspace-whiteboard--on-phone",
  "workspace-whiteboard--read-only-board",
  "workspace-client--unsupported-attachment",
  "workspace-client--phone-usage-limit",
  "workspace-client--phone-uncertain-delivery",
  "workspace-client--more-suggestions",
  "workspace-files-and-changes--phone-diff",
  "workspace-agent-failures--phone-sign-in-required",
  "workspace-agent-failures--phone-archived",
  "workspace-agent-failures--phone-approval-mode",
]);

export function checkPhoneLayout(id: string, phone: boolean) {
  if (id.startsWith("workspace-phone--") || phoneControls.has(id))
    assert.ok(phone, id + " requires the phone tag");
}

const welcome = [
  "toBeVisible",
  "toHaveAccessibleName",
  "toBe",
  "toBeNull",
  "toBeVisible",
  "toHaveAttribute",
  "toBe",
  "toBeCloseTo",
  "toBeCloseTo",
  "toBeVisible",
  "toHaveAttribute",
  "toBeVisible",
  "toBeCloseTo",
  "toBeCloseTo",
  "toBeCloseTo",
  "toBeCloseTo",
  "toBeVisible",
  "toBeCloseTo",
  "toBeCloseTo",
];

const required = new Map<string, string[]>([
  [
    "workspace-files-and-changes--html-link",
    [
      "toBeEnabled",
      "click",
      "toHaveTextContent",
      "click",
      "click",
      "toHaveBeenCalledOnce",
      "click",
      "toBeVisible",
    ],
  ],
  [
    "workspace-project-actions--run-project",
    [
      "toBeDisabled",
      "click",
      "toHaveValue",
      "type",
      "click",
      "toHaveTextContent",
      "toHaveBeenCalledTimes",
    ],
  ],
  [
    "workspace-files-and-changes--preview-file",
    [
      "toHaveBeenCalledWith",
      "toBeDisabled",
      "click",
      "toBeVisible",
      "toBeNull",
      "click",
      "toHaveTextContent",
      "toHaveBeenLastCalledWith",
      "click",
      "toHaveTextContent",
      "toBeNull",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeNull",
      "click",
      "toHaveTextContent",
      "toHaveBeenLastCalledWith",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "click",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
    ],
  ],
  [
    "workspace-client--streamed-browser",
    [
      "click",
      "toHaveBeenCalledTimes",
      "click",
      "click",
      "toHaveBeenCalledWith",
      "toBeDisabled",
      "click",
      "toHaveBeenCalledTimes",
      "toHaveBeenCalledTimes",
      "click",
      "toBeEnabled",
      "toHaveBeenCalledTimes",
      "toBeVisible",
      "toHaveBeenCalledWith",
      "toBeNull",
    ],
  ],
  [
    "workspace-browser--blank",
    [
      "type",
      "toHaveBeenCalledWith",
      "clear",
      "keyboard",
      "toHaveAttribute",
      "toHaveFocus",
      "keyboard",
      "toHaveValue",
      "toHaveFocus",
      "toBeDisabled",
    ],
  ],
  [
    "workspace-browser--offline-preview",
    [
      "toHaveBeenCalledWith",
      "click",
      "toHaveValue",
      "toBeDisabled",
      "toHaveTextContent",
      "toBeNull",
      "click",
      "toBeDisabled",
    ],
  ],
  [
    "workspace-client--pending-session-setup",
    ["click", "toBeVisible", "toBeNull", "click", "toHaveValue"],
  ],
  [
    "workspace-client--saved-sessions",
    [
      "toHaveTextContent",
      "toHaveTextContent",
      "toHaveAttribute",
      "toBeNull",
      "toHaveAttribute",
      "click",
    ],
  ],
  [
    "workspace-client--stopping",
    ["toBeVisible", "toBeEnabled", "toBeNull", "click", "toHaveBeenCalledExactlyOnceWith"],
  ],
  [
    "workspace-agent-failures--phone-sign-in-required",
    ["toBeVisible", "toBeNull", "toBeVisible", "toBeVisible", "toBeNull", "toBeEnabled"],
  ],
  [
    "workspace-agent-failures--sign-in-required",
    ["toHaveTextContent", "click", "toBeVisible", "toBeNull", "click", "toBeNull", "toBeVisible"],
  ],
  [
    "workspace-agent-failures--signed-in-with-queue",
    ["click", "toBeEnabled", "toHaveBeenCalledWith"],
  ],
  [
    "workspace-agent-failures--outdated-agent",
    ["toHaveTextContent", "toBeEnabled", "click", "toBeVisible", "toHaveAttribute"],
  ],
  [
    "workspace-agent-failures--setup-problem",
    ["toHaveTextContent", "toBeNull", "toBeNull", "toBeEnabled"],
  ],
  ["workspace-agent-failures--retry-hides-the-old-reason", ["toBeNull", "toBeVisible"]],
  [
    "workspace-agent-failures--archived",
    ["toBeVisible", "toBeNull", "toBeNull", "click", "toHaveBeenCalledExactlyOnceWith"],
  ],
  ["workspace-agent-failures--paired-archived", ["toBeEnabled", "toBeNull"]],
  ["workspace-agent-failures--approval-mode-changed", ["toBeVisible", "click", "toBeVisible"]],
  ["workspace-agent-failures--refused-clear", ["click", "toHaveBeenCalledWith"]],
  [
    "workspace-home--paused-automation",
    ["toHaveTextContent", "click", "toEqual", "toHaveBeenCalled", "toBeVisible"],
  ],
  ["workspace-scheduled-tasks--waiting-for-slot", ["toBeVisible", "toBeVisible", "toBeEnabled"]],
  ["workspace-scheduled-tasks--waiting-for-agent", ["toBeVisible", "toBeNull"]],
  [
    "workspace-scheduled-tasks--project-defaults",
    [
      "toHaveTextContent",
      "selectOptions",
      "toBeEnabled",
      "toBeDisabled",
      "toHaveValue",
      "toBeDisabled",
      "toHaveBeenCalled",
      "toHaveValue",
      "toBeEnabled",
    ],
  ],
  [
    "workspace-phone--thread-list",
    [
      "toHaveValue",
      "toBeInTheDocument",
      "toHaveValue",
      "selectOptions",
      "toHaveBeenCalledExactlyOnceWith",
    ],
  ],
  [
    "workspace-workflows--waiting-for-place",
    ["toBeVisible", "toHaveStyle", "toBeEnabled", "toBeVisible", "toBeNull", "toBeVisible"],
  ],
  ["workspace-workflows--waiting-for-agent", ["toBeVisible", "toBeVisible", "toBeNull"]],
  [
    "workspace-client--queued-workflow",
    ["toHaveTextContent", "click", "toBeVisible", "toHaveTextContent"],
  ],
  [
    "workspace-workflows--paused-trigger",
    [
      "toHaveTextContent",
      "toBeNull",
      "click",
      "toHaveBeenLastCalledWith",
      "click",
      "toHaveBeenLastCalledWith",
    ],
  ],
  ["workspace-workflows--paused-one-time-run", ["toBeNull", "toBeEnabled", "toBeEnabled"]],
  [
    "workspace-project-actions--unattended-runs-need-review",
    [
      "toBeVisible",
      "toBeNull",
      "toBeEnabled",
      "click",
      "toBeEnabled",
      "click",
      "toHaveBeenLastCalledWith",
    ],
  ],
  [
    "workspace-project-actions--unattended-action-missing",
    ["toBeVisible", "toBeVisible", "toHaveLength", "click", "toHaveBeenLastCalledWith"],
  ],
  [
    "workspace-project-actions--allow-unattended-runs",
    [
      "toBeNull",
      "click",
      "click",
      "toHaveBeenCalledTimes",
      "toBeVisible",
      "click",
      "toBeNull",
      "click",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeVisible",
      "click",
      "toHaveBeenLastCalledWith",
    ],
  ],
  [
    "workspace-project-actions--broken-configuration",
    [
      "toHaveTextContent",
      "toBeEnabled",
      "toBeEnabled",
      "click",
      "toBeVisible",
      "click",
      "toBeVisible",
    ],
  ],
  [
    "workspace-project-actions--broken-setup-hook",
    ["toHaveTextContent", "toBeEnabled", "toHaveBeenCalled"],
  ],
  [
    "workspace-client--thread-menu",
    [
      "click",
      "toBeEnabled",
      "toHaveAttribute",
      "toHaveFocus",
      "click",
      "toBeNull",
      "click",
      "click",
      "toHaveTextContent",
      "toBeDisabled",
      "click",
      "toBeVisible",
      "click",
      "toHaveBeenCalledWith",
      "toHaveTextContent",
      "toBeDisabled",
      "click",
      "click",
      "toBeVisible",
    ],
  ],
  ["preferences-phones--already-revoked", ["click", "click", "toHaveTextContent", "toBeNull"]],
  [
    "preferences-linked-hosts--already-revoked",
    ["click", "click", "toHaveTextContent", "toBeNull"],
  ],
  [
    "workspace-client--application",
    [
      "toBeNull",
      "toHaveValue",
      "toHaveValue",
      "toHaveAttribute",
      "toHaveAttribute",
      "toBeInTheDocument",
      "toHaveValue",
      "toHaveBeenCalled",
      "toHaveBeenCalled",
      "toHaveBeenCalled",
      "toBeEnabled",
      "toBeDisabled",
      "toHaveTextContent",
      "toBeEmptyDOMElement",
      "toHaveBeenCalled",
      "toHaveFocus",
      "toHaveTextContent",
      "toBeEmptyDOMElement",
      "toHaveBeenCalled",
    ],
  ],
  [
    "chat-reply-suggestions--review",
    [
      "click",
      "toHaveValue",
      "toBeDisabled",
      "toHaveTextContent",
      "toBeEnabled",
      "toHaveTextContent",
      "toBeDisabled",
      "toHaveFocus",
      "toHaveAttribute",
      "selectOptions",
      "toHaveValue",
      "toBeChecked",
      "toHaveBeenCalled",
    ],
  ],
  ["chat-reply-suggestions--pending", ["click", "toHaveFocus", "toBeDisabled"]],
  ["chat-reply-suggestions--retry", ["click", "toHaveTextContent", "toBeEnabled", "toHaveValue"]],
  [
    "chat-plan-review--recover-comment",
    ["click", "toHaveAttribute", "click", "click", "toHaveValue", "toBeEnabled"],
  ],
  [
    "chat-plan-review--added",
    [
      "click",
      "toHaveTextContent",
      "toHaveBeenCalled",
      "toBeDisabled",
      "toBeNull",
      "toHaveBeenCalled",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeNull",
      "toBeNull",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
    ],
  ],
  [
    "chat-plan-review--changed-plan",
    ["click", "toBeDisabled", "toHaveFocus", "toHaveTextContent", "toHaveBeenCalled"],
  ],
  ["chat-plan-review--retry", ["click", "toHaveTextContent", "toBeEnabled", "toBeVisible"]],
  [
    "chat-plan-review--lost-reply",
    [
      "click",
      "toHaveBeenCalledTimes",
      "toHaveTextContent",
      "click",
      "toHaveBeenLastCalledWith",
      "toHaveBeenCalledTimes",
      "toHaveBeenLastCalledWith",
      "toHaveValue",
    ],
  ],
  [
    "workspace-client--edit-approval",
    [
      "toBeVisible",
      "toBeVisible",
      "toBeNull",
      "click",
      "toBeVisible",
      "click",
      "toHaveTextContent",
      "toBeVisible",
    ],
  ],
  [
    "workspace-client--plan-approval",
    [
      "toBeVisible",
      "toBeVisible",
      "toBeNull",
      "toBeVisible",
      "toHaveLength",
      "click",
      "toHaveBeenCalledWith",
      "toBeNull",
      "toBeVisible",
    ],
  ],
  [
    "workspace-client--incomplete-approval",
    ["toBeNull", "toBeEnabled", "toBeVisible", "toBeDisabled"],
  ],
  [
    "workspace-client--optional-choices",
    [
      "click",
      "toHaveTextContent",
      "toHaveBeenCalled",
      "click",
      "click",
      "click",
      "toBeVisible",
      "toBeEnabled",
      "toHaveBeenCalled",
      "click",
      "toBeNull",
      "click",
      "toHaveBeenCalledWith",
    ],
  ],
  [
    "chat-message--remote-thread",
    [
      "toBeVisible",
      "toBeNull",
      "toBeVisible",
      "toHaveLength",
      "toBeNull",
      "toBeNull",
      "click",
      "toHaveBeenCalledWith",
    ],
  ],
  [
    "hosts-remote-thread--computer",
    ["toBeDisabled", "toBeDisabled", "toBeNull", "selectOptions", "type", "toBeEnabled"],
  ],
  [
    "hosts-remote-thread--requirements",
    [
      "selectOptions",
      "selectOptions",
      "type",
      "click",
      "toHaveBeenCalledWith",
      "toHaveTextContent",
    ],
  ],
  [
    "hosts-remote-thread--started",
    ["selectOptions", "type", "click", "toHaveBeenCalledWith", "toBeEnabled", "toBeVisible"],
  ],
  [
    "hosts-switcher--active-host",
    [
      "toHaveValue",
      "toBeVisible",
      "toBeDisabled",
      "click",
      "toBeVisible",
      "toHaveValue",
      "toHaveValue",
      "click",
      "toBeVisible",
    ],
  ],
  [
    "hosts-switcher--view-only",
    ["toBeDisabled", "toBeNull", "click", "click", "toBeNull", "toBeVisible"],
  ],
  [
    "preferences-linked-hosts--control-invitation",
    ["click", "click", "toHaveBeenLastCalledWith", "toBeEnabled", "toBeVisible"],
  ],
  [
    "preferences-linked-hosts--link",
    [
      "toBeDisabled",
      "type",
      "click",
      "toHaveBeenLastCalledWith",
      "type",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeVisible",
      "toHaveValue",
      "toBeNull",
    ],
  ],
  [
    "preferences-linked-hosts--remove-access",
    [
      "click",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeNull",
      "toBeVisible",
      "click",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeNull",
    ],
  ],
  [
    "workspace-phone--linked-computers",
    ["click", "toBeVisible", "type", "toBeNull", "toBeVisible", "clear", "toBeVisible"],
  ],
  [
    "workspace-navigation--linked-inbox",
    [
      "click",
      "toHaveTextContent",
      "toHaveTextContent",
      "toBeVisible",
      "toHaveTextContent",
      "toHaveTextContent",
      "toBeNull",
    ],
  ],
  [
    "workspace-navigation--linked-computers",
    [
      "toHaveTextContent",
      "click",
      "toHaveBeenCalled",
      "toBeVisible",
      "click",
      "toBeVisible",
      "toBeVisible",
    ],
  ],
  [
    "workspace-thread-details--empty",
    ["click", "toHaveBeenCalledExactlyOnceWith", "toHaveBeenCalled", "toBe", "toBe", "toHaveFocus"],
  ],
  [
    "workspace-prompt-tools--pull-title-search",
    [
      "toHaveFocus",
      "toHaveBeenLastCalledWith",
      "toHaveAttribute",
      "toHaveLength",
      "toHaveValue",
      "toHaveFocus",
    ],
  ],
  [
    "workspace-github--discussion-lines",
    ["click", "toBeDisabled", "type", "toHaveValue", "toBeEnabled"],
  ],
  [
    "workspace-project-actions--waiting-for-benchmark",
    ["toHaveTextContent", "click", "toHaveAttribute", "toBeVisible", "toBeVisible", "toHaveFocus"],
  ],
  [
    "workspace-project-actions--preview-unavailable",
    ["toHaveTextContent", "toHaveTextContent", "toContain"],
  ],
  [
    "workspace-project-actions--run-reviewed",
    [
      "click",
      "toHaveBeenLastCalledWith",
      "selectOptions",
      "selectOptions",
      "click",
      "toHaveBeenCalledOnce",
      "toHaveBeenLastCalledWith",
    ],
  ],
  [
    "workspace-github--live-checks",
    [
      "click",
      "click",
      "toBeVisible",
      "toBeVisible",
      "click",
      "toBeVisible",
      "toBeVisible",
      "toBeVisible",
      "toBeVisible",
      "toBeVisible",
      "click",
      "toBeVisible",
      "toBeVisible",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeNull",
      "click",
      "toBeNull",
      "selectOptions",
      "click",
      "toBeEnabled",
      "toBeNull",
      "toHaveAttribute",
      "toHaveAttribute",
      "toBeNull",
      "toHaveValue",
      "toHaveValue",
      "click",
      "click",
      "toHaveBeenLastCalledWith",
      "toHaveValue",
      "toBeNull",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeNull",
      "toHaveValue",
      "type",
      "click",
      "click",
      "toHaveTextContent",
      "toBeVisible",
      "toHaveValue",
      "toBeNull",
    ],
  ],
  ["workspace-github--resolved-discussion", ["click", "toBeVisible", "click", "toBeNull"]],
  ["workspace-client--manual-task", ["click", "toBeEnabled", "toBeDisabled", "toBeVisible"]],
  [
    "workspace-client--manual-task-recovery",
    [
      "click",
      "click",
      "toHaveTextContent",
      "click",
      "toHaveTextContent",
      "toBeEnabled",
      "click",
      "toBeEnabled",
      "toBeNull",
    ],
  ],
  [
    "workspace-client--project-activity-board",
    [
      "toBeVisible",
      "toBeVisible",
      "click",
      "toBeEnabled",
      "toBeEnabled",
      "toBeNull",
      "click",
      "toBeVisible",
      "click",
      "toBeNull",
      "click",
      "toBeVisible",
      "toBeVisible",
    ],
  ],
  [
    "workspace-client--project-activity-timeline",
    [
      "click",
      "click",
      "toBeVisible",
      "click",
      "type",
      "click",
      "toBeVisible",
      "toHaveBeenCalledWith",
    ],
  ],
  [
    "workspace-client--project-dependencies",
    [
      "click",
      "toBeVisible",
      "click",
      "click",
      "toBeVisible",
      "toHaveBeenCalledWith",
      "toBeEnabled",
    ],
  ],
  [
    "workspace-prompt-tools--exact-pull-request",
    ["type", "toHaveAttribute", "toHaveBeenLastCalledWith", "toHaveValue", "toHaveLength"],
  ],
  [
    "workspace-github--failure-trends",
    ["click", "toBeVisible", "toHaveBeenLastCalledWith", "toBeVisible", "click", "toHaveAttribute"],
  ],
  [
    "workspace-github--run-history",
    [
      "click",
      "click",
      "toBeVisible",
      "toHaveTextContent",
      "toHaveAttribute",
      "toBeVisible",
      "toBeVisible",
      "toBeVisible",
      "toHaveBeenLastCalledWith",
    ],
  ],
  [
    "preferences-usage--missing-reports",
    [
      "toHaveAttribute",
      "toHaveAttribute",
      "toHaveAttribute",
      "toBeVisible",
      "toBeCloseTo",
      "toBeCloseTo",
    ],
  ],
  [
    "workspace-client--phone-approval",
    ["toHaveTextContent", "toBeLessThanOrEqual", "click", "toHaveBeenCalledWith"],
  ],
  [
    "workspace-client--waiting-for-approval",
    ["toContainElement", "toHaveTextContent", "click", "toHaveBeenCalledExactlyOnceWith"],
  ],
  [
    "workspace-client--narrow-model",
    ["toBeVisible", "toBeVisible", "toBeCloseTo", "toBeLessThanOrEqual"],
  ],
  [
    "workspace-client--long-subagent-history",
    [
      "toHaveLength",
      "toHaveTextContent",
      "toHaveTextContent",
      "toHaveTextContent",
      "toHaveTextContent",
    ],
  ],
  [
    "workspace-client--narrow-account-header",
    ["toBeVisible", "toHaveTextContent", "toHaveAttribute", "toBeLessThanOrEqual"],
  ],
  ["workspace-client--account-header", ["toBeVisible", "toHaveTextContent"]],
  [
    "workspace-phone--account-header",
    [
      "toBeVisible",
      "toHaveTextContent",
      "toHaveFocus",
      "click",
      "toBeNull",
      "click",
      "toHaveTextContent",
      "toBeVisible",
      "toHaveFocus",
    ],
  ],
  [
    "workspace-navigation--switch-search-by-keyboard",
    ["toHaveFocus", "toHaveAttribute", "toHaveFocus", "toHaveBeenCalled", "toHaveBeenCalled"],
  ],
  ["workspace-navigation--previous-folder-result", ["toBeVisible", "toBeNull", "toHaveBeenCalled"]],
  [
    "workspace-client--delegated-tasks",
    [
      "toBeVisible",
      "toBeVisible",
      "toBeEnabled",
      "toBeVisible",
      "toBeNull",
      "toHaveTextContent",
      "toBeNull",
      "click",
      "toHaveBeenCalledWith",
    ],
  ],
  ["workspace-client--unavailable-tasks", ["toBeDisabled", "toHaveTextContent", "toBeNull"]],
  [
    "workspace-files-and-changes--edit-diff-comment",
    ["toHaveValue", "toHaveAttribute", "toBeVisible", "toBeNull"],
  ],
  [
    "workspace-client--replace-file",
    ["toHaveTextContent", "click", "toHaveBeenCalledExactlyOnceWith"],
  ],
  [
    "workspace-files-and-changes--stale-diff-comment",
    ["click", "toHaveTextContent", "toHaveBeenCalled"],
  ],
  [
    "workspace-navigation--project-messages",
    [
      "click",
      "toHaveFocus",
      "toHaveTextContent",
      "toHaveBeenCalledWith",
      "toHaveBeenCalledExactlyOnceWith",
    ],
  ],
  [
    "workspace-navigation--open-project-retry",
    ["toHaveBeenCalledExactlyOnceWith", "toHaveTextContent", "toHaveValue", "toBeEnabled"],
  ],
  ["workspace-navigation--message-search-failed", ["click", "toBeVisible", "toBeNull"]],
  [
    "workspace-navigation--whiteboard-request",
    ["click", "toHaveTextContent", "toHaveTextContent", "toBeNull", "toBeVisible"],
  ],
  [
    "workspace-navigation--attention-inbox",
    [
      "click",
      "toHaveAttribute",
      "toHaveLength",
      "toBeNull",
      "toHaveTextContent",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
    ],
  ],
  [
    "workspace-home--answered-elsewhere",
    [
      "toHaveTextContent",
      "click",
      "toBeUndefined",
      "click",
      "toHaveBeenCalled",
      "toHaveLength",
      "toHaveTextContent",
    ],
  ],
  [
    "workspace-home--prompt-in-project",
    [
      "toHaveDisplayValue",
      "selectOptions",
      "type",
      "type",
      "toHaveBeenCalled",
      "toBeDisabled",
      "toHaveTextContent",
      "toHaveValue",
      "selectOptions",
      "toBeNull",
      "selectOptions",
      "toHaveBeenCalled",
      "type",
      "toEqual",
      "toHaveValue",
    ],
  ],
  [
    "workspace-home--saved-layout",
    ["click", "keyboard", "toHaveFocus", "toHaveBeenCalled", "click", "toEqual", "toHaveFocus"],
  ],
  [
    "workspace-home--projects",
    [
      "click",
      "click",
      "type",
      "toBeVisible",
      "toHaveDisplayValue",
      "click",
      "toHaveBeenLastCalledWith",
    ],
  ],
  [
    "workspace-home--phone-home",
    [
      "toHaveBeenLastCalledWith",
      "type",
      "toHaveValue",
      "toHaveDisplayValue",
      "click",
      "toHaveBeenLastCalledWith",
      "toHaveValue",
    ],
  ],
  [
    "workspace-home--layout-rejected",
    [
      "toBeDisabled",
      "keyboard",
      "toBeDisabled",
      "click",
      "click",
      "toBeDisabled",
      "click",
      "click",
      "toHaveTextContent",
      "toBeEnabled",
      "toBeEnabled",
    ],
  ],
  ["workspace-personal-apps--builder-unavailable", ["toBeVisible", "toBeNull", "toBeEnabled"]],
  [
    "workspace-personal-apps--builder-failure",
    ["click", "type", "click", "toHaveTextContent", "toHaveValue", "toBeNull"],
  ],
  [
    "workspace-personal-apps--phone-restore",
    ["click", "click", "toBeVisible", "toBeEnabled", "toBeEnabled"],
  ],
  [
    "workspace-personal-apps--builder-preview",
    ["click", "type", "click", "toBeVisible", "toBeVisible", "toBeEnabled", "toBeNull"],
  ],
  ["workspace-personal-apps--edit-design", ["click", "type", "toBeVisible", "toBeEnabled"]],
  ["workspace-personal-apps--recover-design", ["click", "click", "toBeVisible", "toBeEnabled"]],
  [
    "workspace-personal-apps--selected-message",
    ["toBeVisible", "selectOptions", "click", "toHaveBeenLastCalledWith"],
  ],
  [
    "workspace-personal-apps--phone-review",
    ["toHaveTextContent", "toBeNull", "toBeEnabled", "toBeEnabled"],
  ],
  [
    "workspace-personal-apps--publish-pending",
    ["click", "click", "toHaveBeenLastCalledWith", "toBeDisabled"],
  ],
  [
    "workspace-personal-apps--rejected-edit",
    [
      "click",
      "click",
      "type",
      "toHaveTextContent",
      "toHaveTextContent",
      "toBeDisabled",
      "toHaveValue",
      "click",
      "toBeEnabled",
      "click",
      "toHaveTextContent",
      "toHaveValue",
    ],
  ],
  ["workspace-personal-apps--read-only", ["toBeVisible", "toBeNull", "toBeNull", "toBeNull"]],
  ["workspace-home--turned-off", ["toBeNull", "click", "toHaveLength", "toBeVisible"]],
  [
    "workspace-home--another-host",
    ["toBeNull", "click", "click", "type", "toBeNull", "toEqual", "toHaveBeenCalled"],
  ],
  [
    "workspace-phone--attention-inbox",
    [
      "click",
      "toBeNull",
      "click",
      "toBeNull",
      "toBeVisible",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "click",
      "toHaveAttribute",
    ],
  ],
  [
    "workspace-phone--organized-threads",
    [
      "click",
      "toHaveTextContent",
      "toBeVisible",
      "toHaveTextContent",
      "toHaveTextContent",
      "toHaveBeenCalled",
    ],
  ],
  [
    "workspace-client--linked-resources",
    ["click", "toBeVisible", "toHaveBeenCalledWith", "toBeNull", "toBeVisible", "toBeVisible"],
  ],
  [
    "workspace-client--usage-limit",
    ["toHaveTextContent", "click", "toHaveBeenCalledWith", "toBeEnabled"],
  ],
  ["workspace-client--scheduled-resume", ["click", "toHaveBeenCalledWith"]],
  [
    "workspace-client--coding-scores",
    [
      "click",
      "toEqual",
      "toBeNull",
      "click",
      "toEqual",
      "toHaveAttribute",
      "toHaveTextContent",
      "keyboard",
      "toEqual",
      "keyboard",
      "toEqual",
      "click",
      "toHaveBeenLastCalledWith",
      "click",
      "toHaveBeenLastCalledWith",
      "toEqual",
    ],
  ],
  [
    "workspace-client--missing-coding-scores",
    ["click", "click", "toEqual", "toHaveTextContent", "toHaveAttribute"],
  ],
  [
    "workspace-client--comparable-models",
    ["click", "toHaveTextContent", "toHaveTextContent", "click", "toEqual", "click", "toEqual"],
  ],
  [
    "workspace-client--phone-usage-limit",
    ["toBeNull", "toBeNull", "click", "toHaveBeenCalledWith"],
  ],
  [
    "workspace-client--long-code-match",
    ["toHaveTextContent", "toBeNull", "toBeGreaterThan", "toBeEnabled"],
  ],
  [
    "workspace-client--survey-diagram",
    [
      "toBeVisible",
      "keyboard",
      "toHaveTextContent",
      "toHaveAttribute",
      "keyboard",
      "toHaveFocus",
      "keyboard",
      "toBeVisible",
      "toHaveFocus",
      "keyboard",
      "toBeVisible",
    ],
  ],
  ["workspace-client--large-draft", ["toHaveValue", "toBeNull", "toBeEnabled"]],
  [
    "workspace-client--narrow-tools",
    ["click", "toBeGreaterThanOrEqual", "click", "toBeVisible", "toBeVisible"],
  ],
  [
    "workspace-client--restore-file-tab",
    [
      "click",
      "toHaveAttribute",
      "click",
      "toHaveAttribute",
      "click",
      "toBeNull",
      "click",
      "toBeEnabled",
      "click",
      "click",
      "toHaveAttribute",
    ],
  ],
  [
    "workspace-client--long-queue",
    [
      "toBeVisible",
      "toBeNull",
      "click",
      "toHaveFocus",
      "toHaveValue",
      "click",
      "click",
      "toBeVisible",
      "click",
      "toBeNull",
    ],
  ],
  [
    "preferences-settings--search-settings",
    ["type", "toBeVisible", "clear", "type", "toBeVisible", "toBeNull", "toBeVisible"],
  ],
  [
    "workspace-client--project-file-switch",
    [
      "click",
      "toBeVisible",
      "toHaveTextContent",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeNull",
      "toBeNull",
      "toBeEnabled",
    ],
  ],
  [
    "preferences-phones--revoke-offline",
    [
      "toBeVisible",
      "toBeNull",
      "click",
      "click",
      "toHaveBeenLastCalledWith",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeNull",
      "toBeVisible",
      "toBeEnabled",
    ],
  ],
  [
    "workspace-client--paired-workspace",
    [
      "toBeVisible",
      "toBeNull",
      "click",
      "click",
      "toHaveBeenCalled",
      "click",
      "toBeEnabled",
      "toBeNull",
    ],
  ],
  [
    "workspace-client--disconnect-workspace-failed",
    ["toHaveTextContent", "toBeEnabled", "toHaveBeenCalledOnce", "click", "toBeNull"],
  ],
  [
    "workspace-files-and-changes--save-file",
    ["click", "click", "toHaveBeenCalledExactlyOnceWith", "toHaveTextContent", "toHaveTextContent"],
  ],
  [
    "workspace-files-and-changes--stale-file",
    ["click", "click", "toHaveTextContent", "toHaveTextContent", "toBeEnabled"],
  ],
  [
    "workspace-client--steering-rejected",
    [
      "click",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeDisabled",
      "toHaveTextContent",
      "toHaveValue",
    ],
  ],
  [
    "workspace-files-and-changes--discard-review",
    ["toBeEnabled", "click", "toBeVisible", "toBeEnabled"],
  ],
  ["workspace-files-and-changes--create-file", ["click", "toBeDisabled", "type", "toBeEnabled"]],
  ["workspace-files-and-changes--read-only-encoding", ["toBeVisible", "toBeNull"]],
  ["workspace-repository--review-merge", ["click", "click", "toBeVisible", "toBeEnabled"]],
  [
    "workspace-repository--staged-markers",
    ["click", "toHaveTextContent", "click", "toBeEnabled", "click", "toBeNull"],
  ],
  [
    "workspace-repository--phone-rebase",
    ["click", "click", "toBeEnabled", "toBeVisible", "toBeNull"],
  ],
  ["workspace-repository--conflict", ["click", "toBeVisible", "toBeEnabled", "toBeDisabled"]],
  ["workspace-repository--fast-forward", ["click", "toBeVisible", "toBeEnabled"]],
  ...Array.from(confirmations.keys(), (id): [string, string[]] => [id, ["click", "toBeEnabled"]]),
  [
    "workspace-agent-accounts--incompatible-update",
    ["toBeVisible", "toBeNull", "click", "toBeVisible"],
  ],
  [
    "workspace-agent-accounts--preview-warning",
    ["toBeVisible", "toBeDisabled", "toHaveBeenCalled"],
  ],
  [
    "workspace-agent-accounts--preview-accepted",
    ["click", "click", "toHaveBeenCalledExactlyOnceWith", "toBeChecked"],
  ],
  [
    "workspace-agent-management--accounts",
    ["toBeVisible", "toBeNull", "toHaveBeenCalled", "click", "toHaveBeenCalledWith", "toBeVisible"],
  ],
  [
    "workspace-agent-management--add-account",
    ["toBeDisabled", "click", "toHaveBeenLastCalledWith", "toHaveTextContent", "toBeEnabled"],
  ],
  [
    "workspace-agent-management--remove-account",
    ["click", "click", "toHaveBeenCalledWith", "toHaveTextContent", "toBeChecked"],
  ],
  ["workspace-agent-management--same-sign-in", ["toBeVisible", "toBeVisible", "toBeEnabled"]],
  [
    "workspace-browser--compare-screenshots",
    ["toBeVisible", "toHaveAttribute", "toHaveBeenCalled"],
  ],
  [
    "workspace-browser--phone-comparison",
    [
      "click",
      "keyboard",
      "toBeVisible",
      "click",
      "toHaveFocus",
      "toHaveBeenCalled",
      "click",
      "toBeVisible",
      "click",
      "toBeNull",
      "toBeVisible",
    ],
  ],
  [
    "workspace-browser--comparison-retry",
    ["toHaveTextContent", "toHaveTextContent", "toHaveBeenCalledExactlyOnceWith"],
  ],
  ["workspace-browser--comparison-limit", ["toHaveTextContent", "toHaveBeenCalled"]],
  ["workspace-browser--comparison-pending", ["toBeDisabled", "toBeEnabled", "toBeDisabled"]],
  [
    "workspace-browser--comparison-rejected",
    [
      "keyboard",
      "toBeEnabled",
      "toHaveBeenCalled",
      "toHaveTextContent",
      "toBeEnabled",
      "toHaveBeenCalledTimes",
    ],
  ],
  [
    "workspace-browser--page-zoom",
    ["toHaveTextContent", "toHaveBeenCalledWith", "toHaveAttribute"],
  ],
  [
    "workspace-browser--loading",
    [
      "toBeVisible",
      "toBeDisabled",
      "click",
      "toHaveTextContent",
      "click",
      "toHaveTextContent",
      "toHaveTextContent",
      "click",
      "toHaveFocus",
      "toHaveAttribute",
      "keyboard",
      "toHaveBeenCalledWith",
      "toHaveFocus",
      "toHaveTextContent",
      "click",
      "toHaveBeenCalledWith",
      "toBeDisabled",
    ],
  ],
  ["workspace-pinned-phrases--send", ["click", "toHaveBeenCalledExactlyOnceWith"]],
  ["workspace-pinned-phrases--add-to-draft", ["click", "toHaveValue", "toHaveBeenCalled"]],
  ["workspace-icon-picker--keyboard", ["toBe", "toHaveBeenCalledExactlyOnceWith", "toHaveFocus"]],
  ["workspace-pinned-phrases--save-failed", ["click", "toHaveTextContent", "toBeEnabled"]],
  ["workspace-browser--capturing", ["toBeDisabled", "toHaveBeenCalledExactlyOnceWith"]],
  [
    "workspace-browser--screenshot-attached",
    [
      "toHaveFocus",
      "keyboard",
      "toBeVisible",
      "toBeDisabled",
      "type",
      "click",
      "toHaveFocus",
      "click",
      "toHaveFocus",
      "toHaveValue",
      "toHaveBeenCalled",
      "click",
      "toHaveTextContent",
      "toHaveValue",
      "click",
      "toHaveBeenLastCalledWith",
      "toHaveAttribute",
      "toHaveBeenCalledExactlyOnceWith",
      "toHaveAttribute",
    ],
  ],
  ["workspace-browser--capture-failed", ["toHaveTextContent", "toBeEnabled"]],
  [
    "workspace-browser--invalid-address",
    ["toHaveBeenCalledWith", "keyboard", "toHaveValue", "toBeInvalid", "toBeValid", "toBeInvalid"],
  ],
  ["workspace-terminal--search", ["toBeCloseTo", "click", "toBeCloseTo", "click", "toBeCloseTo"]],
  ["workspace-terminal--no-matches", ["toHaveTextContent", "toHaveValue"]],
  ["workspace-terminal--search-closed", ["toBeVisible", "toBeNull", "toHaveFocus"]],
  [
    "preferences-settings--thread-profiler",
    [
      "toHaveAccessibleDescription",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeChecked",
      "toBeChecked",
    ],
  ],
  [
    "workspace-timeline--summary",
    [
      "toHaveAccessibleName",
      "toHaveLength",
      "toBe",
      "toBe",
      "toHaveBeenCalledExactlyOnceWith",
      "click",
      "toHaveBeenCalledWith",
    ],
  ],
  [
    "workspace-timeline--drill-down",
    [
      "toHaveBeenCalledExactlyOnceWith",
      "toBeGreaterThan",
      "toBeCloseTo",
      "toBeCloseTo",
      "click",
      "toHaveBeenLastCalledWith",
      "click",
      "toHaveBeenLastCalledWith",
      "click",
      "toHaveBeenLastCalledWith",
      "click",
      "toHaveTextContent",
      "toHaveBeenCalledTimes",
      "click",
      "toHaveBeenCalledWith",
      "toBeEnabled",
    ],
  ],
  [
    "workspace-timeline--loading",
    ["toHaveTextContent", "toHaveBeenCalledExactlyOnceWith", "toBeNull"],
  ],
  ["workspace-timeline--load-failed", ["toHaveTextContent", "toBeNull", "toBeEnabled"]],
  ["workspace-timeline--retry", ["toHaveTextContent", "click", "toBeVisible", "toBeNull"]],
  ["workspace-timeline--rewound-turn", ["click", "click", "toBeNull", "toHaveBeenLastCalledWith"]],
  [
    "workspace-timeline--reconnect",
    [
      "toHaveBeenCalledTimes",
      "toBeVisible",
      "toBeNull",
      "toHaveBeenCalledTimes",
      "toBeNull",
      "toBeVisible",
    ],
  ],
  [
    "workspace-phone--live-timeline",
    [
      "click",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeVisible",
      "click",
      "toBeGreaterThanOrEqual",
      "toBeCloseTo",
      "toBeEnabled",
    ],
  ],
  [
    "workspace-phone--conversation",
    [
      "toBeNull",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeVisible",
      "toHaveBeenCalledWith",
      "click",
      "click",
      "toHaveBeenCalled",
      "toBeVisible",
    ],
  ],
  ["workspace-phone--disconnect-confirmation", ["toBeVisible", "toBeEnabled"]],
  [
    "workspace-phone--watch-access",
    [
      "toHaveAttribute",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toHaveAttribute",
      "click",
      "toHaveBeenLastCalledWith",
      "toHaveAttribute",
      "toBeVisible",
    ],
  ],
  ["workspace-phone--watch-pending", ["toBeDisabled", "toHaveTextContent", "toHaveAttribute"]],
  [
    "workspace-phone--speaking",
    [
      "toHaveBeenCalledExactlyOnceWith",
      "click",
      "toHaveBeenCalledOnce",
      "toHaveBeenCalledTimes",
      "toHaveBeenLastCalledWith",
      "toBeEnabled",
    ],
  ],
  [
    "workspace-phone--watch-failure",
    ["toHaveTextContent", "toBeNull", "toHaveTextContent", "toHaveAttribute", "toBeEnabled"],
  ],
  [
    "workspace-phone--watch-unavailable",
    ["toHaveTextContent", "toBeDisabled", "toBeDisabled", "toBeDisabled"],
  ],
  [
    "workspace-files-and-changes--review-progress",
    [
      "toHaveBeenCalledTimes",
      "click",
      "click",
      "toBeDisabled",
      "toHaveBeenLastCalledWith",
      "click",
      "toBeVisible",
      "toBeVisible",
      "click",
      "toBeChecked",
      "click",
      "toBeVisible",
      "toBeChecked",
      "toBeVisible",
      "toHaveBeenCalled",
    ],
  ],
  [
    "workspace-files-and-changes--stale-review",
    ["click", "click", "toHaveTextContent", "toBeChecked", "toBeVisible"],
  ],
  [
    "workspace-files-and-changes--phone-diff",
    [
      "toBeDisabled",
      "click",
      "toBeEnabled",
      "toBeNull",
      "click",
      "toBeDisabled",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toHaveBeenLastCalledWith",
    ],
  ],
  ["workspace-phone--disconnect-pending", ["toBeDisabled", "toBeDisabled", "toHaveBeenCalledOnce"]],
  ["workspace-phone--disconnected", ["toHaveValue", "toBeDisabled", "toHaveBeenCalledOnce"]],
  [
    "workspace-phone--disconnect-failed",
    ["toHaveTextContent", "toBeEnabled", "toHaveBeenCalledOnce", "unhover", "toBeNull"],
  ],
  ["workspace-phone--disconnect-retry", ["toHaveBeenCalledOnce", "click", "toHaveBeenCalledTimes"]],
  [
    "workspace-prompt-tools--tidied-speech",
    ["click", "click", "toHaveValue", "type", "toBeNull", "clear", "click", "toHaveValue"],
  ],
  [
    "workspace-prompt-tools--transcript-ready",
    [
      "click",
      "type",
      "toBeVisible",
      "toHaveValue",
      "toBeEnabled",
      "toBeEnabled",
      "click",
      "toHaveFocus",
      "toBeNull",
    ],
  ],
  ["preferences-dictation--speech-text", ["type", "toBe", "toBeChecked", "click", "toBe"]],
  ["preferences-dictation--model-loading", ["hover", "toHaveTextContent", "toHaveTextContent"]],
  [
    "preferences-dictation--switched-off",
    ["toBeChecked", "click", "toBeChecked", "toHaveBeenCalledWith", "toBe"],
  ],
  ["preferences-dictation--download-progress", ["toHaveAttribute", "toBeDisabled"]],
  [
    "preferences-dictation--download-cancelled",
    ["toBeVisible", "click", "toHaveBeenCalledWith", "toBeEnabled"],
  ],
  ["preferences-dictation--download-failed", ["toBeVisible", "toHaveTextContent", "toBeEnabled"]],
  ["preferences-dictation--read-failed", ["toHaveTextContent", "toBeNull"]],
  [
    "preferences-dictation--update-failed",
    ["toHaveBeenCalledWith", "toHaveTextContent", "toHaveValue"],
  ],
  ["preferences-settings--notifications-pending", ["toHaveBeenCalledOnce", "toBeDisabled"]],
  [
    "preferences-settings--notifications-denied",
    ["toHaveBeenCalledOnce", "toHaveTextContent", "toBeEnabled"],
  ],
  [
    "preferences-settings--notifications-error",
    ["toHaveBeenCalledOnce", "toHaveTextContent", "toBeEnabled"],
  ],
  ["preferences-settings--notifications-enabled", ["toHaveBeenCalledOnce", "toHaveAttribute"]],
  [
    "preferences-settings--saved-palette",
    ["click", "toHaveTextContent", "toBeChecked", "click", "toBe", "toBeNull"],
  ],
  [
    "preferences-settings--project-display-saved",
    [
      "toHaveLength",
      "selectOptions",
      "toBeDisabled",
      "type",
      "click",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toHaveValue",
      "toHaveValue",
      "toHaveValue",
      "toBeChecked",
      "toBeDisabled",
    ],
  ],
  [
    "preferences-settings--project-display-cleared",
    [
      "selectOptions",
      "toHaveValue",
      "toBeChecked",
      "clear",
      "click",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toHaveValue",
      "toHaveValue",
      "toBeChecked",
    ],
  ],
  [
    "preferences-settings--project-display-pending",
    ["click", "click", "toHaveBeenCalledExactlyOnceWith", "toBeDisabled", "toBeDisabled"],
  ],
  [
    "preferences-settings--project-display-rejected",
    [
      "type",
      "click",
      "toHaveValue",
      "toHaveBeenCalled",
      "type",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toHaveTextContent",
      "toHaveValue",
      "toBeEnabled",
    ],
  ],
  [
    "preferences-settings--project-display-offline",
    ["toBeChecked", "type", "toBeDisabled", "toBeEnabled", "toHaveBeenCalled"],
  ],
  ["preferences-settings--project-display-empty", ["toBeVisible", "toBeNull"]],
  [
    "workspace-client--empty-project",
    [
      ...welcome,
      "toHaveAttribute",
      "toHaveAccessibleName",
      "toBe",
      "toHaveAccessibleName",
      "toBeDisabled",
      "toBeNull",
      "toBeVisible",
      "toBe",
    ],
  ],
  ["workspace-client--empty-scratch", [...welcome, "toBeNull"]],
  ["workspace-client--empty-phone", [...welcome, "toBeVisible"]],
  [
    "workspace-client--project-choice",
    [
      "click",
      "toHaveLength",
      "toBeNull",
      "keyboard",
      "toHaveFocus",
      "toBeNull",
      "keyboard",
      "toBeChecked",
      "click",
      "toHaveBeenCalled",
      "click",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeEnabled",
    ],
  ],
  [
    "workspace-client--project-choice-failed",
    [
      "click",
      "toBeChecked",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toHaveTextContent",
      "toBeEnabled",
      "toBeVisible",
    ],
  ],
  ["workspace-client--project-choice-offline", ["toBeDisabled"]],
  [
    "workspace-client--phone-project-menu",
    [
      "click",
      "toBeChecked",
      "toBeVisible",
      "toBeVisible",
      "toHaveLength",
      "toBeLessThanOrEqual",
      "toBeGreaterThanOrEqual",
      "toBeLessThanOrEqual",
    ],
  ],
  [
    "workspace-client--attachment-read-failure",
    [
      "upload:1",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeDisabled",
      "toBeDisabled",
      "toHaveTextContent",
      "toBeEnabled",
      "toBeEnabled",
    ],
  ],
  [
    "workspace-client--first-prompt",
    [
      "toHaveAttribute",
      "toBeDisabled",
      "toHaveBeenLastCalledWith",
      "toHaveValue",
      "toBeDisabled",
      "toBeEnabled",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
    ],
  ],
  [
    "parrot-scene--thread-scenes",
    [
      "toHaveLength",
      "toBeVisible",
      "toHaveAttribute",
      "toBe",
      "toBe",
      "toHaveLength",
      "toBeVisible",
      "toBe",
      "toBe",
    ],
  ],
  ["workspace-client--unsupported-attachment", ["paste", "toHaveTextContent", "toHaveValue"]],
  [
    "workspace-client--more-suggestions",
    ["click", "toBeEnabled", "keyboard", "toHaveFocus", "keyboard", "toBeVisible"],
  ],
  [
    "workspace-client--session-controls",
    [
      "toBe",
      "toBeGreaterThanOrEqual",
      "keyboard",
      "toHaveAttribute",
      "toBeVisible",
      "toBeNull",
      "toHaveBeenCalled",
      "toBe",
      "keyboard",
      "toHaveBeenCalledWith",
    ],
  ],
  ["workspace-client--attachment-count-limit", ["upload:8", "toHaveTextContent", "toHaveValue"]],
  ["workspace-client--attachment-size-limit", ["upload:1", "toHaveTextContent", "toHaveValue"]],
  [
    "workspace-navigation--agent-updates",
    ["click", "toHaveBeenCalledWith", "click", "toHaveBeenCalledWith", "click", "toBeEnabled"],
  ],
  ["workspace-navigation--narrow-agent-updates", ["toBeEnabled"]],
  ["workspace-scheduled-tasks--created-by-agent", ["toBeVisible", "toBeEnabled"]],
  ["preferences-linked-hosts--disabled", ["toHaveTextContent", "click", "toHaveTextContent"]],
  [
    "workspace-whiteboard--board-access",
    ["click", "toHaveValue", "selectOptions", "toHaveBeenCalledWith"],
  ],
  [
    "workspace-whiteboard--request-board",
    ["click", "toBeDisabled", "selectOptions", "toBeEnabled"],
  ],
  ["workspace-whiteboard--waiting-for-access", ["click", "toBeVisible", "toBeEnabled", "toBeNull"]],
  ["workspace-whiteboard--owner-offline", ["click", "toBeVisible", "toBeEnabled", "toBeEnabled"]],
  ["workspace-whiteboard--read-only-board", ["click", "toBeVisible", "toBeDisabled", "toBeNull"]],
  [
    "workspace-whiteboard--save-conflict",
    ["click", "toHaveTextContent", "toBeDisabled", "toBeEnabled", "toBeEnabled"],
  ],
  [
    "workspace-whiteboard--keep-private-copy",
    ["click", "toBeVisible", "toHaveLength", "toMatchObject", "toBeNull"],
  ],
  [
    "workspace-whiteboard--save-failed",
    ["click", "toHaveTextContent", "toHaveLength", "click", "toHaveLength", "toBeEnabled"],
  ],
  ["workspace-whiteboard--shared-storage-full", ["toHaveTextContent", "toBeEnabled"]],
  [
    "workspace-whiteboard--unsaved-while-offline",
    ["click", "toHaveTextContent", "toBeEnabled", "toBeEnabled", "toBeDisabled"],
  ],
  [
    "workspace-whiteboard--other-window-unsaved",
    ["click", "keyboard", "toHaveTextContent", "toBeEnabled", "toContain"],
  ],
  [
    "workspace-whiteboard--unsupported-shape",
    ["click", "toHaveTextContent", "toBeEnabled", "toHaveBeenCalledWith", "toBeEnabled"],
  ],
  ["workspace-whiteboard--owner-away", ["click", "toBeVisible", "toBeEnabled", "toBeNull"]],
  [
    "workspace-whiteboard--access-ended",
    ["click", "toHaveTextContent", "toBeDisabled", "click", "toBeEnabled"],
  ],
  ["workspace-whiteboard--access-approved", ["toBeVisible", "toBeVisible", "toBeEnabled"]],
  [
    "workspace-whiteboard--stop-sharing",
    ["click", "toBeVisible", "toHaveBeenCalledWith", "click", "toHaveBeenCalledWith", "toBeNull"],
  ],
  ["workspace-whiteboard--blank", ["toBeVisible", "toBeDisabled", "toBeEnabled"]],
  ["workspace-whiteboard--saved-sketch", ["toBeEnabled", "toBe", "toHaveBeenCalled"]],
  ["workspace-whiteboard--on-phone", ["toBeLessThanOrEqual", "toBeGreaterThanOrEqual"]],
  [
    "workspace-whiteboard--attach-snapshot",
    ["click", "toHaveLength", "toMatchObject", "toContain", "toHaveFocus", "toHaveValue"],
  ],
  ["workspace-whiteboard--attaching", ["click", "toBeDisabled", "toBeEnabled"]],
  [
    "workspace-whiteboard--cancel-attaching",
    ["click", "toHaveBeenCalled", "click", "toBeNull", "toHaveLength"],
  ],
  [
    "workspace-whiteboard--switch-host-while-attaching",
    ["click", "toHaveBeenCalled", "toHaveValue", "toHaveLength", "toHaveBeenCalled", "toBeVisible"],
  ],
  [
    "workspace-whiteboard--attachment-rejected",
    ["click", "toHaveTextContent", "toBeEnabled", "toHaveLength", "toContain"],
  ],
  ["workspace-whiteboard--picture-failed", ["click", "toHaveTextContent", "toBeEnabled"]],
  ["workspace-whiteboard--clear-and-undo", ["click", "toBeNull", "click", "toHaveLength"]],
  ["workspace-whiteboard--changed-elsewhere", ["click", "toHaveTextContent", "toEqual"]],
  ["workspace-whiteboard--open-other-version", ["toHaveTextContent", "click", "toContain"]],
  ["workspace-whiteboard--keep-this-version", ["toHaveTextContent", "click", "toBeNull"]],
  [
    "workspace-whiteboard--storage-full",
    ["toHaveTextContent", "toHaveBeenCalledWith", "toBeEnabled"],
  ],
  ["workspace-whiteboard--picture-refused", ["toHaveTextContent", "toBeNull", "toHaveLength"]],
  ["workspace-whiteboard--message-full", ["click", "toHaveTextContent", "toBeEnabled"]],
  ["workspace-whiteboard--close-without-room", ["toHaveTextContent", "click", "toBeNull"]],
  ["workspace-whiteboard--unsaved-thread", ["toBeVisible"]],
  [
    "chat-message--copied",
    ["toHaveBeenCalledExactlyOnceWith", "toHaveAccessibleName", "toBeVisible"],
  ],
  ["chat-message--copy-reset", ["click", "toHaveAccessibleName", "toBeEnabled", "toBeNull"]],
  [
    "workspace-client--copy-failed",
    ["toHaveBeenCalledExactlyOnceWith", "toHaveTextContent", "toHaveAccessibleName"],
  ],
]);

export function checkStoryInventory(ids: Set<string>) {
  const missing = [...new Set([...required.keys(), ...phoneControls])].filter((id) => !ids.has(id));
  assert.deepEqual(missing, [], "Missing required built states: " + missing.join(", "));
}

const assertions = new Set([
  "toBeVisible",
  "toBeEnabled",
  "toBeDisabled",
  "toBeChecked",
  "toBeInvalid",
  "toBeValid",
  "toBeRequired",
  "toBeInTheDocument",
  "toContainElement",
  "toHaveAccessibleDescription",
  "toHaveAccessibleName",
  "toHaveAttribute",
  "toHaveClass",
  "toHaveDisplayValue",
  "toHaveFocus",
  "toHaveStyle",
  "toHaveTextContent",
  "toHaveValue",
  "toHaveBeenCalled",
  "toHaveBeenCalledExactlyOnceWith",
  "toHaveBeenCalledOnce",
  "toHaveBeenCalledTimes",
  "toHaveBeenCalledWith",
  "toHaveBeenLastCalledWith",
  "toHaveBeenNthCalledWith",
]);

export function checkStoryAssertions(id: string, calls: readonly string[]) {
  assert.ok(
    calls.some((method) => assertions.has(method)),
    id + " needs a successful DOM or action assertion",
  );
  let start = 0;
  for (const method of required.get(id) ?? []) {
    const index = calls.indexOf(method, start);
    assert.notEqual(index, -1, id + " missing successful interaction: " + method);
    start = index + 1;
  }
}

export async function checkStoryResult(page: Page, id: string) {
  const { expect } = await import("@playwright/test");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const alert = page.getByRole("alert");
  const confirm = confirmations.get(id);
  if (confirm) return expect(button(confirm)).toBeEnabled();
  switch (id) {
    case "workspace-prompt-tools--pull-title-search":
      await expect(
        page.getByRole("textbox", { name: "Search open pull requests by title" }),
      ).toHaveValue("keyboard");
      return expect(
        page.getByRole("option", { name: /#72 Restore keyboard shortcuts/ }),
      ).toHaveAttribute("aria-selected", "true");
    case "workspace-github--discussion-lines":
      return expect(page.getByRole("textbox", { name: "Line comment" })).toHaveValue(
        "Can we reuse this result?",
      );
    case "workspace-github--resolved-discussion":
      await expect(page.getByText(/Resolved/)).toBeVisible();
      return expect(button("Review resolution")).toHaveCount(0);
    case "workspace-client--steering-rejected":
      await expect(alert).toHaveText("The agent did not accept this direction.");
      return expect(page.getByRole("textbox", { name: "Direction", exact: true })).toHaveValue(
        "Check only the changed tests.",
      );
    case "workspace-client--manual-task":
      await expect(button("Pending")).toBeDisabled();
      return expect(button("Create draft")).toBeEnabled();
    case "workspace-client--manual-task-recovery":
      await expect(button("Create draft")).toHaveCount(0);
      await expect(alert).toHaveCount(0);
      return expect(button("Continue")).toBeEnabled();
    case "workspace-client--project-activity-board":
      await expect(page.getByRole("button", { name: "Trace impact" })).toBeVisible();
      return expect(
        page.getByRole("region", { name: "Release checks" }).getByText("14%"),
      ).toBeVisible();
    case "workspace-client--project-activity-timeline":
      await expect(page.getByRole("img", { name: "GPU utilization" })).toBeVisible();
      return expect(
        page.getByRole("region", { name: "Release checks" }).getByText("Audit redirects"),
      ).toBeVisible();
    case "workspace-client--project-dependencies":
      await expect(page.getByText(/Blocked by 1/)).toBeVisible();
      return expect(
        page.getByRole("button", { name: /Remove blocker Check route permissions/ }),
      ).toBeEnabled();
    case "workspace-prompt-tools--exact-pull-request":
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        "Review this #42",
      );
      return expect(
        page.getByRole("option", { name: /#42 Restore keyboard shortcuts/ }),
      ).toHaveAttribute("aria-selected", "true");
    case "workspace-github--failure-trends":
      await expect(page.getByText("Failure rate up 50 percentage points")).toBeVisible();
      return expect(page.getByRole("link", { name: /#41 · Attempt 2/ })).toHaveAttribute(
        "href",
        "https://github.com/example/project/actions/runs/41/attempts/2",
      );
    case "workspace-github--run-history":
      await expect(page.getByText("50% pass rate · 1 passed, 1 failed")).toBeVisible();
      return expect(page.getByRole("link", { name: "Open run #41 on GitHub" })).toHaveAttribute(
        "href",
        "https://github.com/example/project/actions/runs/41/attempts/2",
      );
    case "preferences-usage--missing-reports": {
      const slider = page.getByRole("slider");
      await expect(slider).toHaveAttribute("aria-valuetext", /No report/);
      await expect(page.locator(".usage-lines path[stroke]")).toHaveAttribute(
        "d",
        /^M0 100 C[^C]+ 25 0 C[^C]+ 75 [\d.]+$/,
      );
      await expect(page.locator('.usage-lines path[fill^="url"]')).toHaveCount(1);
      await slider.press("ArrowRight");
      const tooltip = page.locator(".usage-cursor output");
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(/, 2$/);
      await slider.press("ArrowLeft");
      await expect(tooltip).toHaveText(/No report$/);
      return slider.blur();
    }
    case "workspace-client--waiting-for-approval":
    case "workspace-client--phone-approval": {
      const approval = page.getByRole("group", { name: "Approval required" });
      await expect(approval.getByRole("status")).toHaveText("Waiting for approval");
      return expect(approval.getByRole("button", { name: "Allow once" })).toBeInViewport({
        ratio: 1,
      });
    }
    case "workspace-client--session-controls":
      await expect(page.locator('[cmdk-item][aria-current="true"] .model-check')).toBeVisible();
      return expect(
        page.getByRole("option", { name: "River 3.0" }).locator(".model-check"),
      ).toHaveCount(0);
    case "workspace-client--coding-scores":
      await expect(
        page.getByRole("button", { name: "Sort by coding score", pressed: true }),
      ).toBeVisible();
      return expect(page.getByRole("option", { name: "Lake 5.0" })).toContainText("No score");
    case "workspace-client--missing-coding-scores":
      return expect(page.getByRole("status")).toContainText("Couldn’t check for new scores");
    case "workspace-files-and-changes--stale-diff-comment":
      return expect(alert).toContainText("This change is out of date");
    case "chat-reply-suggestions--review":
      return expect(button("Start 1 thread")).toBeEnabled();
    case "chat-reply-suggestions--pending":
      return expect(button("Starting…")).toBeDisabled();
    case "chat-reply-suggestions--retry":
      return expect(button("Retry failed")).toBeEnabled();
    case "chat-plan-review--recover-comment":
      await expect(page.getByRole("textbox", { name: /Unfinished comment/ })).toHaveValue(
        "Check the report",
      );
      return expect(button("Discard local copy")).toBeInViewport({ ratio: 1 });
    case "chat-plan-review--changed-plan":
      await expect(page.getByRole("checkbox")).not.toBeChecked();
      return expect(button("Add to draft")).toBeDisabled();
    case "workspace-client--account-header":
      return expect(page.getByRole("group", { name: "Thread account" })).toHaveText("Work");
    case "workspace-client--narrow-account-header":
      return expect(page.getByRole("group", { name: "Thread account" })).toHaveText(
        "Work on the coastal trail",
      );
    case "workspace-phone--account-header":
      await expect(button("Threads")).toBeFocused();
      await expect(page.locator("strong").filter({ hasText: /^river trail$/ })).toBeVisible();
      return expect(page.getByRole("group", { name: "Thread account" })).toHaveText("Personal");
    case "workspace-agent-management--accounts":
    case "workspace-agent-management--accounts-phone":
      return expect(page.getByText(/Check the sign-in before sending/)).toBeVisible();
    case "workspace-agent-accounts--incompatible-update":
      return expect(
        page.getByText(
          "This agent’s current version or settings can’t run added accounts. Rename or remove them in the desktop app.",
          { exact: true },
        ),
      ).toBeVisible();
    case "workspace-agent-accounts--preview-warning":
      await expect(page.getByText("Check the active sign-in after opening it.")).toBeVisible();
      await expect(
        page.getByText(/A shared sign-in or API key can send messages under the wrong account/),
      ).toBeVisible();
      await expect(page.getByRole("checkbox")).not.toBeChecked();
      return expect(button("Add and sign in")).toBeDisabled();
    case "workspace-agent-accounts--preview-accepted":
      return expect(page.getByRole("checkbox")).toBeChecked();
    case "workspace-navigation--project-messages":
      return expect(page.getByRole("option")).toContainText("Take the north ridge before sunrise.");
    case "workspace-client--linked-resources":
      return expect(page.getByText("Offline map guide")).toBeVisible();
    case "chat-html-visual--interactive": {
      const visual = page.frameLocator('iframe[title="Test progress"]');
      await expect(visual.getByRole("heading", { name: "Completed checks" })).toBeVisible();
      await expect(visual.getByRole("slider", { name: "Checks" })).toHaveValue("24");
      return expect(visual.getByRole("progressbar")).toHaveAttribute("value", "24");
    }
    case "workspace-client--narrow-tools":
      return expect(page.getByRole("menuitem", { name: /Files/ })).toBeVisible();
    case "workspace-client--long-queue":
      return expect(button("Show all 4 queued messages")).toHaveAttribute("aria-expanded", "false");
    case "preferences-settings--search-settings":
      await expect(page.getByRole("slider")).toBeVisible();
      return expect(page.getByRole("heading", { name: "Lab" })).toHaveCount(0);
    case "workspace-client--mixed-directions":
    case "workspace-client--phone-mixed-directions":
      await expect(page.locator(".bubble")).toHaveCSS("direction", "rtl");
      await expect(page.locator(".prose h2")).toHaveCSS("direction", "rtl");
      await expect(page.locator(".prose pre")).toHaveCSS("direction", "ltr");
      return expect(page.locator(".prompt-decoration")).toHaveCSS("unicode-bidi", "plaintext");
    case "workspace-client--restore-file-tab":
      return expect(button("File tab notes.txt")).toHaveAttribute("aria-pressed", "true");
    case "workspace-client--project-file-switch":
      await expect(button("Edit file")).toHaveCount(0);
      return expect(alert).toContainText("File no longer exists.");
    case "preferences-phones--already-revoked":
    case "preferences-linked-hosts--already-revoked":
      await expect(button("Revoke")).toBeEnabled();
      await expect(page.getByText(/sample-2/)).toBeVisible();
      return expect(page.getByRole("status")).toContainText("was already removed");
    case "preferences-phones--revoke-offline":
      await expect(button("Pair a phone")).toHaveCount(0);
      return expect(button("Revoke")).toBeEnabled();
    case "workspace-client--paired-workspace":
      await expect(button("Terminal")).toHaveCount(0);
      await expect(button("Browser")).toHaveCount(0);
      return expect(button("Stage src/test.ts")).toBeEnabled();
    case "workspace-client--disconnect-workspace-failed":
      return expect(alert).toContainText("Revoke this device on the host.");
    case "workspace-files-and-changes--discard-review":
      return expect(button("Discard changes")).toBeEnabled();
    case "workspace-files-and-changes--create-file":
      await expect(page.getByLabel("File name")).toHaveValue("garden.md");
      return expect(button("Create file")).toBeEnabled();
    case "workspace-files-and-changes--read-only-encoding":
      await expect(page.getByText(/not UTF-8/)).toBeVisible();
      return expect(button("Edit file")).toHaveCount(0);
    case "workspace-repository--review-merge":
      return expect(button("Confirm merge")).toBeEnabled();
    case "workspace-repository--staged-markers":
      await expect(alert).toContainText("routes.txt");
      return expect(button("Review markers")).toBeEnabled();
    case "workspace-repository--phone-rebase":
      await expect(button("Abort merge")).toHaveCount(0);
      return expect(button("Keep replayed commit")).toBeEnabled();
    case "workspace-repository--conflict":
      await expect(button("Abort merge")).toBeEnabled();
      return expect(button("Complete merge")).toBeDisabled();
    case "workspace-repository--fast-forward":
      await expect(page.getByText(/3 behind/)).toBeVisible();
      return expect(button("Pull")).toBeEnabled();
    case "workspace-files-and-changes--save-file":
      return expect(page.getByLabel("File contents", { exact: true })).toContainText("Updated");
    case "workspace-files-and-changes--stale-file":
      await expect(alert).toContainText("File changed.");
      return expect(page.getByLabel("Edit file contents")).toContainText("Updated");
    case "workspace-pinned-phrases--send":
      return expect(button("What have we done so far?")).toBeEnabled();
    case "workspace-pinned-phrases--add-to-draft":
      return expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Fix the route What have we done so far?",
      );
    case "workspace-icon-picker--keyboard":
      return expect(page.getByRole("gridcell", { selected: true })).toHaveAccessibleName(
        "Rotate ccw clock",
      );
    case "workspace-pinned-phrases--save-failed":
      await expect(alert).toContainText("Another phrase uses this shortcut");
      return expect(button("Pin phrase")).toBeEnabled();
    case "workspace-browser--compare-screenshots":
      await expect(page.getByRole("img", { name: "Before screenshot" })).toBeVisible();
      await expect(page.getByRole("img", { name: "After screenshot" })).toBeVisible();
      return expect(button("Attach both")).toBeEnabled();
    case "workspace-browser--phone-comparison":
      await expect(button("After")).toHaveAttribute("aria-pressed", "true");
      return expect(page.getByRole("img", { name: "After screenshot" })).toBeVisible();
    case "workspace-browser--comparison-retry":
      return expect(button("Compare with current")).toBeEnabled();
    case "workspace-browser--comparison-limit":
      return expect(alert).toContainText("eight files");
    case "workspace-browser--comparison-pending":
      return expect(button("Capturing…")).toBeDisabled();
    case "workspace-browser--comparison-rejected":
      return expect(alert).toContainText("Check the draft");
    case "workspace-browser--page-zoom":
      await expect(button("50% Reset zoom")).toHaveText("50%");
      return expect(button("Fit to width")).toHaveAttribute("aria-pressed", "true");
    case "workspace-browser--loading":
      await expect(button("Stop loading")).toBeEnabled();
      return expect(button("Attach screenshot to draft")).toBeDisabled();
    case "workspace-browser--capturing":
      return expect(button("Capturing screenshot")).toBeDisabled();
    case "workspace-browser--screenshot-attached":
      return expect(button("Remove image, Pasted image").locator("img")).toHaveAttribute(
        "src",
        /^data:image\/png;base64,.+/,
      );
    case "workspace-browser--capture-failed":
      return expect(alert).toContainText("Could not attach the screenshot");
    case "workspace-browser--invalid-address":
      return expect(page.getByLabel("Browser address")).toHaveJSProperty(
        "validationMessage",
        "Enter an HTTP or HTTPS address, for example localhost:3000.",
      );
    case "workspace-terminal--search":
      return expect(page.getByRole("searchbox")).toHaveValue("Check");
    case "workspace-terminal--no-matches":
      return expect(page.getByRole("status")).toHaveText("No matches");
    case "workspace-terminal--search-closed":
      return expect(page.locator(".xterm-helper-textarea")).toBeFocused();
    case "preferences-settings--thread-profiler": {
      const profiler = page.getByRole("switch", { name: "Thread profiler" });
      await expect(profiler).toHaveAccessibleDescription(/keeps recording timing data/);
      return expect(profiler).toBeChecked();
    }
    case "workspace-timeline--summary":
      await expect(page.getByRole("img")).toHaveAccessibleName(
        "Agent worked 10s, Waited on you 10s",
      );
      await expect(page.getByRole("img").locator("span")).toHaveCount(2);
      return expect(button("Open timeline")).toBeEnabled();
    case "workspace-timeline--drill-down":
      await expect(page.getByRole("list", { name: "Turn timeline" })).toBeVisible();
      await expect(page.getByRole("button", { name: /Run route tests .*completed/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Run map tests .*completed/ })).toBeVisible();
      return expect(button("Jump to prompt")).toBeEnabled();
    case "workspace-timeline--loading":
      return expect(page.getByRole("status")).toContainText("Loading timing data");
    case "workspace-timeline--load-failed":
      await expect(alert).toContainText("Couldn’t load timing data");
      return expect(button("Retry")).toBeEnabled();
    case "workspace-timeline--retry":
      await expect(button("Retry")).toHaveCount(0);
      return expect(page.getByText("No timing data")).toBeVisible();
    case "workspace-timeline--rewound-turn":
      await expect(page.getByText(/no longer in the thread/)).toBeVisible();
      return expect(button("Jump to prompt")).toHaveCount(0);
    case "workspace-timeline--reconnect":
      return expect(page.getByRole("row", { name: /Execute 8s combined 5s 25% 2/ })).toBeVisible();
    case "workspace-phone--live-timeline":
      await expect(page.getByRole("region", { name: "Timeline" })).toContainText("In progress");
      await expect(page.getByRole("button", { name: /Run the full route.*paused/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Read failed 0s/ })).toBeVisible();
      return expect(button("Back to chat")).toBeEnabled();
    case "workspace-files-and-changes--review-progress":
      await expect(page.getByText("Staged / routes.txt")).toBeVisible();
      await expect(button("Next unread")).toBeEnabled();
      await expect(page.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
      return expect(page.getByText("1/3 reviewed")).toBeVisible();
    case "workspace-files-and-changes--stale-review":
      await expect(page.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
      return expect(alert).toContainText("This diff changed");
    case "workspace-files-and-changes--phone-diff":
      await expect(page.getByLabel("File contents")).toContainText("+Garden");
      await expect(button("Comment on added line 1")).toBeEnabled();
      await expect(page.getByRole("status")).toContainText("Added comments to your draft");
      return expect(button("Stage routes.txt")).toHaveCount(0);
    case "workspace-phone--conversation":
      await expect(page.getByText("Disconnect this device?")).toHaveCount(0);
      return expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    case "workspace-phone--watch-access":
      return expect(button("Watch and widgets On")).toHaveAttribute("aria-pressed", "true");
    case "workspace-phone--watch-pending":
      return expect(page.getByRole("button", { name: /Watch and widgets/ })).toBeDisabled();
    case "workspace-phone--speaking":
      return expect(button("Stop reading")).toBeEnabled();
    case "workspace-phone--watch-failure":
      return expect(alert).toContainText("Could not update watch access");
    case "workspace-phone--watch-unavailable":
      return expect(button("Read latest reply")).toBeDisabled();
    case "workspace-phone--disconnect-confirmation":
      return expect(button("Disconnect")).toBeEnabled();
    case "workspace-phone--disconnect-pending":
      await expect(button("Cancel")).toBeDisabled();
      return expect(button("Disconnect")).toBeDisabled();
    case "workspace-phone--disconnect-failed":
      return expect(alert).toContainText("Unable to remove this device");
    case "workspace-phone--disconnected":
    case "workspace-phone--disconnect-retry":
      return expect(button("Pair device")).toBeDisabled();
    case "preferences-dictation--model-loading":
      return expect(page.getByRole("tooltip")).toContainText("unloads after 5 minutes");
    case "preferences-dictation--switched-off":
      return expect(
        page.getByRole("switch", { name: "Dictation on this device" }),
      ).not.toBeChecked();
    case "preferences-dictation--download-progress":
      return expect(
        page.getByRole("progressbar", { name: "Downloading Multilingual" }),
      ).toHaveAttribute("value", "42");
    case "preferences-dictation--download-cancelled":
      return expect(page.getByLabel("Install Multilingual")).toBeEnabled();
    case "preferences-dictation--download-failed":
    case "preferences-dictation--update-failed":
      return expect(alert).toContainText("Could not update dictation");
    case "preferences-dictation--read-failed":
      return expect(alert).toContainText("Could not read dictation settings");
    case "preferences-settings--notifications-pending":
      await expect(button("Off")).toBeDisabled();
      await expect(button("Needs attention")).toBeDisabled();
      return expect(button("Attention and finished turns")).toBeDisabled();
    case "preferences-settings--notifications-enabled":
      return expect(button("Attention and finished turns")).toHaveAttribute("aria-pressed", "true");
    case "preferences-settings--notifications-denied":
      return expect(alert).toContainText("Allow notifications in your browser");
    case "preferences-settings--notifications-error":
      return expect(alert).toContainText("Check your system settings");
    case "preferences-settings--project-display-saved":
      await expect(page.getByRole("radio", { name: "Rocket" })).toBeChecked();
      return expect(
        page.getByLabel(/Apply to/).locator('option[value="D:/projects/atlas"]'),
      ).toHaveText(/^🚀 Launch map/);
    case "preferences-settings--project-display-cleared":
      await expect(page.getByRole("radio", { name: "Default folder" })).toBeChecked();
      return expect(
        page.getByLabel(/Apply to/).locator('option[value="D:/projects/atlas"]'),
      ).toHaveText(/^Atlas/);
    case "preferences-settings--project-display-pending":
      await expect(button("Saving…")).toBeDisabled();
      return expect(page.getByLabel("Display name")).toBeDisabled();
    case "preferences-settings--project-display-rejected":
      await expect(alert).toContainText("This project is no longer available.");
      await expect(page.getByLabel("Display name")).toHaveValue("Field maps");
      return expect(button("Save changes")).toBeEnabled();
    case "preferences-settings--project-display-offline":
      await expect(page.getByRole("radio", { name: "Saved icon ME" })).toBeChecked();
      return expect(button("Save changes")).toBeDisabled();
    case "preferences-settings--project-display-empty":
      return expect(page.getByText("Open a project to customize its name and icon.")).toBeVisible();
    case "workspace-client--empty-project":
    case "workspace-client--empty-scratch":
    case "workspace-client--empty-phone":
      await expect(page.locator(".welcome h1")).toHaveText(
        id === "workspace-client--empty-scratch" ? "What’s on your mind?" : "trails",
      );
      if (id === "workspace-client--empty-scratch")
        await expect(page.locator(".welcome h1 button")).toHaveCount(0);
      else await expect(page.locator(".welcome h1 button")).toBeEnabled();
      await expect(page.locator(".composer-area > .composer ~ *")).toHaveCount(0);
      await expect(page.locator(".prompt-grass path").first()).toBeVisible();
      return expect(page.locator(".welcome .parrot-head")).toBeVisible();
    case "workspace-client--project-choice":
      return expect(page.locator(".welcome h1 button")).toHaveAccessibleName("Trails");
    case "workspace-client--project-choice-failed":
      await expect(alert).toContainText("Could not open a new folder.");
      return expect(button("Remove attachment, notes.txt")).toBeVisible();
    case "workspace-client--project-choice-offline":
      return expect(page.locator(".welcome h1 button")).toBeDisabled();
    case "workspace-client--phone-project-menu": {
      const menu = page.getByRole("menu", { name: "New thread in project" });
      await expect(menu.getByRole("menuitemradio", { name: "Trails" })).toBeChecked();
      return expect(menu.getByRole("menuitemradio", { name: "Trails" })).toContainText("🚀");
    }
    case "workspace-client--attachment-read-failure":
      await expect(alert).toContainText("Could not read the attachment.");
      return expect(page.locator(".welcome h1 button")).toBeEnabled();
    case "workspace-client--unsupported-attachment":
      return expect(alert).toContainText(
        "Choose an image, audio clip, text document, JSON or PDF.",
      );
    case "workspace-client--more-suggestions":
      await expect(button("Thread options")).toBeVisible();
      return expect(
        page.getByRole("menuitem", { name: "Review attachment · 1 attached" }),
      ).toBeVisible();
    case "workspace-client--attachment-count-limit":
    case "workspace-client--attachment-size-limit":
      return expect(alert).toContainText("Attach up to eight files totaling 9 MiB.");
    case "workspace-navigation--agent-updates":
      return expect(button("Confirm delete")).toBeEnabled();
    case "workspace-navigation--narrow-agent-updates":
      return expect(button("Undo Send shortcut")).toBeEnabled();
    case "workspace-scheduled-tasks--created-by-agent":
      return expect(button("Check tests")).toBeEnabled();
    case "preferences-linked-hosts--disabled":
      return expect(alert).toContainText("TUKI_LINKED_HOSTS=1");
    case "workspace-whiteboard--board-access":
      await expect(page.locator(".board-access")).not.toContainText("north");
      return expect(page.getByLabel("Access for Route planner")).toHaveValue("edit");
    case "workspace-whiteboard--request-board":
      return expect(button("Request access")).toBeEnabled();
    case "workspace-whiteboard--waiting-for-access":
      return expect(button("Leave board")).toBeEnabled();
    case "workspace-whiteboard--owner-offline":
      return expect(button("Turn off agent access")).toBeEnabled();
    case "workspace-whiteboard--read-only-board":
      return expect(button("Clear")).toBeDisabled();
    case "workspace-whiteboard--save-conflict":
      await expect(alert).toContainText("Someone else saved a newer version");
      return expect(button("Keep in private sketch")).toBeEnabled();
    case "workspace-whiteboard--keep-private-copy":
      await expect(page.getByText("Private on this device.")).toBeVisible();
      return expect(alert).toHaveCount(0);
    case "workspace-whiteboard--save-failed":
      return expect(button("Try again")).toBeEnabled();
    case "workspace-whiteboard--shared-storage-full":
      await expect(alert).toContainText("storage is full or blocked");
      return expect(button("Save changes")).toBeEnabled();
    case "workspace-whiteboard--unsaved-while-offline":
      await expect(alert).toContainText("The board owner is offline");
      return expect(button("Keep in private sketch")).toBeEnabled();
    case "workspace-whiteboard--other-window-unsaved":
      await expect(alert).toContainText("Another window has unsaved changes");
      return expect(button("Save changes")).toBeEnabled();
    case "workspace-navigation--whiteboard-request":
      return expect(
        page.getByRole("button", { name: /Whiteboard request · Studio/ }),
      ).toBeVisible();
    case "workspace-whiteboard--unsupported-shape":
      await expect(alert).toContainText(/The rectangle at 29\d, 0 has a link/);
      return expect(button("Remove what can’t be shared")).toBeEnabled();
    case "workspace-whiteboard--owner-away":
      return expect(page.getByText("Owner offline · View only")).toBeVisible();
    case "workspace-whiteboard--access-ended":
      return expect(button("Open shared board")).toBeEnabled();
    case "workspace-whiteboard--access-approved":
      return expect(page.getByText(/Access approved/)).toBeVisible();
    case "workspace-whiteboard--stop-sharing":
      return expect(page.getByLabel("Access for Route planner")).toHaveCount(0);
    case "workspace-whiteboard--saved-sketch":
    case "workspace-whiteboard--on-phone":
    case "workspace-whiteboard--clear-and-undo":
      return expect(button("Attach to message")).toBeEnabled();
    case "workspace-whiteboard--attach-snapshot":
      return expect(page.getByRole("dialog")).toHaveCount(0);
    case "workspace-whiteboard--attaching":
      return expect(button("Attaching…")).toBeDisabled();
    case "workspace-whiteboard--switch-host-while-attaching":
      return expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Pick the ripe apples",
      );
    case "workspace-whiteboard--attachment-rejected":
      return expect(alert).toContainText("Check the draft before retrying");
    case "workspace-whiteboard--picture-failed":
      return expect(alert).toContainText("Your sketch is unchanged.");
    case "workspace-whiteboard--changed-elsewhere":
      await expect(alert).toContainText("changed in another window");
      return expect(button("Keep this one")).toBeEnabled();
    case "workspace-whiteboard--picture-refused":
      return expect(alert).toContainText("holds shapes and text");
    case "workspace-whiteboard--message-full":
      return expect(alert).toContainText("no room for the picture");
    case "workspace-whiteboard--storage-full":
      return expect(alert).toContainText("Attach the sketch to keep a copy.");
    case "chat-message--copied":
      return expect(button("Copied")).toBeVisible();
    case "chat-message--copy-reset":
      return expect(button("Copy")).toBeEnabled();
    case "workspace-client--copy-failed":
      return expect(alert).toContainText("Clipboard unavailable.");
  }
}
