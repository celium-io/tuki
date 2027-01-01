import { test } from "node:test";
import assert from "node:assert/strict";
import { checkStoryOutcome, checkStoryAssertions, checkPhoneLayout } from "./story-states.ts";

test("copy feedback requires a complete retry without a stale warning", () => {
  const id = "workspace-whiteboard--keep-private-copy";
  const outcome = { attempts: [8, 8], feedback: "Copied", warning: false };
  checkStoryOutcome(id, outcome);
  for (const change of [
    { attempts: [8] },
    { attempts: [8, 0] },
    { feedback: "" },
    { warning: true },
  ]) {
    assert.throws(() => checkStoryOutcome(id, { ...outcome, ...change }), /Retry copying/);
  }
});

test("a delayed GitHub comment cannot replace a newer draft or target another pull request", () => {
  const id = "workspace-github--live-checks";
  const target = {
    type: "github",
    threadId: "thread",
    repo: "example/project",
    trackedId: undefined,
  };
  const comment = { type: "comment", id: "12", body: "First" };
  const outcome = {
    lines: [
      { ...target, action: { type: "reviewLines", id: "12", head: "c".repeat(40), page: 1 } },
    ],
    staleDiff: false,
    reviewDraft: "Keep this",
    replyDraft: "Check this branch",
    reviewType: "comment",
    write: [{ ...target, action: { type: "write", change: comment } }],
    newer: "Second",
    read: [{ ...target, action: { type: "read", kind: "pull", id: "12" } }],
    staleError: false,
    accepted: "GitHub accepted the action.",
  };
  checkStoryOutcome(id, outcome);
  for (const change of [
    { lines: [{ ...target, action: { type: "reviewLines", id: "12", head: "c".repeat(40) } }] },
    { lines: [{ ...target, action: { ...outcome.lines[0]!.action, page: 2 } }] },
    { write: [{ ...outcome.write[0], trackedId: "other-checkout" }] },
    { write: [{ ...target, action: { type: "write", change: { ...comment, id: "13" } } }] },
    { reviewType: "APPROVE" },
    { replyDraft: undefined },
    { newer: "" },
    { staleDiff: true },
    { staleError: true },
  ]) {
    assert.throws(() => checkStoryOutcome(id, { ...outcome, ...change }), /Keep reviews/);
  }
});

test("typing during output leaves neighbors alone and invalidates stale archive review", () => {
  const id = "workspace-client--application";
  const outcome = {
    discardedCopies: [["map"]],
    neighborOpen: false,
    expiredCopy: "Check the crossing",
    exposed: false,
    expiredMain: "Review the trail map",
    expiredSide: "Check the bridge",
    mainLocked: true,
    sideLocked: true,
    expiredAfterRestore: false,
    previewed: true,
    cancelled: "",
    afterEscape: [],
    composerFocused: true,
    reopened: true,
    removed: "",
    afterRemoval: [],
    draft: "Draft",
    titleReads: 0,
    timestampReads: 0,
    parentReads: 0,
    canArchive: true,
    staleArchiveBlocked: true,
  };
  checkStoryOutcome(id, outcome);
  for (const change of [
    { discardedCopies: [["bridge"]] },
    { neighborOpen: true },
    { expiredCopy: "" },
    { draft: "Dr" },
    { expiredSide: "Review the trail map" },
    { mainLocked: false },
    { afterRemoval: [["switch"]] },
    ...Object.keys(outcome).map((key) => ({ [key]: undefined })),
    { titleReads: 1 },
    { timestampReads: 1 },
    { parentReads: 1 },
    { canArchive: undefined },
    { staleArchiveBlocked: false },
  ]) {
    assert.throws(() => checkStoryOutcome(id, { ...outcome, ...change }), /Keep neighboring rows/);
  }
});

test("an unavailable checkout blocks Enter and keeps the task until it returns", () => {
  const id = "workspace-scheduled-tasks--project-defaults";
  const outcome = {
    roots: ["D:/projects/trails", "D:/projects/shop-docs"],
    available: true,
    unavailable: true,
    selected: "D:/worktrees/shop-test",
    blocked: true,
    requests: [],
    retained: "Report failed tests",
    restored: true,
  };
  checkStoryOutcome(id, outcome);
  for (const change of [
    { selected: outcome.roots[0] },
    { blocked: false },
    { requests: [[{ type: "createSchedule" }]] },
    { retained: "" },
    { restored: undefined },
  ]) {
    assert.throws(() => checkStoryOutcome(id, { ...outcome, ...change }), /Block the unavailable/);
  }
});

