import { test, type TestContext } from "node:test";
import type { WorkspaceCommand, ThreadAction, ProjectActionCommand } from "@tuki/protocol";
import type { Conversation } from "../model/state.ts";
import type { Native } from "../platform/view.ts";
import { ReplyLost, type Platform } from "../platform/platform.ts";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setImmediate as tick } from "node:timers/promises";

// Resolve the shared client's extensionless imports as Vite does.
registerHooks({
  resolve(spec, context, next) {
    if (
      spec.startsWith(".") &&
      !spec.endsWith(".ts") &&
      context.parentURL?.includes("/libs/client/")
    )
      spec += ".ts";
    return next(spec, context);
  },
});
const { chatActions, useChats } = await import("../chat/store.ts");
const { projectChoices } = await import("../model/projects.ts");
const { createHost, hostKey, localHost, pairPhoneHost } = await import("../host/host.ts");
const { phoneNavigation } = await import("../phone/navigation.ts");
const { connect, setDraft, submit, withHistory, selectMessage } = chatActions(localHost);
const { useAgents, setInstalled } = await import("../agents/agents.ts");
const { clearSelection, platform } = await import("./transport.ts");
const { usePreferences } = await import("../preferences/store.ts");
const { browser, BrowserClient } = await import("../browser/client.ts");
// Only these fields of outgoing greetings and RPCs are inspected by the socket harness.
type Packet = {
  id?: number;
  target?: { id: string; revision: string };
  watching?: string | null;
  alsoWatching?: string;
  selected?: string;
  lastSaved?: string;
  command?: {
    type: string;
    threadId?: string;
    action?: { type: string; draft?: string; afterDraft?: number; steerTurn?: string };
    handoffPosition?: number;
    operation?: ProjectActionCommand;
  };
};
const sockets: Socket[] = [];
function currentSocket() {
  const socket = sockets.at(-1);
  assert.ok(socket);
  return socket;
}
function displayedThread() {
  const thread = useChats.getState().threads.id;
  assert.ok(thread);
  return thread;
}
function displayedChat(id = "id") {
  const chat = useChats.getState().chats[id];
  assert.ok(chat);
  return chat;
}
function firstMessage(id: string) {
  const entry = displayedChat(id).entries[0];
  assert.ok(entry && "text" in entry);
  return entry.text;
}
function messageTexts(chat: Conversation) {
  return chat.entries.map((entry) => {
    assert.ok("text" in entry);
    return entry.text;
  });
}
class Socket {
  static OPEN = 1;
  readyState = 0;
  sent: Packet[] = [];
  onclose?: (event: { code: number }) => void;
  onopen!: () => void;
  binaryType = "blob";
  onmessage!: (event: { data: string | ArrayBuffer }) => void;
  get last() {
    const packet = this.sent.at(-1);
    assert.ok(packet);
    return packet;
  }
  constructor() {
    sockets.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
  open() {
    this.readyState = 1;
    this.onopen();
  }
  receive(packet: object) {
    this.onmessage({
      data: JSON.stringify(packet, (key, value) => {
        if (key !== "threads" || !value) return value;
        return Object.fromEntries(
          Object.entries(value).map(([id, thread]) => [
            id,
            thread && typeof thread === "object" ? { draftRevision: 0, ...thread } : thread,
          ]),
        );
      }),
    });
  }
}
Object.assign(globalThis, { WebSocket: Socket });
function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}
function setWindow(window: {
  tuki: Partial<Platform>;
  localStorage?: ReturnType<typeof storage>;
  setTimeout?: (fn: () => void) => void;
}) {
  Object.assign(globalThis, { window });
}
test.beforeEach(() => {
  Object.assign(globalThis, { sessionStorage: storage() });
});

test("chat dismissals follow the reporting account, without saving messages or hiding new events", async () => {
  const { warningId, reportChatWarning, setChatAcknowledged, currentChatWarnings } =
    await import("../host/chatWarnings.ts");
  const localStorage = storage();
  setWindow({ tuki: {}, localStorage });
  const viewer = (name = "workshop") =>
    createHost(name, () => {
      throw new Error("Acknowledgement must not contact the server");
    });
  const thread = {
    id: "first",
    provider: "orchard",
    workspace: "Garden",
    title: "Logs",
    updated: 1,
    draft: "",
  };
  const entry = {
    type: "notice",
    threadId: thread.id,
    time: 1,
    position: 1,
    noticeProvider: "orchard",
    text: "[warning] Ignored setting in example folder",
  } as const;
  const source = { kind: "notice", entry } as const;
  const id = await warningId(thread, source);
  const first = viewer();
  const second = viewer();
  const alternate = { ...source, entry: { ...entry, text: "[warning] Another setting" } };
  const another = await warningId(thread, alternate);
  reportChatWarning(second, thread, alternate, another);
  reportChatWarning(first, thread, source, id);
  const original = first.chats.getState().chatWarnings![0]!;
  setChatAcknowledged(first, original, true);
  setChatAcknowledged(first, original, false);
  assert.equal(first.chats.getState().chatWarnings![0]!.acknowledged, true);
  assert.match(localStorage.getItem(hostKey(first, "tuki.warning.chat"))!, /^\["[a-f0-9]{64}"\]$/);
  const reopened = viewer();
  setChatAcknowledged(second, second.chats.getState().chatWarnings![0]!, true);
  assert.deepEqual(JSON.parse(localStorage.getItem(hostKey(first, "tuki.warning.chat"))!), [
    id,
    another,
  ]);
  const next = { ...thread, id: "second" };
  const repeat = { ...source, entry: { ...entry, threadId: next.id, position: 99, time: 12 } };
  assert.equal(await warningId(next, repeat), id);
  reportChatWarning(reopened, next, repeat, id);
  reportChatWarning(reopened, next, repeat, id);
  const saved = reopened.chats.getState().chatWarnings!;
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.acknowledged, true);
  assert.equal(currentChatWarnings(reopened, { second: next }, {}), saved);
  assert.deepEqual(currentChatWarnings(reopened, {}, {}), []);
  const other = viewer("elsewhere");
  reportChatWarning(other, next, repeat, id);
  assert.equal(other.chats.getState().chatWarnings![0]!.acknowledged, false);
  assert.notEqual(
    await warningId(next, {
      ...repeat,
      entry: { ...repeat.entry, noticeProvider: "second-account" },
    }),
    id,
  );
  assert.notEqual(
    await warningId(next, { ...repeat, entry: { ...repeat.entry, text: "Another setting" } }),
    id,
  );
  const mode = {
    ...entry,
    noticeProvider: undefined,
    text: "Approvals changed from Full access to Read-only when the agent reconnected.",
  };
  assert.notEqual(
    await warningId(thread, { kind: "notice", entry: mode }),
    await warningId(thread, { kind: "notice", entry: { ...mode, time: 2 } }),
  );
  const failure = { kind: "failure", message: "Sign in again" } as const;
  assert.notEqual(
    await warningId(thread, { ...failure, id: "before" }),
    await warningId(thread, { ...failure, id: "after" }),
  );
  const key = await warningId(thread, failure);
  reportChatWarning(first, thread, failure, key);
  setChatAcknowledged(first, first.chats.getState().chatWarnings!.at(-1)!, true);
  assert.equal(currentChatWarnings(first, { first: thread }, {})?.length, 1);
  const recovered = viewer();
  reportChatWarning(recovered, thread, failure, key);
  assert.equal(recovered.chats.getState().chatWarnings![0]!.acknowledged, false);
  setWindow({ tuki: {} });
});

test("desktop warnings survive repeats and outages until recovery or a new cause", async () => {
  const { acknowledge, reportBackupWarning } = await import("../host/warnings.ts");
  setWindow({ tuki: {}, localStorage: storage() });
  const host = createHost("", () => api);
  let publish!: Parameters<NonNullable<Native["onHostWarning"]>>[0];
  const api: Platform = platform(
    async () => ({ url: "", token: "" }),
    {
      onHostWarning(listener) {
        publish = listener;
        return () => {};
      },
    } as Native,
    undefined,
    host,
  );
  const state = host.chats.getState;
  const phone = { kind: "phone", reason: "invalidPort", message: "Check port" } as const;
  const retry = { kind: "web", retrying: true, message: "Reconnecting" } as const;
  const backup = { kind: "backup", reason: "review", message: "Review failed" } as const;
  publish(phone);
  reportBackupWarning(host, backup);
  acknowledge(host, state().hostWarning!);
  publish({ ...phone, message: "Choose another port" });
  assert.equal(state().hostWarning?.acknowledged, true);
  assert.equal(state().backupWarning?.acknowledged, false);
  publish(retry);
  const previous = state().hostWarning!;
  acknowledge(host, previous);
  publish(retry);
  assert.equal(state().hostWarning?.acknowledged, true);
  publish({ kind: "web", message: "Restart" });
  acknowledge(host, previous);
  assert.equal(state().hostWarning?.acknowledged, false);
  publish(phone);
  assert.equal(state().hostWarning?.acknowledged, true);
  publish({ ...phone, reason: "invalidOrigin" });
  assert.equal(state().hostWarning?.acknowledged, false);
  acknowledge(host, state().hostWarning!);
  publish();
  publish({ ...phone, reason: "invalidOrigin" });
  assert.equal(state().hostWarning?.acknowledged, false);
  setWindow({ tuki: {} });
  acknowledge(host, state().backupWarning!);
  reportBackupWarning(host, backup);
  assert.equal(state().backupWarning?.acknowledged, true);
  reportBackupWarning(host, { ...backup, reason: "preference" });
  assert.equal(state().backupWarning?.acknowledged, false);
});

test("desktop prompt links use the web host even when the socket listens elsewhere", async () => {
  const socket = { url: "ws://127.0.0.1:36000/client", token: "test" };
  const browserOrigin = "http://127.0.0.1:36001";
  const desktop = platform(async () => ({ ...socket, browserOrigin }), {} as Native);
  assert.equal(await desktop.promptOrigin(), browserOrigin);
  const bare = platform(async () => socket, {} as Native);
  await assert.rejects(bare.promptOrigin(), /web host/i);
});

test("only the desktop shell presents Settings as a dialog", () => {
  const endpoint = async () => ({ url: "mock", token: "test" });
  assert.equal(platform(endpoint, {} as Native).settingsDialog, true);
  assert.equal(platform(endpoint).settingsDialog, false);
  const phone = platform(endpoint, undefined, { cookie: false, closed: () => {} });
  assert.equal(phone.settingsDialog, false);
});

test("paired viewers keep the same restrictions with browser and native authentication", () => {
  const endpoint = async () => ({ url: "mock", token: "test" });
  const local = platform(endpoint);
  assert.equal(local.manageHosts, undefined);
  assert.equal(local.capabilities.editRepository, true);
  assert.equal(local.capabilities.previewHtml, true);
  for (const cookie of [true, false]) {
    const paired = platform(endpoint, undefined, {
      cookie,
      closed: () => assert.fail("Unexpected socket"),
    });
    assert.ok(!paired.capabilities.editRepository);
    assert.ok(!paired.capabilities.previewHtml);
    assert.ok(!paired.capabilities.controlSessions);
    assert.equal(typeof paired.openExternal, "function");
    assert.equal(paired.capabilities.openLinks, undefined);
    assert.equal(paired.manageHosts, undefined);
  }
});

test("only the current browser grant can enable workspace controls and recover drafts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const cookie of [true, false]) {
    for (const terminal of [false, true]) {
      const closed: number[] = [];
      const owner = createHost("", (): Platform => api);
      const api = platform(
        async () => ({ url: "mock", token: "fixture" }),
        undefined,
        {
          cookie,
          closed: (code) => closed.push(code),
        },
        owner,
      );
      setWindow({ tuki: api });
      const start = api.remote.start();
      await tick();
      const first = currentSocket();
      first.open();
      const view = {
        selected: "log",
        threads: { log: { draft: "" } },
        chat: {},
        outbox: { images: [], queue: [] },
        remoteAccess: { id: "a", workspace: true, terminal },
      };
      first.receive({ view });
      await start;
      assert.equal(!!api.capabilities.browseProject, cookie);
      assert.equal(!!api.capabilities.editDocument, cookie);
      assert.equal(!!api.capabilities.editRepository, cookie);
      assert.equal(!!api.capabilities.terminal, cookie && terminal);
      assert.equal(api.capabilities.manageHost, undefined);
      assert.equal(api.capabilities.configureAgents, undefined);
      assert.equal(api.capabilities.enterSecrets, undefined);
      first.close();
      api.remote.setDraft("log", "Unsaved change");
      t.mock.timers.tick(250);
      await tick();
      const next = currentSocket();
      next.open();
      const replacement = terminal
        ? { ...view.remoteAccess, terminal: false }
        : { ...view.remoteAccess, id: "b" };
      next.receive({ view: { ...view, remoteAccess: replacement } });
      assert.equal(next.sent.length, 1);
      assert.deepEqual(closed, [4401]);
      assert.deepEqual(owner.chats.getState().threads, {});
    }
  }
});

test("forgetting the paired host only clears this session's selection", () => {
  sessionStorage.setItem("lastThread", "previous");
  sessionStorage.setItem("unrelated", "preserved");
  clearSelection();
  assert.equal(sessionStorage.getItem("lastThread"), null);
  assert.equal(sessionStorage.getItem("unrelated"), "preserved");
  Object.assign(globalThis, {
    sessionStorage: {
      removeItem() {
        throw new DOMException("Blocked", "SecurityError");
      },
    },
  });
  assert.doesNotThrow(clearSelection);
});

test("a deleted thread takes its sketch along on the host that deleted it", async () => {
  const stored = new Map<string, string>();
  const names = ["map", "guide", "gone", "orchard:map"];
  for (const name of names) stored.set("tuki.whiteboard." + name, '{"updated":1,"elements":[1]}');
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = {
    getItem: (name: string) => stored.get(name) ?? null,
    removeItem: (name: string) => void stored.delete(name),
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: new Proxy(storage, {
      ownKeys: () => [...stored.keys()],
      getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }),
    }),
  });
  const kept = () => [...stored.keys()].map((name) => name.slice("tuki.whiteboard.".length));
  try {
    const { remote } = platform(async () => ({ url: "mock", token: "test" }));
    setWindow({ tuki: { remote } });
    const started = remote.start();
    await tick();
    const socket = currentSocket();
    socket.open();
    const threads = { map: { draft: "" }, guide: { draft: "" } };
    const outbox = { queue: [], images: [] };
    socket.receive({ view: { selected: "map", threads, chat: { status: "ready" }, outbox } });
    await started;
    // Deleted while this viewer was away.
    assert.deepEqual(kept(), ["map", "guide", "orchard:map"]);
    socket.receive({ view: { selected: "map", threads: { map: { draft: "Edited" } } } });
    assert.deepEqual(kept(), ["map", "guide", "orchard:map"]);
    socket.receive({
      view: { selected: "guide", threads: { map: null }, hiddenThreadIds: ["map"] },
    });
    assert.deepEqual(
      kept(),
      ["map", "guide", "orchard:map"],
      "Removing a project keeps the sketch",
    );
    socket.receive({ view: { selected: "map", threads, hiddenThreadIds: [] } });
    socket.receive({ view: { selected: "guide", threads: { map: null } } });
    assert.deepEqual(kept(), ["guide", "orchard:map"]);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("blocked storage cannot prevent authentication or an initial snapshot", async () => {
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  Object.assign(globalThis, {
    sessionStorage: {
      getItem() {
        throw new DOMException("Blocked", "SecurityError");
      },
      setItem() {
        throw new DOMException("Full", "QuotaExceededError");
      },
    },
  });
  const started = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  assert.equal(socket.last.selected, null);
  socket.receive({
    view: { selected: "saved", chat: { status: "ready" }, outbox: { queue: [], images: [] } },
  });
  await started;
  assert.equal(useChats.getState().selected, "saved");
  assert.equal(useChats.getState().disconnected, false);
  assert.equal(displayedChat("saved").status, "ready");
});

test("recent history prepends older entries and resets the window on a rewind", async () => {
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const started = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  const entry = (position: number, text: string) => ({ type: "agent", position, text });
  const selected = "paged";
  const current = () => displayedChat(selected);
  socket.receive({
    view: {
      selected,
      chat: { status: "working" },
      outbox: { queue: [], images: [] },
      entries: { start: 2, length: 1, changed: [[0, entry(3, "Start")]] },
    },
  });
  await started;
  const last = current().entries[0];
  assert.ok(last);
  assert.equal(current().historyStart, 2);
  socket.receive({ view: { selected, chat: { status: "ready" } } });
  assert.equal(current().historyStart, 2);
  socket.receive({
    view: { selected, entries: { start: 1, length: 2, changed: [[0, entry(2, "Earlier")]] } },
  });
  assert.equal(current().entries[1], last);
  assert.equal(firstMessage(selected), "Earlier");
  socket.receive({
    view: {
      selected,
      entries: {
        start: 0,
        length: 3,
        changed: [
          [0, entry(1, "First")],
          [2, entry(3, "Done")],
        ],
      },
    },
  });
  assert.equal(current().historyStart, 0);
  assert.deepEqual(messageTexts(current()), ["First", "Earlier", "Done"]);
  socket.receive({
    view: { selected, entries: { start: 0, length: 1, changed: [[0, entry(1, "Rewound")]] } },
  });
  assert.deepEqual(current().entries, [entry(1, "Rewound")]);
});

test("streaming text reuses command groups until the transcript structure changes", async () => {
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const started = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  const selected = "log";
  const current = () => displayedChat(selected);
  const tool = (position: number, status = "completed") => ({ type: "tool", position, status });
  const text = (text: string) => ({ type: "agent", position: 12, text });
  socket.receive({
    view: {
      selected,
      chat: { status: "working" },
      outbox: { queue: [], images: [] },
      entries: {
        length: 3,
        changed: [
          [0, tool(10)],
          [1, tool(11)],
          [2, text("A")],
        ],
      },
    },
  });
  await started;
  const { entries, commandGroups } = current();
  assert.deepEqual(commandGroups?.get(0), { position: 10, end: 2, label: "Ran 2 commands" });
  socket.receive({ view: { selected, entries: { length: 3, changed: [[2, text("AB")]] } } });
  assert.equal(current().commandGroups, commandGroups);
  assert.equal(current().entries[0], entries[0]);
  assert.deepEqual(current().entries[2], text("AB"));
  assert.deepEqual(entries[2], text("A"));
  socket.receive({ view: { selected, chat: { status: "ready" } } });
  assert.equal(current().commandGroups, commandGroups);
  socket.receive({
    view: { selected, entries: { length: 3, changed: [[1, tool(11, "running")]] } },
  });
  assert.equal(current().commandGroups?.size, 0);
  socket.receive({ view: { selected, entries: { length: 3, changed: [[1, tool(11)]] } } });
  assert.deepEqual(current().commandGroups, commandGroups);
  socket.receive({ view: { selected, entries: { length: 3, changed: [[0, tool(9)]] } } });
  const rewound = { position: 9, end: 2, label: "Ran 2 commands" };
  assert.deepEqual(current().commandGroups?.get(0), rewound);
  socket.receive({
    view: { selected, entries: { start: 1, length: 3, changed: [[2, tool(13)]] } },
  });
  assert.equal(current().commandGroups?.size, 0);
  socket.receive({ view: { selected, entries: { length: 4, changed: [[0, tool(9)]] } } });
  assert.deepEqual(current().commandGroups?.get(0), rewound);
  socket.receive({ view: { selected, entries: { length: 1, changed: [] } } });
  assert.equal(current().commandGroups?.size, 0);

  const terminal = { type: "work", kind: "terminal", owner: "root", id: "t", position: 12 };
  const call = { type: "work", kind: "tool", owner: "root", id: "call", position: 11 };
  const pair = (first: object, second: object) => {
    socket.receive({
      view: {
        selected,
        entries: {
          length: 2,
          changed: [
            [0, first],
            [1, second],
          ],
        },
      },
    });
    return current().commandGroups?.linked;
  };
  const linked = { ...call, terminalId: "t" };
  assert.equal(pair(call, terminal)?.size, 0);
  const links = pair(linked, terminal);
  assert.equal(links?.get(0), 1);
  assert.equal(links?.get(1), 0);
  assert.equal(pair(linked, { ...terminal, text: "more output" }), links);
  assert.equal(pair(linked, { ...terminal, owner: "worker" })?.size, 0);
  assert.equal(pair(terminal, linked)?.get(0), 1);
  assert.equal(pair(terminal, call)?.size, 0);
  pair(tool(10), { ...call, status: "cancelled" });
  assert.equal(current().commandGroups?.size, 0);
  const selectOwner = (sessionId: string) =>
    socket.receive({ view: { selected, threads: { [selected]: { id: selected, sessionId } } } });
  selectOwner("root");
  assert.equal(current().commandGroups?.get(0)?.label, "Ran 2 commands · 1 cancelled");
  pair(tool(10), { ...call, status: "failed" });
  assert.equal(current().commandGroups?.get(0)?.label, "Ran 2 commands · 1 failed");
  selectOwner("other");
  assert.equal(current().commandGroups?.size, 0);
  socket.receive({
    view: {
      selected,
      entries: {
        length: 3,
        changed: [
          [0, terminal],
          [1, { type: "handoff", position: 13 }],
          [2, linked],
        ],
      },
    },
  });
  assert.equal(current().commandGroups?.linked.size, 0);
});

async function pagedHistory() {
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  const selected = "journal";
  const entry = { position: 42, text: "Latest" };
  const recent = {
    selected,
    chat: {},
    outbox: { queue: [], images: [] },
    entries: { start: 1, length: 1, changed: [[0, entry]] },
  };
  const all = {
    selected,
    entries: { start: 0, length: 2, changed: [[0, { position: 1, text: "Earlier" }]] },
  };
  socket.receive({ view: recent });
  await start;
  const shared: string[][] = [];
  const share = (chat: Conversation) => shared.push(messageTexts(chat));
  return { selected, recent, all, socket, shared, share };
}

test("manual paging and full history never reuse a pending offset", async (t) => {
  const { selected, recent, all, socket, shared, share } = await pagedHistory();
  const find = t.mock.fn();
  const { loadHistory, cancelHistoryAction } = chatActions(localHost);
  const page = loadHistory(selected, 1);
  const earlier = socket.last;
  withHistory(selected, find);
  assert.equal(socket.last, earlier);
  socket.receive({ id: earlier.id, value: null });
  await page;
  withHistory(selected, share);
  assert.equal(socket.last, earlier);
  socket.receive({ view: all });
  assert.deepEqual(shared, []);
  socket.receive({ view: recent });
  withHistory(selected, share);
  const cancelled = socket.last;
  cancelHistoryAction();
  const samePage = loadHistory(selected, 1);
  assert.equal(socket.last, cancelled);
  socket.receive({ view: all });
  socket.receive({ id: cancelled.id, value: null });
  await samePage;
  assert.deepEqual(shared, []);
  assert.equal(find.mock.callCount(), 0);

  // A new Timeline jump shares the read, not the cancelled menu action.
  socket.receive({ view: recent });
  withHistory(selected, share);
  cancelHistoryAction();
  const jump = loadHistory(selected, 1);
  socket.receive({ id: socket.last.id, error: "Page unavailable" });
  await assert.rejects(jump, /Page unavailable/);
  assert.equal(useChats.getState().error, undefined);
  assert.equal(shared.length, 0);

  // A Timeline jump can continue paging before the previous reply arrives.
  socket.receive({ view: { ...recent, entries: { ...recent.entries, start: 2 } } });
  const first = loadHistory(selected, 2);
  const previous = socket.last;
  socket.receive({ view: recent });
  const next = loadHistory(selected, 1);
  assert.notEqual(socket.last, previous);
  socket.receive({ id: previous.id, value: null });
  await first;
  assert.ok(useChats.getState().loadingHistory?.has(selected));
  socket.receive({ id: socket.last.id, value: null });
  await next;
  socket.receive({ view: all });
  assert.equal(useChats.getState().loadingHistory?.has(selected), false);
});

test("one full history action waits for both the reply and the view", async (t) => {
  const { selected, recent, all, socket, shared, share } = await pagedHistory();
  const find = t.mock.fn();
  withHistory(selected, share);
  const load = socket.last;
  assert.deepEqual(load.command, { type: "loadHistory", threadId: selected, before: 1, all: true });
  withHistory(selected, share);
  withHistory(selected, find);
  assert.equal(socket.last, load);
  socket.receive({ id: load.id, value: null });
  await tick();
  withHistory(selected, find);
  assert.equal(socket.last, load);
  assert.deepEqual(shared, []);
  socket.receive({ view: all });
  assert.deepEqual(shared, [["Earlier", "Latest"]]);
  socket.receive({ view: recent });
  withHistory(selected, share);
  socket.receive({ view: all });
  withHistory(selected, find);
  assert.equal(find.mock.callCount(), 0);
  socket.receive({ id: socket.last.id, value: null });
  await tick();
  assert.deepEqual(shared, [
    ["Earlier", "Latest"],
    ["Earlier", "Latest"],
  ]);
  const last = socket.last;
  withHistory(selected, find);
  assert.equal(find.mock.callCount(), 1);
  assert.equal(socket.last, last);
});

test("full history ignores a late reply after navigation and permits retry after reconnect", async (t) => {
  const { selected, recent, all, socket, shared, share } = await pagedHistory();
  // Leave and return before the reply, then again while waiting for the view.
  withHistory(selected, share);
  const abandoned = socket.last;
  socket.receive({ view: { ...recent, selected: "different" } });
  socket.receive({ view: recent });
  withHistory(selected, share);
  socket.receive({ id: abandoned.id, value: null });
  await tick();
  socket.receive({ view: all });
  assert.equal(shared.length, 0);
  socket.receive({ id: socket.last.id, error: "History changed. Open the conversation again." });
  await tick();
  assert.match(useChats.getState().error ?? "", /History changed/);
  assert.equal(shared.length, 0);

  socket.receive({ view: recent });
  withHistory(selected, share);
  socket.receive({ id: socket.last.id, value: null });
  await tick();
  socket.receive({ view: { ...recent, selected: "different" } });
  socket.receive({ view: recent });
  socket.receive({ view: all });
  assert.equal(shared.length, 0);

  socket.receive({ view: recent });
  withHistory(selected, share);
  socket.receive({ id: socket.last.id, value: null });
  await tick();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  socket.close();
  t.mock.timers.tick(250);
  await tick();
  const again = currentSocket();
  again.open();
  again.receive({ view: recent });
  assert.equal(again.sent.length, 1);
  withHistory(selected, share);
  assert.deepEqual(again.last.command, abandoned.command);
  again.receive({ view: all });
  assert.equal(shared.length, 0);
  again.receive({ id: again.last.id, value: null });
  await tick();
  assert.deepEqual(shared, [["Earlier", "Latest"]]);
});

test("a new desktop renderer restores unacknowledged text without replaying a prompt", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  async function open(draft = "earlier") {
    const client = platform(async () => ({ url: "mock", token: "test" }), {} as Native);
    setWindow({ tuki: client });
    const started = client.remote.start();
    await tick();
    const ws = currentSocket();
    ws.open();
    ws.receive({
      view: {
        selected: "id",
        threads: { id: { draft, draftGeneration: 2 } },
        chat: {},
        outbox: { queue: [], images: [] },
      },
    });
    await started;
    return { client, ws };
  }
  const first = await open();
  first.client.remote.setDraft("id", "Latest text");
  assert.equal(first.client.remote.canReload?.(), false);
  const { client, ws } = await open();
  assert.deepEqual(
    ws.sent.slice(1).map((p) => p.command?.action),
    [{ type: "setDraft", draftRevision: 0, draft: "Latest text", draftGeneration: 2 }],
  );
  ws.receive({ id: ws.last.id, value: null });
  await tick();
  assert.equal(client.remote.canReload?.(), true);
  assert.equal(sessionStorage.getItem("tuki.unsavedDrafts"), null);
  chatActions(localHost).setDraft("id", "Unsynced edit");
  const conflict = await open("Another viewer");
  assert.equal(conflict.ws.sent.length, 1);
  assert.equal(displayedThread().draft, "Another viewer");
  assert.deepEqual(
    localHost.chats.getState().recoveredDrafts?.map((copy) => copy.text),
    ["Unsynced edit"],
  );
  assert.equal(conflict.client.remote.canReload?.(), false);
  conflict.client.remote.dismissRecovered?.(
    localHost.chats.getState().recoveredDrafts!.find((copy) => copy.text === "Unsynced edit")!.id,
  );
  assert.equal(conflict.client.remote.canReload?.(), true);
});

