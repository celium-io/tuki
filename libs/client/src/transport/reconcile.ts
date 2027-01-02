import { effortOption } from "../chat/modelChoices";
import { announcement } from "../model/announcements";
import { currentChatWarnings } from "../host/chatWarnings";
import { accessibilityKey, readOption } from "../preferences/notificationOptions";
import { patchHosts } from "../model/linkedHosts";
import { moveFile } from "../chat/promptText";
import { questionDrafts } from "../chat/questionDrafts";
import type { Native, View } from "../platform/view";
import { patchChat } from "../model/snapshots";
import { setInstalled } from "../agents/agents";
import type { Host } from "../host/host";
import { legacyPreferences, schema as preferencesSchema } from "../platform/preferences";
import { projectLabels } from "../model/projects";
import { notifyEvent, notifyThread, notifyWorkflows } from "./notifications";
import { deleteSketch, sweepSketches } from "../whiteboard/sketches";
import type { pendingDrafts } from "./drafts";
import { savedSelection } from "./selection";

const hiddenDraft = "Reopen the removed project before closing this window to save your draft.";

export function reconcileViews(
  host: Host,
  edits: ReturnType<typeof pendingDrafts>,
  {
    native,
    phone,
    limited,
    canNotify,
  }: {
    native?: Native;
    phone: boolean;
    limited: boolean;
    canNotify: () => boolean;
  },
) {
  const { drafts, recover, recovered, remove, setDraft, flush } = edits;
  const label = (path: string) =>
    projectLabels(
      host.chats.getState().projectFolders,
      host.preferences.getState().projectTitles,
      "name",
    )(path);
  let runningWork: boolean | undefined;
  return function apply(view: View, initial: boolean) {
    const notify = !initial && !limited && canNotify();
    const { selected, projects, preferences, agents, threads } = view;
    if (preferences) {
      // A phone can update before its host. Only older hosts allow a custom "tuki".
      const schema =
        limited && preferences.customThemes?.tuki ? legacyPreferences : preferencesSchema;
      host.preferences.setState(schema.parse(preferences));
    }
    if (initial) setInstalled(host, agents ?? [], view.builtinProviders ?? null);
    else if (agents) setInstalled(host, agents);
    const state = host.chats.getState();
    const changes: Partial<typeof state> = { selected };
    if (initial) changes.threadUndo = undefined;
    if (view.hosts || initial)
      changes.hosts = view.hosts
        ? patchHosts(!initial ? state.hosts : undefined, view.hosts)
        : undefined;
    if (initial) {
      changes.disconnected = false;
      changes.supportsVisibility = view.supportsVisibility === true;
    }
    let hidden = !initial ? state.hiddenThreadIds : undefined;
    if (view.hiddenThreadIds) hidden = new Set(view.hiddenThreadIds);
    if (initial || view.hiddenThreadIds) changes.hiddenThreadIds = hidden;
    let unsaved: string | undefined;
    if (view.hiddenThreadIds && drafts.size && view.hiddenThreadIds.some((id) => drafts.has(id)))
      unsaved = hiddenDraft;
    if (threads) {
      // Leaving an unsaved composer discards it. Text typed before the next
      // composer opened belongs there, never in an existing conversation.
      const typed = drafts.get(state.selected)?.draft;
      const opened = threads[selected];
      const closed = !initial ? threads[state.selected] === null : !threads[state.selected];
      if (
        typed &&
        (!initial || !phone) &&
        closed &&
        !hidden?.has(state.selected) &&
        opened?.transient &&
        !opened.draft
      ) {
        remove(state.selected);
        setDraft(selected, typed, undefined, opened);
      }
      const drop = (id: string) => {
        edits.savedRevisions.delete(id);
        if (!phone && !native && drafts.get(id)?.draft.trim())
          unsaved =
            "The thread closed before your text was saved. Open Unsynced text to review it.";
        recover(id);
      };
      const next = !initial ? { ...state.threads } : {};
      for (const [id, thread] of Object.entries(threads)) {
        if (!thread) {
          delete next[id];
          if (state.threadUndo?.threadId === id) changes.threadUndo = undefined;
          if (hidden?.has(id)) continue;
          drop(id);
          deleteSketch(host, id);
          continue;
        }
        if (notify && !view.alerts?.some((event) => event.threadId === id)) {
          const snoozes = view.projectSnoozes ?? state.projectSnoozes;
          const project =
            snoozes &&
            thread.completedTurn &&
            thread.completedTurn !== state.threads[id]?.completedTurn &&
            (view.projectFolders ?? state.projectFolders)?.find((f) => f.root === thread.workspace)
              ?.id;
          if (thread.waiting || !project || snoozes?.[project]?.type !== "snoozed")
            notifyThread(native?.notifications, state.threads[id], thread, selected, label);
        }
        edits.reconcile(id, thread);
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
      if (initial) {
        for (const id of drafts.keys()) if (!next[id] && !hidden?.has(id)) drop(id);
        sweepSketches(host, (id) => !!next[id] || !!hidden?.has(id));
      }
      changes.threads = next;
      if (recovered().length) changes.recoveredDrafts = recovered();
    }
    if (notify && view.alerts) {
      for (const event of view.alerts) {
        const thread = (changes.threads ?? state.threads)[event.threadId];
        if (thread)
          void notifyEvent(host.platform, event, thread, label).catch(() => {
            // Disconnects must not replay alerts or interfere with view delivery.
          });
      }
    }
    if (initial || view.jobs) changes.jobs = view.jobs ?? [];
    if (initial || view.gitRevisions) changes.gitRevisions = view.gitRevisions;
    if (initial || view.resourceRevision) changes.resourceRevision = view.resourceRevision;
    if (initial || view.taskGraphRevision !== undefined)
      changes.taskGraphRevision = view.taskGraphRevision;
    if (initial || view.automatedWorktrees) changes.automatedWorktrees = view.automatedWorktrees;
    if (initial || view.managedProjects !== undefined)
      changes.managedProjects = view.managedProjects;
    if (initial || view.unavailableFolders)
      changes.unavailableFolders = new Set(view.unavailableFolders);
    if (view.projectSnoozes || initial) changes.projectSnoozes = view.projectSnoozes;
    if (view.projectFolders) {
      changes.projectFolders = view.projectFolders;
      // Project pickers may offer additional working folders, never unrelated scratch chats.
      changes.projects = view.projectFolders
        .filter((folder) => folder.id !== null)
        .map((folder) => folder.root);
    } else if (projects && (initial || !state.projectFolders)) {
      changes.projects = projects;
      changes.projectFolders = undefined;
    }
    if (notify && view.workflows)
      notifyWorkflows(native?.notifications, state.workflows, view.workflows, label);
    if (view.workflows || initial) changes.workflows = view.workflows ?? [];
    if (view.schedules || initial) changes.schedules = view.schedules ?? [];
    if (view.pendingBoards || initial) changes.pendingBoards = view.pendingBoards ?? [];
    const error = view.error ?? unsaved;
    if (initial || error || (view.hiddenThreadIds && state.error === hiddenDraft)) {
      changes.error = error;
      changes.errorSource = undefined;
    }
    const chats: typeof state.chats = {};
    changes.announcements = undefined;
    for (const part of [view, view.side, view.otherSide]) {
      if (!part) continue;
      const previous = !initial ? state.chats[part.selected] : undefined;
      const chat = patchChat(
        previous,
        part,
        (changes.threads ?? state.threads)[part.selected]?.sessionId,
      );
      if (chat) {
        if (
          previous &&
          (part === view.side || selected === state.selected) &&
          (part.entries || part.chat || view.alerts)
        ) {
          const value = announcement(
            previous,
            chat,
            part,
            view.alerts,
            readOption(accessibilityKey),
          );
          if (value) (changes.announcements ??= {})[part.selected] = value;
        }
        // A pending edit also overrides the old draft's origin on reconnect.
        chats[part.selected] =
          chat.suggestedDraftId && drafts.has(part.selected)
            ? { ...chat, suggestedDraftId: undefined }
            : chat;
      }
    }
    if (!limited && (initial || agents || view.modelPreviews || view.chat?.options)) {
      const provider = (changes.threads ?? state.threads)[selected]?.provider;
      updateModelCatalog(host, view, initial, provider);
    }
    changes.chats = chats;
    if (state.chatWarnings?.length)
      changes.chatWarnings = currentChatWarnings(host, changes.threads ?? state.threads, chats);
    if (changes.threads || view.chat || view.side?.chat || view.otherSide?.chat)
      questionDrafts(host).reconcile(changes.threads ?? state.threads, chats);
    host.chats.setState(changes);
    if (
      native?.runningWork &&
      !limited &&
      (initial || changes.threads || changes.workflows || changes.jobs)
    ) {
      const current = host.chats.getState();
      const running =
        !!current.jobs?.length ||
        Object.values(current.threads).some((t) => t.busy || t.backgroundWork) ||
        current.workflows.some((w) => w.runs[0]?.status === "running");
      if (runningWork !== running) native.runningWork(running);
      runningWork = running;
    }
    if (!initial && view.hiddenThreadIds && drafts.size) flush();
    if (selected) {
      const changed = initial || selected !== state.selected;
      if (changed) savedSelection(host, "sessionStorage", selected);
      // Only the current session can reclaim a blank composer. Remember it
      // across desktop launches once the server has saved its first edit.
      const thread = (changes.threads ?? state.threads)[selected];
      if (native && !thread?.transient && (changed || state.threads[selected]?.transient))
        savedSelection(host, "localStorage", selected);
    }
  };
}

// A live account can report choices without a separate preview. Keep one list per
// installed account until reconnect or replacement. Never adopt a thread's values.
function updateModelCatalog(host: Host, view: View, initial: boolean, provider?: string) {
  const previous = host.modelPreviews.getState();
  const data = initial ? view.modelPreviews : (view.modelPreviews ?? previous.data);
  const catalog: NonNullable<typeof previous.catalog> = {};
  for (const agent of host.agents.getState().all) {
    if (!agent.enabled) continue;
    const revision = agent.revision ?? null;
    const known = initial ? undefined : previous.catalog?.[agent.id];
    const preview = view.modelPreviews?.providers[agent.id];
    const options = new Map(
      known?.revision === revision ? known.options.map((option) => [option.id, option]) : [],
    );
    const live = provider === agent.id ? view.chat?.options : undefined;
    for (const report of [preview?.revision === revision ? preview.options : undefined, live]) {
      if (!report?.length) continue;
      const effort = effortOption(report);
      for (const option of report) {
        if (!option.choices?.length) continue;
        if (option.id === "mode" || option.id === "model" || option === effort)
          options.set(option.id, { ...option, value: "" });
      }
    }
    if (options.size) catalog[agent.id] = { revision, options: [...options.values()] };
  }
  host.modelPreviews.setState({ data, catalog });
}
