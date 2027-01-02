import { useRef, useState } from "react";
import { expect, fn, spyOn, waitFor, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { Chat } from "../app/WorkArea";
import { BrowserPanel } from "../browser/BrowserPanel";
import { Composer } from "./Composer";
import { ChatWarning } from "./ChatWarning";
import { ChatWarningDetails } from "../preferences/WarningDetail";
import { Message, ToolCall, ToolStatus } from "./Message";
import { threadMarkdown } from "./threadMarkdown";
import { Approval } from "./Approval";
import { ExpandedReview } from "./ExpandedReview";
import { Question } from "./Question";
import { useChats } from "./store";
import type { Thread, Entry } from "../model/model";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chartAttachment,
  entry,
  tool,
  workEntry,
  child,
  chat,
  noop,
  request,
  threadCommand,
  transcript,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const CommandGroup = meta.story({
  play: async ({ mount, canvasElement, userEvent }) => {
    for (const status of ["cancelled", "interrupted", "exited"]) {
      await mount(<ToolStatus status={status} />);
      await expect(canvasElement.querySelector("svg.lucide-circle-slash")).toBeVisible();
    }
    const done = { ...workEntry, status: "completed", cancellable: false };
    const canvas = await mount(
      <div style={{ height: 620 }}>
        <Chat
          thread={thread}
          chat={{
            ...chat,
            entries: [
              { ...done, id: "run", terminalId: "tests", text: "Terminal tests" },
              {
                ...done,
                position: 2,
                kind: "terminal",
                id: "tests",
                title: "Run tests",
                status: "Exit code 0",
                text: "20 passed",
              },
              { ...done, position: 3, id: "lint", title: "Check formatting" },
              {
                ...tool,
                position: 4,
                id: "compile",
                title: "Compile failed",
                status: "failed",
                attachments: [],
              },
              {
                ...tool,
                position: 5,
                id: "watch",
                title: "Watch changes",
                status: "running",
                attachments: [],
              },
            ],
          }}
          onFile={noop}
          onAgents={noop}
        />
      </div>,
    );
    const group = await canvas.findByRole("button", { name: "Ran 3 commands · 1 failed" });
    await expect(group.querySelector("svg.danger")).toBeVisible();
    await expect(canvas.queryByText("Check formatting")).toBeNull();
    await expect(canvas.queryByText("Compile failed")).toBeNull();
    await expect(canvas.getByText("Watch changes")).toBeVisible();
    await userEvent.click(group);
    await expect(canvas.getByText("Check formatting")).toBeVisible();
    await expect(canvas.getByText("Compile failed")).toBeVisible();
    await expect(canvas.queryByText("Build")).toBeNull();
    await userEvent.click(canvas.getByText("Run tests"));
    await expect(await canvas.findByText(/20 passed/)).toBeVisible();
    await userEvent.click(group);
    await expect(canvas.queryByText("Run tests")).toBeNull();
  },
});
export const Output = meta.story({
  decorators: [transcript],
  render: () => <ToolCall entry={{ ...tool, attachments: [...tool.attachments] }} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Run tests"));
    await expect(await canvas.findByText(/Download text/)).toBeVisible();
  },
});
export const NestedAgent = meta.story({
  beforeEach() {
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          activity: [
            {
              kind: "subagent",
              position: child.position,
              run: "review-run",
              title: "Tests",
              startedAt: Date.now(),
              output: "",
              background: false,
              truncated: false,
              cancellable: true,
            },
          ],
        },
      },
    });
  },
  decorators: [transcript],
  render: () => (
    <Message
      entry={{
        ...child,
        background: ["Terminal build"],
        options: [
          {
            id: "mode",
            name: "Mode",
            value: "default",
            boolean: false,
            choices: [{ id: "default", name: "Manual" }],
          },
        ],
        commands: [{ name: "review", description: "Review changes", hint: "branch name" }],
      }}
      reuse={noop}
      onFile={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText(/Subagent/));
    await expect(canvas.getByText("Tests")).toBeVisible();
    await expect(canvas.queryByText(/reviewer/)).toBeNull();
    await expect(canvas.getByText("Background work / Terminal build")).toBeVisible();
    await expect(canvas.getByText("Mode / Manual")).toBeVisible();
    await expect(canvas.getByText("Commands include /review (branch name)")).toBeVisible();
    await expect(canvas.getByText("Download text/plain")).toBeVisible();
    await userEvent.click(canvas.getByText("Stop subagent"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "stopWork", run: "review-run" }),
    );
  },
});
export const ChildApproval = meta.story({
  render: () => (
    <Composer
      thread={thread}
      chat={{
        ...chat,
        permissions: [
          {
            type: "permission",
            requestId: "p",
            owner: "worker",
            title: "Write test file",
            detail: "src/test.ts",
            options: [{ id: "once", kind: "allow_once", name: "Allow once" }],
          },
        ],
      }}
      onFiles={noop}
      onAgents={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("worker")).toBeVisible();
    await expect(canvas.getByText(/Subagent/)).toHaveTextContent("Subagent worker");
    await userEvent.click(canvas.getByText("Allow once"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "respond", requestId: "p", optionId: "once" }),
    );
  },
});
const review = {
  type: "permission",
  requestId: "review",
  title: "Review proposed action",
  options: [
    { id: "once", kind: "allow_once", name: "Allow once" },
    { id: "no", kind: "reject_once", name: "Deny" },
  ],
} as const;

