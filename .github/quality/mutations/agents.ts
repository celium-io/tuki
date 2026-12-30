import { shared, type MutationSuite } from "../mutation-case.ts";

const agentToolsClientTest = "apps/server/tests/integration/agents/agent-tools.test.ts";
const agentToolsRustTest = "apps/server/src/" + shared.tools;

export const agentTools: MutationSuite = {
  name: "agent-tools",
  dependencies: ["apps/server/src/runtime/conversations/new_thread.rs"],
  rust: [
    {
      spec: agentToolsRustTest,
      file: shared.tools,
      from: "if !source.chat.configured {",
      to: "if false {",
      test: "runtime::agents::agent_tools::tests::writes_wait_until_the_session_reports_its_mode",
      label: "workspace startup permission check",
      message: "refuse writes before the first settings report",
    },
    {
      spec: agentToolsRustTest,
      file: shared.tools,
      from: "Self::check_write_mode(t)?;",
      to: "",
      test: "runtime::agents::agent_tools::tests::delegated_reports_wait_for_the_new_connection_mode",
      label: "delegated task reporting permission check",
      message: "refuse delegated reports before settings",
    },
  ],
  client: [
    {
      spec: agentToolsClientTest,
      file: "runtime/agents/agent_tools/board.rs",
      from: '"containerId":ids[i]',
      to: '"containerId":null',
      pattern: "^agent diagram commits once",
      messages: ["Bind the label to the created box"],
    },
    {
      spec: agentToolsClientTest,
      file: "runtime/boards.rs",
      from: "Action::Read { .. } if permission != Access::Off => ()",
      to: "Action::Read { .. } => ()",
      pattern:
        "^whiteboard access belongs to this thread and stale agent edits cannot change another shape$",
      messages: ["Board read requires opt-in"],
    },
    {
      spec: agentToolsClientTest,
      file: shared.resources,
      from: "target, Some(item.clone()), old",
      to: "target, None, old",
      pattern: "^agents curate project resources",
      messages: ["Saving a resource must publish the exact reference to another viewer"],
    },
    {
      spec: agentToolsClientTest,
      file: "runtime/agents/agent_tools/threads/message.rs",
      from: 'AgentMessages::Off => return Err("Agent messages are off on this host.".into()),',
      to: "AgentMessages::Off => {},",
      pattern: "^agent messages need one live review",
      messages: ["Off must refuse a follow-up before it starts a turn"],
    },
    {
      spec: agentToolsClientTest,
      file: shared.agentThreads,
      from: "action == Organization::Pin)",
      to: "false)",
      pattern: "^organization tools enforce",
      messages: ["Agent pin must persist the requested state"],
    },
    {
      spec: agentToolsClientTest,
      file: shared.preferences,
      from: "enabled: workspace,",
      to: "enabled: false,",
      pattern: "^new chats use viewer defaults once",
      messages: ["New chats must apply the workspace tools default on discovery"],
    },
    {
      spec: agentToolsClientTest,
      file: shared.preferences,
      from: "let theme_changed = migrate_theme(&mut saved);",
      to: "let theme_changed = false;",
      pattern: "^the saved default theme migrates",
      messages: ["Upgrade the saved default theme on restart"],
    },
  ],
};

export const contextUnifier: MutationSuite = {
  name: "context-unifier",
  client: [
    {
      spec: "apps/server/tests/integration/agents/context-unifier.test.ts",
      file: shared.lifecycle,
      from: "launch.context_guide = guide;",
      to: "launch.context_guide = guide.filter(|_| false);",
      pattern: "^v[12] delivers scoped library",
      messages: ["v1 must receive library guidance", "v2 must receive library guidance"],
    },
  ],
};

const accountsClientTest = "apps/server/tests/integration/agents/accounts.test.ts";

export const accounts: MutationSuite = {
  name: "accounts",
  client: [
    {
      spec: accountsClientTest,
      file: shared.accounts,
      from: "if preview_profile(&agent).is_some() && !preview {",
      to: "if preview_profile(&agent).is_some() && !preview && false {",
      pattern: "^kiro requires opt-in",
      messages: ["A preview account requires explicit consent"],
    },
    {
      spec: accountsClientTest,
      file: shared.accounts,
      from: "for (variable, suffix) in profile_paths(agent) {",
      to: "for (variable, suffix) in profile_paths(agent).take(0) {",
      pattern: "^work in progress blocks removal",
      messages: ["An added account must run in its own folder"],
    },
    {
      spec: accountsClientTest,
      file: shared.accounts,
      from: '"data/opencode/opencode.db"',
      to: '"data/opencode/other.db"',
      pattern: "^opencode requires opt-in",
      messages: ["The login terminal must use the selected profile paths"],
    },
    {
      spec: accountsClientTest,
      file: shared.accounts,
      from: "if delete_folder && let Some(folder) = account.folder {",
      to: "if let Some(folder) = account.folder {",
      pattern: "^work in progress blocks removal",
      messages: ["Tuki deletes a folder only when asked"],
    },
  ],
};

const sessionActionsClientTest = "apps/server/tests/integration/agents/session-actions.test.ts";

export const sessionActions: MutationSuite = {
  name: "session-actions",
  client: [
    {
      spec: sessionActionsClientTest,
      file: shared.threadCommands,
      from: "imported.pending_folder = d.thread(&id)?.pending_folder.clone();",
      to: "imported.pending_folder = None;",
      pattern: "^ACP v[12] keeps the No Project folder on import",
      messages: ["v1 must retain the session folder", "v2 must retain the session folder"],
    },
    {
      spec: sessionActionsClientTest,
      file: shared.runtime,
      from: /t\.composer = Some\(Composer::Closing\);\s*return;/,
      to: "",
      pattern: "^ACP v[12] leaving a blank chat preserves an in-flight session deletion",
      messages: ["v1 must wait for the deletion receipt", "v2 must wait for the deletion receipt"],
    },
  ],
  dependencies: [
    "libs/testing/peers/session-options.ts",
    "apps/server/src/agent/management.rs",
    "apps/server/src/agent/preview/management.rs",
  ],
};
