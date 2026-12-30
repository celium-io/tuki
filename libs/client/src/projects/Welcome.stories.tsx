import { expect, within, waitFor } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { App } from "../app/App";
import { usePreferences } from "../preferences/store";
import { useChats } from "../chat/store";
import {
  setupWorkspace,
  workspaceFrame,
  root,
  thread,
  chat,
  request,
  notesFile,
  PhoneConversation,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

function fork(phone: boolean) {
  if (phone) window.tuki.capabilities = {};
  const { threads } = useChats.getState();
  const source = { ...thread, id: "source", title: "Review the trail map" };
  const forkOrigin = {
    threadId: source.id,
    checkpoint: true,
    excerpt: "The north trail is ready.",
  };
  useChats.setState({
    chats: { demo: { ...chat, entries: [] } },
    threads: {
      ...threads,
      source,
      demo: { ...thread, parentId: source.id, forkOrigin, noHistory: true },
    },
  });
}

async function verifyFork(phone: boolean) {
  const ui = within(document.body);
  const link = await ui.findByRole("button", { name: "Forked from Review the trail map" });
  await expect(link).toBeVisible();
  await expect(ui.getByText(/The north trail is ready/)).toBeVisible();
  if (!phone)
    await expect(document.querySelector(".thread-name [aria-label='Fork']")).toBeVisible();
  link.click();
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      type: "thread",
      threadId: "source",
      action: { type: "selectThread" },
    }),
  );
}

export const ForkedThread = meta.story({
  beforeEach() {
    fork(false);
  },
  render: () => <App />,
  play: async () => {
    await verifyFork(false);
  },
});

export const ForkedPhone = meta.story({
  tags: ["phone"],
  beforeEach() {
    fork(true);
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas }) => {
    const { threads } = useChats.getState();
    useChats.setState({
      threads: {
        ...threads,
        source: { ...thread, id: "source", title: "Long".repeat(300), archived: true },
      },
    });
    await expect(await canvas.findByText(/^Forked from archived thread/)).toBeVisible();
    await expect(
      canvas.getByRole("textbox", { name: "Message" }).getBoundingClientRect().bottom,
    ).toBeLessThanOrEqual(window.innerHeight);
    useChats.setState({ threads });
    await verifyFork(true);
  },
});

export const EmptyProject = meta.story({
  beforeEach() {
    useChats.setState({ chats: { demo: { ...chat, entries: [] } } });
  },
  render: () => <App />,
  play: async ({ canvas }) => {
    const heading = await canvas.findByRole("heading", { level: 1 });
    const scene = await expectWelcome(heading, "trails", 168);
    await expect(heading).toHaveAttribute("title", root);
    const original = scene.cloneNode(true);
    const { projectTitles } = usePreferences.getState();
    try {
      usePreferences.setState({ projectTitles: { [root]: "Trail Guide" } });
      await waitFor(() => expect(heading).toHaveAccessibleName("Trail Guide"));
      await expect(document.querySelector(".welcome svg.parrot-scene")?.isEqualNode(original)).toBe(
        true,
      );
    } finally {
      usePreferences.setState({ projectTitles });
    }
    await waitFor(() => expect(heading).toHaveAccessibleName("trails"));
    await expect(canvas.getByRole("button", { name: "Send message" })).toBeDisabled();
    await expect(canvas.queryByText("Ready for review.")).toBeNull();
    const icon = document.querySelector(".thread-name .agent-icon");
    await expect(icon).toBeVisible();
    await expect(icon!.getBoundingClientRect().width).toBe(12);
  },
});

