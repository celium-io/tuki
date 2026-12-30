// Each entry maps to a mutation in the driver or to all cases exercised by a
// single Node test suite. These suites change TypeScript and need no Rust build.
const node = [
  "draft",
  "diagrams",
  "diff-progress",
  "scores",
  "whiteboard",
  "speech",
  "stories",
  "web-host",
  "watch",
];
// Each shard takes about the same time on a hosted runner, including its builds.
// Compare the "Baseline passed" and "Detected" times before moving a suite.
const shards = [
  [...node, "status", "providers", "agent-tools", "context-unifier", "queue", "project-context"],
  ["sessions", "app-storage", "accounts", "phones-workspace", "checkpoints", "merge"],
  ["browser-security", "prompt", "session-options", "diff-comments", "steering", "phones"],
  ["delegation", "predictions", "projects", "worktrees"],
  ["hosts", "boards", "failures", "session-actions", "phrases"],
  ["workflows", "github", "home", "project-actions", "reply-suggestions"],
];
const protocol = ["status", "providers", "sessions"];
const rust = shards.flat().filter((name) => !node.includes(name));

export const manualDrafts = "apps/server/tests/integration/conversations/manual-drafts.test.ts";
export const threadActions = "apps/server/tests/integration/conversations/thread-actions.test.ts";
export const promptRecovery = "apps/server/tests/integration/conversations/prompt-recovery.test.ts";
export const schedules = "apps/server/tests/integration/workflows/schedules.test.ts";
export const capacity = "apps/server/tests/integration/workflows/capacity.test.ts";
export const workflowActions = "apps/server/tests/integration/workflows/workflow-actions.test.ts";
export const promptRewind = "apps/server/tests/integration/conversations/prompt-rewind.test.ts";

export const integrationSuites: Record<string, string> = {
  prompt: "apps/server/tests/integration/conversations/prompt.test.ts",
  steering: "apps/server/tests/integration/conversations/steering.test.ts",
  "session-options": "apps/server/tests/integration/agents/session-options.test.ts",
  phones: "apps/server/tests/integration/pairing/phones.test.ts",
  "phones-workspace": "apps/server/tests/integration/pairing/phones-workspace.test.ts",
  home: "apps/server/tests/integration/workspace/home.test.ts",
  hosts: "apps/server/tests/integration/pairing/hosts.test.ts",
  boards: "apps/server/tests/integration/pairing/boards.test.ts",
  queue: "apps/server/tests/integration/conversations/queue.test.ts",
  "reply-suggestions": "apps/server/tests/integration/conversations/reply-suggestions.test.ts",
  "diff-comments": "apps/server/tests/integration/conversations/diff-comments.test.ts",
  "agent-tools": "apps/server/tests/integration/agents/agent-tools.test.ts",
  "project-context": "apps/server/tests/integration/projects/project-context.test.ts",
  "context-unifier": "apps/server/tests/integration/agents/context-unifier.test.ts",
  "project-actions": "apps/server/tests/integration/projects/project-actions.test.ts",
  projects: "apps/server/tests/integration/projects/projects.test.ts",
  worktrees: "apps/server/tests/integration/projects/worktrees.test.ts",
  github: "apps/server/tests/integration/projects/github.test.ts",
  merge: "apps/server/tests/integration/workspace/workspace.test.ts",
  checkpoints: "apps/server/tests/integration/projects/code-checkpoints.test.ts",
  workflows: "apps/server/tests/integration/workflows/workflows.test.ts",
  "session-actions": "apps/server/tests/integration/agents/session-actions.test.ts",
  delegation: "apps/server/tests/integration/agents/delegation.test.ts",
  accounts: "apps/server/tests/integration/agents/accounts.test.ts",
  predictions: "apps/server/tests/integration/conversations/predictions.test.ts",
  phrases: "apps/server/tests/integration/conversations/phrases.test.ts",
  failures: "apps/server/tests/integration/conversations/failures.test.ts",
};
const clients = Object.keys(integrationSuites);

