import { webLink } from "../platform/webLink";
import { clearPhoneDrafts, pendingDrafts } from "./drafts";
import { patchHosts } from "../model/linkedHosts";
import type { HostTarget, ViewerHandshake, WorkspaceCommand } from "@tuki/protocol";
import { PHONE_PROTOCOL_VERSION } from "@tuki/protocol/constants";
import { moveFile } from "../chat/promptText";
import type { Native, Endpoint, View } from "../platform/view";
import { patchChat } from "../model/snapshots";
import { localCapabilities, workspaceCapabilities, type Platform } from "../platform/platform";
import { agentCommands } from "../agents/installation";
import type { TerminalEvent } from "../platform/workspace";
import { setInstalled } from "../agents/agents";
import { createHost, hostKey, localHost, reportTo, type Host } from "../host/host";
import { legacyPreferences, schema as preferencesSchema } from "../platform/preferences";
import { projectLabels } from "../model/projects";
import { notifyThread, notifyWorkflows } from "./notifications";
import { webDictation } from "../chat/dictation";
import { bindSketchPairing, deleteSketch, sweepSketches } from "../whiteboard/sketches";

// Remembering a selection is optional. A blocked or full browser store must
// never interrupt the socket handshake or leave a new snapshot half-applied.
function savedSelection(host: Host, store: "sessionStorage" | "localStorage", id?: string | null) {
  try {
    const storage = store === "sessionStorage" ? sessionStorage : window.localStorage;
    const key = hostKey(host, store === "sessionStorage" ? "lastThread" : "tuki.selectedThread");
    if (id === undefined) return storage?.getItem(key);
    if (id === null) storage?.removeItem(key);
    else storage?.setItem(key, id);
  } catch {
    // The server can still select a saved conversation.
  }
}

export function clearSelection() {
  clearPhoneDrafts();
  savedSelection(localHost, "sessionStorage", null);
  // Restoring an active side chat also subscribes to it on the new connection.
  try {
    sessionStorage.removeItem(hostKey(localHost, "panelTabs"));
  } catch {
    // A blocked session store must not prevent pairing or revocation.
  }
}

