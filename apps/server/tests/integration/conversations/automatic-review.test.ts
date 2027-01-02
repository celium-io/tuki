import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, primary, requiredChat, thread, useServer } from "@tuki/testing/workspace-rpc";

useServer();

test("only an automatic denial ending a turn claims one attention alert", async (t) => {
  const id = primary.views[0].selected;
  const other = await connect(id, true);
  t.after(() => other.close());
  for (const [text, expected, reason] of [
    ["guardian denial", true, "The action may delete files."],
    ["command error", false, undefined],
    ["classifier denial", true, "The action reaches outside the project."],
    ["continued after denial", false, "The action may delete files."],
  ] as const) {
    const initial = [primary.views.length, other.views.length];
    await thread(primary, id).act({ type: "submit", text });
    await t.waitFor(
      () => {
        for (const [index, viewer] of [primary, other].entries()) {
          const views = viewer.views.slice(initial[index]!);
          const entries = views.flatMap((v) => v.entries?.changed ?? []).map(([, row]) => row);
          const result = entries.findLast((e) => e.type === "tool" && e.status === "failed");
          assert.ok(result?.type === "tool");
          assert.equal(result.reviewDenial, reason);
          assert.equal(requiredChat(viewer, id).status, "ready");
          assert.equal(
            viewer.views.findLast((v) => v.threads?.[id])?.threads?.[id]?.waiting,
            expected,
          );
          assert.deepEqual(
            views.flatMap((v) => v.alerts ?? []).map((a) => a.kind),
            [expected ? "question" : "completed"],
          );
          assert.equal(
            new Set(entries.filter((e) => e.type === "user").map((e) => e.position)).size,
            1,
          );
          assert.ok(!JSON.stringify(views).includes("private-review-input"));
        }
      },
      { timeout: 15000 },
    );
    if (expected) {
      const alert = primary.views.slice(initial[0]).flatMap((v) => v.alerts ?? [])[0]!;
      const claim = { type: "claimAlert", id: alert.id } as const;
      assert.deepEqual((await Promise.all([primary.request(claim), other.request(claim)])).sort(), [
        false,
        true,
      ]);
    }
  }
});
