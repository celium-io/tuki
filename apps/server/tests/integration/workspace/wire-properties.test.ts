import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { useServer, connect, primary } from "@tuki/testing/workspace-rpc";

useServer();

// Each failure prints a reproducible seed and the shrunk counterexample.
test(
  "generated invalid workspace commands never mutate the selected thread or expose credentials",
  { timeout: 30000 },
  async () => {
    const threadId = primary.views[0].selected;
    const draft = "Preserve a viewer edit";
    await primary.request({ type: "thread", threadId, action: { type: "setDraft", draft } });
    await fc.assert(
      fc.asyncProperty(
        fc
          .jsonValue({ maxDepth: 3 })
          .filter(
            (value) => value !== null && typeof value !== "boolean" && typeof value !== "string",
          ),
        async (input) => {
          const command = {
            type: "thread",
            threadId,
            action: { type: "setBrowserAccess", enabled: input },
          };
          await assert.rejects(primary.requestRaw(command), /Invalid workspace command/);
          await assert.rejects(
            primary.requestRaw({
              type: "answerSecret",
              threadId,
              requestId: "inactive",
              value: input,
            }),
            { message: "Invalid credential response." },
          );
        },
      ),
      { numRuns: 100 },
    );
    const reopened = (await connect(threadId)).views[0];
    assert.equal(reopened.threads[threadId]?.draft, draft);
    assert.equal(reopened.chat.browserAccess, false);
    assert.equal(reopened.outbox.queue.length, 0);
  },
);