test("desktop reload keeps a moved inline file when the text returns to its original value", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  async function open() {
    const client = platform(async () => ({ url: "mock", token: "test" }), {} as Native);
    setWindow({ tuki: client });
    const start = client.remote.start();
    await tick();
    const ws = currentSocket();
    ws.open();
    ws.receive({
      view: {
        selected: "id",
        threads: {
          id: {
            id: "id",
            draft: "xx",
            draftFiles: [{ id: "file", at: 1 }],
            draftGeneration: 2,
            draftRevision: 3,
          },
        },
        chat: {},
        outbox: { queue: [], images: [{ id: "file", data: "QQ==", mimeType: "text/plain" }] },
      },
    });
    await start;
    return { client, ws };
  }
  const first = await open();
  first.ws.close();
  const files = [{ id: "file", at: 0 }];
  setDraft("id", "x", files);
  setDraft("id", "xx", files);
  const { client, ws } = await open();
  assert.deepEqual(displayedThread().draftFiles, files);
  assert.deepEqual(ws.last.command?.action, {
    type: "setDraft",
    draft: "xx",
    draftFiles: files,
    draftGeneration: 2,
    draftRevision: 3,
  });
  assert.equal(client.remote.canReload?.(), false);
  ws.receive({ id: ws.last.id, value: null });
  await tick();
  assert.equal(client.remote.canReload?.(), true);
  assert.equal(sessionStorage.getItem("tuki.unsavedDrafts"), null);
});

test("desktop restores its selection without replacing the legacy import key", async (t) => {
  const client = platform(async () => ({ url: "mock", token: "test" }), {} as Native);
  const localStorage = storage();
  localStorage.setItem("lastThread", "legacy");
  localStorage.setItem("tuki.selectedThread", "desktop");
  setWindow({ tuki: client, localStorage });
  const start = client.remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  assert.equal(ws.sent[0]!.selected, "desktop");
  ws.receive({ view: { selected: "desktop", chat: {}, outbox: { queue: [], images: [] } } });
  await start;
  assert.equal(ws.sent.length, 1, "selection restore must not start a desktop import");
  ws.receive({ view: { selected: "next" } });
  assert.equal(sessionStorage.getItem("lastThread"), "next");
  assert.equal(localStorage.getItem("tuki.selectedThread"), "next");
  assert.equal(localStorage.getItem("lastThread"), "legacy");
  // A live reconnect can reclaim a blank composer. A new process cannot.
  ws.receive({ view: { selected: "blank", threads: { blank: { transient: true } } } });
  assert.equal(sessionStorage.getItem("lastThread"), "blank");
  assert.equal(localStorage.getItem("tuki.selectedThread"), "next");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  ws.close();
  t.mock.timers.tick(250);
  await tick();
  const again = currentSocket();
  again.open();
  assert.equal(again.sent[0]!.selected, "blank");
  assert.equal(again.sent[0]!.lastSaved, "next");
  again.receive({
    view: {
      selected: "blank",
      threads: { blank: { transient: true } },
      chat: {},
      outbox: { queue: [], images: [] },
    },
  });
  again.receive({ view: { selected: "blank", threads: { blank: { draft: "Keep me" } } } });
  assert.equal(localStorage.getItem("tuki.selectedThread"), "blank");
});

test("a phone keeps custom colors when its host still allows a palette named tuki", async (t) => {
  const prior = usePreferences.getState();
  t.after(() => usePreferences.setState(prior));
  const { remote } = platform(async () => ({ url: "mock", token: "fixture" }), undefined, {
    cookie: false,
    closed: () => assert.fail("A theme update must not disconnect the phone"),
  });
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  const tuki = { appearance: "dark", colors: { accent: "#1166cc" } };
  const lagoon = { appearance: "light", colors: { accent: "#067787" } };
  const customThemes = { tuki, lagoon };
  const view = {
    selected: "log",
    threads: { log: { draft: "" } },
    chat: {},
    outbox: { images: [], queue: [] },
  };
  for (const theme of ["lagoon", "tuki"]) {
    socket.receive({ view: { ...view, preferences: { theme, customThemes } } });
    await start;
    assert.equal(usePreferences.getState().theme, theme);
    assert.deepEqual(usePreferences.getState().customThemes, customThemes);
  }
  const migrated = { "tuki-custom": tuki, lagoon };
  socket.receive({ view: { ...view, preferences: { theme: "tuki", customThemes: migrated } } });
  assert.equal(usePreferences.getState().theme, "tuki");
  assert.deepEqual(usePreferences.getState().customThemes, migrated);
  assert.equal(socket.sent.length, 1);
});

test("foreground refresh drops a suspended phone socket and only resends the latest draft", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const closed: number[] = [];
  const { remote } = platform(async () => ({ url: "mock", token: "fixture" }), undefined, {
    cookie: false,
    closed: (code) => closed.push(code),
  });
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const first = currentSocket();
  first.open();
  assert.deepEqual(first.sent[0], {
    version: 1,
    device: "fixture",
    selected: null,
    watching: null,
  });
  const view = {
    selected: "log",
    threads: { log: { draft: "" } },
    chat: {},
    outbox: { images: [], queue: [] },
  };
  first.receive({ view });
  await start;
  const action = remote.request({ type: "thread", threadId: "log", action: { type: "stop" } });
  const steering = remote.request({
    type: "thread",
    threadId: "log",
    action: { type: "steer", turnId: "first", text: "Review unit tests" },
  });
  remote.setDraft("log", "superseded edit");
  remote.setDraft("log", "offline edit");
  const lateClose = first.onclose;
  const lateMessage = first.onmessage;
  assert.ok(lateClose);
  // A suspended network may not acknowledge close until long after resume.
  first.close = () => {
    first.readyState = 2;
  };
  assert.ok(remote.resume);
  remote.resume();
  assert.equal(useChats.getState().disconnected, true);
  await Promise.all([
    assert.rejects(action, /Disconnected/),
    assert.rejects(steering, /Disconnected/),
  ]);
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  assert.notEqual(next, first);
  next.open();
  assert.equal(next.sent[0]?.selected, "log");
  next.receive({ view });
  assert.deepEqual(
    next.sent.slice(1).map((packet) => packet.command),
    [
      {
        type: "thread",
        threadId: "log",
        action: { type: "setDraft", draftRevision: 0, draft: "offline edit" },
      },
    ],
  );
  lateClose({ code: 1006 });
  const ping = remote.request({ type: "ping" });
  lateMessage({ data: JSON.stringify({ id: next.last.id, value: "obsolete" }) });
  lateMessage({ data: JSON.stringify({ view: { selected: "obsolete" } }) });
  next.receive({ id: next.last.id, value: "current" });
  assert.equal(await ping, "current");
  assert.equal(useChats.getState().selected, "log");
  assert.equal(useChats.getState().disconnected, false);
  assert.ok(next.onclose);
  next.onclose({ code: 4401 });
  t.mock.timers.tick(20000);
  await tick();
  assert.deepEqual(closed, [4401]);
  assert.equal(currentSocket(), next);
  assert.deepEqual(useChats.getState().threads, {});
});

test("foreground notification selection runs once on the fresh phone view", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const navigation = phoneNavigation(localHost, "resume");
  const { remote } = platform(async () => ({ url: "mock", token: "fixture" }), undefined, {
    cookie: false,
    closed: navigation.clear,
    connected: navigation.connected,
  });
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const first = currentSocket();
  first.open();
  const view = { selected: "a", threads: { a: {} }, chat: {}, outbox: { images: [], queue: [] } };
  first.receive({ view });
  await start;
  assert.ok(remote.resume);
  remote.resume();
  navigation.follow("b");
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  assert.notEqual(next, first);
  next.open();
  assert.equal(first.sent.length, 1);
  assert.equal(next.sent.length, 1);
  next.receive({ view: { ...view, threads: { a: {}, b: {} } } });
  next.receive({ view: { selected: "b" } });
  assert.deepEqual(
    next.sent.slice(1).map((p) => p.command),
    [{ type: "thread", threadId: "b", action: { type: "selectThread" } }],
  );
});

test("a phone browser retries a lost initial connection once and sends only the handshake", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = platform(async () => ({ url: "mock", token: "" }), undefined, {
    cookie: true,
    closed: () => assert.fail("a lost connection does not revoke the device"),
  });
  setWindow({ tuki: { remote } });
  sessionStorage.setItem("lastThread", "review");
  const start = remote.start();
  const failed = assert.rejects(start, /Disconnected/);
  await tick();
  const first = currentSocket();
  first.open();
  first.close();
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  assert.notEqual(next, first, "retry the initial phone handshake");
  next.open();
  assert.deepEqual(next.sent, [{ version: 1, cookie: true, selected: "review", watching: null }]);
  next.close();
  await failed;
  t.mock.timers.tick(30000);
  await tick();
  assert.equal(currentSocket(), next);
});

test("a silent phone host still reaches the initial deadline after 15 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = platform(async () => ({ url: "mock", token: "" }), undefined, {
    cookie: true,
    closed: () => assert.fail("a timeout does not revoke the device"),
  });
  setWindow({ tuki: { remote } });
  const failed = assert.rejects(remote.start(), /Disconnected/);
  await tick();
  const first = currentSocket();
  first.open();
  t.mock.timers.tick(15000);
  await tick();
  t.mock.timers.tick(250);
  await tick();
  assert.equal(currentSocket(), first, "do not start a second timeout");
  await failed;
});

test("phone browser sends no bearer value and stops after a version rejection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const closed: number[] = [];
  const { remote } = platform(async () => ({ url: "mock", token: "unused" }), undefined, {
    cookie: true,
    closed: (code) => closed.push(code),
  });
  Object.assign(globalThis, { window: new EventTarget() });
  const start = remote.start();
  await tick();
  const first = currentSocket();
  first.open();
  assert.deepEqual(first.sent[0], { version: 1, cookie: true, selected: null, watching: null });
  assert.ok(first.onclose);
  first.onclose({ code: 4406 });
  await assert.rejects(start);
  t.mock.timers.tick(20000);
  await tick();
  assert.deepEqual(closed, [4406]);
  assert.equal(currentSocket(), first);
});

test("an initial endpoint failure rejects startup without retrying", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const endpoint = t.mock.fn(async () => {
    throw new Error("Incompatible Tuki server");
  });
  setWindow({ tuki: platform(endpoint) });
  await assert.rejects(window.tuki.remote.start(), /Incompatible Tuki server/);
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(endpoint.mock.callCount(), 1);
});

test("a failed endpoint refresh before the first snapshot still rejects startup", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let available = true;
  const { remote } = platform(async () => {
    if (!available) throw new Error("Incompatible Tuki server");
    return { url: "mock", token: "test" };
  });
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  available = false;
  currentSocket().close();
  t.mock.timers.tick(250);
  await assert.rejects(start, /Incompatible Tuki server/);
});

test("Settings keeps account choices across selections without inheriting live approvals", async () => {
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote }, localStorage: storage() });
  const start = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  const agent = {
    id: "registry-example",
    name: "Example",
    enabled: true,
    version: "1",
    revision: "one",
  };
  const mode = { id: "mode", value: "full", choices: [{ id: "full", name: "Full" }] };
  const view = {
    selected: "a",
    threads: { a: { id: "a", provider: agent.id, workspace: "garden", draft: "" } },
    chat: { options: [mode], permissions: [] },
    outbox: { queue: [], images: [] },
  };
  socket.receive({ view: { ...view, builtinProviders: [], agents: [agent] } });
  await start;
  const settings = () => localHost.modelPreviews.getState().catalog?.[agent.id]?.options;
  assert.deepEqual(settings(), [{ ...mode, value: "" }]);
  socket.receive({
    view: {
      ...view,
      selected: "b",
      threads: { b: { ...view.threads.a, id: "b" } },
      chat: { options: [{ ...mode, choices: [] }], permissions: [] },
    },
  });
  assert.deepEqual(settings(), [{ ...mode, value: "" }]);
  const model = { id: "model", value: "small", choices: [{ id: "small", name: "Small" }] };
  function preview(option: typeof model) {
    socket.receive({
      view: {
        selected: "b",
        modelPreviews: {
          workspace: "garden",
          providers: { [agent.id]: { revision: "one", options: [option] } },
        },
      },
    });
  }
  preview({ ...model, choices: [] });
  preview(model);
  assert.deepEqual(settings(), [
    { ...mode, value: "" },
    { ...model, value: "" },
  ]);
  const changed = { ...model, choices: [{ id: "new", name: "New" }] };
  preview(changed);
  assert.deepEqual(settings()?.find((o) => o.id === "model")?.choices, changed.choices);
  socket.receive({ view: { selected: "b", chat: { options: [model], permissions: [] } } });
  assert.deepEqual(settings(), [
    { ...mode, value: "" },
    { ...model, value: "" },
  ]);
  socket.receive({ view: { selected: "b", agents: [{ ...agent, revision: "two" }] } });
  assert.equal(settings(), undefined);
});

test("failed endpoint refreshes show safe guidance and recover without replay", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let token: string | undefined = "original";
  const endpoint = t.mock.fn(async () => {
    if (!token) throw new Error("Incompatible server with private-test-token");
    return { url: "mock", token };
  });
  const { remote } = platform(endpoint);
  const localStorage = storage();
  localStorage.setItem("tuki.selectedThread", "other-tab");
  setWindow({ tuki: { remote }, localStorage });
  const start = remote.start();
  await tick();
  const first = currentSocket();
  const view = { selected: "id", chat: {}, outbox: { queue: [], images: [] } };
  first.open();
  assert.equal(first.sent[0]!.selected, null);
  first.receive({ view: { ...view, builtinProviders: [] } });
  await start;
  first.receive({ view: { selected: "id" } });
  assert.deepEqual(useAgents.getState().all, []);
  const installed = { id: "registry-example", name: "Example", version: "1", enabled: true };
  setInstalled(localHost, [installed]);
  assert.deepEqual(useAgents.getState().all, [installed]);
  first.receive({ view: { selected: "id", agents: [] } });
  assert.deepEqual(useAgents.getState().all, []);
  const answer = remote.request({
    type: "answerSecret",
    requestId: "key",
    threadId: "id",
    value: "one-shot-test",
  });
  token = undefined;
  first.close();
  await assert.rejects(answer, /Disconnected/);
  const delays = [250, 500, 1000, 2000, 4000, 5000];
  for (const [index, delay] of delays.entries()) {
    t.mock.timers.tick(delay);
    await tick();
    assert.equal(endpoint.mock.callCount(), index + 2);
    assert.equal(currentSocket(), first);
    assert.equal(useChats.getState().disconnected, true);
    const message = useChats.getState().error;
    assert.ok(message);
    assert.match(message, /compatible Tuki server/);
    assert.doesNotMatch(message, /private-test-token/);
  }
  token = "replacement";
  t.mock.timers.tick(5000);
  await tick();
  const again = currentSocket();
  assert.notEqual(again, first);
  again.open();
  assert.equal(useChats.getState().disconnected, true);
  again.receive({ view });
  // A server without the optional list restores the bundled defaults.
  assert.deepEqual(
    useAgents.getState().all.map((a) => a.id),
    ["claude", "codex"],
  );
  assert.deepEqual(again.sent, [{ token: "replacement", watching: null, selected: "id" }]);
  assert.equal(localStorage.getItem("tuki.selectedThread"), "other-tab");
  assert.equal(useChats.getState().disconnected, false);
  assert.equal(useChats.getState().error, undefined);
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(endpoint.mock.callCount(), delays.length + 2);
});

test("Home keeps automated checkouts without receiving private definitions", async () => {
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const ws = currentSocket();
  const main = { id: "p", name: "Notes", root: "/notes", primary: true, kind: "external" };
  const checkout = { ...main, root: "/review", primary: false, kind: "worktree" };
  ws.open();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { workspace: main.root, draft: "" } },
      projectFolders: [main, checkout],
      automatedWorktrees: [checkout.root],
      chat: { permissions: [] },
      outbox: { images: [], queue: [] },
    },
  });
  await start;
  const choices = () => projectChoices(useChats.getState());
  assert.deepEqual(choices(), [main.root, checkout.root]);
  ws.receive({ view: { selected: "id", projects: [main.root, checkout.root] } });
  assert.deepEqual(choices(), [main.root, checkout.root]);
  ws.receive({ view: { selected: "id", automatedWorktrees: [] } });
  assert.deepEqual(choices(), [main.root]);
});

test("project folders replace scratch membership on promotion and context edits never replay", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const ws = currentSocket();
  const folder = {
    id: null,
    name: "No Project",
    kind: "scratch",
    root: "/scratch/chat",
    primary: false,
  };
  const view = {
    selected: "id",
    threads: { id: { workspace: folder.root, draft: "" } },
    projects: [folder.root],
    projectFolders: [folder],
    chat: { permissions: [] },
    outbox: { images: [], queue: [] },
  };
  ws.open();
  ws.receive({ view });
  await start;
  assert.deepEqual(useChats.getState().projects, []);
  const promoted = { ...folder, id: "project", name: "Notes", kind: "managed", primary: true };
  ws.receive({ view: { selected: "id", projectFolders: [promoted] } });
  assert.deepEqual(useChats.getState().projects, [folder.root]);
  assert.deepEqual(useChats.getState().projectFolders, [promoted]);
  const commands: WorkspaceCommand[] = [
    { type: "createProject", name: "Examples", git: false },
    { type: "newScratch", provider: null, draft: "" },
    { type: "promoteScratch", threadId: "id", name: "Notes" },
    { type: "linkFolder", threadId: "id", projectId: promoted.id, root: "/other" },
    {
      type: "saveProjectContext",
      threadId: "id",
      projectId: promoted.id,
      revision: "r1",
      instructions: "Review",
      memory: "Local",
      notes: "Private",
    },
  ];
  const jobs = commands.map((command) => remote.request(command));
  assert.deepEqual(
    ws.sent.slice(1).map((packet) => packet.command),
    commands,
  );
  ws.close();
  await Promise.all(jobs.map((job) => assert.rejects(job, /Disconnected/)));
  t.mock.timers.tick(500);
  await tick();
  const again = currentSocket();
  again.open();
  again.receive({ view });
  assert.deepEqual(useChats.getState().projectFolders, [folder]);
  assert.deepEqual(useChats.getState().projects, []);
  assert.equal(again.sent.length, 1);
  assert.ok(!JSON.stringify(again.sent).includes("Private"));
});

