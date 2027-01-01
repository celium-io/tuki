import { expect, fn, spyOn, within, waitFor } from "storybook/test";
import { AreaSelection } from "../media/AreaSelection";
import AttachmentContents from "../media/AttachmentContents";
import { DocumentAttachment } from "../media/DocumentAttachment";
import { Media } from "../media/Media";
import { Picture } from "../media/Picture";
import preview, { checked } from "../../.storybook/preview";
import { App } from "../app/App";
import { Composer } from "./Composer";
import { PastePreview } from "./PastePreview";
import { ShareAttachments } from "./PromptQueue";
import { ThreadDestination, useDestination } from "./ThreadDestination";
import { PromptAttachments } from "./PromptAttachments";
import { useChats } from "./store";
import { ReplyLost } from "../platform/platform";
import {
  setupWorkspace,
  workspaceFrame,
  thread,
  chartAttachment,
  chat,
  noop,
  request,
  threadCommand,
  CurrentConversation,
  notesFile,
  PhoneConversation,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

function MatchingDestinations() {
  const threads = useChats((state) => state.threads);
  const destination = useDestination(Object.values(threads));
  return (
    <div className="share-panel">
      <ThreadDestination label="Destination thread" destination={destination} disabled={false} />
    </div>
  );
}

function ShareComposer() {
  return (
    <Composer
      thread={thread}
      chat={{
        ...chat,
        images: [{ id: "img", mimeType: "image/png", name: "chart.png", data: chartAttachment() }],
      }}
      onFiles={noop}
      onAgents={noop}
    />
  );
}

export const ShareFiles = meta.story({
  render: () => <ShareComposer />,
  play: async ({ mount, userEvent }) => {
    // Both IDs start with "monthly-". The short form alone would be ambiguous.
    const may = { ...thread, id: "monthly-may", updated: 1, promptPreview: "Check May" };
    const june = { ...thread, id: "monthly-june", updated: 2, draft: "Check June" };
    const threads = { [may.id]: may, [june.id]: june };
    useChats.setState({ threads });
    const choices = await mount(<MatchingDestinations />);
    const picker = choices.getByRole("combobox", { name: "Destination thread" });
    await expect(picker).toHaveValue("");
    const options = choices.getAllByRole("option");
    await expect(options[1]).toHaveTextContent(/#monthly-june.*Check June/);
    await expect(options[2]).toHaveTextContent(/#monthly-may.*Check May/);
    await userEvent.selectOptions(picker, may.id);
    await expect(choices.getByRole("status")).toHaveTextContent(/#monthly-may.*Prompt.*Check May/);
    useChats.setState({ threads: { ...threads, [may.id]: { ...may, updated: 3 } } });
    await waitFor(() => expect(choices.getAllByRole("option")[1]).toHaveValue(may.id));
    await expect(picker).toHaveValue(may.id);
    await expect(choices.getByRole("status")).toHaveTextContent("Check May");

    useChats.setState({ threads: { demo: thread } });
    const canvas = await mount(<ShareComposer />);
    await expect(canvas.getByText("chart.png")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Share files" })).toBeNull();
    const openShare = async () => {
      await userEvent.click(canvas.getByRole("button", { name: "Attach" }));
      return within(document.body).findByRole("menuitem", { name: "Share files" });
    };
    const button = await openShare();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    useChats.setState({
      threads: {
        demo: thread,
        archived: { ...thread, id: "hidden", archived: true },
        side: { ...thread, id: "side", sideChat: true },
        foreign: { ...thread, id: "foreign", workspace: "D:/elsewhere" },
        other: { ...thread, id: "other", title: "Review notes" },
      },
    });
    await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(button);
    const select = canvas.getByLabelText("Destination thread");
    await expect(select).toHaveFocus();
    await expect(canvas.getAllByRole("option")).toHaveLength(2);
    await expect(canvas.getByRole("option", { name: "Review notes (Codex)" })).toBeVisible();
    await expect(canvas.getByText("Send copy")).toBeDisabled();
    const note = canvas.getByLabelText("Message with files");
    await expect(note).toBeDisabled();
    await userEvent.selectOptions(select, "other");
    await userEvent.type(note, "For the original agent");
    useChats.setState((state) => ({ threads: { ...state.threads, [may.id]: may } }));
    await waitFor(() => expect(canvas.getAllByRole("option")).toHaveLength(3));
    await userEvent.selectOptions(select, may.id);
    await expect(note).toHaveValue("");
    await userEvent.type(note, "For May only");
    await userEvent.selectOptions(select, "other");
    await expect(note).toHaveValue("For the original agent");
    await userEvent.selectOptions(select, may.id);
    await expect(note).toHaveValue("For May only");
    await userEvent.clear(note);
    await userEvent.selectOptions(select, "other");
    useChats.setState({
      threads: {
        demo: { ...thread, handoffPosition: 4 },
        other: { ...thread, id: "other", title: "Review notes", handoffPosition: 9 },
      },
    });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("destination changed");
    await expect(canvas.getByText("Send copy")).toBeDisabled();
    await expect(canvas.getByText("Copy to draft")).toBeDisabled();
    await expect(note).toHaveValue("");
    await userEvent.selectOptions(select, "other");
    await expect(note).toHaveValue("");
    let finish!: () => void;
    request.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await userEvent.click(canvas.getByText("Copy to draft"));
    await expect(canvas.getByText("Sharing files…")).toBeVisible();
    await expect(select).toBeDisabled();
    await expect(canvas.getByRole("group", { name: "Share files" })).toHaveFocus();
    finish();
    await expect(
      await canvas.findByText("Copied 1 file to the draft in Review notes."),
    ).toHaveAttribute("role", "status");
    await expect(canvas.getByLabelText("Attach")).toHaveFocus();
    const action = {
      type: "sendAttachments" as const,
      share: { id: expect.any(String), revision: 1 },
      targetId: "other",
      targetTitle: "Review notes",
      targetProvider: "codex",
      targetHandoffPosition: 9,
      attachmentIds: ["img"],
      sourceFiles: [],
    };
    await expect(request).toHaveBeenCalledWith({
      ...threadCommand({ ...action, text: null }),
      handoffPosition: 4,
    });
    await userEvent.click(await openShare());
    await userEvent.selectOptions(canvas.getByLabelText("Destination thread"), "other");
    await userEvent.type(canvas.getByLabelText("Message with files"), "Look");
    await expect(canvas.getByText("Copy to draft")).toBeDisabled();
    await userEvent.click(canvas.getByText("Send copy"));
    await expect(await canvas.findByText("Queued 1 file for Review notes.")).toBeVisible();
    await expect(request).toHaveBeenCalledWith({
      ...threadCommand({ ...action, text: "Look" }),
      handoffPosition: 4,
    });
    await userEvent.click(await openShare());
    await expect(canvas.getByLabelText("Message with files")).toHaveValue("");
    await userEvent.selectOptions(canvas.getByLabelText("Destination thread"), "other");
    await expect(canvas.getByLabelText("Message with files")).toHaveValue("");
    useChats.setState({
      threads: { demo: thread, other: { ...thread, id: "other", title: "Review notes" } },
    });
    await userEvent.selectOptions(canvas.getByLabelText("Destination thread"), "other");
    await expect(canvas.getByLabelText("Message with files")).toHaveValue("For the original agent");
    await userEvent.clear(canvas.getByLabelText("Message with files"));
    await userEvent.click(canvas.getByLabelText("Cancel sharing"));
    await userEvent.click(await openShare());
    await expect(canvas.getByLabelText("Destination thread")).toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(canvas.getByRole("button", { name: "Remove image, chart.png" })).toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(canvas.getByRole("button", { name: "Preview chart.png" })).toHaveFocus();
  },
});
export const ChangedAttachments = meta.story({
  render: () => {
    const images = [{ id: "new", name: "outline.txt", mimeType: "text/plain", data: "b2s=" }];
    return (
      <div className="composer">
        <PromptAttachments
          id={thread.id}
          images={images}
          reading={[{ file: new File(["notes"], "notes.txt"), percent: 45, cancel: noop }]}
        />
        <ShareAttachments
          thread={thread}
          images={images}
          files={["old"]}
          reading
          close={noop}
          review={noop}
        />
      </div>
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("notes.txt");
    await expect(
      canvas.getByRole("button", { name: "Remove attachment, outline.txt" }),
    ).toBeVisible();
    await expect(canvas.getByRole("alert")).toHaveTextContent("Attachments changed");
    await expect(canvas.getByText("Send copy")).toBeDisabled();
    await expect(canvas.getByText("Copy to draft")).toBeDisabled();
  },
});
function draftWithNotes() {
  useChats.setState({
    threads: { demo: { ...thread, draft: "Review the notes" } },
    chats: { demo: { ...chat, images: [notesFile] } },
  });
}
export const ShareFilesFailed = meta.story({
  beforeEach() {
    draftWithNotes();
    useChats.setState((state) => ({
      threads: {
        ...state.threads,
        other: { ...thread, id: "other", title: "Planning", lastShare: null },
      },
    }));
  },
  render: () => <CurrentConversation />,
  play: async ({ canvas, userEvent }) => {
    async function choose() {
      await userEvent.click(canvas.getByLabelText("Attach"));
      await userEvent.click(
        await within(document.body).findByRole("menuitem", { name: "Share files" }),
      );
      const target = canvas.getByLabelText("Destination thread");
      await userEvent.selectOptions(target, "other");
      return target;
    }
    const { threads } = useChats.getState();
    const other = threads.other!;
    await choose();
    request.mockRejectedValueOnce(new ReplyLost());
    await userEvent.click(canvas.getByText("Copy to draft"));
    await expect(await canvas.findByText("Retry copy to draft")).toBeEnabled();
    useChats.setState({ threads: { ...threads, other: { ...other, handoffPosition: 2 } } });
    await waitFor(() => expect(canvas.queryByText("Retry copy to draft")).toBeNull());
    const lastShare = { id: crypto.randomUUID(), revision: 2 };
    useChats.setState({ threads: { ...threads, other: { ...other, lastShare } } });
    await waitFor(() =>
      expect(canvas.getByText(/Check the destination before sharing again/)).toBeVisible(),
    );
    await expect(canvas.queryByText("Retry copy to draft")).toBeNull();
    useChats.setState({
      threads: { ...threads, other: { ...other, title: "Revised", lastShare } },
    });
    await expect(await canvas.findByText("Revised")).toBeVisible();
    await expect(canvas.getByText("#other")).toBeVisible();
    await userEvent.click(canvas.getByText("I checked the destination"));
    await expect(request).toHaveBeenCalledTimes(1);

    // An older host could have applied the request before upgrading.
    useChats.setState({ threads: { ...threads, other: { ...other, lastShare: undefined } } });
    await choose();
    await userEvent.type(canvas.getByLabelText("Message with files"), "Read this");
    request.mockRejectedValueOnce(new ReplyLost());
    await userEvent.click(canvas.getByText("Send copy"));
    await expect(await canvas.findByText("I checked the destination")).toBeEnabled();
    useChats.setState({ threads: { ...threads, duplicate: { ...other, id: "duplicate" } } });
    await expect(await canvas.findByText("#other")).toBeVisible();
    await expect(canvas.queryByText("Retry send")).toBeNull();
    await userEvent.click(canvas.getByText("I checked the destination"));
    await expect(request).toHaveBeenCalledTimes(2);
    useChats.setState({ threads });
    request.mockClear();

    const target = await choose();
    const message = canvas.getByLabelText("Message with files");
    await expect(message).toHaveValue("Read this");
    request.mockRejectedValueOnce(new Error("Could not copy files. Try again."));
    await userEvent.click(canvas.getByText("Send copy"));
    await expect(request).toHaveBeenCalledExactlyOnceWith(
      threadCommand({
        type: "sendAttachments",
        share: { id: expect.any(String), revision: 1 },
        targetId: "other",
        targetTitle: "Planning",
        targetProvider: "codex",
        attachmentIds: ["notes"],
        sourceFiles: [],
        text: "Read this",
      }),
    );
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not copy files. Try again.",
    );
    await expect(canvas.getByText("Send copy")).toBeEnabled();
    await expect(target).toHaveValue("other");
    await expect(message).toHaveValue("Read this");
    await userEvent.tab();
    await expect(target).toHaveFocus();
    await userEvent.tab();
    await expect(message).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByText("Send copy")).toHaveFocus();
    await expect(canvas.getByText("notes.txt")).toBeVisible();
  },
});
function selectedFiles(picker: HTMLInputElement) {
  const sizes: number[] = [];
  picker.addEventListener(
    "change",
    () => {
      for (const file of picker.files ?? []) sizes.push(file.size);
    },
    { capture: true, once: true },
  );
  return sizes;
}

async function checkRejectedFiles(canvas: ReturnType<typeof within>, message: string) {
  await expect(await canvas.findByRole("alert")).toHaveTextContent(message);
  await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue("Review the notes");
  await expect(canvas.getByRole("button", { name: "Remove attachment, notes.txt" })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "Send message" })).toBeEnabled();
  await expect(request).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: expect.objectContaining({ type: "attachImages" }) }),
  );
}
export const SpreadsheetPaste = meta.story({
  render: () => <App />,
  play: async ({ mount, userEvent }) => {
    const pastedDraft = {
      ...thread,
      draft: "Read this log",
      draftRevision: 8,
      draftGeneration: 3,
      draftFiles: [{ id: "log", at: 5 }],
    };
    useChats.setState({ threads: { demo: pastedDraft } });
    const preview = await mount(
      <PastePreview
        thread={pastedDraft}
        images={[
          {
            id: "log",
            name: "Pasted text.txt",
            mimeType: "text/plain",
            data: btoa("Report started\n" + "Reading sample\n".repeat(2300) + "Report complete"),
          },
        ]}
      />,
    );
    const open = preview.getByRole("button", { name: /Preview pasted text 1.*bytes/ });
    const page = within(document.body);
    await userEvent.click(open);
    const dialog = await page.findByRole("dialog", { name: /Pasted text/ });
    await expect(dialog).toHaveTextContent("Report started");
    await expect(dialog).not.toHaveTextContent("Report complete");
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep file" }));
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(open);
    await userEvent.click(await page.findByRole("button", { name: "Insert as text" }));
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
    const inserts = request.mock.calls.slice();

    // A spreadsheet's plain cells still paste inline, even with an image on the clipboard.
    useChats.setState({ threads: { demo: thread } });
    const canvas = await mount(<App />);
    await expect(inserts).toEqual([
      [
        threadCommand({
          type: "insertTextFile",
          id: "log",
          revision: 8,
          generation: 3,
          files: [{ id: "log", at: 5 }],
        }),
      ],
    ]);
    const box = await canvas.findByRole("textbox", { name: "Message" });
    await userEvent.click(box);
    const clip = new DataTransfer();
    clip.setData("text/plain", "Area\tDepth\nNorth\t2");
    clip.items.add(new File(["preview"], "cells.png", { type: "image/png" }));
    await userEvent.paste(clip);
    await expect(box).toHaveValue("Area\tDepth\nNorth\t2");
    await expect(canvas.queryByRole("button", { name: /Remove attachment/ })).toBeNull();
  },
});

