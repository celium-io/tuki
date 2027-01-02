import { test } from "node:test";
import assert from "node:assert/strict";
import { commandDetail, patchSummary, toolDetail } from "./approvalDetail.ts";

const request = {
  type: "permission",
  presentation: "tool",
  requestId: "ask",
  title: "Check",
  options: [],
} as const;
const tool = (name: string, rawInput: object) => ({
  ...request,
  options: [],
  detail: JSON.stringify({
    description: "Read this",
    subject: { type: "tool_call", toolCall: { name, rawInput } },
  }),
});

test("tool summaries retain unrecognized inputs and never reinterpret plain or incomplete detail", () => {
  for (const name of [
    "html_preview",
    "html_render",
    "tuki_tasks",
    "delegate_tasks",
    "task_group_wait",
  ]) {
    const review = tool("mcp__tuki__" + name, {
      html: "<script>demo()</script>",
      destination: "example.org",
      enabled: false,
      limit: 0,
    });
    const result = toolDetail(review)!;
    assert.notEqual(result.title, "Check");
    assert.equal(result.description, "Read this");
    assert.deepEqual(
      result.fields.map((field) => field.text),
      ["<script>demo()</script>", "example.org", "false", "0"],
    );
    assert.equal(toolDetail({ ...review, presentation: undefined }), undefined);
    assert.equal(toolDetail({ ...review, detail: review.detail + "[Truncated]" }), undefined);
  }
  const unknown = tool("mcp__other__html_preview", { html: "<sample>", options: { public: true } });
  assert.equal(toolDetail(tool("other", { amount: 2.5 }))?.fields[0]?.text, "2.5");
  const distinct = {
    ...unknown,
    detail: unknown.detail.replace('"rawInput"', '"title":"Overwrite shared index","rawInput"'),
  };
  assert.equal(toolDetail(distinct)?.callTitle, "Overwrite shared index");
  assert.equal(toolDetail(unknown)?.title, "Check");
  assert.equal(toolDetail(unknown)?.fields[0]?.source, false);
  assert.equal(
    toolDetail({ ...unknown, detail: unknown.detail.replace("true", "9223372036854775807") }),
    undefined,
  );
});

test("partial execution approvals never infer a name or arguments from the description", () => {
  const description = 'Allow the tuki MCP server to run tool "delegate_tasks"?';
  const review = {
    ...request,
    options: [],
    detail: JSON.stringify({
      description,
      subject: { type: "tool_call", toolCall: { kind: "execute", toolCallId: "step" } },
    }),
  };
  const partial = toolDetail(review)!;
  assert.equal(partial.description, description);
  assert.equal(partial.name, undefined);
  assert.equal(partial.title, request.title);
  assert.equal(partial.missing, true);
  assert.deepEqual(partial.fields, []);
  assert.equal(toolDetail({ ...review, presentation: undefined }), undefined);
  assert.equal(toolDetail({ ...review, detail: review.detail.slice(0, -1) }), undefined);
  assert.equal(
    toolDetail({ ...review, detail: review.detail.replace("execute", "edit") }),
    undefined,
  );
  assert.equal(
    toolDetail({ ...tool("mcp__tuki__delegate_tasks", {}), presentation: "workspaceTool" })
      ?.missing,
    false,
  );
});

test("only redundant headers collapse, never changes, external paths or ambiguous metadata", () => {
  const ambiguous = "move /root/name -> /root/folder -> /external/name";
  assert.equal(patchSummary(ambiguous, "/root"), ambiguous);
  const path = "C:\\sample\\src\\two words.js";
  const quoted = JSON.stringify(path);
  const headers =
    "diff --git " + quoted + " " + quoted + "\n--- " + quoted + "\t\n+++ " + quoted + "\t\n";
  const body = "@@ -1 +1 @@\n---old\n+++new\n";
  assert.equal(
    patchSummary("modify " + path + "\n" + headers + body, "C:\\sample"),
    "modify src/two words.js\n" + body,
  );
  const other = "diff --git a/another b/another\n--- a/another\n+++ b/another\n";
  assert.equal(
    patchSummary("modify " + path + "\n" + other + body, "C:\\sample"),
    "modify src/two words.js\n" + other + body,
  );
  assert.equal(
    patchSummary(
      "move /root/a -> /outside/b\ncopy /root/c -> /root/d\ndelete /rooted/file\nmodify /root/../e\nadd /root/x\ndiff --git /root/x /root/x\nnew file mode 100644\n--- /dev/null\n+++ /root/x\n" +
        body,
      "/root",
    ),
    "move a -> /outside/b\ncopy c -> d\ndelete /rooted/file\nmodify /root/../e\nadd x\nnew file mode 100644\n" +
      body,
  );
});

test("collapse only a repeated command and preserve the complete input", () => {
  const title = 'echo "hello"\necho done';
  const detail = JSON.stringify({ command: title });
  const plain = { ...request, options: [], presentation: undefined, title, detail };
  assert.equal(commandDetail(plain), title);
  assert.equal(commandDetail({ ...plain, hasInput: false }), undefined);
  assert.equal(commandDetail({ ...plain, detail: detail + "[Truncated]" }), undefined);
  const extra = JSON.stringify({ command: title, cwd: "/work" });
  assert.equal(commandDetail({ ...plain, detail: extra }), extra);
  const escaped = JSON.stringify({ command: "echo \rhidden" });
  assert.equal(commandDetail({ ...plain, title: "echo \rhidden", detail: escaped }), escaped);
  const described = "Check the output\n\n" + title + "\ncwd: /work";
  assert.equal(commandDetail({ ...plain, presentation: "command", detail: described }), described);
  assert.equal(commandDetail({ ...plain, title: "Check output" }), undefined);
  const body = "Working directory: /work\n" + title;
  assert.equal(commandDetail({ ...plain, presentation: "command", detail: body }), body);
  assert.equal(commandDetail({ ...plain, presentation: "patch", detail: body }), undefined);
});
