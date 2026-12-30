import { shared, type MutationSuite } from "../mutation-case.ts";

const queueClientTest = "apps/server/tests/integration/conversations/queue.test.ts";

export const queue: MutationSuite = {
  name: "queue",
  client: [
    {
      spec: "apps/server/tests/integration/conversations/stash.test.ts",
      file: shared.queueDrafts,
      from: "draft_order(&files, item)",
      to: "{ let _ = item; 0 }",
      pattern: "^Stash detaches inline files in reading order",
      messages: ["Keep reading order when Stash clears file positions"],
    },
    {
      spec: queueClientTest,
      file: shared.queue,
      from: "self.queue_revision().as_deref() != Some(revision)",
      to: "revision.is_empty()",
      pattern: "^resume requires the reviewed queue in order$",
      messages: ["Reject resume before releasing a changed queue"],
    },
    {
      spec: queueClientTest,
      file: shared.threadCommands,
      from: /\bgeneration != t\.meta\.draft_generation(?=\s+\|\|)/,
      to: "false",
      pattern: "^one draft generation survives concurrent sends and identical retyping$",
      messages: ["Reject a consumed generation even when the text matches"],
    },
    {
      spec: queueClientTest,
      file: shared.queueAttachments,
      from: /self\.outbox_mut\(\)\.queue\.pop_back\(\);(?=\s+return Err\(error\);\s+\}\s+return Ok)/,
      to: "",
      pattern: "^a rejected attachment write cannot append a queued send or change a draft$",
      messages: ["Rejected copy must leave the original queue intact"],
    },
    {
      spec: queueClientTest,
      file: shared.queueSubmit,
      from: "self.meta.draft_generation = generation;",
      to: "",
      pattern: "^a rejected attachment write cannot append a queued send or change a draft$",
      messages: ["A refused queued send must leave the draft generation available for retry"],
    },
    {
      spec: queueClientTest,
      file: shared.queueSubmit,
      from: ".map(|f| f.at)",
      to: ".map(|_| end)",
      pattern:
        "^inline attachments keep their place across queue edits and reject stale or split offsets$",
      messages: ["Queued file must stay at the paste position"],
    },
  ],
  dependencies: ["apps/server/src/runtime/agents/agent_tools/threads/message.rs"],
};

const promptSpec = "apps/server/tests/integration/conversations/prompt.test.ts";
const promptRecoverySpec = "apps/server/tests/integration/conversations/prompt-recovery.test.ts";
const promptRewindSpec = "apps/server/tests/integration/conversations/prompt-rewind.test.ts";

export const prompt: MutationSuite = {
  name: "prompt",
  client: [
    {
      spec: promptRecoverySpec,
      file: "runtime/conversations/quota.rs",
      from: '"scheduled": false',
      to: '"scheduled": true',
      pattern: "^quota rejection waits for consent and resumes once after restart$",
      messages: ["Wait for consent before scheduling quota recovery"],
    },
    {
      spec: promptSpec,
      file: shared.sessionCommands,
      from: 'let uri = named_uri.unwrap_or_else(|| format!("tuki://attachment/{index}"));',
      to: 'let uri = format!("tuki://attachment/{index}");',
      pattern: "^named resources keep their encoded filename and the agent reports a patch$",
      messages: ["Keep the encoded attachment filename"],
    },
    {
      spec: promptSpec,
      file: "runtime/conversations/transcript.rs",
      from: "&& !side_prompt",
      to: "&& { let _ = side_prompt; true }",
      pattern: "^a side chat keeps the typed question when the agent echoes the background$",
      messages: ["Keep the side question separate from background"],
    },
    {
      spec: promptSpec,
      file: "runtime/conversations/profile.rs",
      from: "t.pause(at);",
      to: "",
      pattern: "^ACP v1 profiles one partially updated tool across an approval$",
      messages: ["split execution at approval"],
    },
    {
      spec: promptSpec,
      file: "storage/sqlite/profile.rs",
      from: "for (seq, span) in (from..).zip(spans) {",
      to: "for (seq, span) in (from..).zip(spans).take(0) {",
      pattern: "^ACP v1 profiles one partially updated tool across an approval$",
      messages: ["read stored activity spans"],
    },
    {
      spec: promptSpec,
      file: shared.preview,
      from: "s.record(Receipt::Cancelled).await?;",
      to: "s.record(Receipt::Rejected).await?;",
      pattern: "^stopping before the receipt keeps transmitted work without a retry$",
      messages: ["keep stopped work recorded with the profiler hidden"],
    },
    {
      spec: promptSpec,
      file: shared.conversations,
      from: /self\.meta\.fields\["running"\] = json!\(false\);(?=\s+self\.chat\.status = ThreadStatus::Stopping;)/,
      to: "",
      pattern: "^a stop remains cancelled across a crash before the adapter replies$",
      messages: ["cancelled work must not be resumable"],
    },
    {
      spec: promptRecoverySpec,
      file: shared.queueDispatch,
      from: "prompt: self.outgoing_prompt(queued.prompt.clone(), position),",
      to: 'prompt: Prompt { text: "stale draft".into(), ..queued.prompt.clone() },',
      pattern: "^submissions during an ordinary acknowledgement wait run in order$",
      messages: ["The adapter must receive the submitted prompts in order"],
    },
    {
      spec: promptRewindSpec,
      file: shared.events,
      from: "self.entries.retain(|e| !remove(e));",
      to: "",
      pattern: "^ACP v2 rewind across viewers and restart, fault=none$",
      messages: ["rewind publishes only committed history"],
    },
    {
      spec: promptRewindSpec,
      file: shared.conversations,
      from: "if std::mem::take(&mut self.chat.dispatch_after_save) {",
      to: "if false {",
      pattern: "^ACP v2 automatically applies a queued model after rewind$",
      messages: ["Resume model selection on the rewind receipt"],
    },
    {
      spec: promptSpec,
      file: shared.queueSubmit,
      from: "(None, None) => None,",
      to: "(None, _) => None,",
      pattern: "^v[12] rejects a stale suggested draft",
      messages: [
        "v1 must reject a stale suggestion before sending",
        "v2 must reject a stale suggestion before sending",
      ],
    },
    {
      spec: promptSpec,
      file: shared.queueSubmit,
      from: "draft.provider != self.meta.provider || draft.handoff != self.handoff_position()",
      to: "false",
      pattern: "^v[12] requires an edit before sending a suggestion across a handoff",
      messages: [
        "Missing expected rejection: v1 must not replay a previous agent's suggestion",
        "Missing expected rejection: v2 must not replay a previous agent's suggestion",
      ],
    },
    {
      spec: promptSpec,
      file: "suggestions.rs",
      from: "    Ok(blocks)",
      to: "    blocks.reverse(); Ok(blocks)",
      pattern: "^v[12] preserves an unedited suggestion",
      messages: [
        "v1 sends the original suggestion blocks",
        "v2 sends the original suggestion blocks",
      ],
    },
  ],
  dependencies: [
    "apps/server/tests/integration/conversations/prompt-harness.ts",
    "libs/testing/peers/prompt.ts",
    "apps/server/src/runtime/conversations/next_model.rs",
    "libs/testing/peers/suggestions.ts",
    "apps/server/src/agent/work.rs",
    "apps/server/src/runtime/conversations/profile/page.rs",
  ],
};

