import { addAbortListener } from "node:events";
import type { View } from "@tuki/client/shared/view";
import type { Thread } from "@tuki/client/core/model";
import type { Reply } from "@tuki/client/shared/platform";
import type { TerminalEvent, ViewerHandshake, WorkspaceCommand } from "@tuki/protocol";

export type { View, Thread };
// A test workspace always has a root. Validate that fixture invariant before
// narrowing the nullable field that the CLI can receive without a selection.
export type FixtureReply<C extends WorkspaceCommand> = C extends { type: "projects" }
  ? Reply<C> & { root: string }
  : Reply<C>;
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
    async request<C extends WorkspaceCommand>(command: C): Promise<FixtureReply<C>> {
      // Ordinary typing uses this viewer's latest patch. Raw frames and explicit
      // revisions let tests exercise legacy and stale drafts.
      const frame =
        command.type === "thread" &&
        command.action.type === "setDraft" &&
        !command.action.reviewed &&
        command.action.draftRevision === undefined
          ? {
              ...command,
              action: { ...command.action, draftRevision: revisions.get(command.threadId) },
            }
          : command;
      const reply = await requestRaw(frame);
      if (
        command.type === "projects" &&
        !(reply && typeof reply === "object" && "root" in reply && typeof reply.root === "string")
      )
        throw new Error("The test viewer has no project root.");
      return reply as FixtureReply<C>;
    },
    requestRaw,
  };
}