test("disconnect clears credential input and never resends a credential", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const snapshot = {
    selected: "id",
    threads: { id: { draft: "unrelated" } },
    chat: {
      permissions: [],
      secretRequest: { requestId: "key" },
      workspaceTools: { revision: "old", enabled: true },
      pendingWorkspaceTools: { revision: "initial", enabled: true },
    },
    entries: { length: 0, changed: [] },
    outbox: { images: [], queue: [] },
  };
  const ws = currentSocket();
  ws.open();
  ws.receive({ view: snapshot });
  await start;
  assert.equal(displayedChat().secretRequest?.requestId, "key");
  const answer = remote.request({
    type: "answerSecret",
    requestId: "key",
    threadId: "id",
    value: "one-shot-test",
  });
  const preview = remote.request({
    type: "readContext",
    threadId: "id",
    provider: "codex",
    id: "old-preview",
  });
  ws.close();
  await Promise.all([
    assert.rejects(answer, /Disconnected/),
    assert.rejects(preview, /Disconnected/),
  ]);
  assert.equal(useChats.getState().disconnected, true);
  assert.equal(displayedChat().secretRequest, undefined);
  assert.equal(displayedChat().workspaceTools, undefined);
  assert.equal(displayedChat().pendingWorkspaceTools, undefined);
  assert.equal(displayedThread().draft, "unrelated");
  t.mock.timers.tick(500);
  await tick();
  const again = currentSocket();
  again.open();
  again.receive({ view: snapshot });
  assert.equal(useChats.getState().disconnected, false);
  assert.equal(again.sent.length, 1);
  assert.equal(JSON.stringify(again.sent).includes("one-shot-test"), false);
});
test("local web suggests a fresh link only after repeated failures and recovers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const snapshot = {
    selected: "id",
    threads: { id: { draft: "" } },
    chat: {},
    entries: { length: 0, changed: [] },
    outbox: { images: [], queue: [] },
  };
  currentSocket().open();
  currentSocket().receive({ view: snapshot });
  await start;
  for (const delay of [250, 500, 1000, 2000]) {
    const socket = currentSocket();
    socket.close();
    assert.equal(useChats.getState().error?.includes("fresh link"), delay === 2000);
    t.mock.timers.tick(delay);
    await tick();
    assert.notEqual(currentSocket(), socket);
  }
  currentSocket().open();
  currentSocket().receive({ view: snapshot });
  assert.equal(useChats.getState().error, undefined);
  assert.equal(useChats.getState().disconnected, false);
});

test("desktop dictation requires a native recognizer", () => {
  const endpoint = async () => ({ url: "mock", token: "test" });
  const silent = platform(endpoint, {} as Native);
  assert.ok(!silent.capabilities.dictation);
  const dictation = { local: true, start: async () => "", cancel: () => {} };
  const speaking = platform(endpoint, { dictation } as Native);
  assert.equal(speaking.capabilities.dictation, true);
  assert.equal(speaking.dictation, dictation);
});

test("only well-formed frames from the current browser socket reach the watched tab in order", async () => {
  let retry: (() => void) | undefined;
  setWindow({
    tuki: { browser: { endpoint: async () => "mock" } },
    setTimeout: (fn) => (retry = fn),
  });
  const client = new BrowserClient();
  const images: Blob[] = [];
  const stop = client.watch("tab", ({ image }) => images.push(image));
  await tick();
  const old = currentSocket();
  old.open();
  const packet = (header: string, byte = 1) => {
    const json = new TextEncoder().encode(header);
    return Uint8Array.of(0, json.length, ...json, byte).buffer;
  };
  const good = (byte: number) => packet('{"id":"tab","width":800,"height":400}', byte);
  assert.equal(old.binaryType, "arraybuffer");
  old.onmessage({ data: good(1) });
  old.close();
  retry!();
  await tick();
  const next = currentSocket();
  next.open();
  old.onmessage({ data: good(2) });
  for (const data of [
    new ArrayBuffer(1),
    Uint8Array.of(0, 99, 1).buffer,
    good(3).slice(0, -1),
    packet("{"),
    packet("null"),
    packet('{"id":"tab","width":"800","height":10}'),
    packet('{"id":"tab","width":0,"height":10}'),
    packet('{"id":"other","width":1,"height":2}'),
    good(4),
    good(5),
  ])
    next.onmessage({ data });
  assert.equal(images.length, 3);
  assert.deepEqual(await Promise.all(images.map(async (image) => [...(await image.bytes())])), [
    [1],
    [4],
    [5],
  ]);
  stop();
});

test("closing a browser tab selects a neighbour or its surviving opener in this viewer", async () => {
  setWindow({ tuki: { browser: { endpoint: async () => "mock" } } });
  const client = new BrowserClient();
  const stop = client.onChange(() => {});
  await tick();
  const socket = currentSocket();
  socket.open();
  function show(ids: string, expected: string | null) {
    socket.receive({
      type: "state",
      state: { host: "headless", activeId: ids[0] ?? null, tabs: [...ids].map((id) => ({ id })) },
    });
    assert.equal(client.state?.activeId, expected);
  }
  show("abcd", "a");
  client.select("b");
  show("acd", "c");
  client.select("d");
  show("ac", "c");
  show("acx", "c");
  socket.receive({ type: "popup", opener: "c", tab: "short" });
  show("acx", "c");
  socket.receive({ type: "popup", opener: "c", tab: "p" });
  show("acxp", "p");
  show("acx", "c");
  socket.receive({ type: "popup", opener: "c", tab: "q" });
  show("acxq", "q");
  show("axq", "q");
  show("ax", "x");
  show("x", "x");
  show("", null);
  show("a", null);
  stop();
});

test("a late open reply cannot reveal a page that already closed", async () => {
  setWindow({ tuki: { browser: { endpoint: async () => "mock" } } });
  const client = new BrowserClient();
  const shown: string[] = [];
  const stop = client.onShow((id) => shown.push(id));
  await tick();
  const socket = currentSocket();
  socket.open();
  const publish = (...ids: string[]) =>
    socket.receive({
      type: "state",
      state: { host: "headless", activeId: "first", tabs: ids.map((id) => ({ id })) },
    });
  publish("first");
  const opening = client.open();
  publish("first", "second");
  publish("first");
  socket.receive({ type: "reply", id: socket.last.id, value: "second" });
  await opening;
  assert.deepEqual(shown, []);
  assert.equal(client.pendingPage, undefined);
  assert.equal(client.focusNewAddress("second"), false);
  assert.equal(client.state?.activeId, "first");

  // A reply before the first snapshot of a new page is still valid.
  const next = client.open();
  socket.receive({ type: "reply", id: socket.last.id, value: "third" });
  await next;
  assert.deepEqual(shown, ["third"]);
  assert.equal(client.pendingPage, "third");
  assert.equal(client.mountedPage, undefined);
  const unmount = client.onChange(() => {});
  assert.equal(client.mountedPage, "first");
  publish("first", "third");
  assert.equal(client.state?.activeId, "third");
  assert.equal(client.mountedPage, "third");
  unmount();
  assert.equal(client.mountedPage, undefined);
  stop();
});

test("native registration cannot consume a pending page before its first tab list", async () => {
  setWindow({
    tuki: { browser: { endpoint: async () => "mock", nativeKey: async () => "fixture" } },
  });
  const client = new BrowserClient();
  const stop = client.onChange(() => {});
  await tick();
  const socket = currentSocket();
  socket.open();
  const state = { host: "desktop", activeId: "old", tabs: [{ id: "old" }] };
  socket.receive({ type: "state", state });
  await tick();
  const registration = socket.last.id;
  const opening = client.open();
  socket.receive({ type: "reply", id: socket.last.id, value: "new" });
  await opening;
  const lists: string[][] = [];
  const unsubscribe = client.onList(() => lists.push(client.state!.tabs.map((tab) => tab.id)));
  socket.receive({ type: "reply", id: registration });
  await tick();
  assert.equal(client.state?.awaitingNative, false);
  assert.deepEqual(lists, []);
  assert.equal(client.pendingPage, "new");
  socket.receive({ type: "state", state: { ...state, tabs: [...state.tabs, { id: "new" }] } });
  assert.deepEqual(lists, [["old", "new"]]);
  assert.equal(client.state?.activeId, "new");
  unsubscribe();
  stop();
});

test("desktop pages wait for this socket's registration and keep the latest selection", async () => {
  let retry: (() => void) | undefined;
  setWindow({
    tuki: { browser: { endpoint: async () => "mock", nativeKey: async () => "fixture" } },
    setTimeout: (fn) => (retry = fn),
  });
  const client = new BrowserClient();
  const stop = client.onChange(() => {});
  const progress: (string | undefined)[] = [];
  const stopProgress = client.onStartup(() => progress.push(client.startup()));
  const state = { host: "desktop", activeId: "parent", tabs: [{ id: "parent" }, { id: "other" }] };
  async function connectViewer() {
    await tick();
    const socket = currentSocket();
    socket.open();
    socket.receive({ type: "state", state });
    await tick();
    assert.equal(socket.last.command?.type, "nativeViewer");
    assert.ok(socket.last.id);
    assert.equal(client.state?.awaitingNative, true);
    return socket;
  }
  const denied = await connectViewer();
  denied.receive({ type: "reply", id: denied.last.id, error: "Invalid native viewer" });
  await tick();
  assert.equal(denied.readyState, 3);
  assert.ok(retry);
  retry();
  const live = await connectViewer();
  client.select("other");
  live.receive({ type: "state", state });
  assert.equal(live.sent.length, 1);
  assert.equal(client.state?.awaitingNative, true);
  live.receive({ type: "reply", id: live.last.id });
  await tick();
  assert.equal(client.state?.awaitingNative, false);
  assert.equal(client.state?.activeId, "other");
  live.receive({ type: "popup", opener: "parent", tab: "child" });
  live.receive({ type: "state", state: { ...state, tabs: [...state.tabs, { id: "child" }] } });
  assert.equal(client.state?.activeId, "other");
  live.close();
  assert.equal(client.state?.awaitingNative, true);
  retry();
  await tick();
  const streamed = currentSocket();
  streamed.open();
  assert.deepEqual(progress, [], "native registration must not publish download progress");
  const startup = "Downloading browser… 5 of 126 MiB";
  streamed.receive({ type: "state", state: { ...state, host: "headless", startup } });
  await tick();
  assert.equal(streamed.sent.length, 0);
  assert.equal(client.state?.awaitingNative, false);
  assert.deepEqual(progress, [startup]);
  streamed.close();
  assert.deepEqual(progress, [startup, undefined]);
  stopProgress();
  stop();
});

test("preview reuse is private to the viewer and expires when the shared tab closes", async (t) => {
  setWindow({ tuki: { browser: { endpoint: async () => "mock" } } });
  const client = new BrowserClient();
  const html = "<p>Flowers</p>";
  const project = { threadId: "garden", root: "/garden" };
  const render = () => client.preview("garden", html, "index.html", project);
  const count = sockets.length;
  const first = render();
  const concurrent = render();
  await t.waitFor(() => assert.equal(sockets.length, count + 1));
  const ws = currentSocket();
  ws.open();
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.last.command?.type, "render");
  const tab = { id: "mine", kind: "html", agentOwned: false };
  const other = { id: "theirs", kind: "html", agentOwned: true };
  const publish = (tabs: (typeof tab)[]) =>
    ws.receive({ type: "state", state: { tabs, activeId: other.id } });
  publish([tab, other]);
  ws.receive({ type: "reply", id: ws.last.id, value: tab.id });
  assert.equal(await first, tab.id);
  assert.equal(await concurrent, tab.id);
  assert.deepEqual(client.projectFor(tab.id), project);
  assert.equal(client.projectFor(other.id), undefined);
  const changed = client.preview("garden", "<p>Herbs</p>", "index.html");
  await t.waitFor(() => assert.equal(ws.sent.length, 2));
  const second = { ...tab, id: "herbs" };
  publish([tab, second, other]);
  ws.receive({ type: "reply", id: ws.last.id, value: second.id });
  assert.equal(await changed, second.id);
  client.select(other.id);
  assert.equal(await render(), tab.id);
  assert.equal(client.state?.activeId, tab.id);
  assert.equal(ws.sent.length, 2);
  client.session = {
    before: {
      id: tab.id,
      data: "private",
      view: "one",
      width: 20,
      height: 30,
      url: "",
      phone: false,
    },
  };
  publish([other]);
  assert.equal(client.session.before, undefined);
  assert.equal(client.projectFor(tab.id), undefined);
  const next = render();
  await t.waitFor(() => assert.equal(ws.sent.length, 3));
  assert.equal(ws.last.command?.type, "render");
  ws.receive({ type: "reply", id: ws.last.id, error: "full" });
  await assert.rejects(next, /full/);
  const retry = render();
  await t.waitFor(() => assert.equal(ws.sent.length, 4));
  ws.receive({ type: "reply", id: ws.last.id, value: "new" });
  assert.equal(await retry, "new");
});

test("a rejected browser request cannot execute on reconnect", async () => {
  let retry: (() => void) | undefined;
  setWindow({
    tuki: { browser: { endpoint: async () => "mock" } },
    setTimeout: (fn) => (retry = fn),
  });
  const result = browser.open("https://example.invalid");
  await tick();
  const progress: (string | undefined)[] = [];
  const stopProgress = browser.onStartup(() => progress.push(browser.startup()));
  const downloading = {
    type: "state",
    state: { tabs: [], startup: "Downloading browser… 5 of 126 MiB" },
  };
  currentSocket().receive(downloading);
  currentSocket().receive(downloading);
  currentSocket().close();
  await assert.rejects(result, /disconnected/);
  assert.deepEqual(progress, [downloading.state.startup, undefined]);
  stopProgress();
  const unwatch = browser.watch("old", () => {});
  unwatch();
  const stop = browser.watch("current", () => {});
  assert.ok(retry);
  retry();
  await tick();
  const reopened = currentSocket();
  reopened.open();
  assert.deepEqual(reopened.sent, [{ id: 0, command: { type: "watch", id: "current" } }]);
  stop();
  let shows = 0;
  const unsubscribe = browser.onShow(() => shows++);
  reopened.receive({ type: "state", state: { tabs: [] } });
  for (const agentOwned of [false, true]) {
    const id = agentOwned ? "agent" : "other";
    reopened.receive({ type: "state", state: { activeId: id, tabs: [{ id, agentOwned }] } });
    assert.equal(browser.state?.activeId, id);
    assert.equal(shows, 0, "shared tabs must not open this viewer's panel");
  }
  const denied = browser.open();
  reopened.receive({ type: "reply", id: reopened.last.id, error: "denied" });
  await assert.rejects(denied, /denied/);
  assert.equal(shows, 0);
  const opened = browser.open();
  reopened.receive({ type: "reply", id: reopened.last.id, value: "new" });
  assert.equal(await opened, "new");
  assert.equal(shows, 1);
  const rendered = browser.render("<p>Example</p>");
  reopened.receive({ type: "reply", id: reopened.last.id, value: "html" });
  assert.equal(await rendered, "html");
  assert.equal(shows, 2);
  unsubscribe();
});
test("a pending edit stays user-authored across a stale suggestion and reconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setWindow({ tuki: platform(async () => ({ url: "mock", token: "test" })) });
  const start = window.tuki.remote.start();
  const view = {
    selected: "id",
    threads: { id: { id: "id", draft: "/side Another choice" } },
    chat: { suggestedDraftId: "selection" },
    outbox: { images: [], queue: [] },
    entries: { length: 0, changed: [] },
  };
  await tick();
  const ws = currentSocket();
  ws.open();
  ws.receive({ view });
  await start;
  assert.equal(displayedChat().suggestedDraftId, "selection");
  setDraft("id", view.threads.id.draft);
  ws.receive({ view });
  assert.equal(displayedChat().suggestedDraftId, "selection");
  const draft = "/btw A separate question";
  const checkEdit = () => {
    assert.equal(displayedThread().draft, draft);
    assert.ok(!displayedChat().suggestedDraftId);
  };
  setDraft("id", draft);
  checkEdit();
  ws.receive({ view });
  checkEdit();
  ws.close();
  t.mock.timers.tick(500);
  await tick();
  const reopened = currentSocket();
  reopened.open();
  reopened.receive({ view });
  checkEdit();
  const save = reopened.last;
  assert.deepEqual(save.command?.action, { type: "setDraft", draftRevision: 0, draft });
  reopened.receive({ id: save.id, value: null });
  await tick();
  reopened.receive({ view });
  assert.equal(displayedChat().suggestedDraftId, "selection");
});

test("text typed before a new thread opens follows it only from a discarded composer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setWindow({ tuki: platform(async () => ({ url: "mock", token: "test" })) });
  const start = window.tuki.remote.start();
  await tick();
  const ws = currentSocket();
  const open = (selected: string, threads: object) =>
    ws.receive({
      view: {
        selected,
        threads,
        chat: {},
        outbox: { images: [], queue: [] },
        entries: { length: 0, changed: [] },
      },
    });
  const draft = (id: string) => useChats.getState().threads[id]?.draft;
  const saves = () => ws.sent.filter((p) => p.command?.action?.type === "setDraft");
  ws.open();
  open("first", { first: { id: "first", draft: "", transient: true } });
  await start;

  void connect("first");
  await tick();
  const starting = ws.last;
  assert.equal(starting.command?.action?.type, "connect");
  setDraft("first", "Lake");
  t.mock.timers.tick(200);
  const late = ws.last;
  open("second", { first: null, second: { id: "second", draft: "", transient: true } });
  assert.equal(draft("second"), "Lake", "Keep text typed while the new thread was opening");
  ws.receive({ id: late.id, error: "Unknown thread" });
  ws.receive({ id: starting.id, error: "Unknown thread" });
  await tick();
  assert.equal(useChats.getState().error, undefined, "The discarded composer has no edit to save");
  t.mock.timers.tick(200);
  assert.equal(saves().length, 2);
  ws.receive({ id: ws.last.id, value: null });
  await tick();

  // A saved thread keeps its own text, and an existing conversation never receives it.
  open("second", { second: { id: "second", draft: "Lake" } });
  setDraft("second", "Lake trail");
  open("third", { third: { id: "third", draft: "", transient: true } });
  assert.equal(draft("second"), "Lake trail");
  assert.equal(draft("third"), "");
  setDraft("third", "River");
  assert.equal(useChats.getState().error, undefined);
  open("second", { third: null });
  assert.equal(draft("second"), "Lake trail");
  assert.match(String(useChats.getState().error), /closed before your text was saved/);
  t.mock.timers.tick(200);
  ws.receive({ id: ws.last.id, error: "Cannot save" });
  await tick();
  assert.match(String(useChats.getState().error), /Cannot save/);
  void connect("second");
  assert.equal(ws.last.command?.action?.type, "setDraft");
  ws.receive({ id: ws.last.id, value: null });
  await tick();
  assert.equal(ws.last.command?.action?.type, "connect");
  ws.receive({ id: ws.last.id, error: "Cannot start" });
  await tick();
  assert.match(String(useChats.getState().error), /Cannot start/);

  // Another viewer can close a side chat during an edit.
  useChats.setState({ error: undefined });
  open("second", { side: { id: "side", draft: "" } });
  setDraft("side", "Meadow");
  open("second", { side: null });
  assert.match(String(useChats.getState().error), /closed before your text was saved/);
  assert.equal(draft("second"), "Lake trail");
});

test("text in a composer discarded while offline moves to the replacement or is reported", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const replacement of [
    { id: "next", draft: "", transient: true },
    { id: "next", draft: "Kept" },
  ]) {
    setWindow({ tuki: platform(async () => ({ url: "mock", token: "test" })) });
    const start = window.tuki.remote.start();
    const open = (thread: { id: string }) => {
      currentSocket().open();
      currentSocket().receive({
        view: {
          selected: thread.id,
          threads: { [thread.id]: thread },
          chat: {},
          outbox: { images: [], queue: [] },
          entries: { length: 0, changed: [] },
        },
      });
    };
    await tick();
    open({ id: "first", draft: "", transient: true } as { id: string });
    await start;
    setDraft("first", "Lake");
    currentSocket().close();
    t.mock.timers.tick(500);
    await tick();
    open(replacement);
    const { threads, error } = useChats.getState();
    if (replacement.transient) {
      assert.equal(threads.next?.draft, "Lake");
      assert.equal(error, undefined);
    } else {
      assert.equal(threads.next?.draft, "Kept");
      assert.match(String(error), /closed before your text was saved/);
    }
    currentSocket().close();
  }
});

test("hiding a project holds unsaved text for the original thread across reconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setWindow({ tuki: platform(async () => ({ url: "mock", token: "test" })) });
  const start = window.tuki.remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  const threads = { id: { id: "id", draft: "saved" } };
  const chat = { chat: {}, outbox: { images: [], queue: [] } };
  ws.receive({ view: { selected: "id", threads, ...chat } });
  await start;
  setDraft("id", "still typing");
  const other = { other: { id: "other", draft: "", transient: true } };
  const hidden = { selected: "other", hiddenThreadIds: ["id"], ...chat };
  ws.receive({ view: { ...hidden, threads: { id: null, ...other } } });
  assert.equal(useChats.getState().threads.other?.draft, "");
  assert.match(useChats.getState().error ?? "", /Reopen the removed project/);
  t.mock.timers.tick(250);
  assert.equal(ws.sent.length, 1);
  ws.close();
  t.mock.timers.tick(500);
  await tick();
  const again = currentSocket();
  again.open();
  again.receive({ view: { ...hidden, threads: other } });
  assert.equal(again.sent.length, 1);
  again.receive({ view: { selected: "id", threads, hiddenThreadIds: [], ...chat } });
  assert.equal(displayedThread().draft, "still typing");
  assert.equal(useChats.getState().error, undefined);
  assert.equal(again.last.command?.threadId, "id");
  assert.equal(again.last.command?.action?.draft, "still typing");
  again.receive({ id: again.last.id, value: null });
  await tick();
});