const inputs = new Map<string, string[]>([
  ["libs/client/src/workspace/diffProgress.ts", ["diff-progress"]],
  ["libs/client/src/workspace/diffProgress.test.ts", ["diff-progress"]],
  ["libs/client/src/automation/workflows/workflowDraft.ts", ["draft"]],
  ["libs/client/src/automation/workflows/workflowDraft.test.ts", ["draft"]],
  ["libs/client/src/platform/session.ts", ["draft", "whiteboard", "watch"]],
  ["libs/client/src/platform/agentRegistry.ts", ["watch"]],
  ["libs/client/src/whiteboard/sketches.ts", ["whiteboard"]],
  ["libs/client/src/whiteboard/sketches.test.ts", ["whiteboard"]],
  ["libs/client/src/whiteboard/shapes.ts", ["whiteboard"]],
  ["libs/client/src/whiteboard/shared.ts", ["whiteboard"]],
  ["libs/client/src/whiteboard/shared.test.ts", ["whiteboard"]],
  ["libs/client/src/host/host.ts", ["whiteboard"]],
  ["libs/client/src/host/preferences.ts", ["whiteboard"]],
  ["libs/client/src/model/activity.ts", ["whiteboard", "watch"]],
  ["libs/client/src/model/attention.ts", ["whiteboard"]],
  ["libs/client/src/model/automationHistory.ts", ["whiteboard"]],
  ["libs/client/src/model/home.ts", ["whiteboard"]],
  ["libs/client/src/model/model.ts", ["whiteboard", "watch"]],
  ["libs/client/src/model/projects.ts", ["watch"]],
  ["libs/client/src/model/snapshots.ts", ["watch"]],
  ["libs/client/src/model/state.ts", ["watch"]],
  ["libs/client/src/model/transcript.ts", ["watch"]],
  ["libs/client/src/platform/preferences.ts", ["whiteboard"]],
  ["libs/client/src/chat/diagram.ts", ["diagrams"]],
  ["libs/client/src/chat/diagram.test.ts", ["diagrams"]],
  ["libs/client/src/chat/planComments.ts", ["draft"]],
  ["libs/client/src/chat/planComments.test.ts", ["draft"]],
  ["libs/client/src/chat/codingScores.ts", ["scores"]],
  ["libs/client/src/chat/codingScores.test.ts", ["scores"]],
  ["libs/client/src/chat/modelChoices.ts", ["scores"]],
  ["libs/client/src/chat/publicCatalog.ts", ["scores"]],
  ["apps/desktop/src/main/dictation.ts", ["speech"]],
  ["apps/desktop/src/main/dictation.test.ts", ["speech"]],
  ["apps/desktop/src/main/audio.ts", ["speech"]],
  ["apps/desktop/src/main/live-preview.ts", ["speech"]],
  ["apps/desktop/src/main/live-preview.test.ts", ["speech"]],
  ["apps/desktop/src/main/speech-engine.ts", ["speech"]],
  ["apps/desktop/src/main/speech-engine.test.ts", ["speech"]],
  ...["spokenWords", "tidySpeech"].flatMap((name): [string, string[]][] => [
    ["libs/client/src/chat/" + name + ".ts", ["speech"]],
    ["libs/client/src/chat/" + name + ".test.ts", ["speech"]],
  ]),
  ["libs/client/src/chat/dictationKey.ts", ["speech"]],
  ["libs/client/src/chat/dictationKey.test.ts", ["speech"]],
  ["apps/desktop/src/main/speech-models.ts", ["speech"]],
  ["apps/desktop/src/main/speech-models.test.ts", ["speech"]],
  ["apps/desktop/tests/story-states.ts", ["stories"]],
  ["apps/desktop/tests/story-states.test.ts", ["stories"]],
  ["apps/mobile/watch.ts", ["watch"]],
  ["apps/mobile/watch.test.ts", ["watch"]],
  ["apps/mobile/status.ts", ["watch"]],
  [
    "libs/testing/phone-host.ts",
    [
      "phones",
      "phones-workspace",
      "home",
      "hosts",
      "boards",
      "diff-comments",
      "reply-suggestions",
      "phrases",
      "steering",
    ],
  ],
  ["libs/testing/linked-hosts.ts", ["hosts", "boards"]],
  ["apps/web/host.ts", ["web-host"]],
  ["apps/web/host.test.ts", ["web-host"]],
  ["apps/server/tests/integration/conversations/prompt-harness.ts", ["prompt", "failures"]],
  [schedules, ["workflows"]],
  [capacity, ["workflows"]],
  [workflowActions, ["workflows"]],
  ["libs/testing/peers/failures.ts", ["failures"]],
  ["apps/server/src/agent/failure.rs", ["failures"]],
  ["apps/server/src/runtime/conversations/failure.rs", ["failures"]],
  ["apps/server/src/runtime/automation/schedules.rs", ["workflows", "predictions"]],
  [manualDrafts, ["delegation"]],
  [
    "apps/server/src/runtime/conversations/new_thread.rs",
    ["agent-tools", "delegation", "projects", "home"],
  ],
  [threadActions, ["delegation"]],
  [promptRecovery, ["prompt"]],
  [promptRewind, ["prompt"]],
  ...clients.map((name): [string, string[]] => [integrationSuites[name]!, [name]]),
  ...[
    "paths",
    "workspace-rpc",
    "server",
    "viewer",
    "threads",
    "workspace",
    "server-environment",
    "peers/agent",
    "peers/github",
  ].map((name): [string, string[]] => ["libs/testing/" + name + ".ts", clients]),
  ["apps/server/tests/websocket.rs", protocol],
  ["apps/server/tests/websocket/providers.rs", ["providers"]],
  ["apps/server/tests/websocket/sessions.rs", ["sessions"]],
  ["apps/server/src/session/commands.rs", rust],
  ["libs/testing/peers/capabilities.ts", rust],
  ["libs/testing/peers/prompt.ts", ["prompt", "failures"]],
  ["libs/testing/peers/steering.ts", ["steering"]],
  ["apps/server/src/agent/steering.rs", ["steering"]],
  ["apps/server/src/runtime/projects/removal.rs", ["projects", "worktrees", "delegation"]],
  ["apps/server/src/runtime/conversations/task/graph.rs", ["delegation"]],
  ["apps/server/src/runtime/conversations/work.rs", ["delegation"]],
  ["apps/server/src/runtime/conversations/history.rs", ["delegation", "worktrees"]],
  [
    "libs/testing/peers/session-options.ts",
    ["session-options", "delegation", "session-actions", "workflows"],
  ],
  [
    "apps/server/src/runtime/conversations/next_model.rs",
    ["prompt", "session-options", "delegation"],
  ],
  ["libs/testing/peers/suggestions.ts", ["prompt"]],
  ["libs/testing/peers/predictions.ts", ["predictions"]],
  ["libs/testing/peers/own-suggestions.ts", ["predictions", "projects", "delegation"]],
  ["apps/server/src/agent/predict.rs", ["predictions"]],
  ["apps/server/src/agent/preview/reopen.rs", ["predictions"]],
  ["apps/server/src/runtime/conversations/suggestions.rs", ["reply-suggestions"]],
  ["apps/server/src/runtime/conversations/predictions.rs", ["predictions"]],
  ["apps/server/src/agent/work.rs", ["status", "prompt"]],
  ["apps/server/src/runtime/conversations/transcript.rs", ["prompt", "failures"]],
  ["apps/server/src/runtime/conversations/quota.rs", ["prompt"]],
  ["apps/server/src/runtime/conversations/profile.rs", ["prompt"]],
  ["apps/server/src/runtime/conversations/profile/page.rs", ["prompt"]],
  ["apps/server/src/storage/sqlite/profile.rs", ["prompt"]],
  ["apps/server/src/browser/documents.rs", ["browser-security"]],
  ["apps/server/src/browser/dialogs.rs", ["browser-security"]],
  ["apps/server/src/browser/events.rs", ["browser-security"]],
  ["apps/server/src/browser/socket.rs", ["browser-security"]],
  ["apps/server/src/browser/mod.rs", ["browser-security"]],
  ["apps/server/src/mcp/apps/builder.rs", ["app-storage"]],
  ["apps/server/src/mcp/apps/tests/builder.rs", ["app-storage"]],
  ["apps/server/src/mcp/apps/writes.rs", ["app-storage"]],
  ["apps/server/src/mcp/apps/tests/writes.rs", ["app-storage"]],
  ["apps/server/src/storage/app_writes.rs", ["app-storage"]],
  ["apps/server/src/storage/sqlite/apps/writes.rs", ["app-storage"]],
  ["apps/server/src/mcp/apps/query.rs", ["app-storage"]],
  ["apps/server/src/mcp/apps/tests.rs", ["app-storage"]],
  ["apps/server/src/storage/sqlite/apps.rs", ["app-storage"]],
  ["apps/server/src/storage/sqlite/apps/tests.rs", ["app-storage"]],
  ["apps/server/src/storage/sqlite/apps/records.rs", ["app-storage"]],
  ["apps/server/src/storage/sqlite/apps/tests/records.rs", ["app-storage"]],
  ["apps/server/src/storage/sqlite/backup/apps.rs", ["app-storage"]],
  ["apps/server/src/storage/sqlite/backup/tests/app_data.rs", ["app-storage"]],
  ["apps/server/src/agent/management.rs", ["providers", "sessions", "session-actions"]],
  ["apps/server/src/agent/preview/management.rs", ["providers", "sessions", "session-actions"]],
  ["apps/server/src/runtime/boards.rs", ["boards", "agent-tools"]],
  ["apps/server/src/runtime/agents/agent_tools/board.rs", ["agent-tools"]],
  ["apps/server/src/runtime/agents/agent_tools/threads/message.rs", ["agent-tools", "queue"]],
  ["apps/server/src/runtime/viewers/phones/devices.rs", ["phones", "phones-workspace", "hosts"]],
  ...[
    "hosts",
    "hosts/incoming",
    "hosts/dispatch",
    "hosts/execution",
    "hosts/list",
    "hosts/outgoing",
    "hosts/registry",
    "hosts/relay",
  ].map((name): [string, string[]] => [
    "apps/server/src/runtime/viewers/" + name + ".rs",
    ["hosts"],
  ]),
  ["apps/server/src/runtime/workspace/repository.rs", ["merge"]],
  ["apps/server/src/runtime/workspace/repository/conflicts.rs", ["merge"]],
  ["apps/server/src/runtime/workspace/document.rs", ["phones-workspace", "checkpoints"]],
  ["apps/server/src/runtime/workspace/checkpoints.rs", ["checkpoints"]],
  ["apps/server/src/runtime/projects/project_actions/verification.rs", ["project-actions"]],
  ["apps/server/src/runtime/workspace/github/draft.rs", ["github"]],
  ["apps/server/src/runtime/workspace/github/write.rs", ["github"]],
  ["apps/server/src/runtime/workspace/github/lines.rs", ["github"]],
  ["apps/server/src/runtime/workspace/github/search.rs", ["github"]],
  ["apps/server/src/runtime/workspace/github/reviews.rs", ["github"]],
  ["apps/server/src/runtime/workspace/github/read.rs", ["github"]],
  ["apps/server/src/runtime/workspace/github/watch.rs", ["github"]],
  ["apps/server/src/runtime/workspace/github/trends.rs", ["github"]],
  ["apps/server/src/runtime/automation/workflows.rs", ["workflows"]],
  ["apps/server/src/runtime/automation/workflows/run.rs", ["workflows"]],
  ["apps/server/src/runtime/automation/workflows/hooks.rs", ["workflows"]],
  ["apps/server/src/suggestions.rs", ["prompt"]],
]);

