import type { HostTarget, ThreadAction, WorkspaceErrorCode } from "@tuki/protocol";
import { createContext, useContext } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import type { AgentState } from "../agents/agents";
import type { Thread } from "../model/model";
import type { State } from "../model/state";
import type { Platform } from "../platform/platform";
import type { View } from "../platform/view";
import { createPreferences, type PreferenceState } from "./preferences.ts";

/** One Tuki server with its own connection, permissions and state. */
export interface Host {
  /** Empty for the server this client signed in to. */
  readonly id: string;
  /** Public ID of the paired device opening this link. */
  readonly pairing?: string;
  /** Ends on revocation or closing a link, never on a temporary disconnect. */
  readonly lifetime: AbortController;
  // Only the connection this client signed in to can open a link.
  openLink?: (
    target: HostTarget,
    selected: string | undefined,
    ended: () => void,
  ) => {
    host: Host;
    ready: Promise<void>;
    close(): void;
  };
  readonly platform: Platform;
  readonly report: (error: unknown, source?: State["errorSource"]) => void;
  readonly chats: StoreApi<State>;
  readonly preferences: StoreApi<PreferenceState>;
  readonly agents: StoreApi<AgentState>;
  // Advisory lists belong to a project and installation, never to a live chat.
  readonly modelPreviews: StoreApi<{
    data?: View["modelPreviews"];
    catalog?: NonNullable<View["modelPreviews"]>["providers"];
  }>;
}

// A delayed action still belongs to the agent shown when it began.
export function requestThread(
  host: Host,
  { id, handoffPosition }: Pick<Thread, "id" | "handoffPosition">,
  action: ThreadAction,
) {
  return host.platform.remote.request({ type: "thread", threadId: id, handoffPosition, action });
}

export function createHost(id: string, platform: () => Platform, pairing?: string): Host {
  function report(error: unknown, source?: State["errorSource"]) {
    // Keep the reconnect warning until dismissed, then show new offline failures.
    const state = host.chats.getState();
    if (!state.disconnected || !state.error) reportTo(host, error, source);
  }
  const host: Host = {
    id,
    pairing,
    lifetime: new AbortController(),
    get platform() {
      return platform();
    },
    report,
    chats: createStore<State>(() => ({
      schedules: [],
      workflows: [],
      projects: [],
      selected: "",
      threads: {},
      chats: {},
    })),
    preferences: createPreferences(platform, report),
    agents: createStore<AgentState>(() => ({
      all: [],
      builtinProviders: null,
      releases: [],
      checking: false,
    })),
    modelPreviews: createStore(() => ({})),
  };
  return host;
}

/** The server this client signed in to. Shells install its platform before mounting. */
export let localHost = createHost("", () => window.tuki);

// Reload affects the whole window, including inactive linked viewers.
export function canReloadWindow() {
  return localHost.platform?.remote.canReload?.() !== false;
}

// A reconnect keeps its host. Pairing again must leave queued reads and private
// edits on the previous host, whose platform can no longer send anything.
export function pairPhoneHost(connect: (host: Host) => Platform) {
  const host = createHost("", (): Platform => api);
  const api: Platform = connect(host);
  localHost = host;
  return host;
}

/** Key the provider by host ID, so no view keeps state or subscriptions from another host. */
export const HostContext = createContext<Host | undefined>(undefined);
/** The host that owns the surrounding thread or page. */
export const useHost = () => useContext(HostContext) ?? localHost;

// Older hosts only sent display text. Never reinterpret an unfamiliar code as a known failure.
const legacyErrors: Record<WorkspaceErrorCode, (message: string) => boolean> = {
  homeLayoutChanged: () => false,
  whiteboardChanged: (message) => message.startsWith("Whiteboard changed"),
  draftChanged: () => false, // Older hosts did not check edit revisions.
  planChanged: (message) => message.startsWith("The plan changed."),
  diffReviewExpired: () => false,
  planReviewExpired: (message) => message.startsWith("Plan review expired."),
  commentDraftLimit: (message) => message.includes("32 KB"),
  modelPending: (message) => message === "Wait for model availability before sending.",
  modelChanged: (message) => message === "The model changed. Review it before sending.",
  nextModelChanged: (message) => message === "The next model changed. Review it before sending.",
  modelRequired: (message) => message === "Choose a model before sending.",
  linkedHostsDisabled: (message) => message.includes("TUKI_LINKED_HOSTS=1"),
};

export function hasWorkspaceCode(error: unknown, code: WorkspaceErrorCode) {
  if (!(error instanceof Error)) return false;
  return "code" in error ? error.code === code : legacyErrors[code](error.message);
}

export function reportTo(host: Host, error?: unknown, errorSource?: State["errorSource"]) {
  host.chats.setState({ error: error === undefined ? undefined : String(error), errorSource });
}
/** For errors from the signed-in shell. Views use their own host reporter. */
export function report(error?: unknown) {
  reportTo(localHost, error);
}

/** Names saved viewer state for one thread, folder or provider of a host. */
export const hostKey = (host: Host, id: string) =>
  host.pairing ? JSON.stringify([host.pairing, host.id, id]) : host.id ? host.id + ":" + id : id;

/** Keeps a value for each host. Thread IDs and folder paths can repeat across hosts. */
export function perHost<T>(create: (host: Host) => T) {
  const values = new WeakMap<Host, { value: T }>();
  return (host: Host) => {
    let saved = values.get(host);
    if (!saved) values.set(host, (saved = { value: create(host) }));
    return saved.value;
  };
}

/** Reads a store of the surrounding host. The store methods are for stories and tests. */
export function hostStore<T>(store: (host: Host) => StoreApi<T>) {
  function useHostStore(): T;
  function useHostStore<U>(selector: (state: T) => U): U;
  function useHostStore<U>(selector?: (state: T) => U) {
    return useStore(store(useHost()), selector!);
  }
  return Object.assign(useHostStore, store(localHost));
}