test("a draft save clears only its own warning after the latest edit is safe", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", draft: "" }, other: { id: "other", draft: "" } },
      chat: {},
      outbox: { images: [], queue: [] },
      entries: { length: 0, changed: [] },
    },
  });
  await start;
  function save(thread: string, value: string) {
    remote.setDraft(thread, value);
    t.mock.timers.tick(200);
    assert.equal(ws.last.command?.action?.draft, value);
    return ws.last.id;
  }
  const warning =
    "Could not save your draft. Keep this window open and edit the draft to try again.";
  const first = save("id", "first");
  const preparing = connect("id");
  assert.equal(ws.last.id, first, "A second write during startup could hide the save failure");
  ws.receive({ id: first, error: warning });
  await preparing;
  assert.equal(ws.last.id, first, "Do not start a session after the save failed");
  await tick();
  assert.equal(useChats.getState().error, warning);
  ws.receive({ id: save("other", "second"), value: null });
  const retry = ws.sent.at(-2)!;
  assert.equal(retry.command?.action?.draft, "first");
  ws.receive({ id: retry.id, error: warning });
  await tick();
  assert.equal(useChats.getState().error, warning);
  const old = save("id", "third");
  remote.setDraft("id", "fourth");
  t.mock.timers.tick(200);
  assert.equal(ws.last.id, old);
  ws.receive({ id: old, value: null });
  await tick();
  assert.equal(useChats.getState().error, warning);
  assert.equal(ws.last.command?.action?.draft, "fourth");
  ws.receive({ id: ws.last.id, value: null });
  await tick();
  assert.equal(useChats.getState().error, undefined);
  ws.receive({ id: save("id", "fifth"), error: warning });
  await tick();
  localHost.report("An unrelated failure");
  ws.receive({ id: save("id", "sixth"), value: null });
  await tick();
  assert.equal(useChats.getState().error, "An unrelated failure");
});

test("offline edits survive a failed send and reconnect without resubmitting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setWindow({ tuki: platform(async () => ({ url: "mock", token: "test" })) });
  const start = window.tuki.remote.start();
  const snapshot = () => {
    const ws = currentSocket();
    ws.open();
    ws.receive({
      view: {
        selected: "id",
        threads: { id: { id: "id", draft: "saved" } },
        chat: {},
        outbox: { images: [], queue: [] },
        entries: { length: 0, changed: [] },
      },
    });
  };
  await tick();
  snapshot();
  await start;
  currentSocket().close();
  setDraft("id", "offline");
  await submit(displayedThread(), "offline");
  t.mock.timers.tick(500);
  await tick();
  snapshot();
  await tick();
  assert.equal(displayedThread().draft, "offline");
  const ws = currentSocket();
  assert.equal(
    ws.sent.some((p) => p.command?.action?.type === "submit"),
    false,
  );
  const saving = ws.last;
  assert.equal(saving.command?.action?.draft, "offline");
  setDraft("id", "later");
  setDraft("id", "latest");
  ws.receive({ id: saving.id, value: null });
  await tick();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", draft: "offline", draftRevision: 1, handoffPosition: 4 } },
    },
  });
  assert.equal(displayedThread().draft, "latest");
  t.mock.timers.tick(200);
  const sent = ws.sent.filter((p) => p.command?.action?.type === "setDraft");
  assert.deepEqual(
    sent.map((p) => p.command?.action?.draft),
    ["offline", "latest"],
  );
  ws.receive({ id: sent[1]!.id, value: null });
  await tick();
  const shown = displayedThread();
  // A switch can arrive after rendering, before the old composer sends.
  ws.receive({ view: { selected: "id", threads: { id: { ...shown, handoffPosition: 8 } } } });
  const result = submit(shown, "latest");
  assert.equal(ws.last.command?.handoffPosition, 4);
  assert.equal(displayedThread().handoffPosition, 8);
  ws.receive({ id: ws.last.id, error: "Rejected" });
  await result;
  assert.equal(displayedThread().draft, "latest");
  // A new action by ID uses the current agent, unlike the delayed submit.
  const stopping = chatActions(localHost).stop("id");
  assert.deepEqual(ws.last.command, {
    type: "thread",
    threadId: "id",
    handoffPosition: 8,
    action: { type: "stop" },
  });
  ws.receive({ id: ws.last.id, value: null });
  await stopping;
});

test("a lost draft receipt cannot replay typing over saved plan feedback", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const snapshot = async (draft: string) => {
    await tick();
    const ws = currentSocket();
    ws.open();
    ws.receive({
      view: {
        selected: "id",
        threads: { id: { id: "id", draft } },
        chat: {},
        outbox: { images: [], queue: [] },
        entries: { length: 0, changed: [] },
      },
    });
    return ws;
  };
  const start = remote.start();
  const first = await snapshot("");
  await start;
  const draft = "Local edit";
  const comments = [
    {
      id: crypto.randomUUID(),
      revision: 0,
      source: { type: "reviewed" as const },
      feedback: "Review this.",
    },
  ];
  const send = () =>
    remote.request({
      type: "thread",
      threadId: "id",
      action: { type: "appendPlanComments", draft, comments },
    });
  const append = async () => {
    await remote.syncDraft("id");
    return send();
  };
  setDraft("id", draft);
  await assert.rejects(send(), /Check your draft/);
  await assert.rejects(
    remote.request({
      type: "thread",
      threadId: "id",
      action: {
        type: "appendBrowserFeedback",
        draft,
        draftGeneration: 0,
        attachmentIds: [],
        expectedProvider: "demo",
        feedback: "Adjust the button.",
        images: [{ mimeType: "image/png", data: "AA==" }],
      },
    }),
    /Check your draft/,
  );
  const interrupted = append();
  assert.equal(first.last.command?.action?.type, "setDraft", "wait for typing before appending");
  first.close();
  await assert.rejects(interrupted);
  t.mock.timers.tick(500);
  const retry = await snapshot(draft);
  const save = append();
  assert.equal(retry.last.command?.action?.type, "setDraft");
  retry.receive({ id: retry.last.id, value: null });
  await tick();
  assert.deepEqual(retry.last.command?.action, { type: "appendPlanComments", draft, comments });
  retry.close();
  await assert.rejects(save, /Disconnected/);
  t.mock.timers.tick(500);
  const saved = draft + "\n\nReview this.";
  const restored = await snapshot(saved);
  assert.equal(displayedThread().draft, saved);
  assert.equal(restored.sent.length, 1, "reconnect sends only the greeting");

  setDraft("id", draft);
  const superseded = append();
  setDraft("id", "Newer text");
  restored.receive({ id: restored.last.id, value: null });
  await assert.rejects(superseded, { message: "Check your draft and try again." });
  assert.equal(displayedThread().draft, "Newer text");
  assert.equal(restored.last.command?.action?.type, "setDraft");
});

test("offline draft edits retain live file positions and never restore removed attachments", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setWindow({ tuki: platform(async () => ({ url: "mock", token: "test" })) });
  const start = window.tuki.remote.start();
  const snapshot = (other: string) => {
    const ws = currentSocket();
    ws.open();
    const draftFiles = [
      { id: "kept", at: 0 },
      { id: other, at: 4 },
    ];
    ws.receive({
      view: {
        selected: "id",
        threads: { id: { id: "id", draft: "and then", draftFiles } },
        chat: {},
        entries: { length: 0, changed: [] },
        outbox: {
          images: draftFiles.map(({ id }) => ({ id, mimeType: "image/png", data: "QUJD" })),
          queue: [],
        },
      },
    });
  };
  await tick();
  snapshot("removed");
  await start;
  currentSocket().close();
  const draft = "first and then";
  setDraft("id", draft, [
    { id: "kept", at: 6 },
    { id: "removed", at: 10 },
  ]);
  t.mock.timers.tick(500);
  await tick();
  snapshot("added");
  await tick();
  const draftFiles = [
    { id: "kept", at: 6 },
    { id: "added", at: 10 },
  ];
  assert.deepEqual(displayedThread().draftFiles, draftFiles);
  assert.deepEqual(currentSocket().last.command?.action, {
    type: "setDraft",
    draftRevision: 0,
    draft,
    draftFiles,
  });
  assert.deepEqual(
    displayedChat().images.map((image) => image.id),
    ["kept", "added"],
  );
});

test("workflow commands, queue actions, stash changes and shared attachments never replay on reconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const pending = remote.start();
  await tick();
  const view = {
    selected: "id",
    threads: { id: { draft: "unchanged" } },
    chat: { permissions: [] },
    entries: { length: 0, changed: [] },
    outbox: {
      queue: [{ id: "item", text: "original" }],
      stash: [{ id: "stash", text: "saved" }],
      images: [{ id: "file", data: "QQ==", mimeType: "text/plain" }],
    },
  };
  const socket = currentSocket();
  socket.open();
  socket.receive({ view });
  await pending;
  const send = (action: ThreadAction) => remote.request({ type: "thread", threadId: "id", action });
  const actions: ThreadAction[] = [
    {
      type: "sendAttachments",
      targetId: "other",
      targetProvider: "claude",
      targetHandoffPosition: 4,
      attachmentIds: ["file"],
      text: "send",
    },
    { type: "editQueued", id: "item", text: "edit", links: [] },
    { type: "removeQueued", id: "item" },
    { type: "stashPrompt", draft: "unchanged" },
    { type: "restoreStashedPrompt", id: "stash", draft: "" },
    { type: "deleteStashedPrompt", id: "stash" },
  ];
  const responses: Promise<unknown>[] = actions.map(send);
  assert.deepEqual(
    socket.sent.slice(1).map((packet) => packet.command?.action),
    actions,
  );
  const target = { id: "flow", root: "project", revision: "rev1" };
  responses.push(
    remote.request({ type: "runWorkflow", target }),
    remote.request({
      type: "answerWorkflow",
      target,
      runId: "before",
      stepId: "gate",
      approve: true,
    }),
    remote.request({ type: "cancelWorkflow", target, runId: "before" }),
    remote.request({ type: "setWorkflowEnabled", target, enabled: true }),
  );
  socket.close();
  await Promise.all(responses.map((result) => assert.rejects(result, ReplyLost)));
  await assert.rejects(
    send({ type: "moveQueued", order: ["item"], id: "item", beforeId: null }),
    (error: Error) => !(error instanceof ReplyLost) && /Disconnected/.test(error.message),
  );
  t.mock.timers.tick(500);
  await tick();
  const again = currentSocket();
  again.open();
  again.receive({ view });
  await tick();
  assert.equal(again.sent.length, 1);
  assert.deepEqual(displayedChat().queue, view.outbox.queue);
  assert.deepEqual(displayedChat().stash, view.outbox.stash);
  assert.deepEqual(displayedChat().images, view.outbox.images);
  assert.equal(displayedThread().draft, "unchanged");
});

test("an outdated host fails at startup without reconnecting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = platform(async () => ({ url: "mock", token: "test" }));
  const start = client.remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  socket.receive({ view: { selected: "id", chat: { images: [], queue: [] } } });
  await assert.rejects(start, /restart the Tuki host/);
  assert.equal(socket.readyState, 3);
  assert.equal(socket.onmessage, null);
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(currentSocket(), socket);
});

test("closing a linked viewer during endpoint lookup cancels startup and ignores a late failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail!: (error: Error) => void;
  const lookup = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const owner = createHost("", (): Platform => api);
  const api = platform(() => lookup, undefined, undefined, owner);
  setWindow({ tuki: api });
  const ended = t.mock.fn();
  const before = sockets.length;
  const link = owner.openLink!({ id: "studio", revision: "one" }, "id", ended);
  link.close();
  await assert.rejects(link.ready, /Closed linked host/);
  fail(new Error("offline"));
  await tick();
  t.mock.timers.tick(20000);
  await tick();
  assert.equal(sockets.length, before);
  assert.equal(ended.mock.callCount(), 0);
  assert.equal(link.host.chats.getState().error, undefined);
});

test("a closed link releases its page listener and ignores a failing reconnect lookup", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail!: (error: Error) => void;
  const retry = new Promise<never>((_, reject) => {
    fail = reject;
  });
  let attempts = 0;
  const owner = createHost("", (): Platform => api);
  const api = platform(
    async () => (++attempts === 1 ? { url: "mock", token: "test" } : retry),
    undefined,
    undefined,
    owner,
  );
  const page = new EventTarget();
  setWindow(Object.assign(page, { tuki: api }));
  const add = t.mock.method(page, "addEventListener");
  const remove = t.mock.method(page, "removeEventListener");
  const link = owner.openLink!({ id: "studio", revision: "one" }, "id", () =>
    assert.fail("unexpected revocation"),
  );
  await tick();
  const ws = currentSocket();
  ws.open();
  ws.receive({
    view: {
      selected: "id",
      chat: {},
      outbox: { images: [], queue: [] },
      remoteAccess: { id: "grant", host: "studio", workspace: true, terminal: false },
    },
  });
  await link.ready;
  assert.equal(add.mock.calls[0]?.arguments[0], "pagehide");
  ws.close();
  t.mock.timers.tick(250);
  await tick();
  assert.equal(attempts, 2);
  link.close();
  assert.deepEqual(remove.mock.calls[0]?.arguments, add.mock.calls[0]?.arguments);
  const state = link.host.chats.getState();
  fail(new Error("offline"));
  await tick();
  t.mock.timers.tick(20000);
  await tick();
  assert.equal(attempts, 2);
  assert.equal(link.host.chats.getState(), state);
});

test("desktop restart needs an acknowledged draft, idle work and a live connection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = t.mock.fn(async () => {});
  const native: Partial<Native> = { updates: { watch: () => () => {}, run } };
  const client = platform(async () => ({ url: "mock", token: "test" }), native as Native);
  setWindow({ tuki: client });
  const start = client.remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", busy: true } },
      outbox: { queue: [], images: [] },
      chat: {},
    },
  });
  await start;
  const restart = () => client.updates!.run("restart", "nightly");
  await assert.rejects(restart(), /Finish running/);
  ws.receive({
    view: {
      threads: { id: { id: "id", busy: false }, other: { id: "other", backgroundWork: true } },
    },
  });
  await assert.rejects(restart(), /Finish running/);
  for (const running of [true, false]) {
    ws.receive({
      view: { threads: { other: { id: "other", busy: false } }, jobs: [{ id: "job", running }] },
    });
    await assert.rejects(restart(), /project jobs/);
  }
  ws.receive({ view: { jobs: [] } });
  const pending = client.remote.request({ type: "ping" });
  await assert.rejects(restart(), /syncing/);
  ws.receive({ id: ws.last.id, value: null });
  await pending;
  const runAction = () =>
    client.remote.request({
      type: "projectActions",
      root: "sample",
      threadId: "id",
      operation: { type: "run", id: "build", revision: "one", terminalId: "task" },
    });
  const task = runAction();
  ws.receive({ id: ws.last.id, value: null });
  await task;
  await assert.rejects(restart(), /project jobs/);
  ws.receive({ terminal: "task", event: { exitCode: 0 } });
  const refused = runAction();
  ws.receive({ id: ws.last.id, error: "Busy" });
  await assert.rejects(refused, /Busy/);
  client.remote.setDraft("id", "first");
  const attempt = restart();
  const first = ws.last;
  assert.equal(first.command?.action?.draft, "first");
  client.remote.setDraft("id", "newer");
  ws.receive({ id: first.id, value: null });
  await assert.rejects(attempt, /syncing/);
  assert.equal(run.mock.callCount(), 0);
  const safe = restart();
  ws.receive({ id: ws.last.id, value: null });
  await safe;
  assert.equal(run.mock.callCount(), 1);
  client.remote.setDraft("id", "Local changes");
  ws.receive({
    view: { selected: "id", threads: { id: { id: "id", draft: "Other edit", draftRevision: 5 } } },
  });
  await assert.rejects(restart(), /syncing/);
  client.remote.dismissRecovered?.(
    localHost.chats.getState().recoveredDrafts!.find((copy) => copy.text === "Local changes")!.id,
  );
  await restart();
  assert.equal(run.mock.callCount(), 2);
  ws.close();
  await assert.rejects(restart(), /syncing/);
  assert.equal(run.mock.callCount(), 2);
});

test("backups wait for the edit present at the start and manual export refuses offline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const save = t.mock.fn(async () => "saved.tuki");
  const daily = t.mock.fn(async (enabled = true) => ({ enabled, directory: "copies" }));
  const restore = t.mock.fn(async (id: string) => "restored-" + id);
  const unexpected = () => assert.fail("Unexpected backup operation");
  const desktop: Partial<Native> = {
    backups: {
      export: save,
      daily,
      review: unexpected,
      restore,
      restored: unexpected,
      open: unexpected,
    },
  };
  const client = platform(async () => ({ url: "mock", token: "test" }), desktop as Native);
  assert.ok(client.backups);
  setWindow({ tuki: client });
  Object.assign(globalThis, { location: { protocol: "file:" } });
  const start = client.remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", draft: "" } },
      outbox: { queue: [], images: [] },
      chat: {},
    },
  });
  await start;
  assert.equal(ws.sent.length, 1, "transport startup alone must never initiate a desktop import");
  client.remote.setDraft("id", "first");
  const original = client.backups.export();
  const first = ws.last;
  assert.equal(first.command?.action?.draft, "first");
  client.remote.setDraft("id", "newer");
  ws.receive({ id: first.id, value: null });
  await assert.rejects(original, /Wait for your drafts/);
  assert.equal(save.mock.callCount(), 0);
  const current = client.backups.export();
  assert.equal(ws.last.command?.action?.draft, "newer");
  assert.equal(save.mock.callCount(), 0);
  ws.receive({ id: ws.last.id, value: null });
  assert.equal(await current, "saved.tuki");
  client.remote.setDraft("id", "daily edit");
  const before = ws.sent.length;
  assert.equal((await client.backups.daily(false)).enabled, false);
  assert.equal(ws.sent.length, before);
  const automatic = client.backups.daily();
  assert.equal(ws.last.command?.action?.draft, "daily edit");
  assert.equal(daily.mock.callCount(), 1);
  ws.receive({ id: ws.last.id, value: null });
  assert.equal((await automatic).enabled, true);
  assert.equal(daily.mock.callCount(), 2);
  assert.equal(restore.mock.callCount(), 0);
  assert.equal(await client.backups.restore("reviewed"), "restored-reviewed");
  assert.equal(restore.mock.callCount(), 1);
  for (const enabled of [undefined, true]) {
    client.remote.setDraft("id", "A");
    t.mock.timers.tick(200);
    const active = ws.last;
    client.remote.setDraft("id", "AB");
    const before = daily.mock.callCount();
    const backup = client.backups.daily(enabled);
    assert.equal(ws.last, active);
    if (enabled) client.remote.setDraft("id", "ABC");
    ws.receive({ id: active.id, value: null });
    await tick();
    assert.equal(ws.last.command?.action?.draft, enabled ? "ABC" : "AB");
    assert.equal(daily.mock.callCount(), before, "The daily backup must include the queued edit");
    client.remote.setDraft("id", "ABCD");
    ws.receive({ id: ws.last.id, value: null });
    await tick();
    assert.equal(ws.last.command?.action?.draft, "ABCD");
    assert.equal(daily.mock.callCount(), before + 1, "Later typing cannot hold the backup open");
    await backup;
    ws.receive({ id: ws.last.id, value: null });
    await tick();
  }
  ws.close();
  await assert.rejects(client.backups.export(), /Wait for your drafts/);
  assert.equal(save.mock.callCount(), 1);
  Reflect.deleteProperty(globalThis, "location");
});

test("reconnect restores only the current side tabs and independent transcript patches", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const remote = platform(async () => ({ url: "mock", token: "test" })).remote;
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const snapshot = (selected: string, text: string) => ({
    selected,
    chat: { permissions: [] },
    entries: { length: 1, changed: [[0, { threadId: selected, text }]] },
    outbox: { images: [], queue: [] },
  });
  const ws = currentSocket();
  ws.open();
  const main = snapshot("main", "Keep me");
  ws.receive({ view: main });
  await start;
  const watch = remote.request({ type: "watchThread", threadId: "side", otherThreadId: "second" });
  ws.receive({ id: ws.last.id, value: null });
  await watch;
  ws.receive({
    view: {
      selected: "main",
      side: snapshot("side", "First"),
      otherSide: snapshot("second", "Other"),
    },
  });
  ws.receive({
    view: {
      selected: "main",
      otherSide: { selected: "second" },
      side: {
        selected: "side",
        entries: { length: 1, changed: [[0, { threadId: "side", text: "Updated" }]] },
      },
    },
  });
  assert.equal(firstMessage("main"), "Keep me");
  assert.equal(firstMessage("side"), "Updated");
  assert.equal(firstMessage("second"), "Other");
  ws.close();
  t.mock.timers.tick(500);
  await tick();
  const again = currentSocket();
  again.open();
  assert.equal(again.sent[0]!.watching, "side");
  assert.equal(again.sent[0]!.alsoWatching, "second");
  // Close just the second chat while the server prepares the first snapshot.
  await assert.rejects(remote.request({ type: "watchThread", threadId: "side" }), /Disconnected/);
  again.receive({
    view: { ...main, side: snapshot("side", "Latest"), otherSide: snapshot("second", "Last") },
  });
  assert.equal(firstMessage("side"), "Latest");
  assert.equal(firstMessage("second"), "Last");
  assert.deepEqual(again.last.command, { type: "watchThread", threadId: "side" });
  again.receive({ id: again.last.id, value: null });
  again.receive({ view: { selected: "main", side: { selected: "side" } } });
  assert.deepEqual(Object.keys(useChats.getState().chats), ["main", "side"]);
  const close = remote.request({ type: "watchThread", threadId: null });
  assert.deepEqual(again.last.command, { type: "watchThread", threadId: null });
  again.receive({ id: again.last.id, value: null });
  await close;
  again.receive({ view: { selected: "main" } });
  assert.deepEqual(Object.keys(useChats.getState().chats), ["main"]);
  again.close();
  t.mock.timers.tick(500);
  await tick();
  const fresh = currentSocket();
  fresh.open();
  assert.equal(fresh.sent[0]?.watching, null);
  await assert.rejects(remote.request({ type: "watchThread", threadId: "new" }), /Disconnected/);
  fresh.receive({ view: main });
  assert.deepEqual(fresh.last.command, { type: "watchThread", threadId: "new" });
  fresh.close();
  await tick();
  assert.equal(useChats.getState().error, "Disconnected. Reconnecting to Tuki…");
  t.mock.timers.tick(250);
  await tick();
  const replacement = currentSocket();
  replacement.open();
  assert.equal(replacement.sent[0]?.watching, "new");
  replacement.receive({ view: main });
  assert.equal(replacement.sent.length, 1);
  assert.equal(useChats.getState().error, undefined);

  for (const superseded of [false, true]) {
    currentSocket().close();
    t.mock.timers.tick(250);
    await tick();
    const ws = currentSocket();
    ws.open();
    const threadId = superseded ? "side" : null;
    await assert.rejects(remote.request({ type: "watchThread", threadId }), /Disconnected/);
    ws.receive({ view: main });
    assert.deepEqual(ws.last.command, { type: "watchThread", threadId });
    const correction = ws.last.id;
    if (superseded) {
      for (const id of ["another", threadId]) {
        const next = remote.request({ type: "watchThread", threadId: id });
        ws.receive({ id: ws.last.id, value: null });
        await next;
      }
    }
    ws.receive({ id: correction, error: "Watch refused" });
    await tick();
    assert.equal(useChats.getState().error, superseded ? undefined : "Error: Watch refused");
  }
});