test("a project with the same name cannot replace the chosen folder", () => {
  const id = "workspace-client--project-choice";
  const root = "D:/projects/trails";
  const other = "D:/park/trails";
  const command = { type: "newThread", root, provider: null, draft: "", parentId: null };
  const outcome = { roots: ["", other, root], beforeChoice: [], created: [[command]] };
  checkStoryOutcome(id, outcome);
  for (const change of [
    { roots: ["", "D:/trees/old-route", root] },
    { beforeChoice: [[command]] },
    { created: [[{ ...command, root: other }]] },
  ]) {
    assert.throws(() => checkStoryOutcome(id, { ...outcome, ...change }), assert.AssertionError);
  }
  const phone = "workspace-phone--thread-list";
  const automated = "D:/trees/forecast";
  const atlas = "D:/projects/atlas";
  const selected = {
    automated,
    remaining: [root, atlas],
    created: [[{ ...command, root: atlas }]],
  };
  checkStoryOutcome(phone, selected);
  assert.throws(
    () => checkStoryOutcome(phone, { ...selected, remaining: [root, automated] }),
    assert.AssertionError,
  );
  assert.throws(() => checkStoryOutcome(phone, { ...selected, created: [[command]] }), /Open only/);
});

test("comparison retry attaches the original frames together and in order", () => {
  const id = "workspace-browser--comparison-retry";
  const before = { name: "Before.png", mimeType: "image/png", frame: "before" };
  const after = { name: "After.png", mimeType: "image/png", frame: "after" };
  checkStoryOutcome(id, { captures: [[before, after]] });
  for (const captures of [
    undefined,
    [[before], [after]],
    [[before, { ...after, frame: "before" }]],
    [[after, before]],
  ]) {
    assert.throws(() => checkStoryOutcome(id, { captures }), /Attach both frames/);
  }
});

test("a rejected folder keeps the quoted input while submitting the unquoted path", () => {
  const id = "workspace-navigation--open-project-retry";
  const submitted = [["C:/Projects/Trail maps"]];
  const retained = '"C:/Projects/Trail maps"';
  checkStoryOutcome(id, { submitted, retained });
  assert.throws(() => checkStoryOutcome(id, { submitted }), /Keep the quoted path/);
  assert.throws(
    () => checkStoryOutcome(id, { submitted, retained: submitted[0]![0] }),
    /Keep the quoted path/,
  );
  assert.throws(
    () => checkStoryOutcome(id, { submitted: [[retained]], retained }),
    /Submit the unquoted path/,
  );
});

test("copy feedback precedes reset and copying preserves Markdown", () => {
  const id = "chat-message--copy-reset";
  const clipboard = [["The **trail map** is ready."]];
  checkStoryOutcome(id, { clipboard, feedback: "Copied" });
  assert.throws(() => checkStoryOutcome(id, { clipboard }), /Acknowledge the copy/);
  assert.throws(
    () => checkStoryOutcome(id, { clipboard, feedback: "Copy" }),
    /Acknowledge the copy/,
  );
  assert.throws(
    () => checkStoryOutcome(id, { clipboard: [["The trail map is ready."]], feedback: "Copied" }),
    /Copy the original Markdown/,
  );
});

test("search scrolls inside the code block", () => {
  const id = "workspace-client--long-code-match";
  checkStoryOutcome(id, { codeScroll: 42 });
  for (const codeScroll of [undefined, 0, -1, "42"]) {
    assert.throws(() => checkStoryOutcome(id, { codeScroll }), /Scroll inside/);
  }
});

test("the diagram fits the window and shows its own source", () => {
  const id = "workspace-client--survey-diagram";
  const source = "flowchart LR\nA[Survey] --> B[Review]";
  checkStoryOutcome(id, { fit: "true", source });
  for (const fit of [undefined, "false"]) {
    assert.throws(() => checkStoryOutcome(id, { fit, source }), /Fit the diagram/);
  }
  for (const changed of [undefined, "flowchart LR"]) {
    assert.throws(
      () => checkStoryOutcome(id, { fit: "true", source: changed }),
      /Show the diagram source/,
    );
  }
});

