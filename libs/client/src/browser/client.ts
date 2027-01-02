import type {
  BrowserCommand,
  BrowserEvent,
  BrowserInspection,
  BrowserDetailRequest,
  BrowserShot,
  BrowserState,
  FrameHeader,
} from "@tuki/protocol";
import { z } from "zod";
import type { BrowserShortcut } from "../platform/browser";
import { hostKey, localHost } from "../host/host";
import { historyFor, record, type History } from "./history";

const frameHeader = z.object({
  id: z.string().min(1),
  width: z.uint32().positive(),
  height: z.uint32().positive(),
});
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** A streamed frame of the watched tab: its viewport size and the JPEG to draw. */
export interface Frame {
  header: FrameHeader;
  image: Blob;
}

export type Challenge = Extract<BrowserEvent, { type: "challenge" }>;
export type Picker = Extract<BrowserEvent, { type: "picker" }>;
export type BrowserView = BrowserState & { awaitingNative?: boolean };

export type Shot = BrowserShot & {
  id: string;
  url: string;
  width: number;
  height: number;
  phone: boolean;
};
export type Zoom = number | "fit";
export interface BrowserSession {
  before?: Shot;
  phone?: boolean;
  zooms?: Map<string, Zoom>;
}

type Pending = {
  resolve: (event: Exclude<BrowserEvent, { type: "state" | "picker" }>) => void;
  reject: (error: Error) => void;
};
type Action = "close" | "back" | "forward" | "reload" | "stop";

type Input = Extract<BrowserCommand, { type: "mouse" | "key" | "insertText" }>;
type Request = Exclude<
  BrowserCommand,
  Input | { type: "watch" | "captureComparison" | "inspectElement" }
>;

export type PreviewProject = { threadId: string; root: string };

/**
 * The browser of the server this client signed in to, shared by all its clients. One
 * socket carries tab state, commands and the frames of the tab this window streams.
 */
export class BrowserClient {
  // A shared tab carries no authority to launch another viewer's project.
  private projects = new Map<string, PreviewProject>();
  projectFor(id: string) {
    return this.projects.get(id);
  }
  state: BrowserView | undefined;
  // The panel can unmount while its viewer still owns the comparison.
  session?: BrowserSession;
  private previews = new Map<string, string>();
  private rendering = new Map<string, Promise<string>>();
  private nativeReady = false;
  private socket: WebSocket | undefined;
  private connecting = false;
  private next = 1;
  private pending = new Map<number, Pending>();
  private queued: string[] = [];
  private watching: string | null = null;
  private retry = 0;
  // Status observers do not watch a tab. Only an open panel handles popups.
  private startupListeners = new Set<() => void>();
  onStartup = (notify: () => void) => {
    this.startupListeners.add(notify);
    return () => void this.startupListeners.delete(notify);
  };
  startup = () => this.state?.startup;
  private states = new Set<(state: BrowserView) => void>();
  private challenges = new Map<string, Challenge>();
  private challengeListeners = new Set<() => void>();
  challenge = (tab: string | null | undefined) => (tab ? this.challenges.get(tab) : undefined);
  onChallenge = (listener: () => void) => {
    this.challengeListeners.add(listener);
    return () => void this.challengeListeners.delete(listener);
  };
  private pickers = new Set<(event: Picker) => void>();
  private selected?: string;
  private openers = new Map<string, string>();
  private newAddress?: string;
  focusNewAddress(id: string) {
    if (this.newAddress !== id) return false;
    this.newAddress = undefined;
    return true;
  }
  private frames = new Set<(frame: Frame) => void>();
  private shows = new Set<(id: string) => void>();
  private lists = new Set<() => void>();
  onList = (notify: () => void) => {
    this.lists.add(notify);
    return () => void this.lists.delete(notify);
  };
  closedOpener?: string;
  get mountedPage() {
    return this.states.size ? this.state?.activeId : undefined;
  }

  // A successful open can be acknowledged before the next tab list arrives.
  get pendingPage() {
    return this.selected && !this.state?.tabs.some((tab) => tab.id === this.selected)
      ? this.selected
      : undefined;
  }

  private connect() {
    if (this.socket || this.connecting) return;
    this.connecting = true;
    void localHost.platform.browser
      .endpoint()
      .then((url) => this.openSocket(url))
      .catch((error) => this.reconnect(error))
      .finally(() => (this.connecting = false));
  }

  private openSocket(url: string) {
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    let firstState = true;
    socket.onopen = () => {
      if (this.watching) this.write({ type: "watch", id: this.watching });
      for (const message of this.queued.splice(0)) socket.send(message);
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      if (typeof event.data !== "string") return this.frame(event.data);
      const message = JSON.parse(event.data) as BrowserEvent;
      if (firstState && message.type === "state") {
        firstState = false;
        const { nativeKey } = localHost.platform.browser;
        if (message.state.host === "desktop" && nativeKey)
          void this.registerNative(socket, nativeKey);
        else this.retry = 0;
      }
      this.receive(message);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.reconnect(new Error("The browser disconnected."));
    };
  }