test("a replacement socket distinguishes empty errors from falsey replies and preserves future codes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const api = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: api });
  const start = api.remote.start();
  const view = { selected: "id", chat: {}, outbox: { images: [], queue: [] } };
  await tick();
  const first = currentSocket();
  first.open();
  first.receive({ view });
  await start;
  first.close();
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  next.open();
  next.receive({ view });
  const request = () => api.remote.request({ type: "ping" });
  const denied = request();
  next.receive({ id: next.last.id, error: "", code: "futureFailure" });
  await assert.rejects(denied, { message: "", code: "futureFailure" });
  const legacy = request();
  next.receive({ id: next.last.id, error: "" });
  await assert.rejects(legacy, { message: "" });
  for (const value of [false, 0, "", null]) {
    const pending = request();
    next.receive({ id: next.last.id, value });
    assert.equal(await pending, value);
  }
});

test("out-of-order replies keep false and null results separate from rejections", async () => {
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  socket.receive({ view: { selected: "id", chat: {}, outbox: { images: [], queue: [] } } });
  await start;
  const failure = remote.request({ type: "diffReviewers" });
  const id = socket.last.id;
  const imported = remote.request({ type: "imported", source: "fixture" });
  socket.receive({ id: socket.last.id, value: false });
  socket.receive({ id, error: "", code: "futureFailure" });
  await assert.rejects(failure, { message: "", code: "futureFailure" });
  assert.equal(await imported, false);
  const ping = remote.request({ type: "ping" });
  socket.receive({ id: socket.last.id, value: null });
  assert.equal(await ping, null);
});

test("lost trust and run requests are never replayed after reconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const remote = platform(async () => ({ url: "mock", token: "test" })).remote;
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const ws = currentSocket();
  const view = {
    selected: "id",
    chat: {},
    outbox: { images: [], queue: [] },
    entries: { length: 0, changed: [] },
  };
  ws.open();
  ws.receive({ view });
  await start;
  const jobs = [
    {
      id: "first",
      label: "Check",
      resource: "heavy",
      running: false,
      threadId: "id",
      workflowId: null,
    },
  ];
  ws.receive({ view: { selected: "id", jobs } });
  ws.receive({ view: { selected: "id" } });
  assert.deepEqual(useChats.getState().jobs, jobs);
  const project = { type: "projectActions", threadId: "id", root: "folder" } as const;
  const operations: ProjectActionCommand[] = [
    { type: "trust", id: "dev", revision: "one", trusted: true },
    { type: "run", id: "dev", revision: "two", terminalId: "test" },
  ];
  const results = operations.map((operation) => remote.request({ ...project, operation }));
  assert.deepEqual(
    ws.sent.slice(1).map((packet) => packet.command?.operation),
    operations,
  );
  ws.close();
  await Promise.all(results.map((promise) => assert.rejects(promise, /Disconnected/)));
  t.mock.timers.tick(500);
  await tick();
  const again = currentSocket();
  again.open();
  again.receive({ view });
  await tick();
  assert.equal(again.sent.length, 1);
  assert.deepEqual(useChats.getState().jobs, []);
});

test("a visible linked composer does not suppress home attention alerts", async (t) => {
  const { notifyThread } = await import("./notifications.ts");
  const localStorage = storage();
  localStorage.setItem("tuki.notifications", "attention");
  setWindow({ tuki: {} as Platform, localStorage });
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "document", saved);
    else Reflect.deleteProperty(globalThis, "document");
  });
  let home = false;
  Object.assign(globalThis, {
    document: {
      hasFocus: () => true,
      querySelector: (query: string) =>
        home || !query.includes("data-host") ? { checkVisibility: () => true } : null,
    },
  });
  const show = t.mock.fn(async () => {});
  const native = { show } as unknown as Native["notifications"];
  const thread = { id: "same", waiting: true } as Parameters<typeof notifyThread>[2];
  notifyThread(native, undefined, thread, thread.id);
  assert.equal(show.mock.callCount(), 1);
  home = true;
  notifyThread(native, undefined, thread, thread.id);
  assert.equal(show.mock.callCount(), 1);
});

test("dependency changes invalidate an open graph but never replay a lost edit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const remote = platform(async () => ({ url: "mock", token: "test" })).remote;
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const ws = currentSocket();
  const view = {
    selected: "id",
    chat: {},
    outbox: { images: [], queue: [] },
    entries: { length: 0, changed: [] },
  };
  ws.open();
  ws.receive({ view: { ...view, taskGraphRevision: "first" } });
  await start;
  assert.equal(useChats.getState().taskGraphRevision, "first");
  const studio = { name: "Studio", origin: "https://studio.example", status: "connected" };
  ws.receive({
    view: {
      selected: "id",
      taskGraphRevision: "second",
      hosts: { name: "Desk", linked: { studio } },
    },
  });
  assert.equal(useChats.getState().hosts?.linked.get("studio")?.name, "Studio");
  assert.equal(useChats.getState().taskGraphRevision, "second");
  ws.receive({ view: { selected: "id", hosts: { name: "Desk", linked: { studio: null } } } });
  assert.equal(useChats.getState().hosts?.linked.has("studio"), false);
  ws.receive({ view: { selected: "id" } });
  assert.equal(useChats.getState().taskGraphRevision, "second");
  const edit = remote.request({
    type: "setTaskBlocker",
    threadId: "id",
    root: "folder",
    taskId: "one",
    blockerId: "two",
    blocked: true,
    revision: "links",
  });
  assert.equal(ws.last.command?.type, "setTaskBlocker");
  ws.close();
  await assert.rejects(edit, /Disconnected/);
  t.mock.timers.tick(500);
  await tick();
  const again = currentSocket();
  again.open();
  again.receive({ view });
  await tick();
  assert.equal(again.sent.length, 1);
  assert.equal(useChats.getState().taskGraphRevision, undefined);
});

test("notifications require a new live event and never replay a snapshot", async (t) => {
  const calls: string[][] = [];
  const native = {
    notifications: {
      show: async (id: string, kind: string) => {
        calls.push([id, kind]);
      },
    },
  } as Native;
  const { remote } = platform(async () => ({ url: "mock", token: "test" }), native);
  const localStorage = storage();
  localStorage.setItem("tuki.notifications", "all");
  setWindow({ tuki: { remote }, localStorage });
  const start = remote.start();
  await tick();
  const packet = (waiting: boolean, completedTurn: string, busy = false) => ({
    view: {
      selected: "main",
      outbox: { queue: [], images: [] },
      threads: { other: { id: "other", waiting, completedTurn, busy } },
    },
  });
  const ws = currentSocket();
  ws.open();
  ws.receive(packet(true, "first"));
  await start;
  ws.receive(packet(true, "first"));
  ws.receive(packet(false, "first", true));
  ws.receive(packet(false, "first"));
  assert.deepEqual(calls, []);
  ws.receive(packet(true, "first"));
  ws.receive(packet(true, "first"));
  ws.receive(packet(false, "second"));
  ws.receive(packet(false, "second"));
  assert.deepEqual(calls, [
    ["other", "attention"],
    ["other", "completed"],
  ]);
  const linked = createHost("orchard", () => api);
  const api = platform(async () => ({ url: "linked", token: "b" }), native, undefined, linked);
  const second = await openHost(api.remote, "Orchard");
  second.receive(packet(false, "first"));
  second.receive(packet(true, "second"));
  assert.equal(calls.length, 2, "a notification without a host ID must stay local");
  localStorage.setItem("tuki.notifications", "attention");
  ws.receive(packet(false, "third"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  ws.close();
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  next.open();
  next.receive(packet(true, "fourth"));
  assert.equal(calls.length, 2);
});

test("workflow alerts follow new live gates, including a second step in the same run", async (t) => {
  const show = t.mock.fn(async () => {});
  const { remote } = platform(async () => ({ url: "mock", token: "test" }), {
    notifications: { show },
  } as unknown as Native);
  const localStorage = storage();
  localStorage.setItem("tuki.notifications", "attention");
  setWindow({ tuki: { remote }, localStorage });
  const start = remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  const send = (id: string, step: string) =>
    ws.receive({
      view: {
        selected: "main",
        outbox: { queue: [], images: [] },
        workflows: [
          {
            id: "flow",
            root: "/projects/Orchard",
            definition: { name: "Review", trigger: { type: "manual" } },
            runs: [{ id, status: "waiting", steps: [{ id: step, status: "waiting" }] }],
          },
        ],
      },
    });
  send("one", "first");
  await start;
  send("one", "first");
  assert.equal(show.mock.callCount(), 0);
  send("one", "second");
  send("one", "second");
  localStorage.setItem("tuki.notifications", "all");
  localStorage.setItem("tuki.notificationPreview", "thread");
  send("two", "second");
  localStorage.setItem("tuki.notifications", "off");
  send("three", "second");
  assert.deepEqual(
    show.mock.calls.map((call) => call.arguments),
    [
      [{ workflowId: "flow", runId: "one", stepId: "second" }, "workflow", undefined, false],
      [
        { workflowId: "flow", runId: "two", stepId: "second" },
        "workflow",
        "Orchard · Review",
        false,
      ],
    ],
  );
});

test("a late pending-model rejection preserves the draft and unrelated warnings", async () => {
  setWindow({ tuki: platform(async () => ({ url: "mock", token: "test" })) });
  const start = window.tuki.remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", workspace: "/demo", draft: "Keep this" } },
      chat: {},
      outbox: { queue: [], images: [] },
    },
  });
  await start;
  const sent = submit(displayedThread(), "Keep this");
  const id = ws.last.id;
  ws.receive({
    view: {
      selected: "next",
      threads: { next: { id: "next" } },
      chat: {},
      outbox: { queue: [], images: [] },
    },
  });
  useChats.setState({ error: "Unsaved draft" });
  ws.receive({ id, error: "Wait for model availability before sending." });
  assert.equal(await sent, false);
  assert.equal(useChats.getState().error, "Unsaved draft");
  assert.equal(useChats.getState().threads.id?.draft, "Keep this");
  const next = useChats.getState().threads.next!;
  const late = submit(next, "Test");
  ws.receive({ id: ws.last.id, error: "Selection is underway.", code: "modelPending" });
  assert.equal(await late, false);
  assert.equal(useChats.getState().error, "Unsaved draft", "A coded pending selection stays local");

  const notices: string[] = [];
  for (const reply of [
    { code: "modelPending", error: "" },
    { code: "modelPending", error: "Checking availability." },
    { error: "Wait for model availability before sending." },
    { code: "modelChanged", error: "Review the selection." },
    { code: "nextModelChanged", error: "Review the queued selection." },
    { code: "modelRequired", error: "Select another model." },
    { code: "futureError", error: "" },
    { code: "futureError", error: "Wait for model availability before sending." },
  ]) {
    const attempt = submit(next, "Test", { onModelBlocked: (reason) => notices.push(reason) });
    ws.receive({ id: ws.last.id, ...reply });
    assert.equal(await attempt, false);
  }
  assert.deepEqual(notices, [
    "Message not sent. Check the model before sending.",
    "Message not sent. Check the model before sending.",
    "Message not sent. Check the model before sending.",
    "Review the selection.",
    "Review the queued selection.",
    "Select another model.",
  ]);
  assert.match(useChats.getState().error ?? "", /Wait for model availability/);
  const other = submit(next, "Test");
  ws.receive({ id: ws.last.id, error: "Another failure" });
  assert.equal(await other, false);
  assert.match(useChats.getState().error ?? "", /Another failure/);
});

test("quoted file contents cannot attach a second file when submitted", async () => {
  setWindow({ tuki: platform(async () => ({ url: "mock", token: "test" })) });
  const start = window.tuki.remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", workspace: "/demo", draft: "" } },
      chat: {},
      outbox: { queue: [], images: [] },
    },
  });
  await start;
  const text = 'Review @"real.md"\n\nexample.ts:1-2\n> const title = @"literal.md"\n> @"other.txt"';
  const sent = submit(displayedThread(), text);
  assert.deepEqual(ws.last.command?.action, {
    type: "submit",
    text,
    attachmentIds: [],
    links: ["file:///demo/real.md"],
  });
  ws.receive({ id: ws.last.id, value: null });
  await sent;
});

test("only ordinary shells reconnect, with no replay of input or private logins", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const api = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: api });
  const start = api.remote.start();
  await tick();
  const view = { selected: "active", chat: {}, outbox: { queue: [], images: [] } };
  const first = currentSocket();
  first.open();
  first.receive({ view });
  await start;
  const { workspace } = api;
  const events: unknown[] = [];
  const privateEvents: unknown[] = [];
  const shell = { type: "open", id: "shell", root: "project", cols: 80, rows: 24 } as const;
  workspace.onTerminal(shell.id, (event) => events.push(event));
  workspace.terminal(shell);
  first.receive({ id: first.last.id, value: "receipt" });
  workspace.onTerminal("login", (event) => privateEvents.push(event));
  workspace.terminal({ ...shell, id: "login", login: "account" });
  first.receive({ id: first.last.id, value: null });
  await tick();
  workspace.terminal({ type: "write", id: shell.id, data: "once" });
  first.close();
  assert.equal(privateEvents.length, 1);
  assert.deepEqual(events, [{ queued: true }]);
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  next.open();
  assert.equal(next.sent.length, 1);
  next.receive({ view });
  assert.deepEqual(
    next.sent.slice(1).map((p) => p.command),
    [
      {
        type: "terminal",
        command: { type: "resume", id: "shell", key: "receipt", cols: 80, rows: 24 },
      },
    ],
  );
  // The replacement socket can arrive before its predecessor closes.
  next.receive({ id: next.last.id, error: "Shell unavailable" });
  await tick();
  t.mock.timers.tick(250);
  await tick();
  assert.equal(next.sent.length, 3);
  assert.deepEqual(next.last.command, next.sent[1]?.command);
  next.receive({ id: next.last.id, value: null });
  await tick();
  next.receive({ terminal: shell.id, event: { data: "continued" } });
  assert.deepEqual(events, [{ queued: true }, { queued: false }, { data: "continued" }]);
  next.close();
  t.mock.timers.tick(250);
  await tick();
  const expired = currentSocket();
  t.mock.timers.tick(31000);
  expired.open();
  expired.receive({ view });
  expired.receive({ id: expired.last.id, error: "Shell expired" });
  await tick();
  assert.deepEqual(events.at(-1), { exitCode: -1, error: "Error: Shell expired" });
});

test("rejected terminal edits do not close a live shell", async () => {
  const { remote, workspace } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const started = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  socket.receive({ view: { selected: "active", chat: {}, outbox: { queue: [], images: [] } } });
  await started;
  const id = crypto.randomUUID();
  const events: unknown[] = [];
  workspace.onTerminal(id, (event) => events.push(event));
  for (const command of [
    { type: "resize", id, cols: 2, rows: 0 },
    { type: "write", id, data: "a" },
  ] as const) {
    workspace.terminal(command);
    socket.receive({ id: socket.last.id, error: "Rejected edit" });
    await tick();
    assert.deepEqual(events, []);
    assert.match(useChats.getState().error ?? "", /Rejected edit/);
  }
  workspace.terminal({ type: "write", id, data: "b" });
  socket.receive({ id: socket.last.id, value: null });
  socket.receive({ terminal: id, event: { data: "b" } });
  assert.deepEqual(events, [{ data: "b" }]);
  workspace.terminal({ type: "open", id, root: "project", cols: 80, rows: 24 });
  socket.receive({ id: socket.last.id, error: "Cannot start" });
  await tick();
  assert.deepEqual(events.at(-1), { exitCode: -1, error: "Error: Cannot start" });
});

test("message search waits for its selection and rejects a position reused after rewind", async () => {
  const { remote } = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: { remote } });
  const start = remote.start();
  await tick();
  const socket = currentSocket();
  socket.open();
  const view = (selected: string, text: string) => ({
    selected,
    chat: {},
    outbox: { queue: [], images: [] },
    entries: { start: 0, length: 1, changed: [[0, { position: 42, type: "agent", text }]] },
  });
  socket.receive({
    view: {
      ...view("source", "Same wording"),
      threads: { source: { id: "source" }, target: { id: "target" } },
    },
  });
  await start;
  const match = { threadId: "target", position: 42, excerpt: "Same wording" };
  const jumps: unknown[] = [];
  const jump = (value: unknown) => {
    jumps.push(value);
  };
  const pending = selectMessage(match, jump);
  socket.receive({ id: socket.last.id, value: null });
  await tick();
  assert.equal(jumps.length, 0);
  socket.receive({ view: view("target", "Replacement") });
  await pending;
  assert.equal(jumps.length, 0);
  assert.match(useChats.getState().error ?? "", /message changed/);
  const literal = selectMessage({ ...match, excerpt: "…" }, jump);
  socket.receive({ id: socket.last.id, value: null });
  await literal;
  assert.equal(jumps.length, 0, "A literal ellipsis must match the original message");
  socket.receive({ view: view("source", "Before") });
  const second = selectMessage(match, jump);
  const { id } = socket.last;
  socket.receive({ view: view("target", "Same wording") });
  socket.receive({ id, value: null });
  await second;
  assert.deepEqual(jumps, [{ threadId: "target", position: 42 }]);
});

// Both hosts use the same thread ID and folder, so only the connection tells them apart.
async function openHost(remote: Platform["remote"], title: string, pairing?: string) {
  const start = remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  ws.receive({
    view: {
      selected: "id",
      remoteAccess: pairing && { id: pairing, workspace: false, terminal: false },
      threads: {
        id: {
          id: "id",
          title,
          provider: title.toLowerCase(),
          workspace: "/trails",
          draft: "",
          handoffPosition: title.length,
        },
      },
      projects: ["/trails"],
      preferences: { projectTitles: { "/trails": title } },
      agents: [{ id: "registry-example", name: title, version: "1", enabled: true }],
      builtinProviders: [],
      modelPreviews: { workspace: title, providers: {} },
      chat: { permissions: [], options: [], cursors: [] },
      outbox: { images: [], queue: [] },
      entries: { length: 1, start: 4, changed: [[0, { type: "user", text: title, position: 4 }]] },
    },
  });
  await start;
  return ws;
}

test("a note delivery failure stays visible after the approval disappears", async () => {
  const host = createHost("garden", () => api);
  const api = platform(async () => ({ url: "garden", token: "g" }), undefined, undefined, host);
  setWindow({ tuki: api });
  const ws = await openHost(api.remote, "Garden");
  ws.receive({
    view: {
      selected: "id",
      chat: {
        permissions: [
          { type: "permission", requestId: "decision", canDenyWithNote: true, options: [] },
        ],
      },
    },
  });
  const done = chatActions(host).denyWithNote(
    host.chats.getState().threads.id!,
    "decision",
    "Use a sample.",
  );
  const ticket = ws.last.id;
  assert.equal(ws.last.command?.action?.type, "denyWithNote");
  ws.receive({ view: { selected: "id", chat: { permissions: [] } } });
  await tick();
  ws.receive({ id: ticket, error: "Note delivery unconfirmed" });
  await assert.rejects(done, /unconfirmed/);
  assert.equal(host.chats.getState().error, "Error: Note delivery unconfirmed");
  assert.equal(
    ws.sent.filter((packet) => packet.command?.action?.type === "denyWithNote").length,
    1,
  );
});

test("an answer retry dismisses only its own previous warning", async () => {
  const host = createHost("garden", () => api);
  const api = platform(async () => ({ url: "garden", token: "g" }), undefined, undefined, host);
  setWindow({ tuki: api });
  const ws = await openHost(api.remote, "Garden");
  const parent = { ...host.chats.getState().threads.id!, draftRevision: 1 };
  function copy(id = "side") {
    const done = chatActions(host).returnToParent(parent, {
      ...parent,
      id,
      answerRevision: "lake",
    });
    const ticket = ws.last.id;
    return async (error?: string) => {
      ws.receive({ id: ticket, error, value: null });
      await done;
    };
  }
  await copy()("Changed");
  await copy("other")();
  assert.equal(host.chats.getState().error, "Error: Changed");
  const retry = copy();
  await copy()("Changed");
  await retry();
  assert.equal(host.chats.getState().error, "Error: Changed");
  await copy()();
  assert.equal(host.chats.getState().error, undefined);
  await copy()("Changed");
  const pending = copy();
  host.report("Cannot save draft");
  await pending();
  assert.equal(host.chats.getState().error, "Cannot save draft");
});

test("a Markdown retry clears only the failure it started with", async () => {
  const host = createHost("garden", () => api);
  const api = platform(async () => ({ url: "garden", token: "g" }), undefined, undefined, host);
  const { saveMarkdown } = chatActions(host);
  const one = {
    id: "one",
    workspace: "garden",
    title: "Orchard",
    provider: "claude",
    updated: 0,
    draft: "",
  };
  const two = { ...one, id: "two", title: "Garden" };
  const failure = (thread: string) => host.chats.getState().exportErrors?.get(thread);
  host.report("Project unavailable");
  api.exportThread = async () => {
    throw new Error("Internal file error");
  };
  await saveMarkdown(one, []);
  await saveMarkdown(two, []);
  const first = failure("one");
  const other = failure("two");
  assert.ok(first && other);
  let finish!: (result: "saved") => void;
  const started = new Promise<void>((ready) => {
    api.exportThread = () =>
      new Promise<"saved">((resolve) => {
        finish = resolve;
        ready();
      });
  });
  const retry = saveMarkdown(one, []);
  await started;
  api.exportThread = async () => "failed";
  await saveMarkdown(one, []);
  const newer = failure("one");
  assert.ok(newer && newer !== first);
  finish("saved");
  await retry;
  assert.equal(failure("one"), newer);
  api.exportThread = async () => "canceled";
  await saveMarkdown(one, []);
  assert.equal(failure("one"), newer);
  api.exportThread = async () => {};
  await saveMarkdown(one, []);
  assert.equal(failure("one"), newer);
  api.exportThread = async () => "saved";
  await saveMarkdown(one, []);
  assert.equal(failure("one"), undefined);
  assert.equal(failure("two"), other);
  assert.equal(host.chats.getState().error, "Project unavailable");
});