test("approval status and cancellation belong to the file request", () => {
  const id = "workspace-client--waiting-for-approval";
  const action = { type: "respond", requestId: "file", optionId: null };
  const command = { type: "thread", threadId: "demo", handoffPosition: undefined, action };
  const cancellation = [[command]];
  const approvalStatus = "Waiting for approval";
  checkStoryOutcome(id, { approvalStatus, cancellation });
  assert.throws(() => checkStoryOutcome(id, { cancellation }), /Show status inside/);
  for (const changed of [
    { ...command, threadId: "another" },
    { ...command, action: { ...action, requestId: "other" } },
    { ...command, action: { ...action, optionId: "allow" } },
  ]) {
    assert.throws(
      () => checkStoryOutcome(id, { approvalStatus, cancellation: [[changed]] }),
      /Cancel only the file/,
    );
  }
});

test("upload errors must exercise separate file and byte limits", () => {
  const count = "workspace-client--attachment-count-limit";
  const size = "workspace-client--attachment-size-limit";
  const small = { sizes: Array(8).fill(4) };
  const large = { sizes: [512 * 1024 * 1024 + 1] };
  checkStoryOutcome(count, small);
  checkStoryOutcome(size, large);
  assert.throws(() => checkStoryOutcome(count, large), /eight small files/);
  assert.throws(() => checkStoryOutcome(size, small), /one large file/);
  assert.throws(() => checkStoryOutcome(size, { sizes: [4] }), /one large file/);
});

test("only the linked host receives the side chat and reports its failure", () => {
  const id = "workspace-thread-details--empty";
  const command = {
    type: "newSideChat",
    parentId: "route",
    handoffPosition: undefined,
    draft: "",
    command: null,
  };
  const outcome = {
    linked: [[command]],
    local: [],
    linkedError: "Error: Cannot create side chat",
    localError: "Local error",
  };
  checkStoryOutcome(id, outcome);
  for (const change of [
    { linked: [[{ ...command, parentId: "other" }]] },
    { local: [[command]] },
    { linkedError: outcome.localError },
    { localError: outcome.linkedError },
  ]) {
    assert.throws(() => checkStoryOutcome(id, { ...outcome, ...change }), assert.AssertionError);
  }
});

test("the first send and plan review reject a changed destination or operation", () => {
  const submit = {
    type: "submit",
    expectedProvider: "codex",
    expectedModel: "meadow",
    text: "Show the route",
  };
  const append = {
    type: "appendPlanComments",
    draft: "Keep the report short.",
    comments: [
      {
        source: { type: "current", version: "original", position: 1 },
        feedback: "Plan step 2\n> Run the Rust tests\nInclude the integration tests.",
      },
    ],
  };
  for (const [id, key, action] of [
    ["workspace-client--first-prompt", "firstPrompt", submit],
    ["chat-plan-review--added", "append", append],
  ] as const) {
    const command = { type: "thread", threadId: "demo", action };
    const restart = { blockedRestart: [], allowedRestart: [["restart", "2"]] };
    const outcome = { ...restart, [key]: [[command]] };
    checkStoryOutcome(id, outcome);
    if (key === "append") {
      for (const change of [
        { blockedRestart: undefined },
        { blockedRestart: restart.allowedRestart },
        { allowedRestart: undefined },
        { allowedRestart: [["restart", "1"]] },
      ])
        assert.throws(
          () => checkStoryOutcome(id, { ...outcome, ...change }),
          assert.AssertionError,
        );
    }
    for (const calls of [
      [],
      [[command], [command]],
      [[command, command]],
      [[{ ...command, threadId: "wrong" }]],
      [[{ ...command, action: { ...action, type: "stop" } }]],
    ]) {
      assert.throws(
        () => checkStoryOutcome(id, { ...outcome, [key]: calls }),
        assert.AssertionError,
      );
    }
  }
});

test("a changed step blocks the action and never submits stale feedback", () => {
  const id = "chat-plan-review--changed-plan";
  checkStoryOutcome(id, { staleStepDisabled: true, staleRequests: 0 });
  assert.throws(() => checkStoryOutcome(id, { staleRequests: 0 }), /Disable adding/);
  assert.throws(
    () => checkStoryOutcome(id, { staleStepDisabled: true, staleRequests: 1 }),
    /Never submit/,
  );
});

