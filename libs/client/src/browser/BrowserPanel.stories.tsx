import { useEffect, useState, useLayoutEffect } from "react";
import { expect, fn, mocked, spyOn, waitFor, within } from "storybook/test";
import type { BrowserState, PromptImage, WorkspaceCommand } from "@tuki/protocol";
import preview, { checked } from "../../.storybook/preview";
import { PromptAttachments } from "../chat/PromptAttachments";
import PdfPage from "./PdfPage";
import { WebsiteChallenge } from "./WebsiteChallenge";
import { useChats } from "../chat/state";
import { localCapabilities } from "../platform/platform";
import { PanelTabs, useSidePanel } from "../app/SidePanel";
import { AddressCleanup } from "./useBrowserNavigation";
import { BrowserPanel } from "./BrowserPanel";
import { ElementReview, type AddFeedback } from "./ElementReview";
import { browser } from "./client";

const tab = {
  id: "chart",
  kind: "web",
  title: "Weekly visits",
  url: "https://example.org/visits",
  loading: false,
  error: null,
  canGoBack: true,
  canGoForward: false,
  agentOwned: false,
  matches: null,
} as const;
const state: BrowserState = { host: "headless", activeId: tab.id, tabs: [tab] };

function chart() {
  const canvas = document.createElement("canvas");
  canvas.width = 390;
  canvas.height = 200;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#edf1f8";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#4f497c";
  [40, 65, 50, 82, 110, 140, 128].forEach((height, i) =>
    context.fillRect(30 + i * 48, 170 - height, 36, height),
  );
  return canvas;
}

function checkout(after: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = 390;
  canvas.height = 344;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#f6f5f1";
  ctx.fillRect(0, 0, 390, 344);
  ctx.fillStyle = "#242b2b";
  ctx.font = "bold 23px sans-serif";
  ctx.fillText("Your order", 28, 52);
  ctx.font = "17px sans-serif";
  ctx.fillText("Weekender bag", 28, 110);
  ctx.fillText("$84", 322, 110);
  ctx.fillText("Shipping", 28, 148);
  ctx.fillText("$6", 332, 148);
  ctx.fillStyle = "#d2d6d1";
  ctx.fillRect(28, 178, 334, 1);
  ctx.fillStyle = "#242b2b";
  ctx.font = "bold 18px sans-serif";
  ctx.fillText("Total", 28, 218);
  ctx.fillText("$90", 322, 218);
  ctx.fillStyle = after ? "#2956a6" : "#116049";
  ctx.beginPath();
  ctx.roundRect(28, 258, after ? 334 : 390, 56, 9);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.fillText("Checkout", after ? 195 : 223, 292);
  return { data: canvas.toDataURL().split(",")[1]!, view: "checkout" };
}

const compare = fn(async (_id: string) => checkout(false));
const capture = fn(async (_id: string) => chart().toDataURL().split(",")[1]!);
const request = fn(async (command: Parameters<typeof browser.request>[0]) => {
  if (command.type === "capture") return capture(command.id);
});
function BrowserWithTabs(args: React.ComponentProps<typeof BrowserPanel>) {
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <PageStrip />
      <BrowserPanel {...args} />
    </div>
  );
}
function PageStrip() {
  const panel = useSidePanel("browser-story");
  const { open } = panel;
  useLayoutEffect(() => {
    open("browser");
  }, [open]);
  return (
    <>
      <AddressCleanup />
      {panel.edits.guard.dialog}
      <PanelTabs panel={panel} />
    </>
  );
}
const meta = preview.meta({
  title: "Workspace/Browser",
  component: BrowserPanel,
  args: { onClose: fn(), onCapture: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: "min(600px, 100vw)", height: 440 }}>
        <Story />
      </div>
    ),
  ],
  beforeEach() {
    const platform = window.tuki;
    const previousChats = useChats.getState();
    const thread = {
      id: "browser-story",
      title: "Plan a garden",
      workspace: "D:/projects/garden",
      updated: 1,
      provider: "codex",
      draft: "",
    };
    useChats.setState({ selected: thread.id, threads: { [thread.id]: thread } });
    Object.assign(window, {
      tuki: {
        ...platform,
        browser: platform?.browser ?? {},
        capabilities: localCapabilities,
        remote: { ...platform?.remote, request: fn(async () => {}) },
      },
    });
    const { state: savedState, onChange, watch, comparison, request: send } = browser;
    capture.mockReset();
    browser.comparison = compare;
    compare.mockReset();
    request.mockReset();
    browser.state = state;
    browser.onChange = () => () => {};
    browser.request = request;
    browser.watch = (id, receive) => {
      const frame = chart();
      let active = true;
      frame.toBlob((image) => {
        if (active && image)
          receive({ header: { id, width: frame.width, height: frame.height }, image });
      });
      return () => {
        active = false;
      };
    };
    return () => {
      useChats.setState(previousChats, true);
      Object.assign(window, { tuki: platform });
      Object.assign(browser, { state: savedState, onChange, watch, comparison, request: send });
    };
  },
});

async function checkFrame(page: HTMLCanvasElement) {
  await waitFor(() => expect(page).toHaveAttribute("width", "390"));
  await expect(Array.from(page.getContext("2d")!.getImageData(40, 140, 1, 1).data)).toEqual([
    79, 73, 124, 255,
  ]);
}