test("a folder retry cannot dismiss newer errors, even an identical failure", async () => {
  const host = createHost("garden", () => api);
  const api = platform(async () => ({ url: "garden", token: "g" }), undefined, undefined, host);
  const choose = async () => "/garden";
  const ws = await openHost(api.remote, "Garden");
  const actions = chatActions(host);
  async function open() {
    const done = actions.chooseProject(choose);
    await tick();
    assert.deepEqual(ws.last.command, { type: "addRoot", root: "/garden" });
    const id = ws.last.id;
    return async (error?: string) => {
      ws.receive({ id, error, result: null });
      await done;
    };
  }
  async function finish(error?: string) {
    const reply = await open();
    await reply(error);
  }
  await finish("Missing");
  await actions.chooseProject(async () => undefined);
  assert.equal(host.chats.getState().error, "Error: Missing");
  const retry = await open();
  await finish("Missing");
  await retry();
  assert.equal(host.chats.getState().error, "Error: Missing");
  const next = await open();
  host.report("Cannot save draft");
  await next();
  assert.equal(host.chats.getState().error, "Cannot save draft");
  await finish("Missing");
  await finish();
  assert.equal(host.chats.getState().error, undefined);
});

test("two connected hosts keep identical threads, folders, drafts and failures apart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = storage();
  Object.assign(globalThis, { sessionStorage: saved });
  const local = platform(async () => ({ url: "local", token: "a" }));
  setWindow({ tuki: local });
  const other = createHost("orchard", () => api);
  const api = platform(async () => ({ url: "other", token: "b" }), undefined, undefined, other);
  const localSocket = await openHost(local.remote, "Local");
  const otherSocket = await openHost(api.remote, "Orchard");
  const names = [localHost, other].map((host) => [
    host.chats.getState().threads.id?.title,
    host.preferences.getState().projectTitles["/trails"],
    host.agents.getState().all.map((agent) => agent.name),
    host.modelPreviews.getState().data?.workspace,
  ]);
  assert.deepEqual(names, [
    ["Local", "Local", ["Local"], "Local"],
    ["Orchard", "Orchard", ["Orchard"], "Orchard"],
  ]);
  otherSocket.receive({ view: { selected: "id", agents: [] } });
  assert.equal(useAgents.getState().all.length, 1);
  assert.equal(other.agents.getState().all.length, 0);
  // A patch builds on the same host's previous state.
  otherSocket.receive({ view: { selected: "id", threads: { side: { id: "side" } } } });
  assert.equal(other.chats.getState().threads.id?.title, "Orchard");
  assert.equal(useChats.getState().threads.side, undefined);
  assert.equal(saved.getItem("lastThread"), "id");
  assert.equal(saved.getItem("orchard:lastThread"), "id");

  // An edit and an action on one host never reach the same IDs on the other.
  const localSent = localSocket.sent.length;
  chatActions(other).setDraft("id", "Prune the trees");
  t.mock.timers.tick(200);
  assert.equal(otherSocket.last.command?.action?.draft, "Prune the trees");
  // Commands outside a thread's own actions build their requests separately.
  const actions = chatActions(other);
  const commands = [
    () => actions.newThread("/trails"),
    () => actions.newScratch(),
    () => void actions.newSideChat("id", undefined, "", null).catch(() => {}),
    () => void actions.watchThread("id"),
    () => void actions.discardUnusedSideChat("id"),
    () => actions.setWorkspaceTools("id", "1", true),
    () => void actions.loadHistory("id", 4).catch(() => {}),
  ];
  for (const command of commands) {
    const sent = otherSocket.sent.length;
    command();
    assert.equal(otherSocket.sent.length, sent + 1);
  }
  actions.continueThread(other.chats.getState().threads.id!);
  assert.deepEqual(otherSocket.last.command, {
    type: "continueThread",
    parentId: "id",
    provider: "orchard",
    handoffPosition: "Orchard".length,
  });
  const steering = actions.submit(other.chats.getState().threads.id!, "Keep going", {
    steerTurn: "turn-1",
  });
  assert.deepEqual(otherSocket.last.command, {
    type: "thread",
    threadId: "id",
    handoffPosition: "Orchard".length,
    action: {
      type: "submit",
      steerTurn: "turn-1",
      text: "Keep going",
      links: [],
      expectedProvider: "orchard",
      afterDraft: 0,
      attachmentIds: [],
    },
  });
  otherSocket.receive({ id: otherSocket.last.id, error: "Turn ended" });
  assert.equal(await steering, false);
  assert.match(other.chats.getState().error ?? "", /Turn ended/);
  const stopping = actions.stop("id");
  assert.equal(otherSocket.last.command?.action?.type, "stop");
  assert.equal(otherSocket.last.command?.handoffPosition, "Orchard".length);
  assert.equal(localSocket.sent.length, localSent);
  assert.equal(displayedThread().draft, "");

  otherSocket.receive({ id: otherSocket.last.id, error: "Cannot stop this turn" });
  await stopping;
  assert.equal(other.chats.getState().error, "Error: Cannot stop this turn");
  assert.equal(localHost.chats.getState().error, undefined);
  localHost.chats.setState({ error: "Local error" });
  actions.dismissError();
  assert.equal(other.chats.getState().error, undefined);
  assert.equal(localHost.chats.getState().error, "Local error");
  localHost.chats.setState({ error: undefined });
  const disconnecting = actions.stop("id");
  api.workspace.terminal({ type: "write", id: "shell", data: "a" });
  assert.equal(otherSocket.last.command?.type, "terminal");
  // Losing one host leaves the other connected and usable.
  otherSocket.close();
  await disconnecting;
  assert.equal(other.chats.getState().disconnected, true);
  assert.match(other.chats.getState().error ?? "", /Reconnecting/);
  actions.dismissError();
  assert.equal(other.chats.getState().error, undefined);
  await actions.selectThread("id");
  assert.match(other.chats.getState().error ?? "", /Wait for Tuki to reconnect/);
  assert.equal(localHost.chats.getState().error, undefined);
  assert.equal(localSocket.sent.length, localSent);
  assert.equal(other.chats.getState().threads.id?.draft, "Prune the trees");
  assert.deepEqual(messageTexts(other.chats.getState().chats.id!), ["Orchard"]);
  assert.equal(useChats.getState().disconnected, false);
  setDraft("id", "Mark the path");
  t.mock.timers.tick(200);
  assert.equal(localSocket.last.command?.action?.draft, "Mark the path");
  t.mock.timers.tick(250);
  await tick();
  const again = currentSocket();
  assert.notEqual(again, otherSocket);
  again.open();
  again.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", title: "Orchard", workspace: "/trails", draft: "" } },
      chat: { permissions: [], options: [] },
      outbox: { images: [], queue: [] },
    },
  });
  const replayed = again.sent.flatMap(({ command }) => command?.action?.type ?? []);
  assert.deepEqual(replayed, ["setDraft"]);
  assert.ok(!again.sent.some(({ command }) => command?.type === "terminal"));
  assert.equal(other.chats.getState().error, undefined);
  assert.equal(displayedThread().draft, "Mark the path");
});

test("an issue draft flushes the source edit before requesting a new selection", async () => {
  setWindow({
    tuki: platform(async () => ({ url: "local", token: "a" })),
    localStorage: storage(),
  });
  const host = createHost("orchard", () => api);
  const api = platform(async () => ({ url: "other", token: "b" }), undefined, undefined, host);
  const socket = await openHost(api.remote, "Orchard");
  const actions = chatActions(host);
  const before = socket.sent.length;
  actions.setDraft("id", "Keep typing");
  const draft = {
    threadId: "id",
    root: "/trails",
    repo: "example/project",
    id: "7",
    revision: "first",
    title: "Search",
    description: "Handle spaces",
  };
  const pending = actions.draftIssue(draft);
  const packets = socket.sent.slice(before);
  assert.equal(packets.length, 2);
  assert.equal(packets[0]?.command?.threadId, "id");
  assert.equal(packets[0]?.command?.action?.draft, "Keep typing");
  assert.deepEqual(packets[1]?.command, { type: "draftIssue", draft });
  socket.receive({ id: packets[0]!.id, value: null });
  socket.receive({ id: packets[1]!.id, value: "created" });
  assert.equal(await pending, "created");
});

test("only an unconfirmed Home draft retires the stalled socket and never replays", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setWindow({
    tuki: platform(async () => ({ url: "local", token: "a" })),
    localStorage: storage(),
  });
  const host = createHost("orchard", () => api);
  const api = platform(async () => ({ url: "orchard", token: "b" }), undefined, undefined, host);
  const socket = await openHost(api.remote, "Orchard");
  const { openHomeDraft } = chatActions(host);
  const requestId = crypto.randomUUID();
  const open = () => openHomeDraft(null, "Check the river", requestId);
  const denied = open();
  socket.receive({ id: socket.last.id, error: "Home disabled" });
  await assert.rejects(denied, /Home disabled/);
  t.mock.timers.tick(15000);
  assert.equal(socket.readyState, Socket.OPEN);
  const pending = open();
  const late = socket.onmessage;
  const id = socket.last.id;
  t.mock.timers.tick(15000);
  await assert.rejects(pending, ReplyLost);
  assert.equal(socket.readyState, 3);
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  assert.notEqual(next, socket);
  next.open();
  next.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id" } },
      outbox: { images: [], queue: [] },
      chat: { permissions: [], options: [], cursors: [] },
      entries: { length: 0, changed: [] },
    },
  });
  late({ data: JSON.stringify({ id, value: "late" }) });
  late({ data: JSON.stringify({ view: { selected: "late" } }) });
  assert.equal(host.chats.getState().selected, "id");
  assert.ok(next.sent.every((packet) => packet.command?.type !== "openHomeDraft"));
  const retry = open();
  next.receive({ id: next.last.id, value: "original" });
  assert.equal(await retry, "original");
  t.mock.timers.tick(15000);
  assert.equal(next.readyState, Socket.OPEN);
});

test("a Home draft supersedes a linked selection even if its snapshot arrives late", async () => {
  setWindow({
    tuki: platform(async () => ({ url: "local", token: "a" })),
    localStorage: storage(),
  });
  const other = createHost("orchard", () => api);
  const api = platform(async () => ({ url: "other", token: "b" }), undefined, undefined, other);
  const socket = await openHost(api.remote, "Orchard");
  const actions = chatActions(other);
  for (const root of ["/trails", undefined]) {
    socket.receive({ view: { selected: "id", threads: { next: { id: "next", title: "River" } } } });
    const pending = actions.selectThread("next");
    socket.receive({ id: socket.last.id, value: null });
    await tick();
    assert.ok(actions.pendingSelection);
    const requestId = crypto.randomUUID();
    const draft = actions.openHomeDraft(root ?? null, "Survey the path", requestId);
    assert.deepEqual(socket.last.command, {
      type: "openHomeDraft",
      root: root ?? null,
      draft: "Survey the path",
      requestId,
    });
    socket.receive({ id: socket.last.id, value: null });
    await draft;
    await tick();
    assert.equal(actions.pendingSelection, undefined, "Home must cancel the previous selection");
    await pending;
  }
});

test("a new thread can supersede a sidebar selection before its snapshot", async () => {
  setWindow({
    tuki: platform(async () => ({ url: "local", token: "a" })),
    localStorage: storage(),
  });
  const other = createHost("orchard", () => api);
  const api = platform(async () => ({ url: "other", token: "b" }), undefined, undefined, other);
  const socket = await openHost(api.remote, "Orchard");
  socket.receive({ view: { selected: "id", threads: { next: { id: "next", title: "River" } } } });
  const actions = chatActions(other);
  const pending = actions.selectThread("next");
  socket.receive({ id: socket.last.id, value: null });
  await tick();
  actions.newThread("/trails");
  assert.equal(socket.last.command?.type, "newThread");
  socket.receive({ id: socket.last.id, value: null });
  socket.receive({
    view: {
      selected: "new",
      threads: { new: { id: "new" } },
      chat: {},
      outbox: { queue: [], images: [] },
    },
  });
  await tick();
  assert.equal(
    actions.pendingSelection,
    undefined,
    "The skipped selection cannot block navigation",
  );
  await pending;
  assert.equal(other.chats.getState().selected, "new");
  assert.equal(other.chats.getState().error, undefined);
});

for (const source of ["local sidebar", "local search", "linked menu", "new scratch"]) {
  test(`a menu action supersedes a pending ${source} switch`, async () => {
    setWindow({
      tuki: platform(async () => ({ url: "local", token: "a" })),
      localStorage: storage(),
    });
    const other = createHost(source === "linked menu" ? "orchard" : "", () => api);
    const api = platform(async () => ({ url: "other", token: "b" }), undefined, undefined, other);
    const socket = await openHost(api.remote, "Orchard");
    if (source !== "new scratch")
      socket.receive({ view: { selected: "id", threads: { b: { id: "b" } } } });
    const actions = chatActions(other);
    const started: string[] = [];
    function switchAway() {
      switch (source) {
        case "new scratch":
          return actions.newScratch();
        case "local search":
          return actions.selectMessage({ threadId: "b", position: 4, excerpt: "River" }, () =>
            started.push("search"),
          );
        case "linked menu":
          return actions.selectThread("b", () => started.push("b"));
        default:
          return actions.selectThread("b");
      }
    }
    const first = switchAway();
    socket.receive({ id: socket.last.id, value: source === "new scratch" ? "b" : null });
    await tick();
    const parent = other.chats.getState().threads.id!;
    const next = actions.selectThread("id", () => {
      started.push("id");
      actions.continueThread(parent);
    });
    assert.deepEqual(started, [], "Wait for the viewer to return to the menu target");
    assert.deepEqual(socket.last.command, {
      type: "thread",
      threadId: "id",
      handoffPosition: 7,
      action: { type: "selectThread" },
    });
    const current = socket.last.id;
    socket.receive({
      view: {
        selected: "b",
        threads: { b: { id: "b" } },
        chat: {},
        outbox: { queue: [], images: [] },
        entries: {
          start: 0,
          length: 1,
          changed: [[0, { position: 4, type: "agent", text: "River" }]],
        },
      },
    });
    socket.receive({ id: current, value: null });
    await tick();
    assert.deepEqual(started, []);
    socket.receive({ view: { selected: "id", chat: {}, outbox: { queue: [], images: [] } } });
    await Promise.all([first, next]);
    assert.deepEqual(started, ["id"]);
    assert.deepEqual(socket.last.command, {
      type: "continueThread",
      parentId: "id",
      provider: "orchard",
      handoffPosition: 7,
    });
    socket.receive({ id: socket.last.id, value: null });
  });
}

test("new thread stays after two rapid linked selections without replaying a stale jump", async () => {
  setWindow({
    tuki: platform(async () => ({ url: "local", token: "a" })),
    localStorage: storage(),
  });
  const other = createHost("orchard", () => api);
  const api = platform(async () => ({ url: "other", token: "b" }), undefined, undefined, other);
  const socket = await openHost(api.remote, "Orchard");
  socket.receive({ view: { selected: "id", threads: { b: { id: "b" }, c: { id: "c" } } } });
  const actions = chatActions(other);
  const first = actions.selectThread("b");
  socket.receive({ id: socket.last.id, value: null });
  await tick();
  const jumps: unknown[] = [];
  const second = actions.selectMessage({ threadId: "c", position: 4, excerpt: "River" }, (target) =>
    jumps.push(target),
  );
  const secondId = socket.last.id;
  actions.newScratch();
  const last = socket.last.id;
  socket.receive({ view: { selected: "b", chat: {}, outbox: { queue: [], images: [] } } });
  await tick();
  assert.equal(socket.last.command?.type, "newScratch", "No older selection after New thread");
  assert.deepEqual(
    socket.sent.slice(1).map(({ command }) => command?.type),
    ["thread", "thread", "newScratch"],
  );
  socket.receive({ id: secondId, value: null });
  socket.receive({ id: last, value: null });
  socket.receive({
    view: {
      selected: "new",
      threads: { new: { id: "new" } },
      chat: {},
      outbox: { queue: [], images: [] },
    },
  });
  await Promise.all([first, second]);
  assert.deepEqual(jumps, []);
  assert.equal(other.chats.getState().selected, "new");
  assert.equal(other.chats.getState().error, undefined);
  assert.equal(actions.pendingSelection, undefined);
});

test("a linked search waits for the requested snapshot before jumping to the cached thread", async () => {
  setWindow({
    tuki: platform(async () => ({ url: "local", token: "a" })),
    localStorage: storage(),
  });
  const other = createHost("orchard", () => api);
  const api = platform(async () => ({ url: "other", token: "b" }), undefined, undefined, other);
  const socket = await openHost(api.remote, "Orchard");
  socket.receive({ view: { selected: "id", threads: { next: { id: "next", title: "River" } } } });
  const actions = chatActions(other);
  const pending = actions.selectThread("next");
  assert.equal(socket.last.command?.action?.type, "selectThread");
  const first = socket.last.id;
  socket.receive({ id: first, value: null });
  await tick();
  const jumps: unknown[] = [];
  const match = { threadId: "id", position: 4, excerpt: "Orchard" };
  const returning = actions.selectMessage(match, (target) => jumps.push(target));
  assert.deepEqual(jumps, []);
  assert.notEqual(socket.last.id, first);
  socket.receive({ view: { selected: "next", chat: {}, outbox: { queue: [], images: [] } } });
  await pending;
  await tick();
  assert.deepEqual(socket.last.command, {
    type: "thread",
    threadId: "id",
    handoffPosition: 7,
    action: { type: "selectMessage", position: 4, excerpt: "Orchard", archived: false },
  });
  socket.receive({ id: socket.last.id, value: null });
  await tick();
  assert.deepEqual(jumps, []);
  socket.receive({
    view: {
      selected: "id",
      chat: {},
      outbox: { queue: [], images: [] },
      entries: {
        length: 1,
        start: 4,
        changed: [[0, { type: "user", text: "Orchard", position: 4 }]],
      },
    },
  });
  await returning;
  assert.deepEqual(jumps, [{ threadId: "id", position: 4 }]);
  assert.equal(actions.pendingSelection, undefined);
});

test("history, message jumps and agent installs follow their own host", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const local = platform(async () => ({ url: "local", token: "a" }));
  const saved = storage();
  saved.setItem("tuki.selectedThread", "local-thread");
  saved.setItem("orchard:tuki.selectedThread", "orchard-thread");
  setWindow({ tuki: local, localStorage: saved });
  const other = createHost("orchard", () => api);
  let installing: (string | undefined)[] = [];
  const native = {
    async install() {
      installing = [localHost, other].map((host) => host.agents.getState().installing?.id);
      return null;
    },
  } as unknown as Native;
  const api = platform(async () => ({ url: "other", token: "b" }), native, undefined, other);
  await openHost(local.remote, "Local");
  const socket = await openHost(api.remote, "Orchard");
  // Each host reopens its own last thread, never the one shown on the other.
  assert.equal(socket.sent[0]?.selected, "orchard-thread");
  assert.equal(saved.getItem("tuki.selectedThread"), "local-thread");
  assert.equal(saved.getItem("orchard:tuki.selectedThread"), "id");
  const actions = chatActions(other);

  const exported: Conversation[] = [];
  actions.withHistory("id", (chat) => exported.push(chat));
  assert.equal(socket.last.command?.type, "loadHistory");
  socket.receive({ id: socket.last.id });
  await tick();
  assert.equal(exported.length, 0);
  const entry = { type: "user", text: "Plant the pears", position: 0 };
  socket.receive({
    view: { selected: "id", entries: { length: 1, start: 0, changed: [[0, entry]] } },
  });
  assert.deepEqual(exported.map(messageTexts), [["Plant the pears"]]);

  const jump = t.mock.fn();
  const match = { threadId: "id", position: 0, excerpt: "pears" } as Parameters<
    typeof actions.selectMessage
  >[0];
  const selection = actions.selectMessage(match, jump);
  assert.equal(socket.last.command?.action?.type, "selectMessage");
  assert.equal(jump.mock.callCount(), 0);
  socket.receive({ id: socket.last.id, value: null });
  await selection;
  assert.equal(jump.mock.callCount(), 1);

  const install = api.agents.install("example", "1");
  const sent = socket.sent.length;
  socket.receive({ id: socket.last.id, value: [] });
  assert.equal(await install, "cancelled");
  assert.equal(socket.sent.length, sent);
  assert.deepEqual(installing, [undefined, "registry-example"]);
  assert.equal(other.agents.getState().installing, undefined);
});

test("a browser install directs the user to desktop settings without sending a request", async () => {
  const api = platform(async () => ({ url: "mock", token: "test" }));
  setWindow({ tuki: api });
  const socket = await openHost(api.remote, "Local");
  const sent = socket.sent.length;
  assert.equal(api.agents.canInstall, false);
  await assert.rejects(api.agents.install("example", "1"), {
    message: "To install an agent, open Settings → Providers & accounts in the Tuki desktop app.",
  });
  assert.equal(socket.sent.length, sent);
});

test("registry installs require the saved version and installation ID, even on a manual update", async () => {
  const previous = {
    id: "registry-example",
    name: "Example",
    version: "1.0.0",
    revision: "old",
    installId: "old-key",
    enabled: false,
  };
  const next = { ...previous, version: "1.1.0", revision: "new", installId: "new-key" };
  let cancel = true;
  const native = {
    async install() {
      return cancel ? null : { id: next.id, agent: next };
    },
  } as unknown as Native;
  const api = platform(async () => ({ url: "local", token: "a" }), native);
  setWindow({ tuki: api });
  const socket = await openHost(api.remote, "Local");
  const update = async (saved?: typeof next) => {
    const result = api.agents.install("example", next.version, previous.revision);
    assert.equal(socket.last.command?.type, "agents");
    const sent = socket.sent.length;
    socket.receive({ id: socket.last.id, value: [previous] });
    await tick();
    if (saved) {
      assert.deepEqual(socket.last.command, {
        type: "saveAgent",
        id: next.id,
        agent: next,
        revision: previous.revision,
      });
      socket.receive({ id: socket.last.id, value: [saved] });
    } else assert.equal(socket.sent.length, sent);
    return result;
  };
  assert.equal(await update(), "cancelled");
  cancel = false;
  await assert.rejects(update({ ...next, version: previous.version }), /confirm/);
  await assert.rejects(update({ ...next, installId: previous.installId }), /confirm/);
  assert.deepEqual(await update(next), [next]);
  assert.equal(useAgents.getState().installing, undefined);
});

test("losing access to one host clears only that host", async () => {
  const local = platform(async () => ({ url: "local", token: "a" }));
  setWindow({ tuki: local });
  const closed: number[] = [];
  const other = createHost("orchard", () => api);
  const phone = { cookie: true, closed: (code: number) => void closed.push(code) };
  const api = platform(async () => ({ url: "other", token: "" }), undefined, phone, other);
  await openHost(local.remote, "Local");
  const socket = await openHost(api.remote, "Orchard");
  assert.equal(other.chats.getState().threads.id?.title, "Orchard");
  socket.onclose?.({ code: 4401 });
  assert.deepEqual(closed, [4401]);
  assert.deepEqual(other.chats.getState().threads, {});
  assert.equal(displayedThread().title, "Local");
  assert.equal(useChats.getState().disconnected, false);
});

