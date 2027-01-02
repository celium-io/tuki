import type { HostTarget, ViewerHandshake, WorkspaceCommand } from "@tuki/protocol";
import { PHONE_PROTOCOL_VERSION } from "@tuki/protocol/constants";
import type { Endpoint, View } from "../platform/view";
import { ReplyLost, workspaceCapabilities, type Platform, type Reply } from "../platform/platform";
import type { TerminalEvent } from "../platform/workspace";
import { reportTo, type Host } from "../host/host";
import { bindSketchPairing } from "../whiteboard/sketches";
import type { pendingDrafts } from "./drafts";
import { savedSelection } from "./selection";

export type Phone = {
  cookie: boolean;
  closed: (code: number, expired?: boolean) => void;
  connected?: (workspace: boolean, expires?: number, device?: string) => void;
};
export type Link = {
  target: HostTarget;
  name: () => string;
  selected?: string;
  ended: () => void;
  signal: AbortSignal;
};

function markDisconnected(host: Host) {
  // Hide workspace controls and unmount the password input. Only a fresh
  // snapshot can offer the request again, with an empty input.
  const { selected, chats } = host.chats.getState();
  const chat = chats[selected];
  host.chats.setState({
    disconnected: true,
    hosts: undefined,
    chats: chat
      ? {
          ...chats,
          [selected]: {
            ...chat,
            secretRequest: undefined,
            workspaceTools: undefined,
            pendingWorkspaceTools: undefined,
          },
        }
      : chats,
  });
}

function heartbeat(
  send: (command: WorkspaceCommand) => Promise<unknown>,
  refreshSocket: () => void,
) {
  let idle: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  function heard() {
    if (document.hidden || timeout) return;
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (document.hidden) return;
      // Require a round trip. An incoming stream alone cannot prove
      // that the server still receives commands from this device.
      const probe = setTimeout(refreshSocket, 3000);
      timeout = probe;
      const answered = () => {
        if (timeout !== probe) return;
        clearTimeout(timeout);
        timeout = undefined;
        heard();
      };
      void send({ type: "ping" }).then(answered, answered);
    }, 5000);
  }
  function visibility() {
    if (document.hidden) {
      clearTimeout(idle);
      clearTimeout(timeout);
      timeout = undefined;
    } else heard();
  }

  document.addEventListener("visibilitychange", visibility);
  heard();
  return {
    heard,
    stop() {
      clearTimeout(idle);
      clearTimeout(timeout);
      timeout = undefined;
      document.removeEventListener("visibilitychange", visibility);
    },
  };
}

type Viewer = {
  host: Host;
  endpoint: () => Promise<Endpoint>;
  desktop: boolean;
  capabilities: Platform["capabilities"];
  phone?: Phone;
  link?: Link;
};

type Handlers = {
  edits: ReturnType<typeof pendingDrafts>;
  apply(view: View, initial: boolean): void;
  resumeShells(ws: WebSocket): void;
  terminal(id: string, event: TerminalEvent): void;
  disconnectTerminals(err: Error, ended: boolean): void;
};

