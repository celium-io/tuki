import { expect, spyOn, within, waitFor } from "storybook/test";
import { useRef } from "react";
import preview, { checked } from "../../.storybook/preview";
import { App } from "../app/App";
import { browser } from "../browser/client";
import { Composer } from "./Composer";
import { PromptReuse } from "./PromptReuse";
import { usePromptEditor } from "./usePromptEditor";
import type { UserPrompt } from "./history";
import { useThreadSearch } from "./FindInThread";
import { Message, InlineVisual } from "./Message";
import { threadMarkdown } from "./threadMarkdown";
import Answer from "./Answer";
import { LinkMenu, WebLink } from "../WebLink";
import { useChats } from "./store";
import type { Entry } from "../model/model";
import {
  setupWorkspace,
  request,
  workspaceFrame,
  thread,
  entry,
  chat,
  noop,
  transcript,
  chooseFile,
  PhoneConversation,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const SurveyDiagram = meta.story({
  tags: ["phone"],
  decorators: [transcript],
  render: () => (
    <Answer
      text={
        "<details><summary>Survey notes</summary>Shallow water</details>\n\n~~~mermaid\nflowchart LR\nA[Survey] --> B[Review]\n~~~"
      }
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Survey notes"));
    await expect(canvas.getByText("Shallow water")).toBeVisible();
    await expect(
      await canvas.findByRole("img", { name: "Mermaid diagram" }, { timeout: 6000 }),
    ).toBeVisible();
    canvas.getByLabelText("Expand diagram").focus();
    await userEvent.keyboard("{Enter}");
    const viewer = within(
      await within(document.body).findByRole("dialog", { name: "Mermaid diagram" }),
    );
    await userEvent.click(viewer.getByLabelText("Zoom in"));
    await expect(viewer.getByLabelText("Reset zoom")).toHaveTextContent("125%");
    await userEvent.click(viewer.getByText("Fit to window"));
    const fit = viewer.getByText("Fit to window");
    await checked(expect(fit).toHaveAttribute("aria-pressed", "true"), {
      fit: fit.getAttribute("aria-pressed"),
    });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByLabelText("Expand diagram")).toHaveFocus());
    canvas.getByRole("button", { name: "Show source" }).focus();
    await userEvent.keyboard("{Enter}");
    const source = canvas.getByText(/flowchart LR/);
    await checked(expect(source).toBeVisible(), { source: source.textContent?.trim() });
    await expect(canvas.getByRole("button", { name: "Show diagram" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("img", { name: "Mermaid diagram" })).toBeVisible();
  },
});

export const Find = meta.story({
  render: function Find() {
    const { controls, match } = useThreadSearch(chat.entries, noop);
    const entry = match === undefined ? undefined : chat.entries[match];
    return (
      <div>
        {controls}
        {entry && "text" in entry && <div>{entry.text}</div>}
      </div>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByRole("searchbox");
    const next = canvas.getByRole("button", { name: "Next match" });
    await expect(next).toBeDisabled();
    await userEvent.type(input, "review");
    await expect(canvas.getByText("1 of 2")).toBeVisible();
    await expect(canvas.getByText("Review changes")).toBeVisible();
    await userEvent.click(next);
    await expect(canvas.getByText("2 of 2")).toBeVisible();
    await expect(canvas.getByText("Ready for review.")).toBeVisible();
    await userEvent.type(input, " missing");
    await expect(canvas.getByText("No matches")).toBeVisible();
    await expect(canvas.queryByText("Review changes")).toBeNull();
    await expect(canvas.queryByText("Ready for review.")).toBeNull();
    await expect(next).toBeDisabled();
  },
});
function mixedConversation() {
  useChats.setState({
    threads: {
      demo: { ...thread, title: "בדיקת מסלול 42", draft: "בדקו שוב את המפה.\n/review src/map.ts" },
    },
    chats: {
      demo: {
        ...chat,
        entries: [
          { ...entry, type: "user", text: "מה השתנה במסלול 42?" },
          {
            ...entry,
            position: 2,
            type: "agent",
            text: "## עדכון המסלול\n\nהקובץ `src/map.ts` עודכן.\n\nThe route is ready.\n\n- الطريق مفتوح الآن.\n- המסלול פתוח!\n\n~~~ts\nconst route = 42;\n~~~",
          },
        ],
        queue: [{ id: "later", text: "בדקו גם את המפה." }],
      },
    },
  });
}

export const MixedDirections = meta.story({
  beforeEach: mixedConversation,
  render: () => <App />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(await canvas.findByText("עדכון המסלול")).toHaveStyle({ direction: "rtl" });
    await expect(canvas.getByText("The route is ready.")).toHaveStyle({ direction: "ltr" });
    const previous = useChats.getState().chats;
    useChats.setState({
      chats: {
        demo: {
          ...chat,
          entries: [
            {
              ...entry,
              type: "agent",
              text: "| שם | גיל |\n|---|---|\n| דנה | שלוש |\n\n| Name | Age |\n|---|---|\n| Ann | Three |\n\n- [x] Check **weather**",
            },
          ],
        },
      },
    });
    const x = async (name: string) =>
      (await canvas.findByRole("columnheader", { name })).getBoundingClientRect().left;
    await expect(await x("שם")).toBeGreaterThan(await x("גיל"));
    await expect(await x("Name")).toBeLessThan(await x("Age"));
    const check = canvas.getByRole("checkbox", { name: "Check weather" });
    await expect(check).toBeChecked();
    await expect(check.closest("li")).toHaveStyle({ listStyleType: "none" });
    useChats.setState({ chats: previous });
    await canvas.findByText("The route is ready.");
    await expect(canvas.getByText("الطريق مفتوح الآن.")).toHaveStyle({ direction: "rtl" });
    await expect(canvas.getByText("src/map.ts")).toHaveStyle({ direction: "ltr" });
    await expect(canvasElement.querySelector(".crumb strong")).toHaveStyle({ direction: "rtl" });
    await expect(canvas.getByText("בדקו גם את המפה.")).toHaveStyle({ direction: "rtl" });
    await userEvent.click(canvas.getByRole("button", { name: "Edit queued prompt" }));
    await expect(canvas.getByLabelText("Queued message")).toHaveStyle({ direction: "rtl" });
  },
});

export const PhoneMixedDirections = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    mixedConversation();
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText("בדיקת מסלול 42")).toHaveStyle({ direction: "rtl" });
    await expect(await canvas.findByRole("textbox", { name: "Message" })).toHaveStyle({
      direction: "rtl",
    });
    await expect(canvasElement.querySelector(".prompt-decoration")).toHaveStyle({
      unicodeBidi: "plaintext",
    });
    await expect(await canvas.findByText("src/map.ts")).toHaveStyle({ direction: "ltr" });
  },
});

