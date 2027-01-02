import type { StoryContext } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, mocked, spyOn, waitFor, within } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import {
  chat,
  CurrentConversation,
  noop,
  PhoneConversation,
  request,
  setupWorkspace,
  thread,
  workspaceFrame,
} from "../../.storybook/workspace";
import { setInstalled } from "../agents/agents";
import { useChats } from "../chat/store";
import { createHost, HostContext, localHost } from "../host/host";
import { Sharing } from "./Sharing";
import { useSharedBoard } from "./shared";
import { Whiteboard } from "./Whiteboard";
import type { BoardView } from "@tuki/protocol";

const saved = "tuki.whiteboard.demo";
const box = (id: string, x: number, y: number, text: string, color: string) => [
  {
    id,
    type: "rectangle",
    x,
    y,
    width: 170,
    height: 76,
    roughness: 0,
    roundness: { type: 3 },
    fillStyle: "solid",
    backgroundColor: color,
    boundElements: [{ type: "text", id: id + "-label" }],
  },
  {
    id: id + "-label",
    type: "text",
    x: x + 40,
    y: y + 25,
    width: 90,
    height: 25,
    text,
    originalText: text,
    fontSize: 20,
    fontFamily: 6,
    lineHeight: 1.25,
    textAlign: "center",
    verticalAlign: "middle",
    containerId: id,
  },
];
const arrow = (id: string, x: number, y: number, points: [number, number][]) => ({
  id,
  type: "arrow",
  x,
  y,
  width: Math.abs(points[1]![0]),
  height: Math.abs(points[1]![1]),
  points,
  roughness: 0,
  endArrowhead: "arrow",
});
const sketch = (label = "Trail map") => ({
  updated: 1,
  elements: [
    ...box("map", 0, 0, label, "#d0ebff"),
    ...box("route", 290, 0, "Route list", "#d3f9d8"),
    ...box("weather", 290, 160, "Weather", "#fff3bf"),
    arrow("to-route", 178, 38, [
      [0, 0],
      [104, 0],
    ]),
    arrow("to-weather", 178, 60, [
      [0, 0],
      [104, 130],
    ]),
  ],
});
const save = (value: object = sketch()) => localStorage.setItem(saved, JSON.stringify(value));

const meta = preview.meta({
  title: "Workspace/Whiteboard",
  component: Whiteboard,
  args: { thread, attach: async () => true, close: noop, returnFocus: noop },
  decorators: [workspaceFrame],
  beforeEach() {
    const restore = setupWorkspace();
    fixture("private");
    useChats.setState({
      threads: { demo: { ...thread, draft: "Move the weather panel" } },
      chats: { demo: chat },
    });
    return () => {
      restore();
      delete document.documentElement.dataset.theme;
    };
  },
  render: () => <CurrentConversation />,
});

type Play = Pick<StoryContext, "canvas" | "userEvent">;
const page = () => within(document.body);
async function openBoard({ canvas, userEvent }: Play, label = "Whiteboard") {
  await userEvent.click(await canvas.findByRole("button", { name: "Attach" }));
  await userEvent.click(await page().findByRole("menuitem", { name: label }));
  const board = within(await page().findByRole("dialog", { name: "Whiteboard" }));
  await waitFor(() => expect(document.querySelector(".excalidraw canvas")).toBeVisible(), {
    timeout: 10_000,
  });
  return board;
}
const attached = () =>
  request.mock.calls
    .map(([command]) => command as { action?: { type: string; images?: { data: string }[] } })
    .filter((command) => command.action?.type === "attachImages");

