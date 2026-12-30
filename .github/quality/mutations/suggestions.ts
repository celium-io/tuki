import { shared, type MutationSuite } from "../mutation-case.ts";

const predictionsClientTest = "apps/server/tests/integration/conversations/predictions.test.ts";

export const predictions: MutationSuite = {
  name: "predictions",
  client: [
    {
      spec: predictionsClientTest,
      file: "agent/predict.rs",
      from: "Some(names) if names.is_empty() => {}",
      to: "Some(_) => {}",
      pattern: "^the conversation waits until every MCP server in the agent's settings is off$",
      messages: ["every configured server must be off before the conversation is sent"],
    },
    {
      spec: predictionsClientTest,
      file: "runtime/conversations/predictions.rs",
      from: "viewed && thread.awaits_message()",
      to: "viewed || thread.awaits_message()",
      pattern: "^typing or leaving while the agent starts keeps the conversation back$",
      messages: ["a draft must stop the request"],
    },
    {
      spec: predictionsClientTest,
      file: shared.runtime,
      from: "(automated || !d.agent_suggestions())",
      to: "(automated && !d.agent_suggestions())",
      pattern: "^a scheduled run gets no suggestion from either source$",
      messages: ["agent must not answer an automatic message"],
    },
    {
      spec: predictionsClientTest,
      file: shared.lifecycle,
      from: "Suggestions::AfterSchedule",
      to: "Suggestions::On",
      pattern: "^v[12] disables prediction at the agent for scheduled work$",
      messages: ["v1 scheduled prediction", "Claude must not predict a scheduled follow-up"],
    },
    {
      spec: predictionsClientTest,
      file: shared.preview,
      from: "if active || waiting || !reopen.due(wanted) => {}",
      to: "if active || waiting || !reopen.due(wanted) || true => {}",
      pattern:
        "^a connected Claude stops and starts predicting without losing the thread's access$",
      messages: ["Claude must restart before it gets the next message"],
    },
    {
      spec: predictionsClientTest,
      file: shared.lifecycle,
      from: "is_some_and(|t| !t.background_work())",
      to: "is_some_and(|_| true)",
      pattern: "^a setting change never interrupts background work or an unsent thread$",
      messages: ["the work must keep running"],
    },
    {
      spec: predictionsClientTest,
      file: "agent/preview/reopen.rs",
      from: '|| !["model", "mode"]',
      to: '|| false && !["model", "mode"]',
      pattern: "^a stuck restart sends nothing, and the next message reconnects$",
      messages: ["an unconfirmed session must not get the message"],
    },
  ],
  dependencies: [
    "apps/server/src/runtime/automation/schedules.rs",
    "libs/testing/peers/predictions.ts",
    "libs/testing/peers/own-suggestions.ts",
  ],
};

export const replySuggestions: MutationSuite = {
  name: "reply-suggestions",
  client: [
    {
      spec: "apps/server/tests/integration/conversations/reply-suggestions.test.ts",
      file: "runtime/conversations/suggestions.rs",
      from: "Some(row),",
      to: "None,",
      pattern: "^separate suggestion launches keep their source",
      messages: ["A saved suggestion must not launch twice after restart"],
    },
  ],
  dependencies: ["libs/testing/phone-host.ts"],
};
