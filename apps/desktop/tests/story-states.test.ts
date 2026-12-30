import { test } from "node:test";
import assert from "node:assert/strict";
import type { CallStates } from "storybook/internal/instrumenter";
import { checkStoryAssertions, checkPhoneLayout, readStoryCalls } from "./story-states.ts";

test("expired workspace checks both read-only drafts before sidebar and archive checks", () => {
  const id = "workspace-client--application";
  const history = ["toHaveTextContent", "toBeEmptyDOMElement", "toHaveBeenCalled"];
  const drafts = [
    "toBeNull",
    "toHaveValue",
    "toHaveValue",
    "toHaveAttribute",
    "toHaveAttribute",
    "toBeInTheDocument",
  ];
  const sidebar = [
    "toHaveValue",
    "toHaveBeenCalled",
    "toHaveBeenCalled",
    "toHaveBeenCalled",
    "toBeEnabled",
    "toBeDisabled",
  ];
  // The update controls and browser status must not satisfy a missing draft check.
  const updates = ["toBeNull", "toHaveBeenCalledWith", "toHaveAttribute", "toBeVisible"];
  const calls = [...drafts, ...updates, ...sidebar, ...history, "toHaveFocus", ...history];
  checkStoryAssertions(id, calls);
  for (const index of calls.keys()) {
    if (index >= drafts.length && index < drafts.length + updates.length) continue;
    assert.throws(
      () => checkStoryAssertions(id, calls.toSpliced(index, 1)),
      /missing successful interaction/,
    );
  }
});

test("dictation review checks the changed draft before adding and dismissing the words", () => {
  const id = "workspace-prompt-tools--transcript-ready";
  const calls = [
    "click",
    "type",
    "toBeVisible",
    "toHaveValue",
    "toBeEnabled",
    "toBeEnabled",
    "click",
    "toHaveFocus",
    "toBeNull",
  ];
  checkStoryAssertions(id, calls);
  for (const index of [3, 6, 7, 8])
    assert.throws(
      () => checkStoryAssertions(id, calls.toSpliced(index, 1)),
      /missing successful interaction/,
    );
});

test("recording requires the selected scope, launch payload and stale result after refresh", () => {
  const actions = [
    "click",
    "toHaveBeenLastCalledWith",
    "selectOptions",
    "selectOptions",
    "click",
    "toHaveBeenCalledOnce",
    "toHaveBeenLastCalledWith",
  ];
  const pull = [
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
  ];
  for (const [id, calls] of [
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
      "workspace-browser--invalid-address",
      [
        "toHaveBeenCalledWith",
        "keyboard",
        "toHaveValue",
        "toBeInvalid",
        "toBeValid",
        "toBeInvalid",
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
      "workspace-project-actions--preview-unavailable",
      ["toHaveTextContent", "toHaveTextContent", "toContain"],
    ],
    ["workspace-project-actions--run-reviewed", actions],
    ["workspace-github--live-checks", pull],
  ] as const) {
    checkStoryAssertions(id, calls);
    for (let i = 0; i < calls.length; i++)
      assert.throws(
        () =>
          checkStoryAssertions(
            id,
            calls.filter((_, j) => j !== i),
          ),
        /missing successful interaction/,
      );
  }
});

test("a camera attachment alone cannot cover element review or a cancelled phone selection", () => {
  assert.throws(
    () =>
      checkStoryAssertions("workspace-browser--screenshot-attached", [
        "toHaveBeenCalledExactlyOnceWith",
        "toHaveAttribute",
      ]),
    /missing successful interaction: toHaveFocus/,
  );
  assert.throws(
    () =>
      checkStoryAssertions("workspace-browser--screenshot-attached", [
        "toHaveFocus",
        "keyboard",
        "toBeVisible",
        "toBeDisabled",
        "type",
        "click",
        "toHaveBeenCalled",
      ]),
    /missing successful interaction: toHaveFocus/,
  );
  assert.throws(
    () =>
      checkStoryAssertions("workspace-browser--phone-comparison", [
        "click",
        "toBeVisible",
        "click",
        "toBeNull",
        "toBeVisible",
      ]),
    /missing successful interaction: keyboard/,
  );
});