function twoPages() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 300 400] /Resources << >> >>",
    "<< /Type /Page /Parent 2 0 R >>",
    "<< /Type /Page /Parent 2 0 R >>",
  ];
  let body = "%PDF-1.4\n";
  let index = "xref\n0 5\n0000000000 65535 f \n";
  for (const [i, object] of objects.entries()) {
    index += String(body.length).padStart(10, "0") + " 00000 n \n";
    body += i + 1 + " 0 obj\n" + object + "\nendobj\n";
  }
  return btoa(
    body + index + "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n" + body.length + "\n%%EOF",
  );
}

// Exercise each private interstitial before returning to the loading page.
function LoadingDocument(props: Parameters<typeof BrowserPanel>[0]) {
  const [step, setStep] = useState(-1);
  useEffect(() => {
    const challenge = spyOn(browser, "challenge");
    request.mockImplementation(async (command) => {
      if (command.type === "answerChallenge") {
        // The second request arrives on the viewer socket. Check the panel
        // replaces the page and keeps screenshot actions out of the prompt.
        challenge.mockReturnValue(
          command.challenge === "1"
            ? {
                type: "challenge",
                tab: tab.id,
                challenge: "2",
                certificate: true,
                origin: "https://localhost",
              }
            : undefined,
        );
        setStep((current) => current + 1);
      }
      return undefined;
    });
    return () => {
      request.mockReset();
      challenge.mockRestore();
    };
  }, []);
  if (step === -1)
    return (
      <div className="tuki-browser" style={{ width: 300, height: 350 }}>
        <PdfPage id={tab.id} document="sample" />
        <button onClick={() => setStep(0)}>Open expired document</button>
      </div>
    );
  if (step === 0)
    return (
      <>
        <PdfPage id={tab.id} document="expired" />
        <button onClick={() => setStep(1)}>Try again</button>
      </>
    );
  if (step === 1)
    return (
      <WebsiteChallenge
        key={step}
        request={{
          type: "challenge",
          tab: tab.id,
          challenge: String(step),
          certificate: false,
          origin: "https://example.org",
        }}
        onError={fn()}
      />
    );
  return <BrowserPanel key={step} {...props} />;
}

export const Loading = meta.story({
  render: (args) => <LoadingDocument {...args} />,
  beforeEach() {
    request.mockImplementation(async (command) =>
      command.type === "readPdf" && command.document === "sample" ? twoPages() : undefined,
    );
    browser.state = { ...state, tabs: [{ ...tab, loading: true }] };
  },
  play: async ({ canvas, userEvent }) => {
    const field = await canvas.findByRole("spinbutton", { name: "Page number" });
    await userEvent.clear(field);
    await userEvent.type(field, "2");
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByLabelText("PDF page 2")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Next page" })).toBeDisabled();
    await userEvent.click(canvas.getByLabelText("Zoom in"));
    await expect(canvas.getByLabelText("Reset zoom")).toHaveTextContent("125%");
    await userEvent.click(canvas.getByLabelText("Zoom out"));
    await expect(canvas.getByLabelText("Reset zoom")).toHaveTextContent("100%");
    await userEvent.click(canvas.getByText("Open expired document"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not display this PDF");
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(await canvas.findByLabelText("Website username")).toHaveFocus();
    await expect(canvas.getByLabelText("Website password")).toHaveAttribute("type", "password");
    await expect(
      canvas.getByText("https://example.org").getBoundingClientRect().top,
    ).toBeGreaterThanOrEqual(canvas.getByText("Sign in to website").getBoundingClientRect().bottom);
    await userEvent.keyboard("{Escape}");
    await expect(request).toHaveBeenCalledWith({
      type: "answerChallenge",
      id: tab.id,
      challenge: "1",
      accept: false,
      username: "",
      password: "",
    });
    await expect(await canvas.findByRole("button", { name: "Cancel" })).toHaveFocus();
    await expect(canvas.getByRole("dialog")).toHaveTextContent("https://localhost");
    await expect(canvas.queryByRole("button", { name: "Page zoom" })).toBeNull();
    await expect(canvas.getByRole("combobox", { name: "Browser address" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Attach screenshot to draft" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Allow connection" }));
    await expect(request).toHaveBeenCalledWith({
      type: "answerChallenge",
      id: tab.id,
      challenge: "2",
      accept: true,
      username: "",
      password: "",
    });
    await expect(await canvas.findByRole("button", { name: "Stop loading" })).toBeEnabled();
    await checkFrame(canvas.getByLabelText("Page"));
    await expect(canvas.getByRole("button", { name: "Attach screenshot to draft" })).toBeDisabled();
    await expect(capture).not.toHaveBeenCalled();
  },
});

let updateTabs: Parameters<typeof browser.onChange>[0];
export const Blank = meta.story({
  render: (args) => (
    <>
      <AddressCleanup />
      <BrowserPanel {...args} />
    </>
  ),
  beforeEach() {
    browser.state = { ...state, tabs: [], activeId: null };
    browser.onChange = (listener) => {
      updateTabs = listener;
      return () => {};
    };
  },
  play: async ({ canvas, userEvent }) => {
    let opened!: (id: string) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        opened = resolve;
      }),
    );
    try {
      const initial = await canvas.findByRole<HTMLInputElement>("combobox", {
        name: "Browser address",
      });
      await userEvent.type(initial, "https://example.org/first{Enter}");
      await checked(
        expect(request).toHaveBeenCalledWith({ type: "open", url: "https://example.org/first" }),
        {
          opened: request.mock.calls.flatMap(([command]) =>
            command.type === "open" ? [[command.url]] : [],
          ),
        },
      );
      await userEvent.click(initial);
      await userEvent.clear(initial);
      await userEvent.keyboard("https://example.org/next");
      // The open reply can precede the snapshot. Cleanup must retain the newer edit.
      opened(tab.id);
      await new Promise(requestAnimationFrame);
      browser.state = state;
      updateTabs(state);
      await expect(await canvas.findByLabelText("Page")).toBeVisible();
      await waitFor(() =>
        expect(canvas.getByRole("combobox", { name: "Browser address" })).toHaveValue(
          "https://example.org/next",
        ),
      );
      await expect(initial).toHaveFocus();
      await userEvent.keyboard("/details");
      await checked(expect(initial).toHaveValue("https://example.org/next/details"), {
        continued: initial.value,
      });
      await userEvent.keyboard("{Escape}");
      browser.state = { ...state, tabs: [], activeId: null };
      updateTabs(browser.state);
    } finally {
      request.mockReset();
    }

    await expect(await canvas.findByText("Open a website or a local app")).toBeVisible();
    const address = canvas.getByRole("combobox", { name: "Browser address" });
    await expect(address).not.toHaveFocus();
    address.focus();
    await expect(address).toHaveFocus();
    await expect(canvas.getByRole("button", { name: "Reload" })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: "Attach screenshot to draft" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Paste HTML" })).toBeEnabled();
  },
});