  // A native click can open a popup on a page another viewer navigated.
  // Keep the guest hidden until the server can route that click to this socket.
  private async registerNative(socket: WebSocket, nativeKey: () => Promise<string>) {
    try {
      const key = await nativeKey();
      if (this.socket !== socket) return;
      await this.request({ type: "nativeViewer", key });
      if (this.socket !== socket) return;
      this.retry = 0;
      this.nativeReady = true;
      if (this.state) this.publishView(this.state);
    } catch {
      if (this.socket === socket) socket.close();
    }
  }

  private reconnect(error: Error) {
    this.socket = undefined;
    this.nativeReady = false;
    this.challenges.clear();
    if (this.state?.host === "desktop" || this.state?.startup)
      this.publishView({ ...this.state, startup: undefined });
    for (const notify of this.challengeListeners) notify();
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
    this.queued.length = 0;
    const delay = Math.min(5000, 250 * 2 ** this.retry++);
    window.setTimeout(() => this.connect(), delay);
  }

  private receive(event: BrowserEvent) {
    if (event.type === "history") {
      if (!event.closed) this.visit?.(event.tab, event.url);
      const entry = { url: event.url, id: crypto.randomUUID(), time: Date.now() };
      void this.changeHistory((data) => record(data, entry, event.closed)).catch(localHost.report);
      return;
    }
    if (event.type === "popup") {
      if (this.selected === event.opener && this.states.size) {
        this.openers.set(event.tab, event.opener);
        this.reveal(event.tab);
      }
      return;
    }
    if (event.type === "challenge" || event.type === "challengeClosed") {
      if (event.type === "challenge") this.challenges.set(event.tab, event);
      else
        for (const [tab, c] of this.challenges)
          if (c.challenge === event.challenge) this.challenges.delete(tab);
      for (const notify of this.challengeListeners) notify();
      return;
    }
    if (event.type === "picker") {
      if (event.tab === this.watching) for (const listener of this.pickers) listener(event);
      return;
    }
    if (event.type === "state") {
      this.receiveList(event.state);
      return;
    }
    const pending = this.pending.get(event.id);
    if (!pending) return;
    this.pending.delete(event.id);
    if (event.type === "reply" && event.error) pending.reject(new Error(event.error));
    else pending.resolve(event);
  }

  private receiveList(state: BrowserState) {
    this.closedOpener =
      this.selected && !state.tabs.some((t) => t.id === this.selected)
        ? this.openers.get(this.selected)
        : undefined;
    for (const id of this.projects.keys())
      if (!state.tabs.some((tab) => tab.id === id)) this.projects.delete(id);
    const before = this.session?.before;
    if (this.session && before && !state.tabs.some((t) => t.id === before.id))
      this.session.before = undefined;
    for (const [key, id] of this.previews)
      if (!state.tabs.some((t) => t.id === id && t.kind === "html" && !t.agentOwned))
        this.previews.delete(key);
    for (const tab of this.challenges.keys())
      if (!state.tabs.some((t) => t.id === tab)) this.challenges.delete(tab);
    // An open panel can contain an unfinished address or HTML without a tab.
    // Keep that empty selection until this viewer opens or selects a tab.
    const editingBlank = this.states.size > 0 && this.state?.activeId === null;
    let activeId = state.tabs.find((t) => t.id === this.selected)?.id;
    if (!activeId && this.selected && this.state) {
      // A popup can close before the first snapshot that would have included it.
      const available = new Set(state.tabs.filter((t) => !t.agentOwned).map((t) => t.id));
      const opener = this.openers.get(this.selected);
      if (opener && available.has(opener)) activeId = opener;
      else {
        const previous = this.state.tabs;
        const index = previous.findIndex((t) => t.id === this.selected);
        if (index >= 0)
          activeId =
            previous.slice(index + 1).find((t) => available.has(t.id))?.id ??
            previous.slice(0, index).findLast((t) => available.has(t.id))?.id;
      }
    }
    for (const id of this.openers.keys())
      if (!state.tabs.some((t) => t.id === id)) this.openers.delete(id);
    const next = activeId ?? (editingBlank ? null : state.activeId);
    this.selected = next ?? undefined;
    this.publishView(state, next);
    for (const listener of this.lists) listener();
  }

  // Local selection and native registration reuse the current list. They cannot
  // tell us whether a page acknowledged by an open reply has since closed.
  private publishView(state: BrowserState, activeId = state.activeId) {
    const changed = this.state?.startup !== state.startup;
    const awaitingNative =
      state.host === "desktop" && !!localHost.platform.browser.nativeKey && !this.nativeReady;
    this.state = { ...state, activeId, awaitingNative };
    if (changed) for (const notify of this.startupListeners) notify();
    for (const listener of this.states) listener(this.state);
  }