export const mutationTool = /^\.github\/quality\/(?:run-mutations|mutations|mutation-target)\.ts$/;

function casesFor(path: string) {
  const cases = inputs.get(path);
  if (cases) return cases;
  if (mutationTool.test(path)) return shards.flat();
  if (path.startsWith("apps/server/tests/integration/")) return [];
  if (path.startsWith("apps/server/")) {
    // Browser-only tests do not participate in the WebSocket or Node suites.
    if (path === "apps/server/tests/browser.rs") return [];
    // Shared routing, persistence and adapter fixtures can affect any Rust case.
    return rust;
  }
  return [];
}

export function mutationShards(paths?: string[]) {
  const selected = new Set(paths ? paths.flatMap(casesFor) : shards.flat());
  return shards
    .map((group) => group.filter((name) => selected.has(name)).join(" "))
    .filter(Boolean);
}

// Half of the shards hold only client cases and can build independently while the
// other worker runs the Rust controls and the remaining cases. Leave CI shards alone.
export function mutationWorkers(selected: string[], jobs: number, cpus: number, gib: number) {
  const serial = { primary: selected, secondary: [], jobs, otherJobs: 0 };
  if (!Number.isSafeInteger(jobs) || jobs < 2 || cpus < 8 || gib < 16) return serial;
  if (!clients.every((name) => selected.includes(name))) return serial;
  const separate = new Set(shards.slice(shards.length / 2).flat());
  const otherJobs = Math.floor(jobs / 2);
  return {
    primary: selected.filter((name) => !separate.has(name)),
    secondary: selected.filter((name) => separate.has(name)),
    jobs: jobs - otherJobs,
    otherJobs,
  };
}