export const ReviewFile = meta.story({
  args: { reviewFile: { path: "spring.html", open: fn() } },
  beforeEach() {
    browser.state = { ...state, tabs: [], activeId: null };
  },
  play: async ({ args, canvas, userEvent }) => {
    const review = await canvas.findByRole("button", { name: "Review spring.html in Files" });
    await expect(args.reviewFile!.open).not.toHaveBeenCalled();
    await userEvent.click(review);
    await expect(args.reviewFile!.open).toHaveBeenCalledTimes(1);
    await expect(request).not.toHaveBeenCalled();
  },
});

function offlinePreview() {
  browser.state = { ...state, tabs: [{ ...tab, kind: "html", url: "" }] };
}

export const OfflinePreview = meta.story({
  render: BrowserWithTabs,
  beforeEach() {
    browser.state = {
      ...state,
      tabs: [
        {
          ...tab,
          kind: "html",
          url: "",
          previewWarning: "A script stopped because browser storage is blocked offline.",
        },
      ],
    };
  },
  play: async ({ canvas, userEvent }) => {
    let resolve!: (value: string) => void;
    const previous = new Promise<string>((done) => {
      resolve = done;
    });
    const sourceRead = spyOn(browser, "source").mockReturnValueOnce(previous);
    try {
      await userEvent.click(await canvas.findByRole("button", { name: "HTML source" }));
      await checked(expect(sourceRead).toHaveBeenCalledWith(tab.id), {
        sourceTab: sourceRead.mock.lastCall,
      });
      await userEvent.click(canvas.getByRole("button", { name: "HTML source" }));
      const draft = await canvas.findByRole<HTMLTextAreaElement>("textbox", {
        name: "HTML source",
      });
      resolve("Old source");
      await new Promise(requestAnimationFrame);
      await checked(expect(draft).toHaveValue(""), { afterLateSource: draft.value });
      await expect(canvas.getByRole("button", { name: "Render in new tab" })).toBeDisabled();
      await userEvent.click(canvas.getByRole("button", { name: "Show preview" }));
    } finally {
      sourceRead.mockRestore();
    }
    await expect(await canvas.findByText("Offline preview")).toBeVisible();
    await expect(await canvas.findByRole("status")).toHaveTextContent("storage is blocked");
    await expect(canvas.queryByRole("button", { name: "Run project" })).toBeNull();
    await expect(canvas.queryByRole("combobox", { name: "Browser address" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "HTML source" }));
    const source = await canvas.findByRole("textbox", { name: "HTML source" });
    const render = canvas.getByRole("button", { name: "Render in new tab" });
    await expect(render).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Copy HTML" })).toBeDisabled();
    await userEvent.type(source, "<h1>Visits</h1>");
    const pageTab = canvas.getByRole("tab", { name: tab.title });
    for (const type of ["mousedown", "auxclick"]) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 1 });
      pageTab.dispatchEvent(event);
      await expect(event.defaultPrevented).toBe(true);
    }
    await userEvent.click(
      await within(document.body).findByRole("button", { name: "Keep editing" }),
    );
    await expect(request).not.toHaveBeenCalledWith({ type: "close", id: tab.id });
    await expect(source).toHaveValue("<h1>Visits</h1>");
    request.mockRejectedValueOnce(new Error("Could not open a new tab."));
    await userEvent.click(render);
    await expect(request).toHaveBeenCalledWith({ type: "render", html: "<h1>Visits</h1>" });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not open a new tab.");
    await checked(expect(source).toHaveValue("<h1>Visits</h1>"), {
      retainedHtml: (source as HTMLTextAreaElement).value,
      renders: request.mock.calls.filter(([command]) => command.type === "render"),
    });
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await expect(canvas.queryByRole("alert")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Show preview" }));
    await checkFrame(await canvas.findByLabelText("Page"));
    await expect(canvas.queryByRole("textbox", { name: "HTML source" })).toBeNull();
  },
});