  select(id: string) {
    if (this.selected === id && this.state?.activeId === id) return;
    this.selected = id;
    if (this.state?.tabs.some((t) => t.id === id)) this.publishView(this.state, id);
  }

  onPicker(listener: (event: Picker) => void) {
    this.pickers.add(listener);
    return () => void this.pickers.delete(listener);
  }

  // Decode inline so another tab or socket cannot take over between receipt and delivery.
  private frame(data: unknown) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 2) return;
    const length = new DataView(data).getUint16(0);
    if (2 + length >= data.byteLength) return;
    let header: FrameHeader;
    try {
      header = frameHeader.parse(JSON.parse(utf8.decode(new Uint8Array(data, 2, length))));
    } catch {
      return;
    }
    if (header.id !== this.watching) return;
    const frame = {
      header,
      image: new Blob([new Uint8Array(data, 2 + length)], { type: "image/jpeg" }),
    };
    for (const listener of this.frames) listener(frame);
  }

  private write(command: BrowserCommand, id = 0) {
    const message = JSON.stringify({ id, command });
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(message);
    else if (id !== 0) {
      this.queued.push(message);
      this.connect();
    }
  }

  /** Sends a command and resolves with its reply value. */
  request(command: Request): Promise<string | undefined> {
    if (
      this.socket?.readyState !== WebSocket.OPEN &&
      command.type !== "open" &&
      command.type !== "render"
    )
      return Promise.reject(new Error("Browser disconnected."));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (event) => resolve(event.type === "reply" ? event.value : undefined),
        reject,
      });
      this.write(command, id);
    });
  }

  comparison(tab: string) {
    return this.inspect({ type: "captureComparison", id: tab }, (event) => {
      if (event.type !== "comparison") throw new Error("Missing comparison image.");
      return event.shot;
    });
  }

  element(
    tab: string,
    x: number,
    y: number,
    prepare = false,
    detail?: BrowserDetailRequest,
  ): Promise<BrowserInspection> {
    return this.inspect({ type: "inspectElement", id: tab, x, y, prepare, detail }, (event) => {
      if (event.type !== "element") throw new Error("Missing element.");
      return event.inspection;
    });
  }

  linkAt(id: string, x: number, y: number) {
    return this.inspect({ type: "linkAt", id, x, y }, (event) => {
      if (event.type !== "linkTarget") throw new Error("Could not inspect the link.");
      return event;
    });
  }

  private async inspect<T>(
    command: Extract<BrowserCommand, { type: "captureComparison" | "inspectElement" | "linkAt" }>,
    read: (event: BrowserEvent) => T,
  ): Promise<T> {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) throw new Error("Browser disconnected.");
    const id = this.next++;
    // Older hosts ignore unfamiliar commands. Never replay a capture after reconnect.
    const timeout = window.setTimeout(() => {
      this.pending.get(id)?.reject(new Error("Page inspection timed out."));
    }, 15000);
    try {
      return await new Promise<T>((resolve, reject) => {
        this.pending.set(id, {
          resolve: (event) => {
            try {
              resolve(read(event));
            } catch (error) {
              reject(error);
            }
          },
          reject,
        });
        this.write(command, id);
      });
    } finally {
      window.clearTimeout(timeout);
      this.pending.delete(id);
    }
  }

  /** Sends input without waiting. Input while disconnected is dropped. */
  input(command: Input) {
    this.write(command);
  }

  onChange = (callback: (state: BrowserView) => void) => {
    this.connect();
    this.states.add(callback);
    return () => void this.states.delete(callback);
  };

  /** Only a successful request from this viewer should reveal its panel. */
  onShow(callback: (id: string) => void) {
    this.connect();
    this.shows.add(callback);
    return () => void this.shows.delete(callback);
  }

  onShortcut(callback: (action: BrowserShortcut) => void) {
    return localHost.platform?.browser?.onShortcut?.(callback) ?? (() => {});
  }

  refreshFrame(id: string) {
    if (this.watching === id) this.write({ type: "watch", id });
  }

  /** Streams this tab's frames to `callback` until the returned function runs. */
  watch(id: string, callback: (frame: Frame) => void) {
    this.frames.add(callback);
    this.watching = id;
    this.connect();
    this.write({ type: "watch", id });
    return () => {
      this.frames.delete(callback);
      if (this.watching !== id) return;
      this.watching = null;
      this.write({ type: "watch" });
    };
  }

  private async openTab(
    command: Extract<Request, { type: "open" | "render" }>,
    project?: PreviewProject,
    show?: (id: string) => void,
  ) {
    // We learn the page ID only from the reply. A page listed and then closed
    // in the meantime must not displace the survivor or steal its focus.
    const seen = new Set<string>();
    const stop = this.onList(() => {
      for (const tab of this.state?.tabs ?? []) seen.add(tab.id);
    });
    const id = await this.request(command).finally(stop);
    if (!id) throw new Error("The browser did not return a tab.");
    if (seen.has(id) && !this.state?.tabs.some((tab) => tab.id === id)) return id;
    this.newAddress = command.type === "open" && !command.url ? id : undefined;
    return this.reveal(id, project, show);
  }

  private reveal(id: string, project?: PreviewProject, show?: (id: string) => void) {
    if (project) this.projects.set(id, project);
    this.select(id);
    if (show) show(id);
    else this.show(id);
    return id;
  }

  private show(id: string) {
    for (const listener of this.shows) listener(id);
  }

  openAddress(url: string, commit: (id: string) => void) {
    return this.open(url, (id) => {
      // Resolve the blank draft before deciding whether to retain its tab.
      commit(id);
      this.show(id);
    });
  }

  async preview(source: string, html: string, title: string, project?: PreviewProject) {
    // Offline tabs have immutable source. Index each edition without retaining or
    // downloading up to 2 MiB of HTML for every open tab.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html));
    const key = source + ":" + new Uint8Array(digest).join(".");
    const id = this.previews.get(key);
    if (id && this.state?.tabs.some((t) => t.id === id && t.kind === "html" && !t.agentOwned))
      return this.reveal(id, project);
    const pending = this.rendering.get(key);
    if (pending) return pending;
    const result = this.openTab({ type: "render", html, title }, project);
    this.rendering.set(key, result);
    try {
      const opened = await result;
      this.previews.set(key, opened);
      return opened;
    } finally {
      this.rendering.delete(key);
    }
  }

  private historyChanges = new EventTarget();
  private historyKey() {
    return hostKey(localHost, "browserHistory");
  }

  onHistory(refresh: () => void) {
    this.historyChanges.addEventListener("change", refresh);
    const channel = new BroadcastChannel(this.historyKey());
    channel.onmessage = refresh;
    return () => {
      channel.close();
      this.historyChanges.removeEventListener("change", refresh);
    };
  }

  readHistory() {
    return historyFor(this.historyKey());
  }

  private async changeHistory(change: (data: History) => void) {
    const key = this.historyKey();
    try {
      await historyFor(key, change);
    } catch {
      throw new Error("Could not save browser history on this device.");
    }
    this.historyChanges.dispatchEvent(new Event("change"));
    const channel = new BroadcastChannel(key);
    channel.postMessage(null);
    channel.close();
  }

  clearHistory() {
    return this.changeHistory((data) => {
      data.visits = [];
      data.closed = [];
    });
  }

  private visit?: (id: string, url: string) => void;
  async reopen() {
    await navigator.locks.request(this.historyKey(), { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      const last = (await this.readHistory()).closed[0];
      if (!last) throw new Error("No recently closed browser tabs.");
      // The visit can precede the Open reply. Only consume this entry once
      // the same viewer successfully commits the requested address.
      const visited = new Set<string>();
      let wake: (() => void) | undefined;
      this.visit = (tab, url) => {
        if (url === last.url) {
          visited.add(tab);
          wake?.();
        }
      };
      try {
        const id = await this.open(last.url);
        await new Promise<void>((resolve, reject) => {
          const timeout = window.setTimeout(() => finish(false), 15000);
          let seen = false;
          const check = () => {
            if (visited.has(id)) return finish(true);
            const tab = this.state?.tabs.find((tab) => tab.id === id);
            if (tab) seen = true;
            if (tab?.error || (seen && !tab)) finish(false);
          };
          const stop = this.onList(check);
          wake = check;
          function finish(ok: boolean) {
            window.clearTimeout(timeout);
            stop();
            if (ok) resolve();
            else
              reject(new Error("Could not reopen the page. It is still in recently closed tabs."));
          }
          check();
        });
      } finally {
        this.visit = undefined;
      }
      await this.changeHistory((data) => {
        data.closed = data.closed.filter((entry) => entry.id !== last.id);
      });
    });
  }

  open = (url?: string, show?: (id: string) => void) =>
    this.openTab({ type: "open", url }, undefined, show);
  render = (html: string, title?: string) => this.openTab({ type: "render", html, title });
  source = async (id: string) => (await this.request({ type: "source", id })) ?? "";
  capture = async (id: string) => (await this.request({ type: "capture", id })) ?? "";
  navigate = (id: string, url: string) => this.request({ type: "navigate", id, url });
  find = (id: string, text: string, forward?: boolean) =>
    this.request({ type: "find", id, text, forward });
  action = (type: Action, id: string) => this.request({ type, id });
}

export const browser = new BrowserClient();