export function platform(
  endpoint: () => Promise<Endpoint>,
  native?: Native,
  phone?: {
    cookie: boolean;
    closed: (code: number, expired?: boolean) => void;
    connected?: (workspace: boolean, expires?: number) => void;
  },
  // Everything this connection receives belongs to one host.
  host = localHost,
  link?: {
    target: HostTarget;
    name: () => string;
    selected?: string;
    ended: () => void;
    signal: AbortSignal;
  },
): Platform {
  const report = (error: unknown) => reportTo(host, error);
  const limited = !!(phone || link);
  native?.onHostWarning?.((hostWarning) => host.chats.setState({ hostWarning }));
  const capabilities: Platform["capabilities"] = limited
    ? {}
    : native && !native.dictation
      ? { ...localCapabilities, dictation: undefined }
      : localCapabilities;
  let grant: View["remoteAccess"];
  const linkedViewers = new Set<Platform["remote"]>();
  if (!host.id && !link) {
    host.openLink = (target, selected, ended) => {
      const pairing = phone ? grant?.id : undefined;
      const child = createHost(target.id, () => api, pairing);
      const end = () => {
        linkedViewers.delete(api.remote);
        ended();
      };
      const api = platform(
        endpoint,
        undefined,
        phone && { cookie: phone.cookie, closed: end },
        child,
        {
          target: { ...target, pairing },
          name: () =>
            host.chats.getState().hosts?.linked.get(target.id)?.name ?? "the linked computer",
          selected,
          ended: end,
          signal: child.lifetime.signal,
        },
      );
      // The active host supplies the transcript. The device saves or shares it.
      api.exportThread = host.platform.exportThread;
      api.saveAttachment = host.platform.saveAttachment;
      linkedViewers.add(api.remote);
      return {
        host: child,
        ready: api.remote.start(),
        close() {
          linkedViewers.delete(api.remote);
          child.lifetime.abort();
        },
      };
    };
  }
  const terminals = new Map<string, (event: TerminalEvent) => void>();
  // Private to this window and host. A reload, another tab or a fresh
  // pairing never inherits the ability to reconnect to these processes.
  type Shell = { key: string; cols: number; rows: number; deadline?: number };
  const shells = new Map<string, Shell>();
  // Project commands and login terminals have no reconnect key. Their tabs can outlive the process.
  const sessionTerminals = new Set<string>();
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let next = 0;
  let socket: WebSocket | undefined;
  let refresh: (() => void) | undefined;
  let watching: string | null = null;
  const hiddenDraft = "Reopen the removed project before closing this window to save your draft.";
  let ready = false;
  let retry = 0;
  function send<T>(command: WorkspaceCommand): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!ready || socket?.readyState !== WebSocket.OPEN)
        throw new Error("Disconnected. Wait for Tuki to reconnect.");
      const id = ++next;
      socket.send(JSON.stringify({ id, command }));
      pending.set(id, { resolve: (value) => resolve(value as T), reject });
    });
  }
  async function resumeShell(ws: WebSocket, id: string, shell: Shell) {
    // The replacement can reach the server before the old socket closes.
    // Only retry attachment, and only in the original recovery window.
    const current = () => socket === ws && shells.get(id) === shell;
    for (let delay = 250; current(); delay = Math.min(4000, delay * 2)) {
      const { key, cols, rows } = shell;
      try {
        await send({ type: "terminal", command: { type: "resume", id, key, cols, rows } });
      } catch (error) {
        if (!current()) return;
        if (shell.deadline && Date.now() + delay < shell.deadline) {
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        shells.delete(id);
        terminals.get(id)?.({ exitCode: -1, error: String(error) });
        return;
      }
      if (current()) {
        delete shell.deadline;
        terminals.get(id)?.({ queued: false });
      }
      return;
    }
  }
  let draftWarning: { threadId: string; message: string } | undefined;
  const sending = new Set<string>();
  const {
    drafts,
    saving,
    savedRevisions,
    reconcile,
    recover,
    keepCopy,
    recovered,
    dismissRecovered,
    markSubmitted,
    remove,
    restore,
    flush,
    syncDrafts,
    setDraft,
    discardDrafts,
  } = pendingDrafts(
    send,
    (id) => ready && !host.chats.getState().hiddenThreadIds?.has(id),
    report,
    (threadId, message) => {
      if (message) {
        draftWarning = { threadId, message };
        report(message);
      } else if (draftWarning?.threadId === threadId) {
        if (host.chats.getState().error === draftWarning.message) report(undefined);
        draftWarning = undefined;
      }
    },
    (id) => host.chats.getState().threads[id],
    (id) => sending.has(id),
    (id, current, recoveredDrafts) =>
      host.chats.setState((state) => ({
        threads: { ...state.threads, [id]: current },
        recoveredDrafts,
      })),
    native && !limited ? (id) => host.chats.getState().threads[id]?.draft : undefined,
  );
  async function syncDraft(threadId: string) {
    const edit = drafts.get(threadId);
    if (!edit) return;
    // A lost reply could replay this edit over a later append or replacement.
    // Wait for it before applying the reviewed change.
    const connection = socket;
    flush();
    const active = saving.get(threadId);
    await active?.saving;
    if (active !== edit && socket === connection) await edit.saving;
    if (socket !== connection || !edit.confirmed || drafts.has(threadId))
      throw new Error("Check your draft and try again.");
  }
  function request<T = void>(command: WorkspaceCommand): Promise<T> {
    if (
      ready &&
      command.type === "thread" &&
      command.action.type === "submit" &&
      command.action.draftGeneration !== undefined &&
      drafts.get(command.threadId)?.draft.trim() === command.action.text.trim()
    )
      markSubmitted(command.threadId, command.action.draftGeneration);
    // A command that consumes the displayed text cannot overtake a coalesced edit.
    const dependency =
      command.type === "newSideChat" && command.command != null
        ? command.parentId
        : command.type === "thread" &&
            (command.action.type === "stashPrompt" ||
              command.action.type === "restoreStashedPrompt" ||
              command.action.type === "appendDiffComments" ||
              (command.action.type === "attachImages" && command.action.insertion))
          ? command.threadId
          : undefined;
    if (dependency && drafts.has(dependency))
      return syncDraft(dependency).then(() => send<T>(command));
    if (command.type === "watchThread") watching = command.threadId;
    if (
      [
        "thread",
        "newThread",
        "draftIssue",
        "continueThread",
        "newScratch",
        "createProject",
        "promoteScratch",
        "linkFolder",
        "addRoot",
        "removeProject",
        "newSideChat",
        "closeSideChat",
        "createWorktree",
        "runRemote",
        "openWorktree",
      ].includes(command.type)
    )
      flush();
    if (
      command.type === "thread" &&
      (command.action.type === "appendPlanComments" ||
        command.action.type === "appendBrowserFeedback") &&
      drafts.has(command.threadId)
    )
      return Promise.reject(new Error("Check your draft before adding comments."));
    if (ready && command.type === "thread" && command.action.type === "submit") {
      const id = command.threadId;
      const edit = drafts.get(id);
      const active = saving.get(id);
      if (edit && !active) return Promise.reject(new Error("Check your draft before sending."));
      const current = host.chats.getState().threads[id];
      const ownSave =
        current?.draftRevision !== undefined && savedRevisions.get(id) === current.draftRevision;
      const attempted = edit?.draft ?? (ownSave ? current?.draft : undefined);
      const sentText = command.action.text;
      function keepAttempt() {
        const latest = host.chats.getState().threads[id];
        if (
          (edit || (drafts.has(id) && latest?.draftGeneration === current?.draftGeneration)) &&
          attempted &&
          attempted.trim() === sentText.trim() &&
          !host.lifetime.signal.aborted &&
          latest?.draft !== attempted
        )
          host.chats.setState({ recoveredDrafts: keepCopy(attempted) });
      }
      if (active && active !== edit) {
        const connection = socket;
        return active.saving!.then(() => {
          if (socket !== connection || !edit || drafts.get(id) !== edit) {
            keepAttempt();
            throw new Error("Message not sent. Check your draft before sending.");
          }
          return request<T>(command);
        });
      }
      sending.add(id);
      return send<T>(
        edit ? { ...command, action: { ...command.action, afterDraft: edit.revision } } : command,
      )
        .catch((error) => {
          keepAttempt();
          throw error;
        })
        .finally(() => {
          sending.delete(id);
          if (drafts.has(id)) flush();
        });
    }
    const terminal =
      command.type === "projectActions" && command.operation.type === "run"
        ? command.operation.terminalId
        : command.type === "terminal" && command.command.type === "open" && command.command.login
          ? command.command.id
          : undefined;
    if (native?.updates && terminal && !sessionTerminals.has(terminal)) {
      sessionTerminals.add(terminal);
      return send<T>(command).catch((error) => {
        sessionTerminals.delete(terminal);
        throw error;
      });
    }
    return send(command);
  }
  const label = (path: string) =>
    projectLabels(
      host.chats.getState().projectFolders,
      host.preferences.getState().projectTitles,
      "name",
    )(path);
  let runningWork: boolean | undefined;
  function apply(view: View) {
    const { selected, projects, preferences, agents, threads } = view;
    if (preferences) {
      // A phone can update before its host. Only older hosts allow a custom "tuki".
      const schema =
        limited && preferences.customThemes?.tuki ? legacyPreferences : preferencesSchema;
      host.preferences.setState(schema.parse(preferences));
    }
    if (!ready) setInstalled(host, agents ?? [], view.builtinProviders ?? null);
    else if (agents) setInstalled(host, agents);
    if (!ready || view.modelPreviews) host.modelPreviews.setState({ data: view.modelPreviews });
    const state = host.chats.getState();
    const changes: Partial<typeof state> = { selected };
    if (view.hosts || !ready)
      changes.hosts = view.hosts
        ? patchHosts(ready ? state.hosts : undefined, view.hosts)
        : undefined;
    if (!ready) {
      changes.disconnected = false;
      changes.supportsVisibility = view.supportsVisibility === true;
    }
    let hidden = ready ? state.hiddenThreadIds : undefined;
    if (view.hiddenThreadIds) hidden = new Set(view.hiddenThreadIds);
    if (!ready || view.hiddenThreadIds) changes.hiddenThreadIds = hidden;
    let unsaved: string | undefined;
    if (view.hiddenThreadIds && drafts.size && view.hiddenThreadIds.some((id) => drafts.has(id)))
      unsaved = hiddenDraft;
    if (threads) {
      // Leaving an unsaved composer discards it. Text typed before the next
      // composer opened belongs there, never in an existing conversation.
      const typed = drafts.get(state.selected)?.draft;
      const opened = threads[selected];
      const closed = ready ? threads[state.selected] === null : !threads[state.selected];
      if (
        typed &&
        (ready || !phone) &&
        closed &&
        !hidden?.has(state.selected) &&
        opened?.transient &&
        !opened.draft
      ) {
        remove(state.selected);
        setDraft(selected, typed, undefined, opened);
      }
      const drop = (id: string) => {
        savedRevisions.delete(id);
        if (phone || native) return recover(id);
        if (drafts.get(id)?.draft.trim())
          unsaved = "The thread closed before your text was saved. Type it again.";
        remove(id);
      };
      const next = ready ? { ...state.threads } : {};
      for (const [id, thread] of Object.entries(threads)) {
        if (!thread) {
          delete next[id];
          if (hidden?.has(id)) continue;
          drop(id);
          deleteSketch(host, id);
          continue;
        }
        if (ready && !limited && host === localHost)
          notifyThread(native?.notifications, state.threads[id], thread, selected, label);
        reconcile(id, thread);
        const pending = drafts.get(id);
        if (pending) {
          // Keep the local edit but reconcile files added or removed by another viewer.
          pending.draftFiles = thread.draftFiles?.map(
            (file) =>
              pending.draftFiles?.find((edit) => edit.id === file.id) ?? {
                id: file.id,
                at: moveFile(thread.draft, pending.draft, file.at),
              },
          );
          next[id] = { ...thread, draft: pending.draft, draftFiles: pending.draftFiles };
        } else next[id] = thread;
      }
      if (!ready) {
        for (const id of drafts.keys()) if (!next[id] && !hidden?.has(id)) drop(id);
        sweepSketches(host, (id) => !!next[id] || !!hidden?.has(id));
      }
      changes.threads = next;
      if (recovered().length) changes.recoveredDrafts = recovered();
    }
    if (!ready || view.jobs) changes.jobs = view.jobs ?? [];
    if (!ready || view.appsRevision) changes.appsRevision = view.appsRevision;
    if (!ready || view.resourceRevision) changes.resourceRevision = view.resourceRevision;
    if (!ready || view.taskGraphRevision !== undefined)
      changes.taskGraphRevision = view.taskGraphRevision;
    if (!ready || view.automatedWorktrees) changes.automatedWorktrees = view.automatedWorktrees;
    if (!ready || view.managedProjects !== undefined)
      changes.managedProjects = view.managedProjects;
    if (!ready || view.unavailableFolders)
      changes.unavailableFolders = new Set(view.unavailableFolders);
    if (view.projectFolders) {
      changes.projectFolders = view.projectFolders;
      // Project pickers may offer additional working folders, never unrelated scratch chats.
      changes.projects = view.projectFolders
        .filter((folder) => folder.id !== null)
        .map((folder) => folder.root);
    } else if (projects && (!ready || !state.projectFolders)) {
      changes.projects = projects;
      changes.projectFolders = undefined;
    }
    if (ready && !limited && host === localHost && view.workflows)
      notifyWorkflows(native?.notifications, state.workflows, view.workflows, label);
    if (view.workflows || !ready) changes.workflows = view.workflows ?? [];
    if (view.schedules || !ready) changes.schedules = view.schedules ?? [];
    if (view.pendingBoards || !ready) changes.pendingBoards = view.pendingBoards ?? [];
    const error = view.error ?? unsaved;
    if (!ready || error || (view.hiddenThreadIds && state.error === hiddenDraft)) {
      changes.error = error;
      changes.folderError = undefined;
    }
    const chats: typeof state.chats = {};
    for (const part of [view, view.side]) {
      if (!part) continue;
      const previous = ready ? state.chats[part.selected] : undefined;
      const chat = patchChat(previous, part);
      if (chat) {
        // A pending edit also overrides the old draft's origin on reconnect.
        chats[part.selected] =
          chat.suggestedDraftId && drafts.has(part.selected)
            ? { ...chat, suggestedDraftId: undefined }
            : chat;
      }
    }
    changes.chats = chats;
    host.chats.setState(changes);
    if (
      native?.runningWork &&
      !limited &&
      (!ready || changes.threads || changes.workflows || changes.jobs)
    ) {
      const current = host.chats.getState();
      const running =
        !!current.jobs?.length ||
        Object.values(current.threads).some((t) => t.busy || t.backgroundWork) ||
        current.workflows.some((w) => w.runs[0]?.status === "running");
      if (runningWork !== running) native.runningWork(running);
      runningWork = running;
    }
    if (ready && view.hiddenThreadIds && drafts.size) flush();
    if (selected) {
      const changed = !ready || selected !== state.selected;
      if (changed) savedSelection(host, "sessionStorage", selected);
      // Only the current session can reclaim a blank composer. Remember it
      // across desktop launches once the server has saved its first edit.
      const thread = (changes.threads ?? state.threads)[selected];
      if (native && !thread?.transient && (changed || state.threads[selected]?.transient))
        savedSelection(host, "localStorage", selected);
    }
  }
  function start() {
    return new Promise<void>((resolve, reject) => {
      // Only the first snapshot settles startup. Subsequent attempts report
      // their own failures without chaining promises to an earlier socket.
      let started = false;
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
        if (limited) refresh = refreshSocket;
        let idle: ReturnType<typeof setTimeout> | undefined;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        function heard() {
          if (!phone || typeof document === "undefined" || document.hidden || timeout) return;
          clearTimeout(idle);
          idle = setTimeout(() => {
            if (document.hidden) return;
            // Require a round trip. An incoming stream alone cannot prove
            // that the server still receives commands from this device.
            const probe = setTimeout(refreshSocket, 3000);
            timeout = probe;
            const answered = () => {
              if (socket !== ws || timeout !== probe) return;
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
        let announcedWatch: string | null = null;
        ws.onopen = () => {
          announcedWatch = watching;
          const saved = native ? savedSelection(host, "localStorage") : undefined;
          const selected = savedSelection(host, "sessionStorage") ?? saved ?? null;
          const lastSaved = saved && saved !== selected ? saved : undefined;
          const selection = {
            watching,
            selected: (!started && link?.selected) || selected,
            lastSaved,
            target: link?.target,
          };
          const auth: ViewerHandshake = phone
            ? {
                version: PHONE_PROTOCOL_VERSION,
                ...(phone.cookie ? { cookie: true as const } : { device: token }),
                ...selection,
              }
            : { token, ...selection };
          ws.send(JSON.stringify(auth));
        };
        ws.onmessage = (e) => {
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
              ws.onclose = null;
              ws.close();
              report(error);
              reject(error);
              return;
            }
            if (initial && limited) {
              const current: View["remoteAccess"] = packet.view.remoteAccess;
              // Another tab may have paired a different device while we were offline.
              // Never replay local edits or retain tools across a change of grant.
              if (
                (link &&
                  (current?.host !== link.target.id ||
                    (phone && !phone.cookie && current.workspace) ||
                    current.terminal ||
                    (!started && link.selected && packet.view.selected !== link.selected))) ||
                (started &&
                  (current?.id !== grant?.id ||
                    current?.workspace !== grant?.workspace ||
                    current?.terminal !== grant?.terminal))
              ) {
                disconnected(4401);
                ws.close();
                return;
              }
              grant = current;
              if (!started && phone && !link && grant?.id) restore(grant.id);
              if (phone && !link) bindSketchPairing(host, grant?.id);
              if ((link || phone?.cookie) && grant?.workspace === true) {
                Object.assign(capabilities, workspaceCapabilities);
                if (grant.terminal === true) Object.assign(capabilities, { terminal: true });
              }
            }
            if (initial && !started && native && !limited) restore("desktop");
            apply(packet.view);
            ready = true;
            if (initial) {
              for (const [id, shell] of shells) void resumeShell(ws, id, shell);
              if (phone && typeof document !== "undefined") {
                document.addEventListener("visibilitychange", visibility);
                heard();
              }
              // A side chat can close between the greeting and the first snapshot.
              if (watching !== announcedWatch)
                void send({ type: "watchThread", threadId: watching }).catch(report);
              flush();
              phone?.connected?.(phone.cookie && grant?.workspace === true, grant?.expires);
            }
            retry = 0;
            started = true;
            resolve();
            return;
          }
          if (packet.terminal) {
            if ("exitCode" in packet.event) {
              shells.delete(packet.terminal);
              sessionTerminals.delete(packet.terminal);
            }
            terminals.get(packet.terminal)?.(packet.event);
            return;
          }
          const job = pending.get(packet.id);
          if (!job) return;
          pending.delete(packet.id);
          heard();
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
          clearTimeout(idle);
          clearTimeout(timeout);
          if (phone && typeof document !== "undefined")
            document.removeEventListener("visibilitychange", visibility);
          socket = undefined;
          refresh = undefined;
          ws.onopen = ws.onmessage = ws.onclose = null;
          clearTimeout(deadline);
          const err = new Error(
            code === 4401
              ? "Access denied. Open a fresh link from the Tuki host."
              : "Disconnected from the Tuki host.",
          );
          ready = false;
          savedRevisions.clear();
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
          for (const job of pending.values()) job.reject(err);
          pending.clear();
          sessionTerminals.clear();
          const ended = code === 4401 || (limited && code === 4406);
          if (ended) shells.clear();
          for (const [id, receive] of terminals) {
            const shell = shells.get(id);
            if (shell) {
              shell.deadline ??= Date.now() + 30000;
              receive({ queued: true });
            } else {
              receive({ exitCode: -1, error: err.message });
              terminals.delete(id);
            }
          }
          if (ended) {
            if (!limited && !native && started) {
              const { threads } = host.chats.getState();
              const ids = new Set([selected, ...drafts.keys()]);
              if (watching) ids.add(watching);
              host.chats.setState({
                expiredDrafts: [...ids].map((id) => ({
                  id,
                  title: threads[id]?.title || "New thread",
                  draft: drafts.get(id)?.draft ?? threads[id]?.draft ?? "",
                })),
              });
            }
            if (limited) {
              window.removeEventListener?.("pagehide", flush);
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
              : !native && !limited && retry >= 3
                ? "Still reconnecting. If Tuki restarted, open a fresh link from the computer running Tuki."
                : "Disconnected. Reconnecting to Tuki…",
          );
          reconnect();
        }
      }
      void connect().catch(reject);
    });
  }
  const canReload = () =>
    !recovered().length &&
    !drafts.size &&
    !sending.size &&
    Array.from(linkedViewers).every((viewer) => viewer.canReload?.() !== false);
  return {
    capabilities,
    panelStorage: limited ? undefined : native ? "local" : "session",
    phone: !!phone,
    openExternal: link
      ? undefined
      : (native?.openExternal ??
        (async (url) => {
          const safe = webLink(url);
          if (safe) window.open(safe, "_blank", "noopener,noreferrer");
        })),
    webhookOrigin:
      native && !limited
        ? async () => {
            const { url } = await endpoint();
            return "http://" + new URL(url).host;
          }
        : undefined,
    managePhones: native ? (action) => request({ type: "phones", ...action }) : undefined,
    board: link ? undefined : (threadId, action) => request({ type: "board", threadId, action }),
    manageHosts: native && !phone ? (action) => request({ type: "hosts", ...action }) : undefined,
    notifications: native?.notifications,
    updates:
      !limited && native?.updates
        ? {
            watch: native.updates.watch,
            async run(action, version) {
              if (action === "restart") {
                await syncDrafts();
                const state = host.chats.getState();
                if (!ready || !canReload() || pending.size)
                  throw Error("Wait for pending changes to finish syncing.");
                if (
                  shells.size ||
                  sessionTerminals.size ||
                  state.jobs?.length ||
                  Object.values(state.threads).some(
                    (t) => t.busy || t.waiting || t.backgroundWork,
                  ) ||
                  state.workflows.some((w) =>
                    w.runs.some((r) => r.status === "running" || r.status === "waiting"),
                  )
                )
                  throw Error(
                    "Finish running conversations, workflows, project jobs and terminals first.",
                  );
              }
              await native.updates!.run(action, version);
            },
          }
        : undefined,
    backups: native?.backups && {
      ...native.backups,
      async daily(enabled) {
        // Opening Settings can create today's copy, even without changing the switch.
        if (enabled !== false && drafts.size) await syncDrafts();
        return native.backups!.daily(enabled);
      },
      async export() {
        await syncDrafts();
        if (!ready || drafts.size)
          throw new Error("Wait for your drafts to sync before exporting.");
        return native.backups!.export();
      },
    },
    dictation: limited ? undefined : native ? native.dictation : webDictation(),
    async promptOrigin() {
      if (!native) return location.origin;
      const { browserOrigin } = await endpoint();
      if (!browserOrigin) throw new Error("Start the Tuki web host before creating a prompt link.");
      return browserOrigin;
    },
    remote: {
      canReload,
      // A suspended WebView can retain an apparently open socket for minutes.
      // A new view refreshes grants and selection and only retries draft edits.
      resume: limited
        ? () => {
            refresh?.();
            for (const viewer of linkedViewers) viewer.resume?.();
          }
        : undefined,
      request,
      dismissRecovered(value) {
        host.chats.setState({ recoveredDrafts: dismissRecovered(value) });
      },
      setDraft,
      syncDraft,
      async start() {
        await start();
        if (!link?.signal.aborted) window.addEventListener?.("pagehide", flush);
      },
      usage: (start) => request({ type: "usage", start }),
    },
    projects: () => request({ type: "projects" }),
    chooseFolder: native?.chooseFolder,
    agents: agentCommands(host, request, native),
    release: (id) => request<void>({ type: "release", id }).catch(() => undefined),
    browser: { ...native?.browser, endpoint: () => request({ type: "browser" }) },
    workspace: {
      query: (root, query, target) => request({ type: "query", root, query, target }),
      git: (root, action, target) => request({ type: "git", root, action, target }),
      terminal: (cmd) => {
        if (cmd.type === "close") {
          shells.delete(cmd.id);
          sessionTerminals.delete(cmd.id);
        }
        const shell = shells.get(cmd.id);
        if (cmd.type === "resize" && shell) {
          shell.cols = cmd.cols;
          shell.rows = cmd.rows;
          if (!ready) return;
        }
        const receiver = terminals.get(cmd.id);
        void request<unknown>({ type: "terminal", command: cmd }).then(
          (key) => {
            if (
              cmd.type === "open" &&
              !cmd.login &&
              typeof key === "string" &&
              receiver &&
              terminals.get(cmd.id) === receiver
            ) {
              shells.set(cmd.id, { key, cols: cmd.cols, rows: cmd.rows });
            }
          },
          (e) => {
            host.report(e);
            if (cmd.type === "open") terminals.get(cmd.id)?.({ exitCode: -1, error: String(e) });
          },
        );
      },
      onTerminal(id, receive) {
        terminals.set(id, receive);
        return () => {
          shells.delete(id);
          terminals.delete(id);
        };
      },
    },
    visual: native?.visual ?? ((html) => request({ type: "visual", html })),
    releaseVisual:
      native?.releaseVisual ??
      ((url) => request<void>({ type: "releaseVisual", url }).catch(() => {})),
    saveAttachment: native?.saveAttachment,
    exportThread:
      native?.exportThread ??
      (async (content) => {
        const a = document.createElement("a");
        a.download = "conversation.md";
        a.href = URL.createObjectURL(new Blob([content], { type: "text/markdown" }));
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }),
  };
}