export const EditApproval = meta.story({
  tags: ["phone"],
  render: function Review() {
    const [step, setStep] = useState<"partial" | "preview" | "edit">("partial");
    if (step === "partial")
      return (
        <Approval
          key="partial"
          request={{
            ...review,
            options: [...review.options],
            presentation: "tool",
            detail: JSON.stringify({
              description: "Ask another agent to review the report?",
              subject: { type: "tool_call", toolCall: { kind: "execute", toolCallId: "report" } },
            }),
          }}
          onAnswer={() => setStep("preview")}
        />
      );
    if (step === "preview")
      return (
        <Approval
          request={{
            ...review,
            options: [...review.options],
            presentation: "tool",
            detail: JSON.stringify({
              subject: {
                type: "tool_call",
                toolCall: {
                  name: "mcp__tuki__html_preview",
                  rawInput: { title: "Report", html: "<h1>Report</h1>" },
                },
              },
            }),
          }}
          onAnswer={() => setStep("edit")}
        />
      );
    return (
      <Approval
        request={{
          ...review,
          options: [...review.options],
          presentation: "patch",
          detail: "modify src/index.ts\n@@ -1 +1 @@\n-old\n+new\n",
        }}
        onAnswer={noop}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Ask another agent to review the report?")).toBeVisible();
    await expect(canvas.getByText(/didn’t include the tool arguments/)).toBeVisible();
    await userEvent.click(canvas.getByText("Details"));
    await expect(canvas.getByText(/"toolCallId"/)).toBeVisible();
    await userEvent.click(canvas.getByText("Deny"));
    await expect(canvas.getByText("Preview HTML")).toBeVisible();
    await expect(canvas.getByText("<h1>Report</h1>")).toBeVisible();
    await expect(canvas.queryByRole("heading")).toBeNull();
    await userEvent.click(canvas.getByText("Full input"));
    await expect(canvas.getByText(/"rawInput"/)).toBeVisible();
    await userEvent.click(canvas.getByText("Deny"));
    await expect(canvas.getByRole("region", { name: "Proposed changes" })).toHaveTextContent(
      "+new",
    );
    await expect(canvas.getByRole("button", { name: "Allow once" })).toBeVisible();
  },
});
const commentOnPlan = fn();
export const PlanApproval = meta.story({
  render: function Plan() {
    const [saving, setSaving] = useState(false);
    return (
      <>
        {!saving && (
          <Message
            entry={{
              ...entry,
              type: "work",
              kind: "tool",
              owner: "history",
              id: "other",
              title: "Review",
              text: "",
              status: "failed",
              declinedPlan: "Check the report.",
              childPlan: true,
              attachments: [],
              cancellable: false,
            }}
            onComment={commentOnPlan}
            reuse={noop}
          />
        )}
        <Approval
          request={{
            ...review,
            options: [...review.options],
            presentation: "markdown",
            detail: "# Next steps\n1. Review changes\n2. Run tests",
          }}
          onComment={
            saving
              ? undefined
              : (step) => {
                  commentOnPlan(step);
                  setSaving(true);
                }
          }
          onAnswer={noop}
        />
      </>
    );
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Subagent plan declined")).toBeVisible();
    await expect(await canvas.findByText("Check the report.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Comment on plan line 1" })).toBeNull();
    await expect(await canvas.findByRole("heading", { name: "Next steps" })).toBeVisible();
    await expect(canvas.getAllByRole("listitem")).toHaveLength(2);
    await userEvent.click(canvas.getByRole("button", { name: "Comment on plan line 2" }));
    await expect(commentOnPlan).toHaveBeenCalledWith({
      source: "review",
      index: 1,
      quote: "1. Review changes",
    });
    await expect(canvas.queryByRole("button", { name: "Comment on plan line 2" })).toBeNull();
    await expect(canvas.getByText("Review changes")).toBeVisible();
  },
});
export const IncompleteApproval = meta.story({
  tags: ["phone"],
  render: function Requests() {
    const [first, setFirst] = useState(true);
    const command = "echo " + "example ".repeat(150);
    if (first)
      return (
        <Approval
          key="long"
          request={{
            ...review,
            title: command,
            detail: JSON.stringify({ command }),
            options: [...review.options],
          }}
          onAnswer={() => setFirst(false)}
        />
      );
    return (
      <Approval
        request={{ ...review, options: [review.options[1]], detail: "echo example\n[Truncated]" }}
        onAnswer={noop}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Expand review" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(dialog.getByText("Run command")).toBeVisible();
    useChats.setState({ disconnected: true });
    await waitFor(() => expect(dialog.getByRole("button", { name: "Allow once" })).toBeDisabled());
    useChats.setState({ disconnected: false });
    await waitFor(() => expect(dialog.getByRole("button", { name: "Deny" })).toBeEnabled());
    await userEvent.click(dialog.getByRole("button", { name: "Deny" }));
    await expect(canvas.queryByRole("button", { name: "Allow once" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Deny" })).toBeEnabled();
    useChats.setState({ disconnected: true });
    await expect(await canvas.findByText(/Wait for reconnection/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Deny" })).toBeDisabled();
    useChats.setState({ disconnected: false });
    await waitFor(() => expect(canvas.getByRole("button", { name: "Deny" })).toBeEnabled());
  },
});
export const OptionalChoices = meta.story({
  tags: ["phone"],
  render: function Options() {
    const [expanded, setExpanded] = useState(true);
    const body = useRef<HTMLDivElement>(null);
    const expand = useRef<HTMLButtonElement>(null);
    const form = (
      <Question
        id="demo"
        request={{
          type: "question",
          requestId: "options",
          message: "Report settings",
          url: null,
          schema: JSON.stringify({
            type: "object",
            properties: {
              formats: {
                type: "array",
                title: "Format",
                description: "Which formats should we export?",
                items: { type: "string", enum: ["CSV", "PDF"] },
              },
              scope: { type: "string", description: "Which rows?", enum: ["All", "Recent"] },
            },
          }),
        }}
      />
    );
    if (!expanded) return form;
    return (
      <ExpandedReview
        title="Answer questions"
        closeLabel="Close questions"
        expand={expand}
        body={body}
        onOpenChange={setExpanded}
      >
        {form}
      </ExpandedReview>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Answer questions" }),
    );
    await expect(dialog.getByText("Which rows?")).toBeVisible();
    await expect(
      dialog.getByRole("checkbox", { name: "CSV" }).getBoundingClientRect().width,
    ).toBeLessThan(44);
    await userEvent.click(dialog.getByRole("button", { name: "Close questions" }));
    await userEvent.click(canvas.getByText("Send answers"));
    await expect(canvas.getByRole("alert")).toHaveTextContent("Answer at least one question");
    await expect(request).not.toHaveBeenCalled();
    await expect(
      canvas.getByRole("group", { name: /Which formats should we export/ }),
    ).toBeVisible();
    for (const name of ["CSV", "PDF"])
      await userEvent.click(canvas.getByRole("checkbox", { name }));
    await userEvent.click(canvas.getByText("Send answers"));
    await expect(canvas.getByText("1 of 2 answered")).toBeVisible();
    await expect(canvas.getByText("Skip 1 and send")).toBeEnabled();
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("radio", { name: "Recent" }));
    await expect(canvas.queryByText("Skip 1 and send")).toBeNull();
    await userEvent.click(canvas.getByText("Send answers"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "answer",
        requestId: "options",
        action: "accept",
        content: '{"formats":["CSV","PDF"],"scope":"Recent"}',
      }),
    );
  },
});
export const Form = meta.story({
  render: () => (
    <Question
      id="demo"
      request={{
        type: "question",
        message: "Test settings",
        requestId: "form",
        owner: "worker",
        url: null,
        schema: JSON.stringify({
          type: "object",
          properties: {
            count: { type: "integer", minimum: 1, default: 2 },
            enabled: { type: "boolean", default: false },
            kind: { type: "string", enum: ["unit", "integration"], default: "unit" },
            formats: { type: "array", items: { enum: ["json", "text"] }, default: ["text"] },
            label: { type: "string", default: "Report" },
          },
          required: ["count", "enabled"],
        }),
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Send answers"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "answer",
        requestId: "form",
        action: "accept",
        content: JSON.stringify({
          count: 2,
          enabled: false,
          kind: "unit",
          formats: ["text"],
          label: "Report",
        }),
      }),
    );
  },
});
export const ValidatedForm = meta.story({
  render: () => (
    <Question
      id="demo"
      request={{
        type: "question",
        requestId: "reports",
        message: "Choose reports",
        url: null,
        schema: `{
          "type": "object",
          "properties": {
            "batch": { "type": "integer", "default": 9007199254740993, "maximum": 9007199254740995 },
            "reports": { "type": "array", "items": { "type": "string", "enum": ["json", "text"] }, "minItems": 0, "maxItems": 1 }
          },
          "required": ["batch", "reports"]
        }`,
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const send = canvas.getByText("Send answers");
    const batch = canvas.getByLabelText(/^batch/);
    const toggleReports = async () => {
      for (const name of ["json", "text"])
        await userEvent.click(canvas.getByRole("checkbox", { name }));
    };
    await expect(batch).toHaveDisplayValue("9007199254740993");
    await toggleReports();
    await userEvent.click(send);
    await expect(canvas.getByRole("alert")).toHaveTextContent("reports");
    await toggleReports();
    await userEvent.clear(batch);
    await userEvent.type(batch, "9007199254740996");
    await userEvent.click(send);
    await expect(canvas.getByRole("alert")).toHaveTextContent("batch");
    await expect(request).not.toHaveBeenCalled();
    await userEvent.clear(batch);
    await userEvent.type(batch, "9007199254740995");
    await expect(batch).toHaveDisplayValue("9007199254740995");
    await userEvent.click(send);
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "answer",
        requestId: "reports",
        action: "accept",
        content: '{"batch":9007199254740995,"reports":[]}',
      }),
    );
    await userEvent.click(canvas.getByText("Cancel"));
    await expect(request).toHaveBeenLastCalledWith(
      threadCommand({ type: "answer", requestId: "reports", action: "cancel", content: null }),
    );
  },
});
export const AuthenticationLink = meta.story({
  render: () => (
    <Question
      id="demo"
      request={{
        type: "question",
        requestId: "sign-in",
        message: "Connect your account",
        url: "https://example.org/login",
        schema: null,
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("example.org")).toBeVisible();
    const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      copy.mockRejectedValueOnce(new Error("Clipboard unavailable"));
      await userEvent.click(canvas.getByText("Copy URL"));
      await expect(canvas.getByRole("alert")).toHaveTextContent("Could not copy the URL");
      await userEvent.click(canvas.getByText("Copy URL"));
      await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
      await expect(copy).toHaveBeenCalledTimes(2);
      await expect(copy).toHaveBeenCalledWith("https://example.org/login");
      await expect(request).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
    }
    await userEvent.click(canvas.getByText("Decline"));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "answer", requestId: "sign-in", action: "decline", content: null }),
    );
  },
});