export const UnsupportedAttachment = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    draftWithNotes();
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas, userEvent }) => {
    const paste = new DataTransfer();
    paste.items.add(new File(["page"], "page.txt", { type: "text/plain" }));
    const archive = new File(["archive"], "files.zip", { type: "application/zip" });
    Object.defineProperty(archive, "size", { value: 513 * 1024 * 1024 });
    paste.items.add(archive);
    await userEvent.click(await canvas.findByRole("textbox", { name: "Message" }));
    await userEvent.paste(paste);
    await checkRejectedFiles(canvas, "Choose a file of up to 512 MiB.");
  },
});
export const AttachmentCountLimit = meta.story({
  beforeEach: draftWithNotes,
  render: () => <App />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByText("notes.txt");
    const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]')!;
    const files = Array.from(
      { length: 8 },
      (_, i) => new File(["page"], `page-${i}.txt`, { type: "text/plain" }),
    );
    const sizes = selectedFiles(picker);
    await userEvent.upload(picker, files);
    await checked(expect(sizes).toEqual(Array(8).fill(4)), { sizes });
    await checkRejectedFiles(canvas, "Attach up to eight files.");
  },
});
export const AttachmentSizeLimit = meta.story({
  beforeEach: draftWithNotes,
  render: () => <App />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByText("notes.txt");
    const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]')!;
    const pdf = new File(["map"], "map.pdf", { type: "application/pdf" });
    Object.defineProperty(pdf, "size", { value: 512 * 1024 * 1024 + 1 });
    const sizes = selectedFiles(picker);
    await userEvent.upload(picker, pdf);
    await checked(expect(sizes).toEqual([512 * 1024 * 1024 + 1]), { sizes });
    await checkRejectedFiles(canvas, "Choose a file of up to 512 MiB.");
  },
});
export const AttachmentReadFailure = meta.story({
  beforeEach() {
    useChats.setState({
      threads: { demo: { ...thread, draft: "Review the notes" } },
      chats: { demo: { ...chat, entries: [], images: [notesFile] } },
    });
  },
  render: () => <App />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByText("notes.txt");
    const project = within(canvas.getByRole("heading", { level: 1 })).getByRole("button");
    const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]')!;
    const read = spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(() => {});
    try {
      const file = new File(["map"], "map.txt", { type: "text/plain" });
      await userEvent.upload(picker, file);
      await expect(await canvas.findByText("map.txt")).toBeVisible();
      await expect(read).toHaveBeenCalledExactlyOnceWith(file);
      await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
      await expect(project).toBeDisabled();
      await userEvent.type(canvas.getByRole("textbox", { name: "Message" }), "{Enter}");
      await expect(request).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: expect.objectContaining({ type: "submit" }) }),
      );
    } finally {
      const reader = read.mock.contexts[0] as FileReader | undefined;
      reader?.dispatchEvent(new ProgressEvent("loadend"));
      read.mockRestore();
    }
    await checkRejectedFiles(canvas, "Could not read the attachment. Choose the file again.");
    await expect(canvas.queryByText("map.txt")).toBeNull();
    await expect(project).toBeEnabled();
  },
});
export const PictureViewer = meta.story({
  render: () => <ShareComposer />,
  play: async ({ mount, userEvent }) => {
    const broken = await mount(<Picture src="data:image/png;base64,AA==" name="broken.png" />);
    await expect(await broken.findByRole("alert")).toHaveTextContent(
      "Could not display this picture.",
    );

    const chart = { name: "chart.png", mimeType: "image/png", data: chartAttachment() };
    const choose = fn();
    const area = await mount(
      <div style={{ position: "relative", width: 120, height: 64 }}>
        <img alt="Visits" src={"data:image/png;base64," + chart.data} />
        <AreaSelection label="Visits" choose={choose} />
      </div>,
    );
    const target = area.getByRole("img").nextElementSibling as HTMLElement;
    const { left, top } = target.getBoundingClientRect();
    // Synthetic pointers have no browser capture session.
    const capture = spyOn(target, "setPointerCapture").mockImplementation(noop);
    await userEvent.pointer([
      { target, keys: "[MouseLeft>]", coords: { x: left, y: top } },
      { target, keys: "[/MouseLeft]", coords: { x: left + 60, y: top + 32 } },
    ]);
    capture.mockRestore();
    await expect(choose).toHaveBeenCalledWith("Visits · (0%, 0%) to (50%, 50%)");

    const gallery = await mount(
      <Media
        file={chart}
        group={[
          chart,
          { ...chart, name: "stored.png", data: "", stored: { id: "stored", size: 12000000 } },
          { ...chart, name: "week.png" },
        ]}
        alt="Visits"
      />,
    );
    const open = gallery.getByRole("button", { name: "Preview Visits" });
    await userEvent.click(open);
    const viewer = within(await within(document.body).findByRole("dialog"));
    await userEvent.click(viewer.getByRole("button", { name: "Next" }));
    await expect(viewer.getByRole("heading")).toHaveTextContent("week.png");
    await userEvent.keyboard("{ArrowLeft}");
    await expect(viewer.getByRole("heading")).toHaveTextContent("chart.png");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(open).toHaveFocus());

    const canvas = await mount(<ShareComposer />);
    const trigger = canvas.getByRole("button", { name: "Preview chart.png" });
    await userEvent.click(trigger);
    const dialog = await within(document.body).findByRole("dialog", { name: "chart.png" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
    await expect(within(dialog).getByRole("button", { name: /^Actual size,/ })).toHaveTextContent(
      "140%",
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(canvas.getByRole("button", { name: "Remove image, chart.png" })).toBeVisible();
    await userEvent.click(trigger);
    await expect(await within(document.body).findByRole("button", { name: "Save" })).toBeEnabled();
  },
});
function DraftWithFiles() {
  return (
    <Composer
      thread={{ ...thread, draft: "Check this" }}
      chat={{
        ...chat,
        images: [
          { id: "first", name: "west.txt", mimeType: "text/plain", data: "b2s=" },
          { id: "second", name: "west.txt", mimeType: "text/plain", data: "b2s=" },
        ],
      }}
      onFiles={noop}
      onAgents={noop}
    />
  );
}

export const DraftAttachments = meta.story({
  render: () => <DraftWithFiles />,
  play: async ({ mount, userEvent }) => {
    const file = { name: "notes.md", mimeType: "text/markdown", data: btoa("# Visits") };
    const contents = await mount(<AttachmentContents file={file} />);
    await userEvent.click(contents.getByText("View source"));
    await expect(contents.getByText("# Visits")).toBeVisible();
    await userEvent.click(contents.getByText("Show preview"));
    await expect(contents.getByRole("heading", { name: "Visits" })).toBeVisible();
    const stored = await mount(
      <DocumentAttachment file={{ ...file, data: "", stored: { id: "stored", size: 1024 } }} />,
    );
    await expect(stored.queryByRole("button", { name: "Preview notes.md" })).toBeNull();
    const attachment = await mount(<DocumentAttachment file={file} />);
    const open = attachment.getByRole("button", { name: "Preview notes.md" });
    await userEvent.click(open);
    const dialog = within(await within(document.body).findByRole("dialog", { name: "notes.md" }));
    await expect(await dialog.findByRole("heading", { name: "Visits" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(open).toHaveFocus());
    const canvas = await mount(<DraftWithFiles />);
    await userEvent.click(canvas.getByRole("button", { name: "Send message" }));
    await expect(request).toHaveBeenCalledWith(
      threadCommand({
        type: "submit",
        expectedModel: "meadow",
        expectedProvider: "codex",
        text: "Check this",
        links: [],
        attachmentIds: ["first", "second"],
      }),
    );
    const review = canvas.getByRole("button", {
      name: "Review attachment 2 west.txt text/plain · 2 bytes",
    });
    await userEvent.click(review);
    await expect(review).toHaveAttribute("aria-expanded", "true");
    await expect(review).toHaveTextContent("text/plain · 2 bytes");
    await expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: expect.objectContaining({ type: "removeImage" }) }),
    );
    await userEvent.click(
      canvas.getByRole("button", { name: "Remove attachment, west.txt, 2, 2 bytes" }),
    );
    await expect(request).toHaveBeenCalledWith(
      threadCommand({ type: "removeImage", id: "second" }),
    );
  },
});