function fixture(state: BoardView["state"]) {
  const view: BoardView = {
    state,
    agent: "off",
    revision: "one",
    drawing: "one",
    access: state === "shared" ? "view" : state === "owner" ? "edit" : "off",
    requests: [],
    ...(state === "shared" || state === "owner" ? { elements: sketch().elements } : {}),
  };
  window.tuki.manageHosts = async () => ({ links: [], grants: [] });
  window.tuki.board = fn(async (_, action) => {
    if (action.type === "agent") return { ...view, agent: action.access, revision: "two" };
    if (action.type === "grant")
      return {
        ...view,
        requests: [{ ...view.requests[0]!, access: action.access }],
        revision: "two",
      };
    if (action.type === "save")
      throw new Error("Whiteboard changed. Read it again before editing.");
    return { ...view };
  });
  return view;
}
export const BoardAccess = meta.story({
  beforeEach() {
    fixture("owner").requests = [
      {
        id: "request",
        host: "Studio",
        thread: "north",
        title: "Route planner",
        access: "off",
        requested: Date.UTC(2026, 3, 9, 10),
      },
    ];
  },
  play: async ({ canvas, userEvent }) => {
    const board = await openBoard({ canvas, userEvent });
    await userEvent.click(board.getByRole("button", { name: "Share" }));
    const access = await page().findByLabelText("Access for Route planner");
    await expect(access).toHaveValue("off");
    await expect(page().getByText(/Requested /)).toBeVisible();
    await expect(page().queryByText(/north/)).toBeNull();
    await userEvent.selectOptions(access, "edit");
    await waitFor(() => expect(access).toHaveValue("edit"));
    await checked(
      expect(window.tuki.board).toHaveBeenCalledWith("demo", {
        type: "grant",
        id: "request",
        revision: "one",
        access: "edit",
      }),
      {
        grants: mocked(window.tuki.board!).mock.calls.filter(
          ([, action]) => action.type === "grant",
        ),
      },
    );
    await expect(page().getByLabelText("Agent in this thread")).toHaveValue("off");
  },
});
export const RequestBoard = meta.story({
  beforeEach() {
    fixture("private");
    useChats.setState({
      hosts: {
        linked: new Map([
          [
            "studio",
            {
              name: "Studio",
              status: "connected",
              control: "link",
              origin: "https://studio.example.org",
              projects: [],
              threads: new Map([
                [
                  "north",
                  {
                    workspace: "trails",
                    provider: "local",
                    title: "Route planner",
                    updated: 1,
                    archived: false,
                    sideChat: false,
                    pinned: false,
                    waiting: false,
                    busy: false,
                    unread: false,
                  },
                ],
              ]),
            },
          ],
        ]),
      },
    });
  },
  play: async (context) => {
    const board = await openBoard(context);
    await context.userEvent.click(board.getByRole("button", { name: "Share" }));
    const select = await page().findByRole("combobox");
    const request = page().getByRole("button", { name: "Request access" });
    await expect(page().getByText(/Choose a thread where/)).toBeVisible();
    await expect(request).toBeDisabled();
    await context.userEvent.selectOptions(
      select,
      page().getByRole("option", { name: "Studio / Route planner" }),
    );
    await expect(request).toBeEnabled();
  },
});
export const WaitingForAccess = meta.story({
  beforeEach() {
    fixture("pending");
  },
  play: async (context) => {
    const board = await openBoard(context);
    await context.userEvent.click(board.getByRole("button", { name: "Share" }));
    await expect(await page().findByText(/Waiting for the board owner/)).toBeVisible();
    await expect(page().getByRole("button", { name: "Leave board" })).toBeEnabled();
    await expect(page().queryByLabelText("Agent in this thread")).toBeNull();
  },
});
function OfflinePanel() {
  const { server, ...state } = useSharedBoard("demo");
  return (
    <>
      <button type="button" onClick={() => void server.refresh()}>
        Check access
      </button>
      {state.status && <Sharing server={server} state={state} local={[]} done={noop} />}
    </>
  );
}
export const OwnerOffline = meta.story({
  render: () => <OfflinePanel />,
  beforeEach() {
    Object.assign(fixture("unavailable"), { agent: "edit", lost: "offline" });
  },
  play: async (context) => {
    await context.userEvent.click(context.canvas.getByRole("button", { name: "Check access" }));
    await expect(await page().findByText(/The board owner is offline/)).toBeVisible();
    await expect(
      await page().findByRole("button", { name: "Turn off agent access" }),
    ).toBeEnabled();
    await expect(page().getByRole("button", { name: "Leave board" })).toBeEnabled();
  },
});
export const ReadOnlyBoard = meta.story({
  tags: ["phone"],
  beforeEach() {
    fixture("shared");
  },
  play: async (context) => {
    const board = await openBoard(context);
    await context.userEvent.click(board.getByRole("button", { name: "Share" }));
    await context.userEvent.click(await page().findByRole("button", { name: "Done" }));
    await expect(await board.findByText(/View only/)).toBeVisible();
    await expect(board.getByRole("button", { name: "Clear" })).toBeDisabled();
    await expect(board.queryByRole("button", { name: "Rectangle" })).toBeNull();
  },
});
async function openShared(context: Play, label?: string) {
  const board = await openBoard(context, label);
  await context.userEvent.click(await board.findByRole("button", { name: "Open shared board" }));
  // The editor names the zoom level once the shared drawing has loaded.
  await board.findByRole("button", { name: /^Reset zoom, / });
  await expect(board.getByRole("button", { name: "Save changes" })).toBeDisabled();
  return board;
}
/** Moves every shape one step, as a person would with the arrow keys. */
async function moveShapes({ userEvent }: Play) {
  document.querySelector<HTMLElement>(".excalidraw")!.focus();
  // The editor selects everything with Command+A on a Mac.
  const key = /Mac/.test(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${key}>}a{/${key}}{ArrowRight}`);
  // The hand tool clears the selection and its style panel.
  await userEvent.keyboard("h");
}
async function editShared(context: Play, label?: string) {
  const board = await openShared(context, label);
  await moveShapes(context);
  await waitFor(() => expect(board.getByRole("button", { name: "Save changes" })).toBeEnabled());
  return board;
}
/** Changes what the server answers from now on. It refuses a save from an older version. */
function answer(view: Partial<BoardView>, problem = "Whiteboard changed. Read it again.") {
  const { board } = window.tuki;
  window.tuki.board = fn(async (thread, action) => {
    if (action.type === "save") throw new Error(problem);
    return { ...(await board!(thread, { type: "read" })), ...view };
  });
}
export const SaveConflict = meta.story({
  beforeEach() {
    fixture("owner");
  },
  play: async (context) => {
    const board = await editShared(context);
    answer({ revision: "two", drawing: "two", elements: sketch("Harbor map").elements });
    await context.userEvent.click(board.getByRole("button", { name: "Save changes" }));
    const alert = await board.findByRole("alert");
    await expect(alert).toHaveTextContent("Someone else saved a newer version");
    await expect(board.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await expect(board.getByRole("button", { name: "Keep in private sketch" })).toBeEnabled();
    await expect(board.getByRole("button", { name: "Discard mine and open latest" })).toBeEnabled();
  },
});
export const KeepPrivateCopy = meta.story({
  beforeEach() {
    save();
    fixture("owner");
  },
  play: async (context) => {
    const board = await editShared(context, "Whiteboard, sketch saved");
    const { userEvent } = context;
    answer({ revision: "two", drawing: "two", elements: sketch("Harbor map").elements });
    await userEvent.click(board.getByRole("button", { name: "Save changes" }));
    const copy = await board.findByRole("button", { name: "Copy my changes" });
    let deny!: () => void;
    const pending = new Promise<void>((_, reject) => {
      deny = () => reject(new Error("Access denied"));
    });
    const write = spyOn(navigator.clipboard, "writeText")
      .mockReturnValueOnce(pending)
      .mockResolvedValue(undefined);
    try {
      await userEvent.click(copy);
      await expect(copy).toHaveAccessibleName("Copying…");
      deny();
      const warning = await board.findByText(/Could not copy your changes/);
      await expect(warning).toHaveTextContent(
        "Choose Copy my changes to retry or Keep in private sketch",
      );
      await expect(copy).toHaveAccessibleName("Copy my changes");
      await userEvent.click(copy);
      await waitFor(() => expect(copy).toHaveAccessibleName("Copied"));
      await expect(warning).not.toBeInTheDocument();
      await checked(expect(write).toHaveBeenCalledTimes(2), {
        attempts: write.mock.calls.map(([text]) => JSON.parse(text).elements.length),
        feedback: copy.textContent,
        warning: warning.isConnected,
      });
    } finally {
      write.mockRestore();
    }
    await userEvent.click(await board.findByRole("button", { name: "Keep in private sketch" }));
    await expect(await board.findByText("Private on this device.")).toBeVisible();
    // Eight private shapes stay in place, with the shared copy beside them.
    const { elements } = JSON.parse(localStorage.getItem(saved)!);
    await expect(elements).toHaveLength(16);
    await expect(elements.slice(0, 8)).toMatchObject(sketch().elements.map(({ id }) => ({ id })));
    await expect(board.queryByRole("alert")).toBeNull();
  },
});
export const SaveFailed = meta.story({
  beforeEach() {
    fixture("owner");
  },
  play: async (context) => {
    const board = await editShared(context);
    answer({}, "The connection closed.");
    await context.userEvent.click(board.getByRole("button", { name: "Save changes" }));
    const alert = await board.findByRole("alert");
    await expect(alert).toHaveTextContent("Could not save. The connection closed.");
    await expect(board.getByRole("button", { name: "Rectangle" })).toBeEnabled();
    const calls = () =>
      (window.tuki.board as ReturnType<typeof fn>).mock.calls.filter(
        ([, action]) => (action as { type: string }).type === "save",
      );
    await expect(calls()).toHaveLength(1);
    await context.userEvent.click(board.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls()).toHaveLength(2));
    await expect(await board.findByRole("button", { name: "Try again" })).toBeEnabled();
  },
});
export const SharedStorageFull = meta.story({
  beforeEach() {
    fixture("owner");
    const write = spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    return () => write.mockRestore();
  },
  play: async (context) => {
    const board = await editShared(context);
    await expect(await board.findByRole("alert")).toHaveTextContent(
      "Save your changes before you close this board",
    );
    await expect(board.getByRole("button", { name: "Save changes" })).toBeEnabled();
  },
});
/** Stores edits as another window of this device would. */
const storeEdits = () =>
  localStorage.setItem(
    "tuki.sharedBoard.demo",
    JSON.stringify({
      open: true,
      unsaved: { drawing: "one", elements: sketch("Harbor map").elements },
      version: "other",
      updated: 1,
    }),
  );
export const UnsavedWhileOffline = meta.story({
  beforeEach() {
    fixture("unavailable").lost = "offline";
    storeEdits();
  },
  play: async (context) => {
    // The board reopens with the edits, although nobody can read the owner's drawing.
    const board = await openBoard(context);
    await expect(await board.findByRole("alert")).toHaveTextContent(
      "The board owner is offline. Tuki keeps trying to reconnect. Your changes are only on this device.",
    );
    await expect(board.getByRole("button", { name: "Copy my changes" })).toBeEnabled();
    await expect(board.getByRole("button", { name: "Keep in private sketch" })).toBeEnabled();
    await expect(board.getByRole("button", { name: "Save changes" })).toBeDisabled();
  },
});
export const OtherWindowUnsaved = meta.story({
  beforeEach() {
    fixture("owner");
  },
  play: async (context) => {
    const board = await openShared(context);
    storeEdits();
    await moveShapes(context);
    await expect(await board.findByRole("alert")).toHaveTextContent(
      "Another window has unsaved changes on this board",
    );
    await expect(board.getByRole("button", { name: "Save changes" })).toBeEnabled();
    await expect(localStorage.getItem("tuki.sharedBoard.demo")).toContain("Harbor map");
  },
});
export const UnsupportedShape = meta.story({
  beforeEach() {
    const view = fixture("owner");
    view.elements = sketch().elements.map((shape) =>
      shape.id === "route" ? { ...shape, link: "https://example.org" } : shape,
    );
  },
  play: async (context) => {
    const board = await editShared(context);
    await context.userEvent.click(board.getByRole("button", { name: "Save changes" }));
    await expect(await board.findByRole("alert")).toHaveTextContent(
      /The rectangle at 29\d, 0 has a link/,
    );
    await expect(board.getByRole("button", { name: "Show shape" })).toBeEnabled();
    await expect(window.tuki.board).not.toHaveBeenCalledWith(
      "demo",
      expect.objectContaining({ type: "save" }),
    );
    await expect(board.getByRole("button", { name: "Remove what can’t be shared" })).toBeEnabled();
  },
});
export const OwnerAway = meta.story({
  beforeEach() {
    Object.assign(fixture("shared"), { access: "edit" });
  },
  play: async (context) => {
    const board = await openBoard(context);
    await context.userEvent.click(await board.findByRole("button", { name: "Open shared board" }));
    await waitFor(() => expect(board.getByRole("button", { name: "Rectangle" })).toBeVisible());
    answer({ state: "unavailable", access: "off", lost: "offline", elements: undefined });
    await expect(
      await board.findByText("Owner offline · View only", {}, { timeout: 8000 }),
    ).toBeVisible();
    // The last saved drawing stays, without tools that could not save.
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled();
    await expect(board.queryByRole("button", { name: "Rectangle" })).toBeNull();
  },
});
export const AccessEnded = meta.story({
  beforeEach() {
    save();
    fixture("unavailable").lost = "ended";
  },
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    await context.userEvent.click(await board.findByRole("button", { name: "Open shared board" }));
    await expect(await board.findByRole("alert")).toHaveTextContent("no longer has access");
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeDisabled();
    await context.userEvent.click(board.getByRole("button", { name: "Private sketch" }));
    await waitFor(() =>
      expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled(),
    );
    await expect(board.getByRole("button", { name: "Open shared board" })).toBeEnabled();
  },
});
export const AccessApproved = meta.story({
  beforeEach() {
    fixture("pending");
  },
  play: async (context) => {
    const board = await openBoard(context);
    await expect(await board.findByText(/Waiting for access/)).toBeVisible();
    fixture("shared");
    await expect(await board.findByText(/Access approved/, {}, { timeout: 8000 })).toBeVisible();
    await expect(board.getByRole("button", { name: "Open shared board" })).toBeEnabled();
  },
});
export const StopSharing = meta.story({
  beforeEach() {
    fixture("owner").requests = [
      {
        id: "request",
        host: "Studio",
        thread: "north",
        title: "Route planner",
        access: "edit",
        requested: 1,
      },
    ];
  },
  play: async (context) => {
    const { userEvent } = context;
    const board = await openShared(context);
    await userEvent.click(board.getByRole("button", { name: "Access" }));
    await userEvent.click(await page().findByRole("button", { name: "Stop sharing…" }));
    await expect(page().getByText(/Every linked thread and the agent/)).toBeVisible();
    await expect(window.tuki.board).not.toHaveBeenCalledWith("demo", { type: "stopSharing" });
    answer({ requests: [] });
    await userEvent.click(page().getByRole("button", { name: "Stop sharing" }));
    await expect(window.tuki.board).toHaveBeenCalledWith("demo", { type: "stopSharing" });
    await waitFor(() => expect(page().queryByLabelText("Access for Route planner")).toBeNull());
  },
});

export const Blank = meta.story({
  play: async (context) => {
    const board = await openBoard(context);
    await expect(board.getByText("Private on this device.")).toBeVisible();
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeDisabled();
    await expect(board.getByRole("button", { name: "Clear" })).toBeDisabled();
    await expect(board.getByRole("button", { name: "Close" })).toBeEnabled();
    await context.userEvent.click(board.getByRole("button", { name: "Zoom in" }));
    await context.userEvent.click(await board.findByRole("button", { name: "Reset zoom, 110%" }));
    await expect(await board.findByRole("button", { name: "Reset zoom, 100%" })).toBeVisible();
  },
});

export const SavedSketch = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    await waitFor(() =>
      expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled(),
    );
    // Opening and looking around must not write the sketch again.
    await expect(JSON.parse(localStorage.getItem(saved)!).updated).toBe(1);
    await expect(request).not.toHaveBeenCalled();
  },
});
export const Light = meta.story({
  beforeEach() {
    save();
    document.documentElement.dataset.theme = "light";
  },
  play: async (context) => {
    await openBoard(context, "Whiteboard, sketch saved");
    await expect(document.querySelector(".excalidraw")).not.toHaveClass("theme--dark");
  },
});
export const OnPhone = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    save();
  },
  render: () => <PhoneConversation />,
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    await expect(board.getByRole("button", { name: "Undo" })).toBeVisible();
    for (const name of ["Clear", "Close", "Attach to message"]) {
      const { left, right, height } = board.getByRole("button", { name }).getBoundingClientRect();
      await expect(left).toBeGreaterThanOrEqual(0);
      await expect(right).toBeLessThanOrEqual(window.innerWidth);
      await expect(height).toBeGreaterThanOrEqual(44);
    }
  },
});

export const AttachSnapshot = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const { userEvent, canvas } = context;
    const board = await openBoard(context, "Whiteboard, sketch saved");
    await userEvent.click(board.getByRole("button", { name: "Attach to message" }));
    await waitFor(() => expect(attached()).toHaveLength(1));
    const [picture] = attached()[0]!.action!.images!;
    await expect(picture).toMatchObject({ mimeType: "image/png", name: "Whiteboard.png" });
    // A picture with the editable sketch inside would share more than it shows.
    await expect(atob(picture!.data)).not.toContain("excalidraw");
    // The request is recorded before the acknowledgement and dialog focus restoration.
    await waitFor(() => expect(page().queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(canvas.getByRole("button", { name: "Attach" })).toHaveFocus());
    await expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Move the weather panel",
    );
    await expect(JSON.parse(localStorage.getItem(saved)!).elements).toHaveLength(8);
  },
});

function holdPicture() {
  const pending: (() => Promise<void>)[] = [];
  const draw = HTMLCanvasElement.prototype.toBlob;
  const held = spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    done,
    ...args
  ) {
    pending.push(async () => {
      const blob = await new Promise<Blob | null>((resolve) => draw.call(this, resolve, ...args));
      done(blob);
      if (!blob) throw new Error("Whiteboard did not produce a picture");
    });
  });
  return { held, release: () => Promise.all(pending.splice(0).map((finish) => finish())) };
}
export const Attaching = meta.story({
  beforeEach() {
    save();
    const { held } = holdPicture();
    return () => held.mockRestore();
  },
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    await context.userEvent.click(board.getByRole("button", { name: "Attach to message" }));
    await expect(await board.findByRole("button", { name: "Attaching…" })).toBeDisabled();
    await expect(board.getByRole("button", { name: "Clear" })).toBeDisabled();
    await expect(board.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});
export const CancelAttaching = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    const { held, release } = holdPicture();
    try {
      await context.userEvent.click(board.getByRole("button", { name: "Attach to message" }));
      await waitFor(() =>
        checked(expect(held).toHaveBeenCalled(), { rendering: held.mock.calls.length > 0 }),
      );
      await context.userEvent.click(board.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(page().queryByRole("dialog")).toBeNull());
      const read = spyOn(FileReader.prototype, "readAsDataURL");
      try {
        await release();
        // The composer starts reading a handed-off file before sending it to the server.
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await expect(read).not.toHaveBeenCalled();
      } finally {
        read.mockRestore();
      }
    } finally {
      held.mockRestore();
    }
    await checked(expect(attached()).toHaveLength(0), { attachmentCount: attached().length });
    await expect(localStorage.getItem(saved)).not.toBeNull();
  },
});
let orchard: ReturnType<typeof createHost>;
const orchardRequest = fn(async () => {});
let showOrchard: () => void;
function TwoHosts() {
  const [host, setHost] = useState(localHost);
  showOrchard = () => setHost(orchard);
  return (
    <HostContext key={host.id} value={host}>
      <CurrentConversation />
    </HostContext>
  );
}
export const SwitchHostWhileAttaching = meta.story({
  beforeEach() {
    save();
    orchardRequest.mockClear();
    const { remote } = window.tuki;
    const platform = { ...window.tuki, remote: { ...remote, request: orchardRequest as never } };
    orchard = createHost("orchard", () => platform);
    setInstalled(orchard, [], ["codex"]);
    // Both computers have a thread with this ID.
    orchard.chats.setState({
      ...useChats.getState(),
      threads: { demo: { ...thread, draft: "Pick the ripe apples" } },
    });
  },
  render: () => <TwoHosts />,
  play: async (context) => {
    const { canvas, userEvent } = context;
    const board = await openBoard(context, "Whiteboard, sketch saved");
    const { held, release } = holdPicture();
    try {
      await userEvent.click(board.getByRole("button", { name: "Attach to message" }));
      await waitFor(() => expect(held).toHaveBeenCalled());
      showOrchard();
      await waitFor(() =>
        expect(canvas.getByRole("textbox", { name: "Message" })).toHaveValue(
          "Pick the ripe apples",
        ),
      );
      await expect(page().queryByRole("dialog")).toBeNull();
      await release();
      await waitFor(() => expect(attached()).toHaveLength(1));
    } finally {
      held.mockRestore();
    }
    await expect(orchardRequest).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Attach" }));
    await expect(await page().findByRole("menuitem", { name: "Whiteboard" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Attach" })).toHaveFocus());
  },
});
export const AttachmentRejected = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    request.mockRejectedValueOnce(new Error("The message is full."));
    await context.userEvent.click(board.getByRole("button", { name: "Attach to message" }));
    await expect(await board.findByRole("alert")).toHaveTextContent(
      "Check the draft before retrying",
    );
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled();
    await expect(attached()).toHaveLength(1);
    await expect(localStorage.getItem(saved)).toContain("Weather");
  },
});
export const PictureFailed = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    const draw = spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
      done(null),
    );
    await context.userEvent.click(board.getByRole("button", { name: "Attach to message" }));
    await expect(await board.findByRole("alert")).toHaveTextContent("Your sketch is unchanged.");
    draw.mockRestore();
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled();
    await expect(attached()).toHaveLength(0);
  },
});

export const ClearAndUndo = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const { userEvent } = context;
    const board = await openBoard(context, "Whiteboard, sketch saved");
    await userEvent.click(board.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(localStorage.getItem(saved)).toBeNull());
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeDisabled();
    await userEvent.click(board.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(saved) ?? "{}").elements).toHaveLength(8),
    );
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled();
  },
});

export const PictureRefused = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["png"], "photo.png", { type: "image/png" }));
    const canvas = document.querySelector<HTMLElement>(".excalidraw")!;
    canvas.focus();
    canvas.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
    );
    await expect(await board.findByRole("alert")).toHaveTextContent("holds shapes and text");
    // The editor's own error would cover the board and ignore every click.
    await expect(document.querySelector(".excalidraw-modal-container")).toBeNull();
    await expect(attached()).toHaveLength(0);
  },
});
export const MessageFull = meta.story({
  beforeEach() {
    save();
    const data = btoa("x");
    const images = Array.from({ length: 8 }, (_, i) => ({
      id: "note-" + i,
      name: `route-${i}.txt`,
      mimeType: "text/plain",
      data,
    }));
    useChats.setState({ chats: { demo: { ...chat, images } } });
  },
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    await context.userEvent.click(board.getByRole("button", { name: "Attach to message" }));
    await expect(await board.findByRole("alert")).toHaveTextContent("no room for the picture");
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled();
    await expect(attached()).toHaveLength(0);
  },
});

async function editBehind(context: Play) {
  const board = await openBoard(context, "Whiteboard, sketch saved");
  const newer = { ...sketch("Trail plan"), updated: 2 };
  save(newer);
  await context.userEvent.click(board.getByRole("button", { name: "Clear" }));
  await expect(await board.findByRole("alert")).toHaveTextContent("changed in another window");
  await expect(JSON.parse(localStorage.getItem(saved)!)).toEqual(newer);
  return board;
}
export const ChangedElsewhere = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await editBehind(context);
    await expect(board.getByRole("button", { name: "Open that version" })).toBeEnabled();
    await expect(board.getByRole("button", { name: "Keep this one" })).toBeEnabled();
  },
});
export const OpenOtherVersion = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await editBehind(context);
    await context.userEvent.click(board.getByRole("button", { name: "Open that version" }));
    await expect(board.queryByRole("alert")).toBeNull();
    await expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled();
    await expect(localStorage.getItem(saved)).toContain("Trail plan");
    await waitFor(() => expect(document.querySelector(".excalidraw canvas")).toBeVisible());
  },
});
export const KeepThisVersion = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await editBehind(context);
    await context.userEvent.click(board.getByRole("button", { name: "Keep this one" }));
    await expect(board.queryByRole("alert")).toBeNull();
    // This window cleared its sketch.
    await expect(localStorage.getItem(saved)).toBeNull();
  },
});
export const StorageFull = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const board = await openBoard(context, "Whiteboard, sketch saved");
    const full = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
    const remove = spyOn(Storage.prototype, "removeItem").mockImplementation(full);
    const write = spyOn(Storage.prototype, "setItem").mockImplementation(full);
    try {
      await context.userEvent.click(board.getByRole("button", { name: "Clear" }));
      const alert = await board.findByRole("alert");
      await expect(alert).toHaveTextContent("not saved");
      // An empty board has nothing to attach.
      await expect(alert).not.toHaveTextContent("Attach the sketch");
      await context.userEvent.click(board.getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(write).toHaveBeenCalledWith(saved, expect.any(String)));
      await expect(alert).toHaveTextContent("Attach the sketch to keep a copy.");
      await expect(board.getByRole("button", { name: "Attach to message" })).toBeEnabled();
    } finally {
      remove.mockRestore();
      write.mockRestore();
    }
    await expect(JSON.parse(localStorage.getItem(saved)!).elements).toHaveLength(8);
  },
});
export const CloseWithoutRoom = meta.story({
  beforeEach: () => save(),
  play: async (context) => {
    const { userEvent } = context;
    const board = await openBoard(context, "Whiteboard, sketch saved");
    const blocked = spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    try {
      // Close before the pause that normally saves the change.
      board.getByRole("button", { name: "Clear" }).click();
      await Promise.resolve();
      board.getByRole("button", { name: "Close" }).click();
      await expect(await board.findByRole("alert")).toHaveTextContent("not saved");
      await userEvent.click(board.getByRole("button", { name: "Close" }));
      await userEvent.click(board.getByRole("button", { name: "Keep editing" }));
      await expect(board.getByRole("alert")).toHaveTextContent("not saved");
      await userEvent.click(board.getByRole("button", { name: "Close" }));
      await userEvent.click(board.getByRole("button", { name: "Discard private edits and close" }));
      await waitFor(() => expect(page().queryByRole("dialog")).toBeNull());
    } finally {
      blocked.mockRestore();
    }
    await expect(JSON.parse(localStorage.getItem(saved)!).elements).toHaveLength(8);
    await expect(context.canvas.getByRole("button", { name: "Attach" })).toHaveFocus();
  },
});
export const UnsavedThread = meta.story({
  beforeEach() {
    useChats.setState({
      threads: { demo: { ...thread, transient: true } },
      chats: { demo: { ...chat, entries: [] } },
    });
  },
  play: async (context) => {
    const board = await openBoard(context);
    await expect(
      board.getByText(
        "Only on this device. Attach it or type a message to keep it with this thread.",
      ),
    ).toBeVisible();
  },
});