const html = "<h1>Weekly visits</h1>";
async function openSource(
  canvas: ReturnType<typeof within>,
  click: (target: HTMLElement) => Promise<void>,
) {
  request.mockImplementation(async (command) =>
    command.type === "source" && command.id === tab.id ? html : undefined,
  );
  await click(await canvas.findByRole("button", { name: "HTML source" }));
  const source = await canvas.findByRole("textbox", { name: "HTML source" });
  await expect(request).toHaveBeenCalledWith({ type: "source", id: tab.id });
  await expect(source).toHaveValue(html);
  return source;
}

export const HtmlCopied = meta.story({
  beforeEach: offlinePreview,
  play: async ({ canvas, userEvent }) => {
    await openSource(canvas, userEvent.click);
    const clipboard = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const timers: Window = window;
    const schedule = timers.setTimeout.bind(timers);
    // Hold only the source editor's feedback timer through the visual and accessibility checks.
    const timeout = spyOn(timers, "setTimeout").mockImplementation((handler, delay, ...args) =>
      delay === 1700 && typeof handler === "function" ? 0 : schedule(handler, delay, ...args),
    );
    try {
      await userEvent.click(canvas.getByRole("button", { name: "Copy HTML" }));
      await expect(clipboard).toHaveBeenCalledExactlyOnceWith(html);
      await expect(await canvas.findByRole("button", { name: "Copied" })).toBeVisible();
      await expect(timeout).toHaveBeenCalledWith(expect.any(Function), 1700);
    } finally {
      timeout.mockRestore();
      clipboard.mockRestore();
    }
  },
});

export const HtmlCopyFailed = meta.story({
  beforeEach: offlinePreview,
  play: async ({ canvas, userEvent }) => {
    const source = await openSource(canvas, userEvent.click);
    const clipboard = spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("Clipboard unavailable."),
    );
    try {
      await userEvent.click(canvas.getByRole("button", { name: "Copy HTML" }));
      await expect(clipboard).toHaveBeenCalledExactlyOnceWith(html);
      await expect(await canvas.findByRole("alert")).toHaveTextContent("Clipboard unavailable.");
      await expect(canvas.getByRole("button", { name: "Copy HTML" })).toBeEnabled();
      await expect(source).toHaveValue(html);
    } finally {
      clipboard.mockRestore();
    }
  },
});

export const HtmlRenderFailed = meta.story({
  beforeEach: offlinePreview,
  play: async ({ canvas, userEvent }) => {
    const source = await openSource(canvas, userEvent.click);
    await userEvent.type(source, "<p>This week</p>", { initialSelectionStart: html.length });
    const edited = html + "<p>This week</p>";
    const render = canvas.getByRole("button", { name: "Render in new tab" });
    request.mockRejectedValueOnce(new Error("Could not open a new tab."));
    await userEvent.click(render);
    await expect(request).toHaveBeenCalledWith({ type: "render", html: edited });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not open a new tab.");
    await expect(source).toHaveValue(edited);
    await expect(render).toBeEnabled();
  },
});

function searchablePage() {
  browser.onChange = (publish) => {
    let current = 1;
    request.mockImplementation(async (command) => {
      if (command.type !== "find" || command.id !== tab.id) return undefined;
      const { text, forward } = command;
      if (forward === undefined) current = 1;
      else if (forward) current = current === 3 ? 1 : current + 1;
      else current = current === 1 ? 3 : current - 1;
      const matches = text === "visits" ? { current, count: 3 } : { current: 0, count: 0 };
      browser.state = { ...state, tabs: [{ ...tab, matches: text ? matches : null }] };
      publish(browser.state);
      return undefined;
    });
    return () => {
      request.mockReset();
    };
  };
}