test("a read-only app must show the record and check all three missing controls", () => {
  const id = "workspace-personal-apps--read-only";
  const absent = ["toBeNull", "toBeNull", "toBeNull"];
  checkStoryAssertions(id, ["toBeVisible", ...absent]);
  assert.throws(
    () => checkStoryAssertions(id, absent),
    /needs a successful DOM or action assertion/,
  );
  assert.throws(
    () => checkStoryAssertions(id, ["toBeVisible", ...absent.slice(1)]),
    /missing successful interaction: toBeNull/,
  );
});

test("stale revocation checks both the notice and the updated list", () => {
  for (const id of [
    "preferences-phones--already-revoked",
    "preferences-linked-hosts--already-revoked",
  ]) {
    assert.throws(
      () => checkStoryAssertions(id, ["click", "click", "toHaveTextContent"]),
      /toBeNull/,
    );
  }
});

test("board access needs an assertion on the grant sent for the selected thread", () => {
  const steps = ["click", "toHaveValue", "selectOptions", "toHaveBeenCalledWith"];
  checkStoryAssertions("workspace-whiteboard--board-access", steps);
  assert.throws(
    () => checkStoryAssertions("workspace-whiteboard--board-access", steps.slice(0, -1)),
    /missing successful interaction/,
  );
});

test("reply review keeps stale prompts keyboard accessible and retries on a phone", () => {
  const id = "chat-reply-suggestions--review";
  const calls = [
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
  ];
  assert.throws(
    () =>
      checkStoryAssertions(
        id,
        calls.filter((method) => method !== "toHaveFocus"),
      ),
    /toHaveFocus/,
  );
  checkStoryAssertions(id, calls);
  assert.throws(() => checkPhoneLayout("chat-reply-suggestions--retry", false), /phone tag/);
});

test("plan review needs both the exact draft request and a stale step check", () => {
  assert.throws(
    () => checkStoryAssertions("chat-plan-review--lost-reply", ["click", "toHaveTextContent"]),
    /toHaveBeenCalledTimes/,
  );
  const added = [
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
  ];
  checkStoryAssertions("chat-plan-review--added", added);
  for (const index of added.keys())
    assert.throws(() =>
      checkStoryAssertions(
        "chat-plan-review--added",
        added.filter((_, i) => i !== index),
      ),
    );
  assert.throws(
    () =>
      checkStoryAssertions("chat-plan-review--changed-plan", [
        "click",
        "toHaveTextContent",
        "toHaveBeenCalled",
      ]),
    /toBeDisabled/,
  );
  assert.throws(
    () =>
      checkStoryAssertions("chat-plan-review--changed-plan", [
        "click",
        "toBeDisabled",
        "toHaveTextContent",
        "toHaveBeenCalled",
      ]),
    /toHaveFocus/,
  );
});

test("Home checks delayed selections and saves, the remaining Inbox and linked controls", () => {
  for (const [id, calls] of [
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
    ["workspace-home--turned-off", ["toBeNull", "click", "toHaveLength", "toBeVisible"]],
    [
      "workspace-home--another-host",
      ["toBeNull", "click", "click", "type", "toBeNull", "toEqual", "toHaveBeenCalled"],
    ],
  ] as const) {
    checkStoryAssertions(id, calls);
    for (let i = 0; i < calls.length; i++) {
      assert.throws(() => checkStoryAssertions(id, calls.toSpliced(i, 1)));
    }
  }
});