test("linked lists are separate from the open chat and reconnect never replays a private link", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const api = platform(async () => ({ url: "local", token: "a" }), {} as Native);
  setWindow({ tuki: api, localStorage: storage() });
  const ws = await openHost(api.remote, "Local");
  const hosts = () => useChats.getState().hosts;
  assert.equal(hosts(), undefined);
  const studio = { origin: "https://studio.example", status: "connected" };
  const patch = (linked: object) =>
    ws.receive({ view: { selected: "id", hosts: { name: "Desk", linked } } });
  patch({
    studio: {
      ...studio,
      name: "Studio",
      projects: [{ root: "/trails" }],
      threads: { id: { title: "Survey" } },
    },
    cabin: {
      ...studio,
      name: "Cabin",
      origin: "https://cabin.example",
      threads: { id: { title: "Trees" } },
    },
  });
  const cabin = hosts()!.linked.get("cabin");
  const list = () => hosts()!.linked.get("studio")!;
  const before = list();
  patch({ studio: { ...studio, status: "offline", seen: 25 } });
  assert.equal(list().threads, before.threads);
  assert.equal(list().seen, 25);
  assert.equal(list().threads.get("id")?.title, "Survey");
  patch({ studio: { ...studio, threads: { id: null, new: { title: "Rivers" } } } });
  assert.equal(list().seen, undefined);
  assert.equal(list().threads.has("id"), false);
  assert.equal(list().threads.get("new")?.title, "Rivers");
  assert.equal(list().projects[0]?.root, "/trails");
  assert.equal(before.threads.has("id"), true);
  assert.equal(hosts()!.linked.get("cabin"), cabin);
  assert.equal(cabin?.threads.get("id")?.title, "Trees");
  assert.equal(displayedThread().title, "Local");
  patch({ studio: null });
  assert.deepEqual([...hosts()!.linked.keys()], ["cabin"]);
  const action = {
    action: "link",
    invitation: "https://studio.example/#host-link=studio.sample",
  } as const;
  const pending = api.manageHosts!(action);
  assert.deepEqual(ws.last.command, { type: "hosts", ...action });
  ws.close();
  await assert.rejects(pending, /Disconnected/);
  assert.equal(hosts(), undefined);
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  next.open();
  next.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id" } },
      chat: { permissions: [], options: [] },
      outbox: { images: [], queue: [] },
    },
  });
  assert.equal(hosts(), undefined);
  assert.equal(next.sent.length, 1);
  assert.ok(!JSON.stringify(next.sent).includes("sample"));
});

test("fresh pairing after an offline start forgets the previous selection and notification", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = storage();
  Object.assign(globalThis, { sessionStorage: saved });
  saved.setItem("lastThread", "id");
  const layout = JSON.stringify({ id: { tabs: ["side"], active: "side" } });
  saved.setItem("panelTabs", layout);
  saved.setItem("orchard:panelTabs", layout);
  phoneNavigation(localHost, "resume");
  assert.equal(saved.getItem("panelTabs"), layout);
  const phone = { cookie: true, closed() {} };
  const old = platform(async () => ({ url: "old", token: "" }), undefined, phone);
  const failed = assert.rejects(old.remote.start(), /Disconnected/);
  await tick();
  currentSocket().open();
  assert.equal(currentSocket().sent[0]?.selected, "id");
  currentSocket().close();
  t.mock.timers.tick(250);
  await tick();
  currentSocket().close();
  await failed;
  const host = pairPhoneHost((owner) =>
    platform(async () => ({ url: "replacement", token: "" }), undefined, phone, owner),
  );
  setWindow({ tuki: host.platform });
  const navigation = phoneNavigation(host, "pair", "id");
  assert.equal(saved.getItem("panelTabs"), null, "do not watch a matching side chat on pairing");
  assert.equal(saved.getItem("orchard:panelTabs"), layout);
  const socket = await openHost(host.platform.remote, "Orchard");
  navigation.connected();
  assert.equal(socket.sent[0]?.selected, null);
  assert.equal(socket.sent.length, 1, "the old notification cannot select a matching thread");
  navigation.follow("id");
  assert.equal(socket.last.command?.action?.type, "selectThread");
});

test("a replacement pairing cannot inherit a private sketch or lose it to a late revocation", async (t) => {
  const { openSketch, forgetSketches } = await import("../whiteboard/sketches.ts");
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const saved: Record<string, string> = Object.create({
    getItem: (name: string) => saved[name] ?? null,
    setItem: (name: string, value: string) => (saved[name] = value),
    removeItem: (name: string) => delete saved[name],
  });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: saved });
  async function pair(id: string) {
    const host = pairPhoneHost((owner) =>
      platform(
        async () => ({ url: "paired", token: "" }),
        undefined,
        { cookie: true, closed() {} },
        owner,
      ),
    );
    setWindow({ tuki: host.platform });
    await openHost(host.platform.remote, "Orchard", id);
    return host;
  }
  const open = (host: typeof localHost) => openSketch(host, "id", () => {});
  function draw(host: typeof localHost, id: string) {
    const sketch = open(host);
    sketch.change([{ id }] as unknown as typeof sketch.elements);
    assert.equal(sketch.flush(), undefined);
  }
  const original = await pair("first");
  draw(original, "map");
  assert.deepEqual(open(await pair("first")).elements, [{ id: "map" }]);
  // The previous tab was offline when its pairing was revoked.
  const replacement = await pair("second");
  assert.deepEqual(open(replacement).elements, [], "a new pairing starts with a private sketch");
  draw(replacement, "guide");
  forgetSketches(original);
  assert.deepEqual(open(await pair("second")).elements, [{ id: "guide" }]);
  assert.deepEqual(open(await pair("first")).elements, []);
});

test("a revoked phone's delayed attachment cannot reach its replacement", async () => {
  const phone = { cookie: true, closed() {} };
  async function pair() {
    const host = pairPhoneHost((owner) =>
      platform(async () => ({ url: "paired", token: "" }), undefined, phone, owner),
    );
    setWindow({ tuki: host.platform });
    const socket = await openHost(host.platform.remote, "Orchard");
    return { host, socket };
  }
  const first = await pair();
  const thread = first.host.chats.getState().threads.id!;
  const { attachImages } = chatActions(first.host);
  first.socket.onclose?.({ code: 4401 });
  const next = await pair();
  const count = next.socket.sent.length;
  const images = [{ mimeType: "text/plain", data: "YQ==" }];
  const upload = attachImages(thread, images);
  assert.equal(
    next.socket.sent.length,
    count,
    "never forward pending file bytes after pairing again",
  );
  await upload;
  assert.notEqual(first.host, next.host);
  assert.equal(next.host.chats.getState().error, undefined);
  const current = next.host.chats.getState().threads.id!;
  const fresh = chatActions(next.host).attachImages(current, images);
  assert.equal(next.socket.sent.length, count + 1);
  assert.deepEqual(next.socket.last.command, {
    type: "thread",
    threadId: current.id,
    action: { type: "attachImages", expectedProvider: current.provider, images },
    handoffPosition: current.handoffPosition,
  });
  next.socket.receive({ id: next.socket.last.id, value: null });
  await fresh;
});

test("a linked viewer checks the target before showing data and never inherits local tools", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const owner = createHost("", (): Platform => api);
  const save = t.mock.fn(async (_content: string) => {});
  const api = platform(
    async () => ({ url: "local", token: "viewer" }),
    { exportThread: save } as unknown as Native,
    undefined,
    owner,
  );
  setWindow({ tuki: api });
  const home = await openHost(api.remote, "Local");
  const target = { id: "studio", revision: "first" };
  const ended = t.mock.fn();
  const open = () => owner.openLink!(target, "id", ended);
  const session = open();
  await tick();
  const peer = currentSocket();
  peer.open();
  assert.deepEqual(peer.sent.at(-1), { token: "viewer", selected: "id", watching: null, target });
  const view = {
    selected: "id",
    threads: { id: { id: "id", title: "Remote", workspace: "/trails", draft: "" } },
    chat: { permissions: [], options: [] },
    outbox: { images: [], queue: [] },
    remoteAccess: { id: "grant", host: target.id, workspace: true, terminal: false },
  };
  peer.receive({ view });
  await session.ready;
  const child = session.host;
  assert.equal(child.chats.getState().threads.id?.title, "Remote");
  assert.equal(child.platform.manageHosts, undefined);
  assert.equal(child.platform.capabilities.manageHost, undefined);
  assert.equal(child.platform.capabilities.terminal, undefined);
  assert.equal(child.platform.capabilities.editDocument, true);
  assert.equal(child.openLink, undefined);
  await child.platform.exportThread("Studio export");
  assert.deepEqual(save.mock.calls[0]?.arguments, ["Studio export"]);
  const before = home.sent.length;
  const pending = chatActions(child).respond("id", "review", "allow");
  assert.deepEqual(peer.last.command?.action, {
    type: "respond",
    requestId: "review",
    optionId: "allow",
  });
  assert.equal(home.sent.length, before);
  peer.receive({ id: peer.last.id, value: null });
  await pending;
  const lost = child.platform.remote.request({
    type: "thread",
    threadId: "id",
    action: { type: "respond", requestId: "second", optionId: "allow" },
  });
  assert.equal(peer.last.command?.action?.type, "respond");
  peer.close();
  await assert.rejects(lost, /Disconnected/);
  assert.match(child.chats.getState().error ?? "", /Reconnecting to the linked computer/);
  t.mock.timers.tick(250);
  await tick();
  const retry = currentSocket();
  retry.open();
  assert.deepEqual(retry.sent, [{ token: "viewer", selected: "id", watching: null, target }]);
  retry.receive({ view });
  assert.equal(retry.sent.length, 1, "An interrupted approval must never replay");
  assert.equal(home.sent.length, before);
  assert.equal(child.chats.getState().disconnected, false);
  retry.close();
  assert.equal(child.lifetime.signal.aborted, false);
  assert.equal(api.remote.canReload?.(), true, "an offline link has no pending edits");
  child.platform.remote.setDraft("id", "unsynced");
  assert.equal(api.remote.canReload?.(), false, "an offline draft still belongs to this window");
  session.close();
  assert.equal(child.lifetime.signal.aborted, true);
  assert.equal(api.remote.canReload?.(), true);
  assert.equal(retry.readyState, 3);
  assert.equal(peer.readyState, 3);
  assert.equal(ended.mock.callCount(), 0);
  for (const access of [
    undefined,
    { ...view.remoteAccess, host: "neighbor" },
    { ...view.remoteAccess, terminal: true },
  ]) {
    const refused = open();
    await tick();
    const wrong = currentSocket();
    wrong.open();
    wrong.receive({ view: { ...view, remoteAccess: access } });
    await assert.rejects(refused.ready, /Access denied/);
    assert.equal(refused.host.lifetime.signal.aborted, true);
    assert.deepEqual(refused.host.chats.getState().threads, {});
    assert.equal(wrong.readyState, 3);
  }
  assert.equal(ended.mock.callCount(), 3);
  const removed = open();
  await tick();
  const fallback = currentSocket();
  fallback.open();
  fallback.receive({ view: { ...view, selected: "other" } });
  await assert.rejects(removed.ready, /Access denied/);
  assert.deepEqual(removed.host.chats.getState().threads, {});
  assert.equal(fallback.readyState, 3);
  assert.equal(ended.mock.callCount(), 4);
  assert.equal(owner.chats.getState().threads.id?.title, "Local");
  assert.equal(home.readyState, 1);
});

test("linked phone export uses the device share handler with the linked history", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { share, session } = await linkedPhone(t);
  const linked = session.host;
  chatActions(linked).withHistory("id", (chat) => {
    void linked.platform.exportThread(messageTexts(chat).join("\n"));
  });
  assert.deepEqual(
    share.mock.calls.map((call) => call.arguments),
    [["Studio message"]],
  );
  session.close();
});

test("phone resume refreshes a silent linked socket without replaying an approval", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api, session, peer, view, target, home } = await linkedPhone(t);
  const pending = session.host.platform.remote.request({
    type: "thread",
    threadId: "id",
    action: { type: "respond", requestId: "review", optionId: "allow" },
  });
  assert.equal(peer.last.command?.action?.type, "respond");
  const before = sockets.length;
  api.remote.resume!();
  assert.equal(peer.readyState, 3);
  assert.equal(home.readyState, 3);
  await assert.rejects(pending, /Disconnected/);
  assert.equal(session.host.chats.getState().disconnected, true);
  t.mock.timers.tick(250);
  await tick();
  const retries = sockets.slice(before);
  assert.equal(retries.length, 2);
  for (const socket of retries) socket.open();
  const retry = retries.find((socket) => socket.sent[0]?.target);
  assert.ok(retry);
  assert.deepEqual(retry.sent[0]?.target, { ...target, pairing: "phone" });
  retry.receive({ view });
  assert.equal(retry.sent.length, 1);
  assert.equal(session.host.chats.getState().disconnected, false);
  session.close();
  const after = sockets.length;
  api.remote.resume!();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(sockets.length, after + 1);
  currentSocket().open();
  assert.equal(currentSocket().sent[0]?.target, undefined);
});

test("a fresh pairing cannot inherit linked selections and side tabs", async (t) => {
  const first = await linkedPhone(t, "previous");
  const tabs = hostKey(first.session.host, "panelTabs");
  sessionStorage.setItem(tabs, "earlier layout");
  assert.equal(sessionStorage.getItem(hostKey(first.session.host, "lastThread")), "id");
  first.session.close();
  clearSelection();
  const next = await linkedPhone(t, "replacement");
  assert.equal(next.peer.sent[0]?.selected, null);
  assert.equal(sessionStorage.getItem(hostKey(next.session.host, "panelTabs")), null);
  assert.equal(next.peer.sent[0]?.watching, null);
  next.session.close();
});

test("a rejected linked browser reconnect discards drafts before the main socket replies", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ended = t.mock.fn();
  const { api, session, target } = await linkedPhone(t, "original", ended);
  const before = sockets.length;
  api.remote.resume!();
  session.host.platform.remote.setDraft("id", "Unsent text");
  t.mock.timers.tick(250);
  await tick();
  const retries = sockets.slice(before);
  for (const socket of retries) socket.open();
  const retry = retries.find((socket) => socket.sent[0]?.target);
  assert.ok(retry);
  assert.deepEqual(retry.sent[0]?.target, { ...target, pairing: "original" });
  retry.onclose?.({ code: 4401 });
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(ended.mock.callCount(), 1);
  assert.equal(retry.sent.length, 1);
  assert.equal(sockets.length, before + 2);
  assert.deepEqual(session.host.chats.getState().threads, {});
  session.close();
});

async function linkedPhone(t: TestContext, pairing = "phone", browserEnded?: () => void) {
  const owner = createHost("", (): Platform => api);
  const share = t.mock.fn(async (_text: string) => {});
  const api = platform(
    async () => ({ url: "phone", token: "test" }),
    undefined,
    { cookie: !!browserEnded, closed: () => assert.fail("unexpected revocation") },
    owner,
  );
  api.exportThread = share;
  setWindow({ tuki: api });
  const started = api.remote.start();
  await tick();
  const home = currentSocket();
  home.open();
  home.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", title: "Desk", draft: "" } },
      chat: { permissions: [], options: [] },
      outbox: { images: [], queue: [] },
      entries: { length: 1, changed: [[0, { type: "user", text: "Desk message" }]] },
      remoteAccess: { id: pairing, workspace: false, terminal: false },
    },
  });
  await started;
  const target = { id: "studio", revision: "first" };
  const session = owner.openLink!(
    target,
    undefined,
    browserEnded ?? (() => assert.fail("unexpected disconnect")),
  );
  await tick();
  const peer = currentSocket();
  peer.open();
  const view = {
    selected: "id",
    threads: { id: { id: "id", title: "Remote", workspace: "/trails", draft: "" } },
    chat: { permissions: [], options: [] },
    outbox: { images: [], queue: [] },
    entries: { length: 1, changed: [[0, { type: "user", text: "Studio message" }]] },
    remoteAccess: { id: "grant", host: target.id, workspace: false, terminal: false },
  };
  peer.receive({ view });
  await session.ready;
  return { api, session, peer, view, target, share, home };
}

async function openDraftPhone(pairing = "phone") {
  const owner = createHost("", (): Platform => api);
  const api = platform(
    async () => ({ url: "mock", token: "test" }),
    undefined,
    { cookie: true, closed: () => {} },
    owner,
  );
  setWindow({ tuki: api });
  const start = api.remote.start();
  await tick();
  function open(draftGeneration: number) {
    const socket = currentSocket();
    socket.open();
    socket.receive({
      view: {
        selected: "id",
        remoteAccess: { id: pairing },
        threads: {
          id: {
            id: "id",
            draft: "",
            draftGeneration,
            draftRevision: draftGeneration === 3 ? 0 : 2,
          },
        },
        chat: {},
        outbox: { queue: [], images: [] },
      },
    });
    return socket;
  }
  const ws = open(3);
  await start;
  return { api, owner, ws, open };
}

test("a paired save clears the warning and the tab copy only for the acknowledged edit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api, owner, ws } = await openDraftPhone();
  function save(text: string) {
    api.remote.setDraft("id", text);
    t.mock.timers.tick(200);
    assert.equal(ws.last.command?.action?.draft, text);
    return ws.last.id;
  }
  const key = "tuki.unsavedDrafts";
  ws.receive({ id: save("first"), error: "Save failed" });
  await tick();
  assert.match(sessionStorage.getItem(key)!, /first/);
  const earlier = save("second");
  api.remote.setDraft("id", "latest");
  t.mock.timers.tick(200);
  assert.equal(ws.last.id, earlier);
  ws.receive({ id: earlier, value: null });
  await tick();
  assert.equal(owner.chats.getState().error, "Save failed");
  assert.match(sessionStorage.getItem(key)!, /latest/);
  assert.equal(ws.last.command?.action?.draft, "latest");
  ws.receive({ id: ws.last.id, value: null });
  await tick();
  assert.equal(owner.chats.getState().error, undefined);
  assert.equal(sessionStorage.getItem(key), null);
});

test("a consumed generation removes only the submitted edit and revocation erases unsaved text", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const newer of [false, true]) {
    const { owner, ws, open } = await openDraftPhone();
    const actions = chatActions(owner);
    actions.setDraft("id", "original");
    const sent = actions.submit(owner.chats.getState().threads.id!, "original");
    assert.equal(ws.last.command?.action?.type, "submit");
    assert.deepEqual(
      ws.sent.at(-2)?.command?.action,
      { type: "setDraft", draftRevision: 0, draft: "original", draftGeneration: 3 },
      "Guard the first save before Send",
    );
    if (newer) actions.setDraft("id", "a newer edit");
    ws.close();
    await sent;
    t.mock.timers.tick(250);
    await tick();
    const restored = open(4);
    assert.equal(owner.chats.getState().threads.id?.draft, newer ? "a newer edit" : "");
    assert.deepEqual(
      restored.sent.slice(1).map((p) => p.command?.action?.type),
      newer ? ["setDraft"] : [],
    );
    actions.setDraft("id", "private edit");
    assert.match(sessionStorage.getItem("tuki.unsavedDrafts")!, /private edit/);
    restored.onclose?.({ code: 4401 });
    assert.equal(sessionStorage.getItem("tuki.unsavedDrafts"), null);
  }
});

test("incoming views cannot hide a broken outgoing phone connection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  const doc = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "document", before);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const api = platform(async () => ({ url: "mock", token: "test" }), undefined, {
    cookie: true,
    closed: () => {},
  });
  setWindow({ tuki: api });
  const start = api.remote.start();
  await tick();
  const ws = currentSocket();
  ws.open();
  const view = {
    selected: "log",
    threads: { log: { draft: "" } },
    chat: {},
    outbox: { images: [], queue: [] },
  };
  ws.receive({ view });
  await start;
  for (let second = 0; second < 5; second++) {
    ws.receive({ view });
    t.mock.timers.tick(1000);
  }
  assert.equal(ws.last.command?.type, "ping");
  ws.receive({ id: ws.last.id, value: null });
  await tick();
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(30000);
  assert.equal(ws.sent.length, 2);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  for (let second = 0; second < 8; second++) {
    ws.receive({ view });
    t.mock.timers.tick(1000);
  }
  assert.equal(ws.readyState, 3);
  assert.equal(useChats.getState().disconnected, true);
});

for (const submit of [false, true])
  test(
    submit
      ? "a send lost upstream keeps unsaved changes when another device sends the older draft"
      : "a lost edit acknowledgement cannot restore the draft another phone sent",
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const owner = createHost("", (): Platform => api);
      const api = platform(
        async () => ({ url: "mock", token: "test" }),
        undefined,
        { cookie: true, closed: () => {} },
        owner,
      );
      setWindow({ tuki: api });
      const start = api.remote.start();
      await tick();
      function connectPhone(generation: number) {
        const ws = currentSocket();
        ws.open();
        ws.receive({
          view: {
            selected: "id",
            threads: {
              id: { id: "id", draft: generation ? "" : "review", draftGeneration: generation },
            },
            remoteAccess: { id: "phone" },
            chat: {},
            outbox: { queue: [], images: [] },
          },
        });
        return ws;
      }
      const ws = connectPhone(0);
      await start;
      chatActions(owner).setDraft("id", "review the park");
      t.mock.timers.tick(200);
      assert.equal(ws.last.command?.action?.type, "setDraft");
      const sent =
        submit && chatActions(owner).submit(owner.chats.getState().threads.id!, "review the park");
      if (submit) assert.equal(ws.last.command?.action?.type, "submit");
      ws.close();
      await sent;
      t.mock.timers.tick(250);
      await tick();
      const next = connectPhone(1);
      assert.equal(owner.chats.getState().threads.id?.draft, "");
      assert.equal(next.sent.length, 1);
      assert.deepEqual(
        owner.chats.getState().recoveredDrafts?.map((copy) => copy.text),
        ["review the park"],
      );
      next.onclose?.({ code: 4401 });
      assert.equal(owner.chats.getState().recoveredDrafts, undefined);
    },
  );

test("continuous edits wait for the writer's revision before a queued Send", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { owner, ws } = await openDraftPhone();
  const actions = chatActions(owner);
  const current = () => owner.chats.getState().threads.id!;
  const publish = (draft: string, draftRevision: number, draftGeneration = 3) =>
    ws.receive({
      view: {
        selected: "id",
        threads: { id: { id: "id", draft, draftGeneration, draftRevision } },
      },
    });
  actions.setDraft("id", "R");
  t.mock.timers.tick(200);
  const first = ws.last;
  actions.setDraft("id", "Ri");
  t.mock.timers.tick(200);
  publish("R", 1);
  actions.setDraft("id", "River");
  const sent = actions.submit(current(), "River");
  assert.equal(ws.last, first);
  assert.equal(current().draft, "River");
  ws.receive({ id: first.id, value: null });
  await tick();
  const save = ws.sent.at(-2)!;
  assert.deepEqual(save.command?.action, {
    type: "setDraft",
    draft: "River",
    draftRevision: 1,
    draftGeneration: 3,
  });
  const submit = ws.last;
  assert.equal(submit.command?.action?.type, "submit");
  assert.equal(submit.command?.action?.afterDraft, 1);
  actions.setDraft("id", "Next");
  publish("River", 2);
  ws.receive({ id: save.id, value: null });
  await tick();
  t.mock.timers.tick(300);
  assert.equal(ws.last, submit);
  publish("", 3, 4);
  ws.receive({ id: submit.id, value: null });
  assert.equal(await sent, true);
  t.mock.timers.tick(200);
  assert.equal(current().draft, "Next");
  assert.deepEqual(ws.last.command?.action, {
    type: "setDraft",
    draft: "Next",
    draftRevision: 3,
    draftGeneration: 4,
  });
  assert.equal(owner.chats.getState().recoveredDrafts, undefined);
});