const work: Entry = {
  ...entry,
  type: "tool",
  title: "Read trail report",
  detail: "River crossing is open.",
  id: "survey",
  status: "completed",
};

export const FindCommand = meta.story({
  render: function FindCommand() {
    const { controls, needle } = useThreadSearch([work], noop);
    return (
      <div className="scrollbox">
        {controls}
        <div className="transcript-scroll">
          <div className="transcript">
            <Message entry={work} match={needle} />
          </div>
        </div>
      </div>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const input = canvas.getByRole("searchbox");
    await userEvent.type(input, "crossing");
    await expect(canvas.getByText("1 of 1")).toBeVisible();
    await expect(canvas.getByText(/River crossing/)).toBeVisible();
    await expect(input).toHaveFocus();
  },
});

const pathList = " /var/log/service.log ".repeat(1000);
export const LargeDraft = meta.story({
  render: () => <Composer thread={{ ...thread, draft: pathList }} chat={chat} />,
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue(pathList);
    await expect(canvasElement.querySelector(".prompt-decoration mark")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Send message" })).toBeEnabled();
  },
});

const longCode =
  "~~~ts\n" + "const route = 'north';\n".repeat(1600) + "const destination = 'summit';\n~~~";

export const LongCodeMatch = meta.story({
  render: function LongCodeMatch() {
    const { controls, match, needle } = useThreadSearch(
      [{ ...entry, type: "agent", text: longCode }],
      noop,
    );
    return (
      <>
        {controls}
        <div className="transcript-scroll">
          <Answer text={longCode} match={match === 0 ? needle : undefined} />
        </div>
      </>
    );
  },
  play: async ({ canvasElement, canvas, userEvent }) => {
    await document.fonts.ready;
    const input = canvas.getByRole("searchbox");
    await userEvent.type(input, "north{Enter}");
    await expect(canvas.getByText("2 of 1600")).toBeVisible();
    await expect(CSS.highlights.get("thread-others")?.size).toBe(500);
    await expect([...CSS.highlights.get("thread-match")!][0]?.startOffset).toBeGreaterThan(23);
    await userEvent.clear(input);
    await userEvent.type(input, "summit");
    const block = canvasElement.querySelector("pre")!;
    await expect(block).toHaveTextContent("const destination = 'summit';");
    await expect(block.querySelector("code span")).toBeNull();
    await waitFor(() =>
      checked(expect(block.scrollTop).toBeGreaterThan(0), {
        codeScroll: block.scrollTop,
      }),
    );
    await expect(canvas.getByRole("button", { name: "Copy" })).toBeEnabled();
  },
});

export const RichText = meta.story({
  render: () => (
    <>
      <Answer
        text={
          "Review [guide](https://example.org/guide) and [source](src/app.ts)\n\n~~~ts\nconst passing = true;\n~~~"
        }
        onFile={chooseFile}
      />
      <WebLink href="https://example.org/results">Results</WebLink>
      <LinkMenu>
        <code>Build finished</code>
      </LinkMenu>
    </>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const open = spyOn(browser, "open").mockResolvedValue("example");
    try {
      const link = canvas.getByRole("link", { name: "guide" });
      await userEvent.pointer({ keys: "[MouseRight]", target: link });
      const menu = within(await within(document.body).findByRole("menu"));
      await expect(
        menu.getByRole("menuitem", { name: "Open in external browser" }),
      ).toHaveAttribute("aria-disabled", "true");
      await userEvent.click(menu.getByRole("menuitem", { name: "Open in sidebar browser" }));
      await expect(open).toHaveBeenCalledWith("https://example.org/guide");
      await expect(
        canvas.getByRole("button", { name: "File actions for src/app.ts" }),
      ).toBeEnabled();
      await userEvent.click(canvas.getByRole("link", { name: "source" }));
      await expect(chooseFile).toHaveBeenCalledWith("src/app.ts");
      await expect(open).toHaveBeenCalledTimes(1);
      await userEvent.click(canvas.getByRole("link", { name: "Results" }));
      await expect(open).toHaveBeenLastCalledWith("https://example.org/results");
      await userEvent.pointer({ keys: "[MouseRight]", target: canvas.getByText("Build finished") });
      await expect(within(document.body).queryByRole("menu")).toBeNull();
    } finally {
      open.mockRestore();
    }
    await expect(canvas.queryByText("ts")).toBeNull();
    await expect(canvasElement.querySelector("pre code")).toHaveTextContent(
      "const passing = true;",
    );
    await expect(canvas.getByRole("button", { name: "Copy" })).toBeEnabled();
  },
});
export const CopyFailed = meta.story({
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    const reply = (await canvas.findByText("Ready for review.")).closest("article")!;
    const copy = within(reply).getByRole("button", { name: "Copy" });
    const clipboard = spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("Clipboard unavailable."),
    );
    try {
      await userEvent.click(copy);
      await expect(clipboard).toHaveBeenCalledExactlyOnceWith("Ready for review.");
      await expect(await canvas.findByRole("alert")).toHaveTextContent("Clipboard unavailable.");
      await expect(copy).toBeEnabled();
      await expect(copy).toHaveAccessibleName("Copy");
      await expect(canvas.queryByRole("button", { name: "Copied" })).toBeNull();
      await userEvent.keyboard("{Escape}");
      await expect(within(document.body).queryByRole("tooltip")).toBeNull();
      await expect(copy).toHaveFocus();
    } finally {
      clipboard.mockRestore();
    }
  },
});
export const EmbeddedVisual = meta.story({
  render: () => <InlineVisual title="Results" html="<p>All checks passed</p>" />,
  play: async ({ canvas, userEvent }) => {
    const frame = await canvas.findByTitle("Results");
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
    await userEvent.click(canvas.getByRole("button", { name: "View source" }));
    await expect(canvas.getByText("<p>All checks passed</p>")).toBeVisible();
    await expect(canvas.queryByTitle("Results")).toBeNull();
  },
});
const pastedPrompt: Entry = {
  ...entry,
  type: "user",
  text: "Start  end",
  images: [{ mimeType: "text/plain", name: "notes.txt", data: "b2s=" }],
  fileOffsets: [6],
};
export const PastedPrompt = meta.story({
  decorators: [transcript],
  render: function Reuse() {
    const replace = useRef<(value: string | UserPrompt) => void>(null);
    const editor = usePromptEditor(thread, chat.images, "prompt");
    return (
      <>
        <Message entry={pastedPrompt} onFile={noop} reuse={(value) => replace.current?.(value)} />
        <PromptReuse
          ref={replace}
          thread={thread}
          chat={{ ...chat, entries: [pastedPrompt] }}
          editor={editor}
          inputId="prompt"
          reading={false}
        />
      </>
    );
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("[notes.txt]").parentElement).toHaveTextContent(
      "Start [notes.txt] end",
    );
    await expect(threadMarkdown(thread, [pastedPrompt], [])).toContain(
      "Start File · notes.txt (text/plain) end",
    );
    const reuse = canvas.getByRole("button", { name: "Reuse prompt" });
    await userEvent.click(reuse);
    const ui = within(document.body);
    const review = await ui.findByRole("dialog", { name: "Reuse prompt text?" });
    await expect(review).toHaveTextContent("notes.txt");
    await expect(within(review).getByRole("button", { name: "Reuse text only" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(review).not.toBeInTheDocument());
    await expect(request).not.toHaveBeenCalled();
    await userEvent.unhover(reuse);
  },
});