test("host switching needs a verified destination and control needs explicit consent", () => {
  for (const [id, ...steps] of [
    [
      "chat-message--remote-thread",
      "toBeVisible",
      "toBeNull",
      "toBeVisible",
      "toHaveLength",
      "toBeNull",
      "toBeNull",
      "click",
      "toHaveBeenCalledWith",
    ],
    [
      "hosts-remote-thread--computer",
      "toBeDisabled",
      "toBeDisabled",
      "toBeNull",
      "selectOptions",
      "type",
      "toBeEnabled",
    ],
    [
      "hosts-remote-thread--requirements",
      "selectOptions",
      "selectOptions",
      "type",
      "click",
      "toHaveBeenCalledWith",
      "toHaveTextContent",
    ],
    [
      "hosts-remote-thread--started",
      "selectOptions",
      "type",
      "click",
      "toHaveBeenCalledWith",
      "toBeEnabled",
      "toBeVisible",
    ],
    [
      "hosts-switcher--active-host",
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
    [
      "hosts-switcher--view-only",
      "toBeDisabled",
      "toBeNull",
      "click",
      "click",
      "toBeNull",
      "toBeVisible",
    ],
    [
      "preferences-linked-hosts--control-invitation",
      "click",
      "click",
      "toHaveBeenLastCalledWith",
      "toBeEnabled",
      "toBeVisible",
    ],
  ]) {
    checkStoryAssertions(id!, steps);
    assert.throws(
      () => checkStoryAssertions(id!, steps.slice(0, -1)),
      /missing successful interaction/,
    );
  }
});

test("linked Inbox checks names, view-only access and the offline computer", () => {
  const id = "workspace-navigation--linked-inbox";
  const rows = [
    "click",
    "toHaveTextContent",
    "toHaveTextContent",
    "toBeVisible",
    "toHaveTextContent",
  ];
  checkStoryAssertions(id, [...rows, "toHaveTextContent", "toBeNull"]);
  assert.throws(() => checkStoryAssertions(id, [...rows, "toBeNull"]), /toHaveTextContent/);
});

test("unlink and revoke each check the request, removal and surviving neighbor", () => {
  const id = "preferences-linked-hosts--remove-access";
  const remove = ["click", "click", "toHaveBeenLastCalledWith", "toBeNull"];
  checkStoryAssertions(id, [...remove, "toBeVisible", ...remove]);
  assert.throws(
    () => checkStoryAssertions(id, [...remove, ...remove]),
    /missing successful interaction: toBeVisible/,
  );
  assert.throws(
    () => checkStoryAssertions(id, [...remove, "toBeVisible", ...remove.slice(0, -1)]),
    /missing successful interaction: toBeNull/,
  );
});

test("the thread header must check the account name on desktop and phone", () => {
  for (const id of ["workspace-client--account-header", "workspace-phone--account-header"]) {
    const calls = ["toBeVisible", "toHaveTextContent"];
    if (id.startsWith("workspace-phone--")) {
      calls.push("toHaveFocus", "click", "toBeNull", "click", "toHaveTextContent");
      assert.throws(
        () => checkStoryAssertions(id, calls),
        /missing successful interaction: toBeVisible/,
      );
      calls.push("toBeVisible");
      assert.throws(
        () => checkStoryAssertions(id, calls),
        /missing successful interaction: toHaveFocus/,
      );
      calls.push("toHaveFocus");
    }
    checkStoryAssertions(id, calls);
    assert.throws(
      () => checkStoryAssertions(id, ["toBeVisible"]),
      /missing successful interaction: toHaveTextContent/,
    );
  }
});

test("thread details must check the request recipient and both hosts' errors", () => {
  const id = "workspace-thread-details--empty";
  const calls = [
    "click",
    "toHaveBeenCalledExactlyOnceWith",
    "toHaveBeenCalled",
    "toBe",
    "toBe",
    "toHaveFocus",
  ];
  checkStoryAssertions(id, calls);
  for (const index of calls.keys()) {
    assert.throws(
      () =>
        checkStoryAssertions(
          id,
          calls.filter((_, i) => i !== index),
        ),
      /missing successful interaction/,
    );
  }
});

test("pull request controls require evidence beyond opening the dialog", () => {
  for (const id of [
    "workspace-prompt-tools--pull-title-search",
    "workspace-github--discussion-lines",
    "workspace-github--resolved-discussion",
  ]) {
    assert.throws(
      () => checkStoryAssertions(id, ["click", "toBeVisible"]),
      /missing successful interaction/,
    );
  }
});

test("the account preview needs a blocked submit and an explicit opt-in", () => {
  assert.throws(
    () =>
      checkStoryAssertions("workspace-agent-accounts--incompatible-update", [
        "toBeVisible",
        "click",
        "toBeVisible",
      ]),
    /missing successful interaction: toBeNull/,
  );
  assert.throws(
    () =>
      checkStoryAssertions("workspace-agent-accounts--preview-warning", [
        "toBeVisible",
        "toHaveBeenCalled",
      ]),
    /missing successful interaction: toBeDisabled/,
  );
  assert.throws(
    () =>
      checkStoryAssertions("workspace-agent-accounts--preview-accepted", [
        "click",
        "click",
        "toBeChecked",
      ]),
    /missing successful interaction: toHaveBeenCalledExactlyOnceWith/,
  );
});

test("activity needs both the saved owner and the visible result", () => {
  assert.throws(
    () =>
      checkStoryAssertions("workspace-client--project-activity-timeline", [
        "click",
        "click",
        "toBeVisible",
        "click",
        "type",
        "click",
        "toBeVisible",
      ]),
    /missing successful interaction/,
  );
});
test("task dependency editing requires a saved link", () => {
  assert.throws(
    () => checkStoryAssertions("workspace-client--project-dependencies", ["click", "toBeVisible"]),
    /missing successful interaction/,
  );
});

test("quota choices require the action after clicking", () => {
  const id = "workspace-client--usage-limit";
  const steps = ["toHaveTextContent", "click", "toHaveBeenCalledWith", "toBeEnabled"];
  checkStoryAssertions(id, steps);
  assert.throws(
    () =>
      checkStoryAssertions(
        id,
        steps.filter((step) => step !== "toHaveBeenCalledWith"),
      ),
    /missing successful interaction: toHaveBeenCalledWith/,
  );
});

test("the long code story must prove that search scrolled inside the block", () => {
  const id = "workspace-client--long-code-match";
  checkStoryAssertions(id, ["toHaveTextContent", "toBeNull", "toBeGreaterThan", "toBeEnabled"]);
  assert.throws(
    () => checkStoryAssertions(id, ["toHaveTextContent", "toBeNull", "toBeEnabled"]),
    /missing successful interaction: toBeGreaterThan/,
  );
});

test("the diagram story must show source before switching back", () => {
  const id = "workspace-client--survey-diagram";
  const open = [
    "click",
    "toBeVisible",
    "toBeVisible",
    "keyboard",
    "toHaveTextContent",
    "toHaveAttribute",
    "keyboard",
    "toHaveFocus",
    "keyboard",
  ];
  const close = ["toHaveFocus", "keyboard", "toBeVisible"];
  checkStoryAssertions(id, [...open, "toBeVisible", ...close]);
  assert.throws(
    () =>
      checkStoryAssertions(id, [
        ...open.filter((call) => call !== "toHaveAttribute"),
        "toBeVisible",
        ...close,
      ]),
    /missing successful interaction/,
  );
  assert.throws(
    () => checkStoryAssertions(id, [...open, ...close]),
    /missing successful interaction/,
  );
});

test("approval status must belong to the request even when cancellation succeeds", () => {
  const id = "workspace-client--waiting-for-approval";
  const cancel = ["toHaveTextContent", "click", "toHaveBeenCalledExactlyOnceWith"];
  checkStoryAssertions(id, ["toContainElement", ...cancel]);
  assert.throws(
    () => checkStoryAssertions(id, cancel),
    /missing successful interaction: toContainElement/,
  );
});

test("compact workspace stories reject omitted outcomes", () => {
  for (const [id, ...steps] of [
    [
      "workspace-client--steering-rejected",
      "click",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
      "toBeDisabled",
      "toHaveTextContent",
      "toHaveValue",
    ],
    [
      "workspace-prompt-tools--exact-pull-request",
      "type",
      "toHaveAttribute",
      "toHaveBeenLastCalledWith",
      "toHaveValue",
      "toHaveLength",
    ],
    [
      "workspace-github--failure-trends",
      "click",
      "toBeVisible",
      "toHaveBeenLastCalledWith",
      "toBeVisible",
      "click",
      "toHaveAttribute",
    ],
    [
      "workspace-github--run-history",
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
    [
      "preferences-usage--missing-reports",
      "toHaveAttribute",
      "toHaveAttribute",
      "toHaveAttribute",
      "toBeVisible",
      "toBeCloseTo",
      "toBeCloseTo",
    ],
    [
      "workspace-client--phone-approval",
      "toHaveTextContent",
      "toBeLessThanOrEqual",
      "click",
      "toHaveBeenCalledWith",
    ],
    [
      "workspace-client--waiting-for-approval",
      "toContainElement",
      "toHaveTextContent",
      "click",
      "toHaveBeenCalledExactlyOnceWith",
    ],
    [
      "workspace-client--narrow-model",
      "toBeVisible",
      "toBeVisible",
      "toBeCloseTo",
      "toBeLessThanOrEqual",
    ],
    [
      "workspace-client--session-controls",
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
    [
      "workspace-client--restore-file-tab",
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
    [
      "workspace-client--long-queue",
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
    [
      "workspace-client--narrow-tools",
      "click",
      "toBeGreaterThanOrEqual",
      "click",
      "toBeVisible",
      "toBeVisible",
    ],
    [
      "preferences-settings--search-settings",
      "type",
      "toBeVisible",
      "clear",
      "type",
      "toBeVisible",
      "toBeNull",
      "toBeVisible",
    ],
  ] as const) {
    checkStoryAssertions(id, steps);
    assert.throws(
      () => checkStoryAssertions(id, steps.slice(0, -1)),
      /missing successful interaction/,
    );
  }
});

test("a file edit story checks both the submitted payload and the refreshed file", () => {
  const id = "workspace-files-and-changes--save-file";
  const calls = [
    "click",
    "click",
    "toHaveBeenCalledExactlyOnceWith",
    "toHaveTextContent",
    "toHaveTextContent",
  ];
  checkStoryAssertions(id, calls);
  for (const method of ["toHaveBeenCalledExactlyOnceWith", "toHaveTextContent"]) {
    assert.throws(
      () =>
        checkStoryAssertions(
          id,
          calls.filter((call) => call !== method),
        ),
      new RegExp("missing successful interaction: " + method),
    );
  }
});

test("mounting a story cannot replace a control assertion", () => {
  const done = { storyId: "example", status: "done" as CallStates };
  for (const element of [{ localName: "body" }, { localName: "div", id: "storybook-root" }]) {
    const methods = readStoryCalls("example", {
      getState: () => ({
        calls: [
          { ...done, id: "mount", method: "expect", path: [], args: [{ __element__: element }] },
          {
            ...done,
            id: "visible",
            method: "toBeVisible",
            path: [{ __callId__: "mount" }],
            args: [],
          },
          { ...done, id: "other", method: "toBeEnabled", storyId: "different", path: [], args: [] },
          {
            ...done,
            id: "pending",
            method: "toBeDisabled",
            status: "active" as CallStates,
            path: [],
            args: [],
          },
        ],
      }),
    });
    assert.throws(
      () => checkStoryAssertions("example", methods),
      /needs a successful DOM or action assertion/,
    );
  }
});

test("a folder error must keep the submitted path available for retry", () => {
  const id = "workspace-navigation--open-project-retry";
  const calls = [
    "toHaveBeenCalledExactlyOnceWith",
    "toHaveTextContent",
    "toHaveValue",
    "toBeEnabled",
  ];
  checkStoryAssertions(id, calls);
  assert.throws(
    () =>
      checkStoryAssertions(
        id,
        calls.filter((method) => method !== "toHaveValue"),
      ),
    /missing successful interaction: toHaveValue/,
    "omitted folder path retention",
  );
});

test("a passing assertion cannot replace copy feedback before reset", () => {
  const id = "chat-message--copy-reset";
  const calls = ["click", "toHaveAccessibleName", "toBeEnabled", "toBeNull", "toBeVisible"];
  checkStoryAssertions(id, calls);
  assert.throws(
    () =>
      checkStoryAssertions(
        id,
        calls.filter((name) => name !== "toHaveAccessibleName"),
      ),
    /missing successful interaction: toHaveAccessibleName/,
    "omitted copy feedback",
  );
  assert.throws(
    () => checkStoryAssertions(id, calls.slice(1)),
    /missing successful interaction: click/,
  );
});

test("watch access requires opt-in, revocation and opening the conversation", () => {
  const calls = [
    "toHaveAttribute",
    "click",
    "toHaveBeenCalledExactlyOnceWith",
    "toHaveAttribute",
    "click",
    "toHaveBeenLastCalledWith",
    "toHaveAttribute",
    "toBeVisible",
  ];
  const id = "workspace-phone--watch-access";
  checkStoryAssertions(id, calls);
  for (const [index, action] of calls.entries()) {
    if (action === "click" || action === "toHaveAttribute") continue;
    assert.throws(
      () => checkStoryAssertions(id, calls.toSpliced(index, 1)),
      /missing successful interaction/,
    );
  }
});

test("spoken activity checks the live summary without another server request", () => {
  const id = "workspace-phone--speaking";
  const calls = [
    "toHaveBeenCalledExactlyOnceWith",
    "click",
    "toHaveBeenCalledOnce",
    "toHaveBeenCalledTimes",
    "toHaveBeenLastCalledWith",
    "toBeEnabled",
  ];
  checkStoryAssertions(id, calls);
  assert.throws(() => checkStoryAssertions(id, calls.toSpliced(3, 1)), /toHaveBeenCalledTimes/);
});

test("a generic expectation does not establish a DOM or action result", () => {
  for (const method of ["toBe", "toHaveLength", "toHaveProperty"]) {
    assert.throws(
      () => checkStoryAssertions("example", ["getByRole", "click", "expect", method]),
      /needs a successful DOM or action assertion/,
    );
  }
});

test("the gallery checks repeatability and variation for birds and grass separately", () => {
  const id = "parrot-scene--thread-scenes";
  const birds = ["toHaveLength", "toBeVisible", "toHaveAttribute", "toBe", "toBe"];
  const grass = ["toHaveLength", "toBeVisible", "toBe", "toBe"];
  const calls = [...birds, ...grass];
  checkStoryAssertions(id, calls);
  for (let i = 0; i < calls.length; i++) {
    assert.throws(
      () => checkStoryAssertions(id, calls.toSpliced(i, 1)),
      /missing successful interaction/,
      "omitted " + calls[i] + " at " + i,
    );
  }
});

test("empty threads check the branch above the composer's left edge and centered title", () => {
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
  const project = [
    ...welcome,
    "toHaveAttribute",
    "toHaveAccessibleName",
    "toBe",
    "toHaveAccessibleName",
    "toBeDisabled",
    "toBeNull",
    "toBeVisible",
    "toBe",
  ];
  for (const [state, calls] of [
    ["project", project],
    ["scratch", [...welcome, "toBeNull"]],
    ["phone", [...welcome, "toBeVisible"]],
  ] as const) {
    const id = "workspace-client--empty-" + state;
    checkStoryAssertions(id, calls);
    for (let i = 0; i < calls.length; i++) {
      assert.throws(
        () => checkStoryAssertions(id, calls.toSpliced(i, 1)),
        /missing successful interaction/,
        state + " omitted " + calls[i] + " at " + i,
      );
    }
  }
});

test("the destination heading cannot replace checking cancellation and the new thread request", () => {
  const id = "workspace-client--project-choice";
  const cancel = ["click", "toHaveLength", "toBeNull", "keyboard", "toHaveFocus", "toBeNull"];
  const current = ["keyboard", "toBeChecked", "click", "toHaveBeenCalled"];
  const choose = ["click", "click", "toHaveBeenCalledExactlyOnceWith", "toBeEnabled"];
  const calls = [...cancel, ...current, ...choose];
  checkStoryAssertions(id, calls);
  for (let i = 0; i < calls.length; i++) {
    assert.throws(
      () => checkStoryAssertions(id, calls.toSpliced(i, 1)),
      /missing successful interaction/,
      "omitted " + calls[i] + " at " + i,
    );
  }
});

test("the first prompt checks the user's draft and the exact send request", () => {
  const id = "workspace-client--first-prompt";
  const calls = [
    "toHaveAttribute",
    "toBeDisabled",
    "toHaveBeenLastCalledWith",
    "toHaveValue",
    "toBeDisabled",
    "toBeEnabled",
    "click",
    "toHaveBeenCalledExactlyOnceWith",
  ];
  checkStoryAssertions(id, calls);
  for (let i = 0; i < calls.length; i++) {
    assert.throws(
      () => checkStoryAssertions(id, calls.toSpliced(i, 1)),
      /missing successful interaction/,
      "omitted " + calls[i] + " at " + i,
    );
  }
});

test("the profiler switch checks the request and waits for the shared preference", () => {
  const id = "preferences-settings--thread-profiler";
  const action = ["toHaveAccessibleDescription", "click", "toHaveBeenCalledExactlyOnceWith"];
  checkStoryAssertions(id, [...action, "toBeChecked", "toBeChecked"]);
  assert.throws(
    () => checkStoryAssertions(id, [...action, "toBeChecked", "toBeVisible"]),
    /missing successful interaction: toBeChecked/,
  );
  assert.throws(
    () => checkStoryAssertions(id, [...action.slice(0, 2), "toBeChecked", "toBeChecked"]),
    /missing successful interaction: toHaveBeenCalledExactlyOnceWith/,
  );
});

test("project settings require the exact edit and the confirmed or rejected outcome", () => {
  const save = ["toHaveLength", "selectOptions", "toBeDisabled", "type", "click", "click"];
  const clear = ["selectOptions", "toHaveValue", "toBeChecked", "clear", "click", "click"];
  const cancel = ["type", "click", "toHaveValue", "toHaveBeenCalled", "type", "click"];
  for (const [state, before, after] of [
    ["saved", save, ["toHaveValue", "toHaveValue", "toHaveValue", "toBeChecked", "toBeDisabled"]],
    ["cleared", clear, ["toHaveValue", "toHaveValue", "toBeChecked"]],
    ["rejected", cancel, ["toHaveTextContent", "toHaveValue", "toBeEnabled"]],
    ["pending", ["click", "click"], ["toBeDisabled", "toBeDisabled"]],
  ] as const) {
    const id = "preferences-settings--project-display-" + state;
    const calls = [...before, "toHaveBeenCalledExactlyOnceWith", ...after];
    checkStoryAssertions(id, calls);
    for (let i = 0; i < calls.length; i++) {
      assert.throws(
        () => checkStoryAssertions(id, calls.toSpliced(i, 1)),
        /missing successful interaction/,
        state + " omitted " + calls[i] + " at " + i,
      );
    }
  }
});

test("a successful Timeline jump cannot replace checking rejection after a rewind", () => {
  const id = "workspace-timeline--drill-down";
  const jumps = Array(3).fill(["click", "toHaveBeenLastCalledWith"]).flat();
  const chart = ["toBeGreaterThan", "toBeCloseTo", "toBeCloseTo"];
  const before = [
    "toHaveBeenCalledExactlyOnceWith",
    ...chart,
    ...jumps,
    "click",
    "toHaveTextContent",
  ];
  const after = ["click", "toHaveBeenCalledWith", "toBeEnabled"];
  checkStoryAssertions(id, [...before, "toHaveBeenCalledTimes", ...after]);
  assert.throws(
    () =>
      checkStoryAssertions(id, [
        ...before.filter((call) => call !== "toBeGreaterThan"),
        "toHaveBeenCalledTimes",
        ...after,
      ]),
    /missing successful interaction: toBeGreaterThan/,
  );
  assert.throws(
    () => checkStoryAssertions(id, [...before, ...after]),
    /missing successful interaction: toHaveBeenCalledTimes/,
  );
});

test("the count and byte limits need different uploads even though their alerts match", () => {
  const count = "workspace-client--attachment-count-limit";
  const size = "workspace-client--attachment-size-limit";
  const many = ["upload:8", "toHaveTextContent", "toHaveValue"];
  const large = ["upload:1", "toHaveTextContent", "toHaveValue"];
  checkStoryAssertions(count, many);
  checkStoryAssertions(size, large);
  assert.throws(
    () => checkStoryAssertions(count, large),
    /missing successful interaction: upload:8/,
  );
  assert.throws(() => checkStoryAssertions(size, many), /missing successful interaction: upload:1/);
});

test("cancelling a whiteboard picture needs a held picture and proof that nothing was attached", () => {
  const id = "workspace-whiteboard--cancel-attaching";
  const calls = ["toBeVisible", "click", "toHaveBeenCalled", "click", "toBeNull", "toHaveLength"];
  checkStoryAssertions(id, calls);
  assert.throws(
    () => checkStoryAssertions(id, calls.slice(0, -1)),
    /missing successful interaction: toHaveLength/,
  );
  assert.throws(
    () => checkStoryAssertions(id, calls.toSpliced(2, 1)),
    /missing successful interaction: toHaveBeenCalled/,
  );
});

test("plan approval requires the declined plan, rendered steps and comment interaction", () => {
  const id = "workspace-client--plan-approval";
  const declined = ["toBeVisible", "toBeVisible", "toBeNull"];
  const heading = [...declined, "toBeVisible"];
  const calls = [
    ...heading,
    "toHaveLength",
    "click",
    "toHaveBeenCalledWith",
    "toBeNull",
    "toBeVisible",
  ];
  checkStoryAssertions(id, calls);
  assert.throws(
    () => checkStoryAssertions(id, heading),
    /missing successful interaction: toHaveLength/,
  );
  for (const index of calls.keys()) {
    assert.throws(
      () => checkStoryAssertions(id, calls.toSpliced(index, 1)),
      /missing successful interaction:/,
      "omitted plan interaction at index " + index,
    );
  }
});

test("phone recovery keeps the comment visible after cancelling discard", () => {
  const id = "chat-plan-review--recover-comment";
  const calls = ["click", "toHaveAttribute", "click", "click", "toHaveValue", "toBeEnabled"];
  checkStoryAssertions(id, calls);
  for (const index of calls.keys())
    assert.throws(() => checkStoryAssertions(id, calls.toSpliced(index, 1)));
});

test("phone stories cannot silently switch to desktop checks", () => {
  for (const id of [
    "chat-plan-review--recover-comment",
    "preferences-settings--project-display-rejected",
    "workspace-phone--conversation",
    "workspace-client--narrow-model",
    "workspace-client--phone-approval",
    "workspace-client--unsupported-attachment",
    "workspace-client--empty-phone",
    "workspace-client--phone-project-menu",
    "workspace-whiteboard--on-phone",
  ]) {
    checkPhoneLayout(id, true);
    assert.throws(() => checkPhoneLayout(id, false), /requires the phone tag/);
  }
  assert.throws(
    () =>
      checkStoryAssertions("workspace-phone--conversation", [
        "toBeNull",
        "click",
        "toHaveBeenCalledExactlyOnceWith",
        "toBeVisible",
        "toHaveBeenCalledWith",
        "toHaveBeenCalled",
        "toBeVisible",
      ]),
    /missing successful interaction: click/,
  );
});

test("a delayed tooltip must not obscure the disconnect error", () => {
  const feedback = ["toHaveTextContent", "toBeEnabled", "toHaveBeenCalledOnce"];
  for (const [id, move] of [
    ["workspace-phone--disconnect-failed", "unhover"],
    ["workspace-client--disconnect-workspace-failed", "click"],
  ] as const) {
    checkStoryAssertions(id, [...feedback, move, "toBeNull"]);
    assert.throws(
      () => checkStoryAssertions(id, [...feedback, "toBeNull"]),
      new RegExp("missing successful interaction: " + move),
    );
  }
});

test("the phone diff checks read access separately from repository edits", () => {
  const id = "workspace-files-and-changes--phone-diff";
  const before = ["toBeDisabled", "click", "toBeEnabled"];
  const open = ["click", "toBeDisabled", "click"];
  const append = "toHaveBeenCalledExactlyOnceWith";
  const calls = [...before, "toBeNull", ...open, append, "toHaveBeenLastCalledWith"];
  checkStoryAssertions(id, calls);
  for (const required of ["toBeNull", append]) {
    assert.throws(
      () =>
        checkStoryAssertions(
          id,
          calls.filter((call) => call !== required),
        ),
      new RegExp("missing successful interaction: " + required),
    );
  }
});

test("terminal search must check selection after both navigation actions", () => {
  const id = "workspace-terminal--search";
  const calls = ["toBeVisible", "toBeCloseTo", "click", "toBeCloseTo", "click", "toBeCloseTo"];
  checkStoryAssertions(id, calls);
  assert.throws(
    () => checkStoryAssertions(id, calls.slice(0, -1)),
    /missing successful interaction: toBeCloseTo/,
  );
});

test("comparison retry checks the entire pair in one attachment call", () => {
  const id = "workspace-browser--comparison-retry";
  const calls = ["toHaveTextContent", "toHaveTextContent", "toHaveBeenCalledExactlyOnceWith"];
  checkStoryAssertions(id, calls);
  assert.throws(
    () => checkStoryAssertions(id, calls.slice(0, -1)),
    /missing successful interaction: toHaveBeenCalledExactlyOnceWith/,
    "omitted pair attachment assertion",
  );
});

test("file and Git stories require the decisive control after the review", () => {
  for (const [id, steps] of [
    [
      "workspace-files-and-changes--discard-review",
      ["toBeEnabled", "click", "toBeVisible", "toBeEnabled"],
    ],
    ["workspace-files-and-changes--create-file", ["click", "toBeDisabled", "type", "toBeEnabled"]],
    ["workspace-files-and-changes--read-only-encoding", ["toBeVisible", "toBeNull"]],
    ["workspace-repository--fast-forward", ["click", "toBeVisible", "toBeEnabled"]],
  ] as const) {
    checkStoryAssertions(id, steps);
    assert.throws(
      () => checkStoryAssertions(id, steps.slice(0, -1)),
      /missing successful interaction/,
    );
  }
});

test("agent change stories verify both the undo and pause requests", () => {
  const id = "workspace-navigation--agent-updates";
  const calls = [
    "click",
    "toHaveBeenCalledWith",
    "click",
    "toHaveBeenCalledWith",
    "click",
    "toBeEnabled",
  ];
  checkStoryAssertions(id, calls);
  assert.throws(
    () => checkStoryAssertions(id, calls.toSpliced(3, 1)),
    /missing successful interaction: toHaveBeenCalledWith/,
  );
});