async function openFind(
  canvas: ReturnType<typeof within>,
  click: (target: HTMLElement) => Promise<void>,
) {
  await checkFrame(await canvas.findByLabelText("Page"));
  const toggle = canvas.getByRole("button", { name: /^Find in page \((Ctrl\+|⌘)F\)$/ });
  await click(toggle);
  const search = await canvas.findByRole("searchbox", { name: "Find in page" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(search).toHaveFocus();
  await expect(canvas.getByRole("button", { name: "Next match" })).toBeDisabled();
  await expect(canvas.getByRole("button", { name: "Previous match" })).toBeDisabled();
  return search;
}

export const FindMatches = meta.story({
  beforeEach: searchablePage,
  play: async ({ canvas, userEvent }) => {
    const search = await openFind(canvas, userEvent.click);
    await userEvent.type(search, "visits");
    const find = { type: "find", id: tab.id, text: "visits" } as const;
    await expect(request).toHaveBeenCalledWith({ ...find, forward: undefined });
    await expect(await canvas.findByText("1 / 3")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Next match" }));
    await expect(request).toHaveBeenCalledWith({ ...find, forward: true });
    await expect(await canvas.findByText("2 / 3")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Previous match" }));
    await expect(request).toHaveBeenCalledWith({ ...find, forward: false });
    await expect(await canvas.findByText("1 / 3")).toBeVisible();
  },
});

export const FindNoMatches = meta.story({
  beforeEach: searchablePage,
  play: async ({ canvas, userEvent }) => {
    const search = await openFind(canvas, userEvent.click);
    await userEvent.type(search, "visits");
    await expect(await canvas.findByText("1 / 3")).toBeVisible();
    await userEvent.keyboard(" today");
    await expect(search).toHaveValue("visits today");
    await expect(request).toHaveBeenCalledWith({ type: "find", id: tab.id, text: "visits today" });
    await expect(await canvas.findByText("0 / 0")).toBeVisible();
  },
});

export const FindClosed = meta.story({
  beforeEach: searchablePage,
  play: async ({ canvas, userEvent }) => {
    const search = await openFind(canvas, userEvent.click);
    await userEvent.type(search, "visits");
    await expect(await canvas.findByText("1 / 3")).toBeVisible();
    request.mockClear();
    await userEvent.click(canvas.getByRole("button", { name: "Close search" }));
    await expect(request).toHaveBeenCalledWith({ type: "find", id: tab.id, text: "" });
    await expect(canvas.queryByRole("searchbox")).toBeNull();
    await expect(canvas.queryByText("1 / 3")).toBeNull();
    await expect(
      canvas.getByRole("button", { name: /^Find in page \((Ctrl\+|⌘)F\)$/ }),
    ).toHaveAttribute("aria-pressed", "false");
  },
});

export const Capturing = meta.story({
  beforeEach() {
    capture.mockReturnValueOnce(new Promise(() => {}));
  },
  play: async ({ args, canvas, userEvent }) => {
    await checkFrame(await canvas.findByLabelText("Page"));
    await userEvent.click(
      await canvas.findByRole("button", { name: "Attach screenshot to draft" }),
    );
    const pending = await canvas.findByRole("button", { name: "Capturing screenshot" });
    await expect(pending).toBeDisabled();
    await userEvent.click(pending);
    await expect(capture).toHaveBeenCalledExactlyOnceWith(tab.id);
    await expect(args.onCapture).not.toHaveBeenCalled();
  },
});

export const CaptureFailed = meta.story({
  beforeEach() {
    capture.mockRejectedValueOnce(new Error("Tab closed"));
  },
  play: async ({ args, canvas, userEvent }) => {
    const attach = await canvas.findByRole("button", { name: "Attach screenshot to draft" });
    await checkFrame(canvas.getByLabelText("Page"));
    await userEvent.click(attach);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not attach the screenshot. Keep the tab visible and try again after it finishes loading.",
    );
    await expect(attach).toBeEnabled();
    await expect(args.onCapture).not.toHaveBeenCalled();
  },
});

const addFeedback = fn<AddFeedback>();
function inspectChart() {
  const inspect = spyOn(browser, "element").mockImplementation(
    async (_tab, _x, _y, _prepare, detail) => ({
      ...(detail ? { detail: detail.kind === "text" ? "Thursday" : ":root > *:nth-child(2)" } : {}),
      revision: "visits",
      surface: { width: 390, height: 200, masks: [] },
      element: {
        key: "thursday",
        kind: "Element",
        width: 390,
        height: 200,
        left: 174,
        top: 88,
        right: 210,
        bottom: 170,
      },
    }),
  );
  addFeedback.mockReset();
  return () => inspect.mockRestore();
}

function CaptureDraft(props: React.ComponentProps<typeof BrowserPanel>) {
  const [reviewing, setReviewing] = useState(true);
  const [image, setImage] = useState<PromptImage>();
  useEffect(() => {
    const previous = window.tuki;
    const request = async (command: WorkspaceCommand) => {
      if (
        command.type === "thread" &&
        command.threadId === "draft" &&
        command.action.type === "removeImage" &&
        command.action.id === "chart"
      )
        setImage(undefined);
    };
    Object.assign(window, { tuki: { remote: { request } } });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  }, []);
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <BrowserPanel
        {...props}
        onCapture={(next) => {
          props.onCapture(next);
          setImage(next);
        }}
      />
      {reviewing && (
        <ElementReview
          tab={tab.id}
          shot={{ data: chart().toDataURL().split(",")[1]!, view: "visits" }}
          revision="visits"
          surface={{ width: 390, height: 200, masks: [] }}
          stale={false}
          zoom={1}
          add={async (text, crop) => {
            await addFeedback(text, crop);
            setImage(crop[0]);
          }}
          close={() => setReviewing(false)}
        />
      )}
      {image && <PromptAttachments id="draft" images={[{ ...image, id: "chart" }]} reading={[]} />}
    </div>
  );
}

export const ScreenshotAttached = meta.story({
  beforeEach: inspectChart,
  render: (args) => <CaptureDraft {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    const pick = await canvas.findByRole("button", { name: "Select an element" });
    await expect(pick).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const crop = await canvas.findByRole<HTMLImageElement>("img", { name: "Marked screenshot" });
    await expect(crop).toBeVisible();
    const src = crop.src;
    await expect(src).not.toBe(chart().toDataURL());
    const add = canvas.getByRole("button", { name: "Add to shared draft" });
    await expect(add).toBeDisabled();
    const note = canvas.getByLabelText("What should change?");
    await userEvent.type(note, "Label Thursday.");
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    const keep = await canvas.findByRole("button", { name: "Keep editing" });
    await waitFor(() => expect(keep).toHaveFocus());
    await userEvent.click(keep);
    await waitFor(() => expect(note).toHaveFocus());
    await expect(note).toHaveValue("Label Thursday.");
    await expect(addFeedback).not.toHaveBeenCalled();
    let reject!: (error: Error) => void;
    addFeedback.mockReturnValueOnce(
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
    );
    await userEvent.click(add);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Cancel" })).toBeDisabled());
    reject(new Error("The draft changed."));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("The draft changed.");
    await expect(note).toHaveValue("Label Thursday.");
    await userEvent.click(add);
    const marked = await canvas.findByRole("button", { name: "Remove image, Element.png" });
    await expect(addFeedback).toHaveBeenCalledTimes(2);
    await expect(addFeedback).toHaveBeenLastCalledWith(
      "Element · Viewport 390 × 200 CSS px · 100% zoom\nLabel Thursday.",
      [{ name: "Element.png", mimeType: "image/png", data: src.split(",")[1] }],
    );
    const preview = canvas.getByRole("button", { name: "Preview Element.png" });
    await expect(preview.querySelector("img")).toHaveAttribute("src", src);
    await userEvent.click(marked);
    await expect(canvas.queryByRole("dialog")).toBeNull();

    const attach = await canvas.findByRole("button", { name: "Attach screenshot to draft" });
    const page = canvas.getByLabelText<HTMLCanvasElement>("Page");
    await checkFrame(page);
    await userEvent.click(attach);
    const thumbnail = await canvas.findByRole("button", { name: "Preview Pasted image" });
    await expect(thumbnail).toHaveTextContent("Pasted image");
    await expect(capture).toHaveBeenCalledExactlyOnceWith(tab.id);
    const url = chart().toDataURL();
    await expect(args.onCapture).toHaveBeenCalledExactlyOnceWith({
      mimeType: "image/png",
      data: url.split(",")[1],
    });
    await expect(thumbnail.querySelector("img")).toHaveAttribute("src", url);
    await expect(thumbnail.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      page.getBoundingClientRect().bottom,
    );
    await expect(attach).toBeEnabled();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});

export const InvalidAddress = meta.story({
  play: async ({ canvas, userEvent }) => {
    const address = await canvas.findByRole<HTMLInputElement>("combobox", {
      name: "Browser address",
    });
    await checkFrame(canvas.getByLabelText("Page"));
    await userEvent.click(address);
    address.select();
    await userEvent.keyboard("example{Control>}{Enter}{/Control}");
    await expect(request).toHaveBeenCalledWith({
      type: "navigate",
      id: tab.id,
      url: "https://www.example.com/",
    });
    request.mockClear();
    let finish!: () => void;
    const navigation = new Promise<undefined>((resolve) => {
      finish = () => resolve(undefined);
    });
    request.mockImplementationOnce(() => navigation);
    await userEvent.click(address);
    address.select();
    await userEvent.keyboard("https://example.org/first{Enter}");
    await expect(request).toHaveBeenCalledWith({
      type: "navigate",
      id: tab.id,
      url: "https://example.org/first",
    });
    await userEvent.click(address);
    address.select();
    await userEvent.keyboard("https://example.org/next");
    address.select();
    await userEvent.keyboard("https://example.org/first");
    finish();
    await new Promise(requestAnimationFrame);
    await checked(expect(address).toHaveValue("https://example.org/first"), {
      address: address.value,
      navigation: request.mock.calls.filter(([action]) => action.type === "navigate"),
    });
    request.mockClear();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(address);
    address.select();
    await userEvent.keyboard("ftp://example.org");
    await expect(address).toHaveValue("ftp://example.org");
    await userEvent.keyboard("{Enter}");
    await expect(address).toBeInvalid();
    await expect(address.validationMessage).toBe(
      "Enter an HTTP or HTTPS address, for example localhost:3000.",
    );
    await expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ type: "navigate" }));
    await userEvent.keyboard("{Escape}");
    await expect(address).toHaveValue(tab.url);
    await expect(address).toBeValid();
    await userEvent.click(address);
    address.select();
    await userEvent.keyboard("https://");
    await expect(address).toHaveValue("https://");
    await userEvent.keyboard("{Enter}");
    await expect(address).toBeInvalid();
    await expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ type: "navigate" }));
  },
});