const failuresClientTest = "apps/server/tests/integration/conversations/failures.test.ts";

export const failures: MutationSuite = {
  name: "failures",
  client: [
    {
      spec: failuresClientTest,
      file: shared.snapshots,
      from: 'chat["resumeHistoryRecipient"] = json!(d.provider_name(&t.meta.provider));',
      to: 'chat["resumeHistoryRecipient"] = json!("Another agent");',
      pattern: "^switching with history keeps the queue paused until it is resumed$",
      messages: ["Resume must disclose the pending history transfer"],
    },
    {
      spec: failuresClientTest,
      file: shared.threadCommands,
      from: 'if t.meta.fields["archived"] == true && needs_agent(&action) {',
      to: "if false && needs_agent(&action) {",
      pattern: "^an archived conversation keeps its draft and queue until it is restored$",
      messages: ["An archived conversation must not reach an agent"],
    },
    {
      spec: failuresClientTest,
      file: "runtime/conversations/failure.rs",
      from: "if !signed_in(state) {",
      to: "if true {",
      pattern: "^signing in clears the warning and keeps the message paused \\(signin v1\\)$",
      messages: ["A confirmed account must clear the warning"],
    },
    {
      spec: failuresClientTest,
      file: shared.runtime,
      from: 'match patch["state"].as_str() {',
      to: 'match Some(patch["state"].as_str().unwrap_or("authenticated")) {',
      pattern: "^a usage report cannot stand in for signing in \\(v1\\)$",
      messages: ["Only a confirmed account may clear the warning"],
    },
    {
      spec: failuresClientTest,
      file: "runtime/conversations/transcript.rs",
      from: "if !files && text.starts_with(&repeat.seen) {",
      to: "if false && !files && text.starts_with(&repeat.seen) {",
      pattern: "^compacting never repeats an earlier answer$",
      messages: ["Compacting must not repeat an earlier answer"],
    },
  ],
  dependencies: [
    "apps/server/tests/integration/conversations/prompt-harness.ts",
    "libs/testing/peers/failures.ts",
    "libs/testing/peers/prompt.ts",
    "apps/server/src/agent/failure.rs",
  ],
};

export const phrases: MutationSuite = {
  name: "phrases",
  client: [
    {
      spec: "apps/server/tests/integration/conversations/phrases.test.ts",
      file: shared.threadCommands,
      from: "if empty_draft == Some(true)",
      to: "if false",
      pattern: "^a phrase never replaces a draft another viewer started$",
      messages: ["Phrases must not discard a draft"],
    },
  ],
  dependencies: ["libs/testing/phone-host.ts"],
};

export const steering: MutationSuite = {
  name: "steering",
  client: [
    {
      spec: "apps/server/tests/integration/conversations/steering.test.ts",
      file: "agent/steering.rs",
      from: 'if result.outcome == "injected"',
      to: 'if result.outcome == "injected" || result.outcome == "promptRequired"',
      pattern: "^ACP v1 steering targets one live turn",
      messages: ["Idle refusal must never acknowledge a direction"],
    },
  ],
  dependencies: ["libs/testing/phone-host.ts", "libs/testing/peers/steering.ts"],
};
