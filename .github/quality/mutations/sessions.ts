import { shared, type MutationSuite } from "../mutation-case.ts";

const sessionOptionsClientTest = "apps/server/tests/integration/agents/session-options.test.ts";

export const sessionOptions: MutationSuite = {
  name: "session-options",
  client: [
    {
      spec: sessionOptionsClientTest,
      file: shared.queueSubmit,
      from: /self\.chat\s*\.next_model\s*\.clone\(\)\s*\.or_else\(\|\| self\.queued_selection\(\)\),/,
      to: "None,",
      pattern: "^v[12] binds next-message settings to the intended prompt, queued$",
      messages: [
        "v1 saves settings on the intended queued message",
        "v2 saves settings on the intended queued message",
      ],
    },
    {
      spec: sessionOptionsClientTest,
      file: shared.threadCommands,
      from: "if t.chat.approval_revision.as_ref() != Some(&revision)",
      to: "if revision.is_empty()",
      pattern: "^v[12] full access requires a current review and expires on disconnect$",
      messages: [
        "v1 requires the current approval revision",
        "v2 requires the current approval revision",
      ],
    },
    {
      spec: sessionOptionsClientTest,
      file: shared.threadCommands,
      from: "|| t.chat.approval_revision.as_ref() != Some(&revision)",
      to: "|| revision.is_empty()",
      pattern: "^remembered access requires a current confirmed mode",
      messages: ["Saving a default requires the current approval revision"],
    },
    {
      spec: sessionOptionsClientTest,
      file: shared.snapshots,
      from: "view.builtin_providers = Some(d.configured.iter().map(|id| id.to_string()).collect());",
      to: "view.builtin_providers = None;",
      pattern: "^the picker gets configured",
      messages: ["Missing configured picker providers"],
    },
    {
      spec: sessionOptionsClientTest,
      file: shared.session,
      from: "options.push(mode.clone());",
      to: "let _ = mode;",
      pattern: "^v1 legacy mode waits",
      messages: ["Legacy approvals survive a settings refresh"],
    },
    {
      spec: sessionOptionsClientTest,
      file: shared.setup,
      from: "error.code == ErrorCode::INTERNAL_ERROR",
      to: "false",
      pattern: "^v[12] preloads a shared advisory list",
      messages: [
        "v1 must preserve the session after a model rejection",
        "v2 must preserve the session after a model rejection",
      ],
    },
    {
      spec: sessionOptionsClientTest,
      file: shared.setup,
      from: ".is_some_and(|expected| mode.is_none_or(|o| &o.value != expected))",
      to: ".is_some_and(|_| false)",
      pattern: "^v[12] stops on a (mismatched|missing) mode confirmation$",
      messages: [
        "v1 mismatched mode must stop the agent",
        "v1 missing mode must stop the agent",
        "v2 mismatched mode must stop the agent",
        "v2 missing mode must stop the agent",
      ],
    },
  ],
  dependencies: [
    "libs/testing/peers/session-options.ts",
    "apps/server/src/runtime/conversations/next_model.rs",
  ],
};

export const delegation: MutationSuite = {
  name: "delegation",
  client: [
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: "runtime/projects/removal.rs",
      from: "t.has_pending_results()",
      to: "false",
      pattern: "^a child wake waits through model rejection",
      messages: ["Keep the project open for a pending delegated result"],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: "runtime/conversations/task/graph.rs",
      from: "&& !child.owns_active_task(&run.id)",
      to: "&& true",
      pattern: "^archive keeps a waiting delegation",
      messages: ["Show a waiting delegation after archiving its parent"],
    },
    {
      spec: "apps/server/tests/integration/conversations/manual-drafts.test.ts",
      file: "runtime/conversations/new_thread.rs",
      from: 't.meta.fields["manualTaskId"] == task.task_id',
      to: "false",
      pattern: "^two viewers and a retry after restart",
      messages: ["Both viewers must receive the same conversation"],
    },
    {
      spec: "apps/server/tests/integration/conversations/thread-actions.test.ts",
      file: shared.threadCommands,
      from: 't.meta.fields["title"] != expected_title',
      to: "expected_title.is_empty()",
      pattern: "^rename checks the reviewed title before changing one of two matching threads$",
      messages: ["Reject a rename based on a superseded title"],
    },
    {
      spec: "apps/server/tests/integration/conversations/thread-actions.test.ts",
      file: "runtime/conversations/history.rs",
      from: "self.descendants(id, false, active, false, &jobs)",
      to: "Vec::<String>::new()",
      pattern: "^finished descendants follow",
      messages: ["Settle the finished child with its parent"],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: "runtime/conversations/history.rs",
      from: "impact.unfinished > 0",
      to: "false",
      pattern: "^archive preserves unfinished",
      messages: ["Refuse to delete unfinished tasks"],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: "runtime/conversations/task/graph.rs",
      from: "digest.update(serde_json::to_vec(&self.threads[selected].active_task)?);",
      to: "digest.update([]);",
      pattern: "^a follow-up cannot reuse a previous delegated run's empty task revision$",
      messages: ["reject the previous run's task revision"],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: "runtime/conversations/work.rs",
      from: "&& item.source == Source::Agent",
      to: "&& item.source == Source::Plan",
      pattern:
        "^manual and reported work share the board but only their owners can report changes$",
      messages: ["a viewer cannot restart an agent's task"],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: "runtime/conversations/work.rs",
      from: /Stage::Interrupted\s*} else \{\s*Stage::Review/,
      to: "Stage::Interrupted } else { Stage::Completed",
      pattern:
        "^manual and reported work share the board but only their owners can report changes$",
      messages: ["finishing a turn cannot complete an unfinished task"],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: "runtime/conversations/task/graph.rs",
      from: "blockers.push(blocker_id);",
      to: "drop(blocker_id);",
      pattern: "^project blockers belong to runs and survive restart without launching work$",
      messages: ["the second viewer must see both saved blockers"],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: shared.task,
      from: "next_model: task.model.map(",
      to: "next_model: task.model.filter(|_| false).map(",
      pattern: "^v[12] child confirms its requested model before the first prompt",
      messages: [
        "v1 confirm the delegated model before dispatch",
        "v2 confirm the delegated model before dispatch",
      ],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: shared.startup,
      from: /&& self\.unsent_draft\(\)\s+&& self\.outbox\.queue\.is_empty\(\)/,
      to: "&& self.outbox.queue.is_empty()",
      pattern: "^a cold interrupted task cannot be continued",
      messages: ["Provider changes must leave interrupted tasks idle"],
    },
    {
      spec: "apps/server/tests/integration/agents/delegation.test.ts",
      file: shared.updates,
      from: 'schema["properties"][name]["type"] == "integer" && !value.is_i64()',
      to: 'schema["properties"][name]["type"] == "integer" && !value.is_number()',
      pattern: "^form questions wake the owner",
      messages: ["Reject out-of-range form integers before consuming the question"],
    },
  ],
  dependencies: [
    "libs/testing/peers/own-suggestions.ts",
    "libs/testing/peers/session-options.ts",
    "apps/server/src/runtime/conversations/next_model.rs",
  ],
};