test("the whiteboard checks the grant and waits for the cancelled picture", () => {
  const grant = { type: "grant", id: "request", revision: "one", access: "edit" };
  const access = "workspace-whiteboard--board-access";
  checkStoryOutcome(access, { grants: [["demo", grant]] });
  assert.throws(() => checkStoryOutcome(access, { grants: [["other", grant]] }), /Grant edit/);
  const cancel = "workspace-whiteboard--cancel-attaching";
  checkStoryOutcome(cancel, { rendering: true, attachmentCount: 0 });
  assert.throws(() => checkStoryOutcome(cancel, { attachmentCount: 0 }), /Hold the picture/);
  assert.throws(
    () => checkStoryOutcome(cancel, { rendering: true, attachmentCount: 1 }),
    /Do not attach/,
  );
});

test("a successful preview cannot stand in for launching, rejection or draft review", () => {
  const garden = ["D:/projects/garden", { type: "document", path: "index.html" }, undefined];
  for (const [id, result] of [
    [
      "workspace-browser--blank",
      { opened: [["https://example.org/first"]], continued: "https://example.org/next/details" },
    ],
    [
      "workspace-browser--invalid-address",
      {
        navigation: [[{ type: "navigate", id: "chart", url: "https://example.org/first" }]],
        address: "https://example.org/first",
      },
    ],
    [
      "workspace-client--streamed-browser",
      { connecting: 0, back: [[{ type: "back", id: "acp" }]], stopped: 1, removed: 1, active: 1 },
    ],
    [
      "workspace-files-and-changes--preview-file",
      {
        refresh: garden,
        returned: garden,
        browse: ["D:/projects/orchard", { type: "files", path: "" }, undefined],
        staleDialog: false,
        staleError: false,
        linked: true,
        attachments: [["index.html"]],
        previews: [["<h1>Garden plan</h1>", "index.html"]],
      },
    ],
    ["workspace-files-and-changes--html-link", { launches: 1, previews: 0 }],
    ["workspace-project-actions--run-project", { operations: ["inspect"], launches: 0 }],
    [
      "workspace-browser--offline-preview",
      {
        sourceTab: ["chart"],
        afterLateSource: "",
        renders: [[{ type: "render", html: "<h1>Visits</h1>", title: undefined }]],
        retainedHtml: "<h1>Visits</h1>",
      },
    ],
    ["workspace-prompt-tools--transcript-ready", { pendingDraft: "Review this today", sends: 0 }],
  ] as const) {
    checkStoryOutcome(id, result);
    for (const key of Object.keys(result)) {
      assert.throws(
        () => checkStoryOutcome(id, { ...result, [key]: undefined }),
        assert.AssertionError,
      );
    }
  }
});

test("mounting the story does not check a control", () => {
  const method = "toBeVisible";
  checkStoryAssertions("example", [{ method, target: "button" }]);
  for (const target of ["body", "html", "storybook-root"]) {
    assert.throws(
      () => checkStoryAssertions("example", [{ method, target }]),
      /needs a successful DOM or action assertion/,
    );
  }
});

test("a generic expectation does not establish a DOM or action result", () => {
  for (const method of ["toBe", "toHaveLength", "toHaveProperty"]) {
    assert.throws(
      () => checkStoryAssertions("example", [{ method }]),
      /needs a successful DOM or action assertion/,
    );
  }
});

test("phone recovery keeps the comment visible after cancelling discard", () => {
  const id = "chat-plan-review--recover-comment";
  const outcome = {
    discarded: true,
    readOnly: true,
    confirmation: "Keep editing",
    kept: "Check the report",
    canDiscard: true,
  };
  checkStoryOutcome(id, outcome);
  for (const key of Object.keys(outcome))
    assert.throws(
      () => checkStoryOutcome(id, { ...outcome, [key]: undefined }),
      /Keep the recovered/,
    );
  assert.throws(
    () => checkStoryOutcome(id, { ...outcome, kept: "Remove this copy" }),
    /Keep the recovered/,
  );
});

test("phone stories cannot silently switch to desktop checks", () => {
  for (const id of [
    "chat-plan-review--recover-comment",
    "workspace-personal-apps--phone-restore",
    "workspace-git-suggestions--suggested-text",
    "preferences-settings--project-display-rejected",
    "workspace-phone--conversation",
    "workspace-client--narrow-model",
    "workspace-client--review-queue",
    "workspace-client--phone-approval",
    "workspace-client--unsupported-attachment",
    "workspace-client--empty-phone",
    "workspace-client--phone-project-menu",
    "workspace-whiteboard--on-phone",
  ]) {
    checkPhoneLayout(id, true);
    assert.throws(() => checkPhoneLayout(id, false), /requires the phone tag/);
  }
});