export const PageZoom = meta.story({
  render: BrowserWithTabs,
  play: async ({ canvas, userEvent }) => {
    const page = await canvas.findByLabelText<HTMLCanvasElement>("Page");
    await checkFrame(page);
    const button = (name: string) => canvas.getByRole("button", { name });
    await userEvent.click(button("Page zoom"));
    await userEvent.click(button("Zoom in"));
    await expect(button("110% Reset zoom")).toHaveTextContent("110%");
    await userEvent.click(button("Zoom out"));
    await expect(button("100% Reset zoom")).toHaveTextContent("100%");
    let failed = false;
    request.mockImplementation(async (command) => {
      if (command.type !== "pageWidth") return;
      if (!failed) {
        failed = true;
        throw new Error("Page closed during measurement.");
      }
      return "1200";
    });
    await userEvent.click(button("Fit to width"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Page closed during measurement.",
    );
    await expect(button("Fit to width")).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(button("Dismiss"));
    await userEvent.click(button("Fit to width"));
    await waitFor(() => expect(button("50% Reset zoom")).toHaveTextContent("50%"));
    await expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ type: "viewport", id: tab.id, width: 1200, mobile: false }),
    );
    await userEvent.click(button("50% Reset zoom"));
    await expect(button("Fit to width")).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(button("Fit to width"));
    await waitFor(() => expect(button("50% Reset zoom")).toHaveTextContent("50%"));
    await expect(button("Fit to width")).toHaveAttribute("aria-pressed", "true");
  },
});