for (const phase of ["debounce", "pending", "offline", "after echo"] as const)
  test("a competing replacement during " + phase + " keeps the local copy separate", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { owner, ws, api } = await openDraftPhone();
    const actions = chatActions(owner);
    actions.setDraft("id", "Local");
    if (phase !== "debounce") t.mock.timers.tick(200);
    const save = ws.last;
    if (phase === "after echo")
      ws.receive({
        view: {
          selected: "id",
          threads: { id: { id: "id", draft: "Local", draftGeneration: 3, draftRevision: 1 } },
        },
      });
    actions.setDraft("id", "Local changes");
    let target = ws;
    if (phase === "offline") {
      ws.close();
      t.mock.timers.tick(250);
      await tick();
      target = currentSocket();
      target.open();
    }
    const count = target.sent.length;
    target.receive({
      view: {
        selected: "id",
        remoteAccess: { id: "phone" },
        threads: {
          id: {
            id: "id",
            draft: "Shared",
            draftGeneration: 3,
            draftRevision: phase === "after echo" ? 2 : 1,
          },
        },
        chat: {},
        outbox: { queue: [], images: [] },
      },
    });
    if (phase === "pending") ws.receive({ id: save.id, error: "The draft changed." });
    if (phase === "after echo") ws.receive({ id: save.id, value: null });
    await tick();
    t.mock.timers.tick(500);
    assert.equal(owner.chats.getState().threads.id?.draft, "Shared");
    assert.deepEqual(
      owner.chats.getState().recoveredDrafts?.map((copy) => copy.text),
      ["Local changes"],
    );
    assert.equal(target.sent.length, count);
    assert.match(sessionStorage.getItem("tuki.unsavedDrafts")!, /Local changes/);
    api.remote.dismissRecovered?.(
      owner.chats.getState().recoveredDrafts!.find((copy) => copy.text === "Local changes")!.id,
    );
    assert.equal(sessionStorage.getItem("tuki.unsavedDrafts"), null);
    assert.equal(owner.chats.getState().threads.id?.draft, "Shared");
  });

test("an older server cannot receive an unguarded replacement or a dependent send", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { owner, ws } = await openDraftPhone();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", draft: "", draftGeneration: 3, draftRevision: undefined } },
    },
  });
  const actions = chatActions(owner);
  actions.setDraft("id", "Kept locally");
  t.mock.timers.tick(200);
  assert.match(owner.chats.getState().error ?? "", /Update the Tuki host/);
  assert.equal(await actions.submit(owner.chats.getState().threads.id!, "Kept locally"), false);
  assert.equal(ws.sent.length, 1);
  assert.match(sessionStorage.getItem("tuki.unsavedDrafts")!, /Kept locally/);
});

for (const newer of [false, true])
  test(
    "a matching echo followed by rejection releases the stale base, newer typing " + newer,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const { owner, ws, api } = await openDraftPhone();
      const actions = chatActions(owner);
      actions.setDraft("id", "Same");
      const synced = api.remote.syncDraft("id");
      const save = ws.last;
      ws.receive({
        view: {
          selected: "id",
          threads: { id: { id: "id", draft: "Same", draftGeneration: 3, draftRevision: 1 } },
        },
      });
      if (newer) actions.setDraft("id", "Same path");
      ws.receive({ id: save.id, error: "" });
      await assert.rejects(synced, /Check your draft/);
      t.mock.timers.tick(300);
      assert.equal(ws.last, save);
      assert.equal(owner.chats.getState().threads.id?.draft, "Same");
      assert.deepEqual(
        owner.chats.getState().recoveredDrafts?.map((copy) => copy.text),
        newer ? ["Same path"] : [],
      );
      actions.setDraft("id", "Explicit edit");
      t.mock.timers.tick(200);
      assert.deepEqual(ws.last.command?.action, {
        type: "setDraft",
        draft: "Explicit edit",
        draftGeneration: 3,
        draftRevision: 1,
      });
    },
  );

for (const offline of [true, false])
  test("editing past a waiting Send keeps both texts, disconnected " + offline, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { owner, ws } = await openDraftPhone();
    const actions = chatActions(owner);
    actions.setDraft("id", "First");
    t.mock.timers.tick(200);
    const save = ws.last;
    actions.setDraft("id", "Intended");
    const pending = actions.submit(owner.chats.getState().threads.id!, "Intended");
    actions.setDraft("id", "Newer");
    ws.receive({
      view: {
        selected: "id",
        threads: { id: { id: "id", draft: "First", draftGeneration: 3, draftRevision: 1 } },
      },
    });
    if (offline) ws.close();
    else ws.receive({ id: save.id, value: null });
    assert.equal(await pending, false);
    assert.deepEqual(
      owner.chats.getState().recoveredDrafts?.map((copy) => copy.text),
      ["Intended"],
    );
    assert.equal(owner.chats.getState().threads.id?.draft, "Newer");
    if (!offline) assert.equal(ws.last.command?.action?.draft, "Newer");
    assert.ok(!ws.sent.some((p) => p.command?.action?.type === "submit"));
  });

test("a direction already held in the queue needs no second recovery copy", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { owner, ws } = await openDraftPhone();
  const actions = chatActions(owner);
  actions.setDraft("id", "Check the route");
  const pending = actions.submit(owner.chats.getState().threads.id!, "Check the route", {
    steerTurn: "turn",
  });
  const save = ws.sent.at(-2)!;
  const send = ws.last;
  assert.equal(send.command?.action?.steerTurn, "turn");
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", draft: "Check the route", draftGeneration: 3, draftRevision: 1 } },
    },
  });
  ws.receive({ id: save.id, value: null });
  await tick();
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", draft: "", draftGeneration: 4, draftRevision: 2 } },
      outbox: { queue: [{ id: "held", text: "Check the route", revision: "review" }], images: [] },
    },
  });
  ws.receive({ id: send.id, error: "The agent did not accept this direction." });
  assert.equal(await pending, false);
  assert.equal(owner.chats.getState().threads.id?.draft, "");
  assert.equal(owner.chats.getState().chats.id!.queue[0]!.id, "held");
  assert.equal(owner.chats.getState().recoveredDrafts, undefined);
});

for (const outcome of ["conflict", "failed save", "saved", "revoked"] as const)
  test(
    "a superseded immediate Send preserves both edits except on revocation: " + outcome,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const { owner, ws, api } = await openDraftPhone();
      const actions = chatActions(owner);
      actions.setDraft("id", "Intended");
      if (outcome === "saved") {
        t.mock.timers.tick(200);
        ws.receive({
          view: {
            selected: "id",
            threads: { id: { id: "id", draft: "Intended", draftGeneration: 3, draftRevision: 1 } },
          },
        });
        ws.receive({ id: ws.last.id, value: null });
        await tick();
      }
      const pending = actions.submit(owner.chats.getState().threads.id!, "Intended");
      const save = ws.sent.at(-2)!;
      const submit = ws.last;
      assert.equal(submit.command?.action?.type, "submit");
      actions.setDraft("id", "Newer");
      if (outcome === "revoked") ws.onclose?.({ code: 4401 });
      else {
        if (outcome === "conflict")
          ws.receive({
            view: {
              selected: "id",
              threads: { id: { id: "id", draft: "Shared", draftGeneration: 3, draftRevision: 1 } },
            },
          });
        if (outcome !== "saved") ws.receive({ id: save.id, error: "Save failed" });
        ws.receive({ id: submit.id, error: "Message not sent" });
      }
      assert.equal(await pending, false);
      const key = "tuki.unsavedDrafts";
      const state = owner.chats.getState();
      if (outcome === "revoked") {
        assert.equal(sessionStorage.getItem(key), null);
        assert.equal(state.recoveredDrafts, undefined);
        return;
      }
      assert.equal(state.threads.id?.draft, outcome === "conflict" ? "Shared" : "Newer");
      assert.deepEqual(
        state.recoveredDrafts?.map((copy) => copy.text),
        outcome === "conflict" ? ["Newer", "Intended"] : ["Intended"],
      );
      assert.match(sessionStorage.getItem(key)!, /Intended/);
      assert.match(sessionStorage.getItem(key)!, /Newer/);
      assert.equal(api.remote.canReload?.(), false);
      api.remote.dismissRecovered?.(
        owner.chats.getState().recoveredDrafts!.find((copy) => copy.text === "Intended")!.id,
      );
      assert.equal(api.remote.canReload?.(), false);
      if (outcome === "conflict") {
        api.remote.dismissRecovered?.(
          owner.chats.getState().recoveredDrafts!.find((copy) => copy.text === "Newer")!.id,
        );
        assert.equal(api.remote.canReload?.(), true);
        assert.equal(sessionStorage.getItem(key), null);
      }
    },
  );

for (const action of [
  "newSideChat",
  "stashPrompt",
  "restoreStashedPrompt",
  "attachImages",
] as const)
  test(action + " waits for the latest edit even behind another save", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { owner, ws, api } = await openDraftPhone();
    const actions = chatActions(owner);
    actions.setDraft("id", "/side A");
    t.mock.timers.tick(200);
    const first = ws.last;
    const draft = "/side AB";
    actions.setDraft("id", draft);
    const pending =
      action === "newSideChat"
        ? actions.newSideChat("id", undefined, "AB", draft)
        : action === "attachImages"
          ? actions.attachImages(owner.chats.getState().threads.id!, [], { draft, at: 0 })
          : api.remote.request({
              type: "thread",
              threadId: "id",
              action:
                action === "stashPrompt"
                  ? { type: action, draft }
                  : { type: action, draft, id: "stashed" },
            });
    assert.equal(ws.last, first);
    function confirm(draft: string, draftRevision: number) {
      ws.receive({
        view: {
          selected: "id",
          threads: { id: { id: "id", draft, draftGeneration: 3, draftRevision } },
        },
      });
      ws.receive({ id: ws.last.id, value: null });
    }
    confirm("/side A", 1);
    await tick();
    assert.equal(ws.last.command?.action?.draft, draft);
    assert.equal(ws.last.command?.action?.type, "setDraft");
    confirm(draft, 2);
    await tick();
    assert.equal(ws.last.command?.action?.type ?? ws.last.command?.type, action);
    ws.receive({ id: ws.last.id, value: "child" });
    await pending;
  });

test("returning an answer waits for this draft only and preserves the reviewed child", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { owner, ws, api } = await openDraftPhone();
  const actions = chatActions(owner);
  const command = {
    type: "thread",
    threadId: "id",
    action: {
      type: "returnToParent",
      childId: "side",
      answerRevision: "lake",
      draftRevision: 0,
      reviewed: { draft: "@", files: [], attachmentIds: [], provider: "codex" },
      mentionAt: 0,
    },
  } satisfies WorkspaceCommand;
  actions.setDraft("id", "@");
  const first = api.remote.request(command);
  const save = ws.last;
  assert.equal(save.command?.action?.type, "setDraft");
  actions.setDraft("id", "@r");
  ws.receive({ id: save.id, value: null });
  await assert.rejects(first, /Check your draft/);
  assert.equal(ws.last.command?.action?.draft, "@r");
  const second = api.remote.request({
    ...command,
    action: { ...command.action, reviewed: { ...command.action.reviewed, draft: "@r" } },
  });
  ws.receive({
    view: {
      selected: "id",
      threads: {
        id: { id: "id", draft: "@r", draftGeneration: 3, draftRevision: 2 },
        side: { id: "side", answerRevision: "summit" },
      },
    },
  });
  ws.receive({ id: ws.last.id, value: null });
  await tick();
  assert.deepEqual(ws.last.command?.action, {
    ...command.action,
    reviewed: { ...command.action.reviewed, draft: "@r" },
    draftRevision: 2,
  });
  actions.setDraft("id", "New notes");
  ws.receive({ id: ws.last.id, error: "The answer changed." });
  await assert.rejects(second, /answer changed/);
  assert.equal(owner.chats.getState().threads.id?.draft, "New notes");
  assert.equal(
    ws.sent.filter((frame) => frame.command?.action?.type === "returnToParent").length,
    1,
  );
});

test("a side chat cannot consume a matching command after a competing edit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { owner, ws } = await openDraftPhone();
  const actions = chatActions(owner);
  const draft = "/side Garden";
  actions.setDraft("id", draft);
  const pending = actions.newSideChat("id", undefined, "Garden", draft);
  ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", draft, draftGeneration: 3, draftRevision: 1 } },
    },
  });
  ws.receive({ id: ws.last.id, error: "Stale draft" });
  await assert.rejects(pending, /Check your draft/);
  assert.ok(!ws.sent.some((packet) => packet.command?.type === "newSideChat"));
});

test("a competing edit preserves shared file positions and refuses the waiting diff append", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { owner, ws, api } = await openDraftPhone();
  const actions = chatActions(owner);
  function publish(draft: string, at: number, draftRevision: number) {
    ws.receive({
      view: {
        selected: "id",
        threads: {
          id: {
            id: "id",
            draft,
            draftGeneration: 3,
            draftRevision,
            draftFiles: [{ id: "map", at }],
          },
        },
      },
    });
  }
  publish("Route", 2, 0);
  const draft = "My route";
  actions.setDraft("id", draft, [{ id: "map", at: 5 }]);
  const append = api.remote.request({
    type: "thread",
    threadId: "id",
    action: { type: "appendDiffComments", draft, feedback: "Check the crossing." },
  });
  const save = ws.last;
  assert.equal(save.command?.action?.type, "setDraft");
  publish("New route", 7, 1);
  ws.receive({ id: save.id, error: "The draft changed." });
  await assert.rejects(append, /Check your draft/);
  assert.equal(ws.last, save);
  const state = owner.chats.getState();
  assert.equal(state.threads.id?.draft, "New route");
  assert.deepEqual(state.threads.id?.draftFiles, [{ id: "map", at: 7 }]);
  assert.deepEqual(
    state.recoveredDrafts?.map((copy) => copy.text),
    [draft],
  );
  assert.equal(api.remote.canReload?.(), false);
});

for (const order of ["view first", "send reply first", "both replies first"] as const)
  for (const typing of [false, true])
    test(
      "a stale Send cannot recover someone else's submitted text, newer typing " +
        typing +
        ", " +
        order,
      async (t) => {
        t.mock.timers.enable({ apis: ["setTimeout"] });
        const { owner, ws, api } = await openDraftPhone();
        const publish = (draft: string, draftGeneration: number, draftRevision: number) =>
          ws.receive({
            view: {
              selected: "id",
              threads: { id: { id: "id", draft, draftGeneration, draftRevision } },
            },
          });
        publish("Shared", 3, 1);
        const sent = chatActions(owner).submit(owner.chats.getState().threads.id!, "Shared");
        assert.equal(ws.last.command?.action?.type, "submit");
        if (typing) chatActions(owner).setDraft("id", "Next");
        if (order === "view first") publish("", 4, 2);
        ws.receive({ id: ws.last.id, error: "This draft changed or was already sent." });
        assert.equal(await sent, false);
        if (order === "send reply first") publish("", 4, 2);
        if (order !== "view first" && typing) {
          assert.equal(ws.last.command?.action?.draft, "Next");
          ws.receive({ id: ws.last.id, error: "Previous generation" });
          await tick();
        }
        if (order === "both replies first") {
          publish("", 4, 2);
          await tick();
        }
        assert.equal(owner.chats.getState().threads.id?.draft, typing ? "Next" : "");
        assert.equal(owner.chats.getState().recoveredDrafts, undefined);
        if (typing) {
          assert.equal(api.remote.canReload?.(), false);
          assert.deepEqual(ws.last.command?.action, {
            type: "setDraft",
            draft: "Next",
            draftGeneration: 4,
            draftRevision: 2,
          });
          ws.receive({ id: ws.last.id, value: null });
          await tick();
        }
        assert.equal(sessionStorage.getItem("tuki.unsavedDrafts"), null);
        assert.equal(api.remote.canReload?.(), true);
      },
    );

test("only a still-live question keeps local answers across selection and reconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { questionDrafts } = await import("../chat/questionDrafts.ts");
  const host = createHost("", (): Platform => api);
  const api = platform(async () => ({ url: "mock", token: "fixture" }), undefined, undefined, host);
  setWindow({ tuki: api });
  const start = api.remote.start();
  await tick();
  const first = currentSocket();
  const question = {
    type: "question",
    requestId: "same",
    message: "Choose",
    schema: "{}",
    url: null,
  };
  const thread = { draft: "", waiting: true, sessionId: "walk" };
  const view = {
    selected: "a",
    threads: { a: thread, b: thread },
    chat: { permissions: [question] },
    outbox: { images: [], queue: [] },
  };
  first.open();
  first.receive({ view });
  await start;
  const drafts = questionDrafts(host);
  const original = drafts.get("a");
  assert.ok(original);
  original.answers = new FormData();
  original.answers.set("route", "Hill");
  first.receive({ view: { ...view, selected: "b" } });
  assert.equal(drafts.get("b")?.answers, undefined);
  assert.equal(questionDrafts(localHost).get("a"), undefined);
  first.close();
  t.mock.timers.tick(250);
  await tick();
  const next = currentSocket();
  next.open();
  next.receive({ view });
  assert.equal(drafts.get("a")?.answers?.get("route"), "Hill");
  assert.equal(next.sent.length, 1);
  next.receive({
    view: { selected: "a", chat: { permissions: [{ ...question, message: "New" }] } },
  });
  assert.notEqual(drafts.get("a"), original);
  assert.equal(drafts.get("a")?.answers, undefined);
  next.receive({
    view: {
      selected: "a",
      chat: { permissions: [] },
      threads: { b: { ...thread, waiting: false } },
    },
  });
  assert.equal(drafts.get("a"), undefined);
  assert.equal(drafts.get("b"), undefined);
  next.receive({ view });
  assert.equal(drafts.get("a")?.answers, undefined);
  next.receive({
    view: { ...view, chat: { permissions: [{ ...question, url: "https://example.org" }] } },
  });
  assert.equal(drafts.get("a"), undefined);
  next.receive({ view });
  host.lifetime.abort();
  assert.equal(drafts.get("a"), undefined);
});

test("matching text in different conversations survives reload and stale dismissal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api, owner, ws } = await openDraftPhone();
  const text = "Same note\n  preserve spacing ";
  const other = { id: "other", title: "Other", draft: "", draftGeneration: 3, draftRevision: 0 };
  ws.receive({ view: { selected: "id", threads: { other } } });
  api.remote.setDraft("id", text);
  api.remote.setDraft("other", text);
  ws.receive({
    view: {
      selected: "other",
      threads: { id: null, other: { ...other, draft: "Shared", draftRevision: 1 } },
    },
  });
  const copies = owner.chats.getState().recoveredDrafts!;
  assert.equal(copies.length, 2);
  assert.deepEqual(
    copies.map((copy) => [copy.threadId, copy.text]),
    [
      ["id", text],
      ["other", text],
    ],
  );
  const [first, second] = copies;
  assert.ok(first && second && first.id !== second.id);
  const reload = await openDraftPhone();
  assert.deepEqual(reload.owner.chats.getState().recoveredDrafts, copies);
  reload.api.remote.dismissRecovered?.(first.id);
  reload.api.remote.dismissRecovered?.(first.id);
  assert.deepEqual(reload.owner.chats.getState().recoveredDrafts, [second]);
  reload.api.remote.setDraft("id", text);
  reload.ws.receive({
    view: {
      selected: "id",
      threads: { id: { id: "id", draft: "Shared", draftGeneration: 3, draftRevision: 1 } },
    },
  });
  reload.api.remote.dismissRecovered?.(first.id);
  const again = await openDraftPhone();
  const remaining = again.owner.chats.getState().recoveredDrafts!;
  assert.deepEqual(
    remaining.map((copy) => copy.text),
    [text, text],
  );
  assert.deepEqual(remaining[0], second);
  assert.notEqual(remaining[1]?.id, first.id);
  t.mock.timers.tick(500);
  const replacement = await openDraftPhone("different");
  assert.equal(replacement.owner.chats.getState().recoveredDrafts, undefined);
  assert.equal(sessionStorage.getItem("tuki.unsavedDrafts"), null);
  for (const socket of [ws, reload.ws, again.ws, replacement.ws])
    assert.equal(socket.sent.length, 1);
});

test("old text-only copies remain readable without guessing a source", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  sessionStorage.setItem(
    "tuki.unsavedDrafts",
    JSON.stringify({ pairing: "phone", edits: [], recovered: ["Old draft", null, {}, 42] }),
  );
  const { owner, api } = await openDraftPhone();
  const copies = owner.chats.getState().recoveredDrafts!;
  assert.equal(copies.length, 1);
  assert.equal(copies[0]?.text, "Old draft");
  assert.equal(copies[0]?.threadId, undefined);
  api.remote.dismissRecovered?.(copies[0]!.id);
  assert.equal(sessionStorage.getItem("tuki.unsavedDrafts"), null);
});

test("the local web reload warning follows the latest edit through reconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const owner = createHost("", (): Platform => api);
  const api = platform(async () => ({ url: "mock", token: "test" }), undefined, undefined, owner);
  const tab = Object.assign(new EventTarget(), { tuki: api });
  setWindow(tab);
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    value: {
      documentElement: { hasAttribute: (name: string) => name === "data-warn-before-unload" },
    },
    configurable: true,
  });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "document", before);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const canLeave = () => tab.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  function open() {
    const ws = currentSocket();
    ws.open();
    ws.receive({
      view: {
        selected: "id",
        threads: { id: { id: "id", draft: "", draftGeneration: 3, draftRevision: 0 } },
        chat: {},
        outbox: { queue: [], images: [] },
      },
    });
    return ws;
  }
  const start = api.remote.start();
  await tick();
  const ws = open();
  await start;
  assert.equal(canLeave(), true);
  api.remote.setDraft("id", "First");
  assert.equal(canLeave(), false);
  t.mock.timers.tick(200);
  const first = ws.last;
  api.remote.setDraft("id", "Later");
  ws.receive({ id: first.id, value: null });
  await tick();
  assert.equal(canLeave(), false);
  ws.close();
  api.remote.setDraft("id", "Offline");
  assert.equal(canLeave(), false);
  assert.equal(sessionStorage.getItem("tuki.unsavedDrafts"), null);
  t.mock.timers.tick(500);
  await tick();
  const next = open();
  assert.equal(canLeave(), false);
  assert.equal(next.sent.length, 1);
  const copy = owner.chats.getState().recoveredDrafts!.at(-1)!;
  assert.equal(copy.text, "Offline");
  api.remote.dismissRecovered?.(copy.id);
  assert.equal(canLeave(), true);
});