export const Reasoning = meta.story({
  decorators: [transcript],
  render: () => (
    <Message
      entry={{ ...entry, type: "thought", text: "Checking changed files." }}
      onFile={noop}
      reuse={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const thought = canvas.getByText("Checking changed files.");
    await expect(thought).not.toBeVisible();
    await userEvent.click(canvas.getByText("Reasoning"));
    await expect(thought).toBeVisible();
  },
});
export const UnknownExtension = meta.story({
  decorators: [transcript],
  render: () => (
    <Message
      entry={{
        ...entry,
        type: "extension",
        owner: "root",
        name: "_example/status",
        fields: {
          type: "permission",
          message: "<button>Run</button>",
          nested: { _meta: { private: "hidden" } },
        },
      }}
      onFile={noop}
      reuse={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText(/Agent extension/));
    await expect(canvas.getByText(/<button>Run/)).toBeVisible();
    await expect(canvas.queryByText(/hidden/)).toBeNull();
    await expect(canvas.queryByRole("button")).toBeNull();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const DirectedMessage = meta.story({
  decorators: [transcript],
  render: () => (
    <Message
      entry={{
        ...entry,
        type: "activity",
        id: "message:note",
        attachments: [{ mimeType: "image/png", data: chartAttachment() }],
        title: "Reviewer → Author",
        text: "Please verify the migration.",
        append: false,
      }}
      onFile={noop}
      reuse={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText(/Reviewer.*Author/));
    await expect(canvas.getByRole("img", { name: "Agent attachment" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Preview Agent attachment" })).toBeEnabled();
    await expect(canvas.getByText(/Please verify the migration/)).toBeVisible();
  },
});
export const Warning = meta.story({
  decorators: [transcript],
  play: async ({ mount, userEvent }) => {
    const notice = { ...entry, type: "notice", text: "[warning] Context nearly full" } as const;
    const preview = await mount(
      <ChatWarning threadId={thread.id} source={{ kind: "notice", entry: notice }}>
        {notice.text}
      </ChatWarning>,
    );
    await userEvent.click(await preview.findByRole("button", { name: "Dismiss warning" }));
    await expect(preview.queryByText(notice.text)).toBeNull();
    const settings = await mount(<ChatWarningDetails />);
    await expect(settings.getByText(notice.text)).toBeVisible();
    await userEvent.click(settings.getByRole("button", { name: "Show in chat" }));
    await expect(request).not.toHaveBeenCalled();
    const canvas = await mount(<Message entry={notice} onFile={noop} reuse={noop} />);
    await expect(await canvas.findByText(notice.text)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Dismiss warning" })).toBeEnabled();
  },
});
export const DelegatedThread = meta.story({
  decorators: [transcript],
  render: () => (
    <Message
      entry={{ ...entry, type: "delegation", childId: thread.id, title: thread.title }}
      onFile={noop}
      reuse={noop}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const show = (patch: Partial<Thread>) =>
      useChats.setState({ threads: { demo: { ...thread, ...patch } } });
    show({ sessionId: undefined, draft: "Check project files" });
    await expect(await canvas.findByRole("button", { name: /Review draft$/ })).toBeVisible();
    show({ sessionId: undefined, busy: true });
    await expect(await canvas.findByRole("button", { name: /Running$/ })).toBeVisible();
    show({ busy: true, waiting: true });
    await expect(await canvas.findByRole("button", { name: /Needs attention$/ })).toBeVisible();
    show({});
    await userEvent.click(await canvas.findByRole("button", { name: /Open subthread$/ }));
    await expect(request).toHaveBeenCalledWith(threadCommand({ type: "selectThread" }));
    useChats.setState({ threads: {} });
    await expect(await canvas.findByText("Subthread deleted")).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
});
export const DelegationNotices = meta.story({
  tags: ["phone"],
  decorators: [transcript],
  render: () => (
    <>
      <Message
        entry={{ ...entry, type: "notice", text: "Delegated task", taskParent: thread.id }}
        onFile={noop}
        reuse={noop}
      />
      <Message
        entry={{
          ...entry,
          type: "user",
          text: "Internal request",
          wakeId: "question:check",
          wakeChildren: [thread.id],
        }}
        onFile={noop}
        reuse={noop}
      />
      <Message
        entry={{
          ...entry,
          type: "user",
          text: "Delegated work finished",
          delegationNotice: "completion",
          wakeChildren: [thread.id, "missing"],
        }}
        onFile={noop}
        reuse={noop}
      />
      <Message
        entry={{ ...entry, type: "notice", text: "Task from a linked computer", linkedTask: true }}
        onFile={noop}
        reuse={noop}
      />
    </>
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByText("Internal request")).toBeNull();
    await expect(canvas.getByText("A delegated task needs input")).toBeVisible();
    await expect(canvas.getByText("2 delegated tasks finished")).toBeVisible();
    await expect(canvas.getByText("Task unavailable")).toBeVisible();
    await expect(canvas.getByText("Delegated from a linked computer")).toBeVisible();
    useChats.setState({ threads: { demo: { ...thread, title: "Renamed review" } } });
    const links = await canvas.findAllByRole("button", { name: "Renamed review" });
    await expect(links).toHaveLength(3);
    await userEvent.click(links[0]!);
    await expect(request).toHaveBeenCalledWith(threadCommand({ type: "selectThread" }));
    useChats.setState({ threads: {} });
    await expect(await canvas.findByText("Parent unavailable")).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
    useChats.setState({ threads: { demo: thread } });
  },
});
export const Media = meta.story({
  decorators: [transcript],
  render: () => (
    <>
      <Message
        entry={{
          ...entry,
          type: "media",
          mimeType: "image/png",
          data: chartAttachment(),
        }}
        onFile={noop}
        reuse={noop}
      />
      <Message
        entry={{
          ...entry,
          type: "media",
          mimeType: "audio/wav",
          // One second of silent, unsigned 8-bit PCM. An empty WAV races the
          // browser's error controls against the duration display.
          data: btoa(
            atob("UklGRmQfAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YUAfAAA=") +
              "\x80".repeat(8000),
          ),
        }}
        onFile={noop}
        reuse={noop}
      />
    </>
  ),
  play: async ({ canvas, canvasElement }) => {
    const image = canvas.getByRole("img", { name: "Agent attachment" });
    await expect(canvas.getByRole("button", { name: "Preview Agent attachment" })).toContainElement(
      image,
    );
    await expect(image.getAttribute("src")).toMatch(/^data:image\/png;base64,iVBOR/);
    const audio = canvasElement.querySelector("audio");
    await expect(audio).toHaveAttribute("controls");
    await expect(audio?.getAttribute("src")).toMatch(/^data:audio\/wav;base64,UklG/);
    await waitFor(() => expect(audio?.duration).toBe(1));
  },
});
const historicalChild: Entry = {
  ...child,
  sessionId: "former",
  cancellable: false,
  state: null,
  messages: [
    { role: "user", messageId: "shared", text: "Review the changes", attachments: [] },
    { text: "Ran tests", attachments: [] },
    { role: "agent", messageId: "shared", text: "Tests passed", attachments: [] },
    { role: "thought", messageId: "removed", text: "", attachments: [] },
    {
      role: "agent",
      messageId: "report",
      text: "",
      attachments: [{ mimeType: "application/pdf", data: "JVBERg==" }],
    },
  ],
};
export const HistoricalChild = meta.story({
  decorators: [transcript],
  render: () => <Message entry={historicalChild} onFile={noop} reuse={noop} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText(/Subagent/));
    await expect(canvas.getByText("User")).toBeVisible();
    await expect(canvas.getByText("Review the changes")).toBeVisible();
    await expect(canvas.getByText("Ran tests")).toBeVisible();
    await expect(canvas.getByText("Tests passed")).toBeVisible();
    await expect(canvas.getAllByText("Agent")).toHaveLength(2);
    await expect(canvas.queryByText("Reasoning")).toBeNull();
    await expect(canvas.queryByText(/Background work/)).toBeNull();
    await expect(canvas.queryByText(/Commands/)).toBeNull();
    await expect(canvas.getByRole("button", { name: "Preview application/pdf" })).toBeEnabled();
    await expect(canvas.getByText("Download application/pdf")).toHaveAttribute(
      "href",
      "data:application/pdf;base64,JVBERg==",
    );
    await expect(canvas.getByText("Download text/plain")).toBeVisible();
    await expect(canvas.queryByText("Stop subagent")).toBeNull();
    const exported = threadMarkdown(thread, [historicalChild], []);
    await expect(exported).toContain(
      "**User**\n\nReview the changes\n\nRan tests\n\n**Agent**\n\nTests passed",
    );
    await expect(exported).toContain("[application/pdf]");
    await expect(exported).not.toContain("Reasoning");
  },
});
export const HtmlEditor = meta.story({
  render: () => <BrowserPanel onCapture={noop} onClose={noop} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByText("Paste HTML"));
    await expect(await canvas.findByRole("textbox", { name: /HTML/i })).toBeVisible();
  },
});