export const PhoneWidth = meta.story({
  render: BrowserWithTabs,
  play: async ({ canvas, userEvent }) => {
    const page = await canvas.findByLabelText<HTMLCanvasElement>("Page");
    await checkFrame(page);
    await expect(page.clientWidth).toBeGreaterThan(390);
    const watch = spyOn(browser, "watch");
    try {
      await userEvent.click(canvas.getByRole("button", { name: "Use phone width" }));
      await expect(watch).not.toHaveBeenCalled();
    } finally {
      watch.mockRestore();
    }
    await expect(canvas.getByRole("button", { name: "Use full width" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ type: "viewport", id: tab.id, mobile: true, width: 390 }),
      ),
    );
    await expect(page.clientWidth).toBe(390);
    await expect(canvas.getByRole("button", { name: "Page zoom" })).toBeDisabled();
  },
});

async function review(
  canvas: ReturnType<typeof within>,
  click: (target: HTMLElement) => Promise<void>,
) {
  compare.mockResolvedValueOnce(checkout(false)).mockResolvedValueOnce(checkout(true));
  const tools = canvas.queryByRole("button", { name: "Page tools" });
  if (tools) await click(tools);
  await click(await canvas.findByRole("button", { name: "Save before" }));
  if (tools) await click(tools);
  await click(await canvas.findByRole("button", { name: "Compare with current" }));
  await expect(await canvas.findByRole("button", { name: "Attach both" })).toBeEnabled();
  await expect(compare).toHaveBeenCalledWith(tab.id);
}

function checkoutPage() {
  browser.state = {
    ...state,
    tabs: [{ ...tab, title: "Checkout", url: "https://example.org/checkout" }],
  };
}

export const CompareScreenshots = meta.story({
  beforeEach: checkoutPage,
  play: async ({ args, canvas, userEvent }) => {
    await review(canvas, userEvent.click);
    for (const [label, after] of [
      ["Before", false],
      ["After", true],
    ] as const) {
      const image = canvas.getByRole("img", { name: label + " screenshot" });
      await expect(image).toBeVisible();
      await expect(image.clientWidth).toBe(image.closest("figure")?.clientWidth);
      await expect(image).toHaveAttribute("src", "data:image/png;base64," + checkout(after).data);
    }
    await expect(args.onCapture).not.toHaveBeenCalled();
  },
});

