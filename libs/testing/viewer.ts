import { addAbortListener } from "node:events";
import type { View } from "@tuki/client/shared/view";
import type { Thread } from "@tuki/client/core/model";
import type { InstalledAgent, ProjectList } from "@tuki/client/shared/session";
import type { Platform } from "@tuki/client/shared/platform";
import type {
  TerminalEvent,
  WorkspacePage,
  AgentAccountStatus,
  ExecutionReply,
  HostSettings,
  ViewerHandshake,
  WorkspaceCommand,
  ThreadProfile,
  MessageMatch,
  TaskGraph,
  TrackedRepository,
  Workflow,
  WorktreeList,
  ScheduledTask,
  ProjectContext,
  ProjectResource,
  ContextCatalog,
  ContextPreview,
  ContextUnifier,
} from "@tuki/protocol";

export type { View, Thread };
type RemoteReceipt = Omit<Extract<ExecutionReply, { kind: "task" }>, "kind"> & {
  host: string;
};
// Keep common replies tied to the same contracts as the clients. Other commands
// require the caller to specify its expected result or narrow it after receipt.
interface Replies {
  query: WorkspacePage;
  loadProfile: ThreadProfile;
  searchMessages: MessageMatch[];
  taskGraph: TaskGraph;
  threadImpact: import("@tuki/protocol").ThreadImpact;
  draftTask: string;
  editWork: null;
  hostResources: import("@tuki/protocol").HostResources;
  setTaskBlocker: null;
  account: Awaited<ReturnType<Platform["agents"]["account"]>>;
  board: import("@tuki/protocol").BoardView;
  hosts: HostSettings;
  remoteChoices: import("@tuki/protocol").RemoteChoices;
  runRemote: RemoteReceipt & { commit: string; branch: string };
  remoteResult: RemoteReceipt;
  phones: Awaited<ReturnType<NonNullable<Platform["managePhones"]>>>;
  projects: ProjectList;
  trackRepository: TrackedRepository[];
  untrackRepository: TrackedRepository[];
  agents: InstalledAgent[];
  reviewIdleAgents: import("@tuki/protocol").IdleAgentReview;
  disconnectIdleAgents: null;
  saveAgent: InstalledAgent[];
  enable: InstalledAgent[];
  uninstallAgent: InstalledAgent[];
  agentAccounts: AgentAccountStatus[];
  addAgentAccount: string;
  previewImport: ContextPreview;
  syncContexts: ContextUnifier;
  disableContextSync: ContextUnifier;
  worktrees: WorktreeList;
  createWorktree: string;
  openWorktree: null;
  newThread: string;
  launchSuggestion: string;
  draftIssue: string;
  newScratch: string;
  newSideChat: string;
  createWorkflow: Workflow;
  runWorkflow: Workflow;
  setWorkflowEnabled: Workflow;
  answerWorkflow: Workflow;
  cancelWorkflow: Workflow;
  createSchedule: ScheduledTask;
  updateSchedule: ScheduledTask;
  runSchedule: ScheduledTask;
  setScheduleEnabled: ScheduledTask;
  projectResources: ProjectResource[];
  projectContext: ProjectContext;
  saveProjectContext: ProjectContext;
  contexts: ContextCatalog;
  readContext: ContextPreview;
  reviewContexts: ContextUnifier;
}
export type Reply<C extends WorkspaceCommand> = C["type"] extends keyof Replies
  ? Replies[C["type"]]
  : unknown;
export type Snapshot = Required<Omit<View, "side" | "error" | "threads">> & {
  threads: Record<string, Thread>;
} & Pick<View, "error" | "side">;
// Closing a WebSocket can itself wait on a stalled peer.
export async function waitForViewer<T>(signal: AbortSignal, operation: Promise<T>) {
  const deadline = Promise.withResolvers<never>();
  using _listener = addAbortListener(signal, () => deadline.reject(signal.reason));
  return await Promise.race([operation, deadline.promise]);
}

export type RpcClient = Awaited<ReturnType<typeof connectViewer>>;
export type ViewerSocket = WebSocket | import("ws").WebSocket;
export async function connectViewer(
  socket: ViewerSocket,
  auth: ViewerHandshake,
  onClose?: () => void,
) {
  const views: View[] = [];
  // Tests may clear the event log while the viewer stays connected.
  const revisions = new Map<string, number>();
  const terminals: { terminal: string; event: TerminalEvent }[] = [];
  const first = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  let sequence = 0;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let disconnected = false;
  let stage = "before the socket opened";
  socket.onopen = () => {
    stage = "before the first snapshot";
    socket.send(JSON.stringify(auth));
  };
  socket.onerror = () => first.reject(new Error("Viewer connection failed " + stage));
  socket.onclose = ({ code }: { code: number }) => {
    disconnected = true;
    onClose?.();
    const error = new Error("Viewer closed " + code + (views.length ? "" : " " + stage));
    first.reject(error);
    for (const call of pending.values()) call.reject(error);
    pending.clear();
    closed.resolve();
  };
  socket.onmessage = ({ data }: { data: unknown }) => {
    const { id, value, error, code, view, terminal, event } = JSON.parse(String(data));
    if (terminal) terminals.push({ terminal, event });
    if (view) {
      for (const [id, thread] of Object.entries((view as View).threads ?? {})) {
        if (thread?.draftRevision === undefined) revisions.delete(id);
        else revisions.set(id, thread.draftRevision);
      }
      views.push(view);
      first.resolve();
    }
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    if (typeof error === "string") {
      const failure = new Error(error);
      if (code !== undefined) Object.assign(failure, { code });
      call.reject(failure);
    } else call.resolve(value);
  };
  await first.promise;
  function requestRaw(command: unknown, transform?: (json: string) => string) {
    if (disconnected) return Promise.reject(new Error("Viewer closed"));
    const id = ++sequence;
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        const frame = JSON.stringify({ id, command });
        socket.send(transform ? transform(frame) : frame);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }
  return {
    // The handshake sends one complete snapshot before any partial updates.
    views: views as [Snapshot, ...View[]],
    terminals,
    async close() {
      if (disconnected || socket.readyState === WebSocket.CLOSED) return;
      socket.close();
      await closed.promise;
    },
    request<C extends WorkspaceCommand, T extends Reply<C> = Reply<C>>(command: C) {
      // Ordinary fixture typing starts from this viewer's latest thread patch.
      // Use requestRaw for legacy frames or pass an explicit stale revision.
      if (
        command.type === "thread" &&
        command.action.type === "setDraft" &&
        !command.action.reviewed &&
        command.action.draftRevision === undefined
      ) {
        return requestRaw({
          ...command,
          action: { ...command.action, draftRevision: revisions.get(command.threadId) },
        }) as Promise<T>;
      }
      return requestRaw(command) as Promise<T>;
    },
    requestRaw,
  };
}
