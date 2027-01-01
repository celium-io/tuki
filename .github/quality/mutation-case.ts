interface Change {
  file: string;
  spec: string;
  from: string | RegExp;
  to: string;
}

export interface NodeMutation extends Change {
  root: string;
  imports?: string[];
  name: string;
  message: string;
}

export interface RustMutation extends Change {
  test: string;
  label: string;
  message: string;
}

export interface ClientMutation extends Change {
  pattern: string;
  messages: string[];
  windowsOnly?: boolean;
  isolateBaseline?: boolean;
}

export interface MutationSuite {
  name: string;
  dependencies?: string[];
  node?: NodeMutation[];
  rust?: RustMutation[];
  client?: ClientMutation[];
}

// These modules also serve callers outside the suites that mutate them.
// Editing one must still select every server mutation.
export const shared = {
  agent: "agent.rs",
  preview: "agent/preview.rs",
  setup: "agent/setup.rs",
  accounts: "runtime/agents/accounts.rs",
  tools: "runtime/agents/agent_tools.rs",
  agentThreads: "runtime/agents/agent_tools/threads.rs",
  events: "runtime/conversations/events.rs",
  lifecycle: "runtime/conversations/lifecycle.rs",
  conversations: "runtime/conversations/mod.rs",
  queue: "runtime/conversations/queue.rs",
  queueAttachments: "runtime/conversations/queue/attachments.rs",
  queueDispatch: "runtime/conversations/queue/dispatch.rs",
  queueDrafts: "runtime/conversations/queue/drafts.rs",
  queueReview: "runtime/conversations/queue/review.rs",
  queueSubmit: "runtime/conversations/queue/submit.rs",
  startup: "runtime/conversations/startup.rs",
  task: "runtime/conversations/task.rs",
  runtime: "runtime/mod.rs",
  preferences: "runtime/preferences.rs",
  actions: "runtime/projects/project_actions.rs",
  resources: "runtime/projects/resources.rs",
  worktrees: "runtime/projects/worktrees.rs",
  commands: "runtime/viewers/commands.rs",
  connection: "runtime/viewers/connection.rs",
  phones: "runtime/viewers/phones.rs",
  snapshots: "runtime/viewers/snapshots.rs",
  threadCommands: "runtime/viewers/thread_commands.rs",
  git: "runtime/workspace/git.rs",
  terminal: "runtime/workspace/terminal.rs",
  session: "session.rs",
  sessionCommands: "session/commands.rs",
  sqlite: "storage/sqlite.rs",
  updates: "updates.rs",
};