async function expectWelcome(heading: HTMLElement, name: string, width: number) {
  await expect(heading).toBeVisible();
  await expect(heading).toHaveAccessibleName(name);
  await expect(heading.textContent).toBe(name);
  const chat = heading.closest(".chat")!;
  const composer = chat.querySelector(".composer-area")!;
  await expect(composer.querySelector(".composer ~ *, .composer-frame ~ *")).toBeNull();
  const scene = chat.querySelector<SVGSVGElement>(".welcome svg.parrot-scene")!;
  await expect(scene).toBeVisible();
  await expect(scene).toHaveAttribute("aria-hidden", "true");
  const pane = chat.getBoundingClientRect();
  const prompt = composer.getBoundingClientRect();
  const art = scene.getBoundingClientRect();
  await expect(art.width).toBe(width);
  await expect(art.left).toBeCloseTo(prompt.left, 0);
  const title = heading.closest(".welcome-project")!.getBoundingClientRect();
  await expect(art.top - title.bottom).toBeCloseTo(prompt.top - art.bottom, 0);
  const grass = composer.querySelector(".prompt-grass")!;
  await expect(grass).toBeVisible();
  await expect(grass).toHaveAttribute("aria-hidden", "true");
  await expect(grass.querySelector("path")).toBeVisible();
  const field = composer.querySelector(".composer")!.getBoundingClientRect();
  await expect(grass.getBoundingClientRect().bottom).toBeCloseTo(field.top, 0);
  await expect(grass.getBoundingClientRect().width).toBeCloseTo(field.width - 20, 0);
  const label = document.createRange();
  label.selectNodeContents(heading);
  const text = label.getBoundingClientRect();
  await expect(text.left + text.width / 2).toBeCloseTo(pane.left + pane.width / 2, 0);
  await expect(prompt.bottom).toBeCloseTo(pane.bottom, 0);
  await expect(scene.querySelector(".parrot-head")).toBeVisible();
  const scale = scene.getScreenCTM()!.a;
  for (const part of [".parrot", ".parrot-tail"]) {
    const group = scene.querySelector<SVGGElement>(part)!;
    await expect(group.getScreenCTM()!.a / scale).toBeCloseTo(-1);
  }
  return scene;
}
const scratchFolder = {
  id: null,
  name: "No Project",
  root: "D:/scratch/notes",
  primary: false,
  kind: "scratch",
} as const;
export const EmptyScratch = meta.story({
  beforeEach() {
    useChats.setState({
      projects: [],
      projectFolders: [scratchFolder],
      threads: { demo: { ...thread, workspace: scratchFolder.root } },
      chats: { demo: { ...chat, entries: [] } },
    });
  },
  render: () => <App />,
  play: async ({ canvas }) => {
    const heading = await canvas.findByRole("heading", { level: 1 });
    await expectWelcome(heading, "What’s on your mind?", 168);
    await expect(within(heading).queryByRole("button")).toBeNull();
  },
});
export const EmptyPhone = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    useChats.setState({ chats: { demo: { ...chat, entries: [] } } });
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas }) => {
    await expectWelcome(await canvas.findByRole("heading", { level: 1 }), "trails", 112);
    await expect(canvas.getByRole("textbox", { name: "Message" })).toBeVisible();
  },
});

const trailsFolder = {
  id: "trails",
  root,
  name: "Trails",
  primary: true,
  kind: "external",
} as const;
const unused = {
  ...trailsFolder,
  root: "D:/trees/old-route",
  primary: false,
  kind: "worktree",
} as const;
const projectMenu = { name: "New thread in project" };