export const PhoneComparison = meta.story({
  beforeEach() {
    checkoutPage();
    return inspectChart();
  },
  args: { onFeedback: addFeedback },
  tags: ["phone"],
  render: (args) => (
    <div style={{ width: 320, height: 440 }}>
      <BrowserPanel {...args} />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const tools = await canvas.findByRole("button", { name: "Page tools" });
    await userEvent.click(tools);
    await userEvent.keyboard("{Escape}");
    await expect(tools).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(tools);
    const comment = await canvas.findByRole("button", { name: "Comment on element" });
    compare.mockResolvedValueOnce({ data: chart().toDataURL().split(",")[1]!, view: "visits" });
    await userEvent.click(comment);
    const dialog = await canvas.findByRole("dialog", { name: "Comment on element" });
    await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await userEvent.keyboard("{Enter}");
    await expect(await canvas.findByRole("img", { name: "Marked screenshot" })).toBeVisible();
    const include = canvas.getByRole("button", { name: "Include element text" });
    await expect(canvas.queryByText("Thursday")).toBeNull();
    await userEvent.click(include);
    await expect(await canvas.findByText("Thursday")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Remove element text" }));
    await expect(canvas.queryByText("Thursday")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Include selector" }));
    await expect(await canvas.findByText(":root > *:nth-child(2)")).toBeVisible();
    await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(tools).toHaveFocus());
    await userEvent.click(tools);
    compare.mockResolvedValueOnce({ data: chart().toDataURL().split(",")[1]!, view: "visits" });
    const area = canvas.getByRole("button", { name: "Mark area" });
    await userEvent.click(area);
    await expect(await canvas.findByRole("button", { name: "Select an area" })).toHaveFocus();
    await userEvent.keyboard("{Enter}{ArrowRight}{ArrowDown}{Enter}");
    await expect(await canvas.findByRole("img", { name: "Marked screenshot" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Include selector" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(tools).toHaveFocus());
    await userEvent.click(tools);
    await expect(addFeedback).not.toHaveBeenCalled();
    compare.mockRejectedValueOnce(new Error("Unavailable"));
    const page = await canvas.findByLabelText("Page");
    const height = page.clientHeight;
    await userEvent.click(canvas.getByRole("button", { name: "Save before" }));
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("Could not capture");
    await expect(alert.clientWidth).toBeGreaterThan(290);
    await expect(page.clientHeight).toBe(height);
    await expect(canvas.getByLabelText("Browser address")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await review(canvas, userEvent.click);
    await expect(canvas.getByRole("img", { name: "Before screenshot" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "After" }));
    await expect(canvas.queryByRole("img", { name: "Before screenshot" })).toBeNull();
    await expect(canvas.getByRole("img", { name: "After screenshot" })).toBeVisible();
  },
});

export const ComparisonRetry = meta.story({
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Save before" }));
    const page = canvas.getByLabelText("Page");
    const height = page.clientHeight;
    compare.mockRejectedValueOnce(new Error("capture failed"));
    await userEvent.click(await canvas.findByRole("button", { name: "Compare with current" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not capture");
    await expect(page.clientHeight).toBe(height);
    compare.mockResolvedValueOnce({ ...checkout(true), view: "scrolled" });
    await userEvent.click(canvas.getByRole("button", { name: "Compare with current" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("scroll position");
    await expect(page.clientHeight).toBe(height);
    await expect(args.onCapture).not.toHaveBeenCalled();
    compare.mockResolvedValueOnce({ ...checkout(true), data: chart().toDataURL().split(",")[1]! });
    await userEvent.click(canvas.getByRole("button", { name: "Compare with current" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("scroll position");
    compare.mockResolvedValueOnce(checkout(true));
    await userEvent.click(canvas.getByRole("button", { name: "Compare with current" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Attach both" }));
    const before = checkout(false).data;
    const after = checkout(true).data;
    await checked(
      expect(args.onCapture).toHaveBeenCalledExactlyOnceWith(
        { mimeType: "image/png", name: "Before.png", data: before },
        { mimeType: "image/png", name: "After.png", data: after },
      ),
      {
        captures: mocked(args.onCapture).mock.calls.map((images) =>
          images.map(({ name, mimeType, data }) => ({
            name,
            mimeType,
            frame: data === before ? "before" : data === after ? "after" : "unknown",
          })),
        ),
      },
    );
    await expect(await canvas.findByRole("button", { name: "Compare with current" })).toBeEnabled();
    await checkFrame(await canvas.findByLabelText("Page"));
  },
});

export const ComparisonLimit = meta.story({
  beforeEach: checkoutPage,
  args: {
    attachments: Array.from({ length: 7 }, () => ({ mimeType: "text/plain", data: "YQ==" })),
  },
  play: async ({ args, canvas, userEvent }) => {
    await review(canvas, userEvent.click);
    await userEvent.click(canvas.getByRole("button", { name: "Attach both" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("eight files");
    await expect(args.onCapture).not.toHaveBeenCalled();
  },
});

export const ComparisonRejected = meta.story({
  beforeEach: checkoutPage,
  args: { onCapture: fn(async () => false) },
  play: async ({ args, canvas, userEvent }) => {
    await review(canvas, userEvent.click);
    await userEvent.keyboard("{Escape}");
    await expect(await canvas.findByRole("button", { name: "Compare with current" })).toBeEnabled();
    await expect(args.onCapture).not.toHaveBeenCalled();
    compare.mockResolvedValueOnce(checkout(true));
    await userEvent.click(canvas.getByRole("button", { name: "Compare with current" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Attach both" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Check the draft");
    await expect(canvas.getByRole("button", { name: "Attach both" })).toBeEnabled();
    await expect(args.onCapture).toHaveBeenCalledTimes(1);
  },
});

export const ComparisonPending = meta.story({
  play: async ({ args, canvas, userEvent }) => {
    let finish!: (shot: ReturnType<typeof checkout>) => void;
    compare.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await userEvent.click(await canvas.findByRole("button", { name: "Save before" }));
    await expect(await canvas.findByRole("button", { name: "Capturing…" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Use phone width" }));
    finish(checkout(false));
    await checkFrame(await canvas.findByLabelText("Page"));
    await expect(await canvas.findByRole("button", { name: "Save before" })).toBeEnabled();
    compare.mockReturnValueOnce(new Promise(() => {}));
    await userEvent.click(canvas.getByRole("button", { name: "Save before" }));
    await expect(await canvas.findByRole("button", { name: "Capturing…" })).toBeDisabled();
    await expect(args.onCapture).not.toHaveBeenCalled();
  },
});

export const BackgroundAgent = meta.story({
  render: BrowserWithTabs,
  beforeEach() {
    browser.state = {
      ...state,
      tabs: [tab, { ...tab, id: "report", agentOwned: true, title: "Draft report" }],
    };
  },
  play: async ({ canvas }) => {
    await checkFrame(await canvas.findByLabelText("Page"));
    await expect(canvas.getByRole("tab", { name: "Draft report" })).toHaveAccessibleDescription(
      "Agent tab",
    );
    await expect(canvas.getByRole("tab", { name: tab.title })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  },
});
export const DesktopSize = meta.story({
  beforeEach() {
    browser.state = {
      ...state,
      host: "desktop",
      tabs: [{ ...tab, desktopVisible: true }],
    };
  },
  play: async ({ canvas }) => {
    await checkFrame(await canvas.findByLabelText("Page"));
    await expect(canvas.getByRole("button", { name: "Use phone width" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Page zoom" })).toBeDisabled();
    await expect(canvas.getByRole("status")).toHaveTextContent("Desktop controls");
  },
});
export const DownloadBlocked = meta.story({
  beforeEach() {
    browser.state = {
      ...state,
      tabs: [{ ...tab, blockedTransfer: { kind: "download", id: "one" } }],
    };
  },
  play: async ({ canvas }) => {
    await checkFrame(await canvas.findByLabelText("Page"));
    await expect(canvas.getByRole("status")).toHaveTextContent("Downloads are blocked");
    await expect(canvas.getByRole("button", { name: "Open in external browser" })).toBeEnabled();
  },
});