export function viewerConnection({ host, endpoint, desktop, capabilities, phone, link }: Viewer) {
  const limited = !!(phone || link);
  const report = (error: unknown) => reportTo(host, error);
  let grant: View["remoteAccess"];
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      deadline?: ReturnType<typeof setTimeout>;
      chunk?: string;
    }
  >();
  let next = 0;
  let socket: WebSocket | undefined;
  let refresh: (() => void) | undefined;
  let watch: Extract<WorkspaceCommand, { type: "watchThread" }> = {
    type: "watchThread",
    threadId: null,
  };
  let ready = false;
  function send<C extends WorkspaceCommand>(command: C): Promise<Reply<C>> {
    return new Promise((resolve, reject) => {
      if (!ready || socket?.readyState !== WebSocket.OPEN)
        throw new Error("Disconnected. Wait for Tuki to reconnect.");
      const id = ++next;
      socket.send(JSON.stringify({ id, command }));
      // Local sockets have no heartbeat. Retire a stalled one before a retry
      // so a late selection cannot take over the next attempt.
      const deadline =
        command.type === "openHomeDraft"
          ? setTimeout(() => refresh?.(), 15000)
          : command.type === "thread" &&
              (command.action.type === "uploadChunk" ||
                command.action.type === "cancelUpload" ||
                command.action.type === "attachImages" ||
                command.action.type === "answerWithFiles")
            ? setTimeout(() => refresh?.(), 60000)
            : undefined;
      const action = command.type === "thread" ? command.action : undefined;
      if (action?.type === "cancelUpload") {
        // Cancel now owns the deadline. A lost chunk acknowledgement must
        // not reset an otherwise healthy socket after cancellation succeeds.
        for (const [key, job] of pending) {
          if (job.chunk !== action.uploadId) continue;
          clearTimeout(job.deadline);
          pending.delete(key);
          job.reject(new DOMException("Upload cancelled", "AbortError"));
        }
      }
      pending.set(id, {
        resolve: (value) => resolve(value as Reply<C>),
        reject,
        deadline,
        chunk: action?.type === "uploadChunk" ? action.uploadId : undefined,
      });
    });
  }

  function start({ edits, apply, resumeShells, terminal, disconnectTerminals }: Handlers) {
    const { flush, discardDrafts, restore, drafts } = edits;
    return new Promise<void>((resolve, reject) => {
      // Only the first snapshot settles startup. Subsequent attempts report
      // their own failures without chaining promises to an earlier socket.
      let started = false;
      let retry = 0;
      let cancel: (() => void) | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      link?.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          window.removeEventListener?.("pagehide", flush);
          cancel?.();
          discardDrafts();
          reject(new Error("Closed linked host."));
        },
        { once: true },
      );
      function reconnect() {
        if (link?.signal.aborted) return;
        timer = setTimeout(
          () => {
            void connect().catch((error) => {
              if (link?.signal.aborted) return;
              if (!started) return reject(error);
              report(
                "Cannot reconnect. Start a compatible Tuki server for this profile. Retrying…",
              );
              reconnect();
            });
          },
          Math.min(5000, 250 * 2 ** retry++),
        );
      }
      function retryAfterClose(code: number, socketClosed: boolean, err: Error) {
        if (limited && !started) {
          // A reload can lose its socket before the first view. Retry the
          // browser handshake once, without replaying any user action.
          if (phone?.cookie && socketClosed && retry === 0 && (code === 1005 || code === 1006)) {
            reconnect();
            return;
          }
          reject(err);
          return;
        }
        report(
          link
            ? "Disconnected. Reconnecting to " + link.name() + "…"
            : !desktop && !limited && retry >= 3
              ? "Still reconnecting. If Tuki restarted, open a fresh link from the computer running Tuki."
              : "Disconnected. Reconnecting to Tuki…",
        );
        reconnect();
      }

      function acceptGrant(view: View) {
        const current: View["remoteAccess"] = view.remoteAccess;
        // Another tab may have paired a different device while we were offline.
        // Never replay local edits or retain tools across a change of grant.
        if (
          (link &&
            (current?.host !== link.target.id ||
              (phone && !phone.cookie && current.workspace) ||
              current.terminal ||
              (!started && link.selected && view.selected !== link.selected))) ||
          (started &&
            (current?.id !== grant?.id ||
              current?.workspace !== grant?.workspace ||
              current?.terminal !== grant?.terminal))
        ) {
          return false;
        }
        grant = current;
        if (!started && phone && !link && grant?.id) restore(grant.id);
        if (phone && !link) bindSketchPairing(host, grant?.id);
        if ((link || phone?.cookie) && grant?.workspace === true) {
          Object.assign(capabilities, workspaceCapabilities);
          if (grant.terminal === true) Object.assign(capabilities, { terminal: true });
        }

        return true;
      }

      async function connect() {
        const { url, token } = await endpoint();
        if (link?.signal.aborted) return;
        const ws = new WebSocket(url);
        socket = ws;
        function refreshSocket() {
          disconnected(1006);
          ws.close();
        }
        cancel = () => {
          disconnected(4401);
          ws.close();
        };
        const deadline = limited ? setTimeout(refreshSocket, 15000) : undefined;
        refresh = refreshSocket;
        let probe: ReturnType<typeof heartbeat> | undefined;
        function detach() {
          probe?.stop();
          socket = undefined;
          refresh = undefined;
          cancel = undefined;
          ws.onopen = ws.onmessage = ws.onclose = null;
          clearTimeout(deadline);
        }
        let announcedWatch = watch;
        ws.onopen = () => {
          if (socket !== ws) return;
          announcedWatch = watch;
          const saved = desktop ? savedSelection(host, "localStorage") : undefined;
          const selected = savedSelection(host, "sessionStorage") ?? saved ?? null;
          const lastSaved = saved && saved !== selected ? saved : undefined;
          const selection = {
            watching: announcedWatch.threadId,
            alsoWatching: announcedWatch.otherThreadId,
            selected: (!started && link?.selected) || selected,
            lastSaved,
            target: link?.target,
          };
          const auth: ViewerHandshake = phone
            ? {
                version: PHONE_PROTOCOL_VERSION,
                ...(phone.cookie && !url.startsWith("ws://127.0.0.1:")
                  ? { cookie: true as const }
                  : { device: token }),
                ...selection,
              }
            : { token, ...selection };
          ws.send(JSON.stringify(auth));
        };
        ws.onmessage = (e) => {
          if (socket !== ws) return;
          const packet = JSON.parse(e.data);
          if (packet.view) {
            clearTimeout(deadline);
            const initial = !ready;
            if (initial && !packet.view.outbox) {
              if (link) {
                disconnected(4406);
                ws.close();
                return;
              }
              const error = new Error(
                "Incompatible workspace. Update the client and restart the Tuki host.",
              );
              detach();
              window.removeEventListener?.("pagehide", flush);
              ws.close();
              report(error);
              reject(error);
              return;
            }
            if (initial && limited && !acceptGrant(packet.view)) {
              disconnected(4401);
              ws.close();
              return;
            }
            if (initial && !started && desktop && !limited) restore("desktop");
            apply(packet.view, initial);
            if (socket !== ws) return;
            ready = true;
            if (initial) {
              resumeShells(ws);
              if (phone && typeof document !== "undefined") {
                probe = heartbeat(send, refreshSocket);
              }
              // A side chat can close between the greeting and the first snapshot.
              if (
                watch.threadId !== announcedWatch.threadId ||
                watch.otherThreadId !== announcedWatch.otherThreadId
              ) {
                // Returning to the same tab creates a new subscription.
                const correction = watch;
                void send(correction).catch((error) => {
                  if (socket === ws && watch === correction) host.report(error);
                });
              }
              flush();
              phone?.connected?.(
                phone.cookie && grant?.workspace === true,
                grant?.expires,
                grant?.id,
              );
            }
            retry = 0;
            if (!started) {
              started = true;
              window.addEventListener?.("pagehide", flush);
              resolve();
            }
            return;
          }
          if (packet.terminal) {
            terminal(packet.terminal, packet.event);
            return;
          }
          const job = pending.get(packet.id);
          if (!job) return;
          pending.delete(packet.id);
          clearTimeout(job.deadline);
          probe?.heard();
          if (typeof packet.error === "string") {
            const error = new Error(packet.error);
            if ("code" in packet) Object.assign(error, { code: packet.code });
            job.reject(error);
          } else job.resolve(packet.value);
        };
        ws.onclose = (event) =>
          disconnected(event.code, true, event.reason === "Browser access expired");
        function disconnected(code: number, socketClosed = false, expired = false) {
          if (socket !== ws) return;
          detach();
          const err = new Error(
            code === 4401
              ? "Access denied. Open a fresh link from the Tuki host."
              : "Disconnected from the Tuki host.",
          );
          ready = false;
          edits.savedRevisions.clear();
          markDisconnected(host);
          const lost = new ReplyLost(err.message);
          for (const job of pending.values()) {
            clearTimeout(job.deadline);
            job.reject(lost);
          }
          pending.clear();
          const ended = code === 4401 || (limited && code === 4406);
          disconnectTerminals(err, ended);
          if (ended) {
            window.removeEventListener?.("pagehide", flush);
            if (!limited && !desktop && started) {
              const { threads, selected } = host.chats.getState();
              const ids = new Set([selected, ...drafts.keys()]);
              if (watch.threadId) ids.add(watch.threadId);
              if (watch.otherThreadId) ids.add(watch.otherThreadId);
              host.chats.setState({
                expiredDrafts: [...ids].map((id) => ({
                  id,
                  title: threads[id]?.title || "New thread",
                  draft: drafts.get(id)?.draft ?? threads[id]?.draft ?? "",
                })),
              });
            }
            if (limited) {
              discardDrafts();
              host.chats.setState(host.chats.getInitialState(), true);
              if (link) {
                if (!link.signal.aborted) link.ended();
              } else phone?.closed(code, expired);
            }
            report(err);
            reject(err);
            if (limited) host.lifetime.abort();
            return;
          }
          retryAfterClose(code, socketClosed, err);
        }
      }
      void connect().catch(reject);
    });
  }

  return {
    send,
    start,
    get ready() {
      return ready;
    },
    get pending() {
      return pending.size;
    },
    get socket() {
      return socket;
    },
    get pairing() {
      return phone ? grant?.id : undefined;
    },
    set watching(command: typeof watch) {
      watch = command;
    },
    resume() {
      if (limited) refresh?.();
    },
  };
}