export const ProjectChoice = meta.story({
  beforeEach() {
    const other = { ...trailsFolder, id: "park", root: "D:/park/trails" };
    useChats.setState({
      projects: [other.root, root, unused.root],
      projectFolders: [scratchFolder, other, trailsFolder, unused],
      threads: { demo: { ...thread, workspace: scratchFolder.root, transient: true } },
      chats: { demo: { ...chat, entries: [] } },
    });
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    const page = within(document.body);
    const trigger = await canvas.findByRole("button", { name: "What’s on your mind?" });
    request.mockClear();
    await userEvent.click(trigger);
    const menu = await page.findByRole("menu", projectMenu);
    await expect(canvas.getByText("Trails · park")).toBeVisible();
    await expect(canvas.getByText("Trails · projects")).toBeVisible();
    await expect(within(menu).getByText("D:/park/trails")).toBeVisible();
    const choices = within(menu).getAllByRole("menuitemradio");
    await checked(expect(choices).toHaveLength(3), { roots: choices.map((item) => item.title) });
    await expect(within(menu).queryByText(projectMenu.name)).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(page.queryByRole("menu")).toBeNull();
    await userEvent.keyboard("{Enter}");
    const current = await page.findByRole("menuitemradio", { name: "No Project" });
    await expect(current).toBeChecked();
    await userEvent.click(current);
    await waitFor(() => expect(page.queryByRole("menu")).toBeNull());
    await checked(expect(request).not.toHaveBeenCalled(), { beforeChoice: request.mock.calls });
    await userEvent.click(trigger);
    await userEvent.click(await page.findByRole("menuitemradio", { name: "Trails " + root }));
    await checked(
      expect(request).toHaveBeenCalledExactlyOnceWith({
        type: "newThread",
        root,
        provider: null,
        draft: "",
        parentId: null,
      }),
      { created: request.mock.calls },
    );
    useChats.setState({
      selected: "next",
      threads: { next: { ...thread, id: "next", title: "New thread", transient: true } },
      chats: { next: { ...chat, entries: [] } },
    });
    const heading = await canvas.findByRole("heading", { name: "Trails", level: 1 });
    await expect(within(heading).getByRole("button", { name: "Trails" })).toBeEnabled();
  },
});

export const ProjectChoiceFailed = meta.story({
  beforeEach() {
    useChats.setState({ chats: { demo: { ...chat, entries: [], images: [notesFile] } } });
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    const heading = await canvas.findByRole("heading", { level: 1 });
    const trigger = within(heading).getByRole("button", { name: "trails" });
    request.mockClear();
    await userEvent.click(trigger);
    const menu = within(await within(document.body).findByRole("menu", projectMenu));
    await expect(menu.getByRole("menuitemradio", { name: "trails" })).toBeChecked();
    request.mockRejectedValueOnce(new Error("Could not open a new folder."));
    await userEvent.click(menu.getByRole("menuitemradio", { name: "No Project" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "newScratch",
      provider: null,
      draft: "",
    });
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not open a new folder.",
    );
    await expect(trigger).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Remove attachment, notes.txt" }),
    ).toBeVisible();
  },
});

export const ProjectChoiceOffline = meta.story({
  beforeEach() {
    useChats.setState({ disconnected: true, chats: { demo: { ...chat, entries: [] } } });
  },
  render: () => <App />,
  play: async ({ canvas }) => {
    const heading = await canvas.findByRole("heading", { level: 1 });
    await expect(within(heading).getByRole("button", { name: "trails" })).toBeDisabled();
  },
});

const longProjectName = "WoodlandConservationAndRestorationPlanning";
export const PhoneProjectMenu = meta.story({
  tags: ["phone"],
  beforeEach() {
    window.tuki.capabilities = {};
    const { projectIcons } = usePreferences.getState();
    usePreferences.setState({ projectIcons: { [root]: "🚀" } });
    const other = {
      ...trailsFolder,
      id: "woods",
      root: "D:/projects/woods",
      name: longProjectName,
    };
    useChats.setState({
      projects: [root, other.root, unused.root],
      projectFolders: [trailsFolder, other, unused],
      threads: { demo: { ...thread, draft: "Check the trail map" } },
      chats: { demo: { ...chat, entries: [] } },
    });
    return () => usePreferences.setState({ projectIcons });
  },
  render: () => <PhoneConversation />,
  play: async ({ canvas, userEvent }) => {
    const heading = await canvas.findByRole("heading", { level: 1 });
    await userEvent.click(within(heading).getByRole("button", { name: "Trails" }));
    const menu = await within(document.body).findByRole("menu", projectMenu);
    await expect(within(menu).getByRole("menuitemradio", { name: "Trails" })).toBeChecked();
    await expect(within(menu).getByRole("menuitemradio", { name: longProjectName })).toBeVisible();
    await expect(within(menu).getByText("🚀")).toBeVisible();
    const choices = within(menu).getAllByRole("menuitemradio");
    await checked(expect(choices).toHaveLength(3), { roots: choices.map((item) => item.title) });
    await expect(menu.scrollWidth).toBeLessThanOrEqual(menu.clientWidth);
    await expect(menu.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
    await expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(innerWidth);
  },
});
