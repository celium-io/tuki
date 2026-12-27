import * as Dialog from "@radix-ui/react-dialog";
import type { SuggestionLaunch } from "@tuki/protocol";
import { useRef, useState } from "react";
import { useAgents } from "../agents/agents";
import { useDiscard } from "../host/editorDrafts";
import { entryAt } from "../model/transcript";
import { useHost } from "../host/host";
import type { Entry, Thread } from "./history";
import { previewFor, useModelPreviews } from "./modelPreviews";
import { busy, useChats, type Conversation } from "./store";

export type ReplyList = {
  entry: Extract<Entry, { type: "agent" }>;
  items: { line: number; original: string }[];
};
type Draft = SuggestionLaunch & {
  original: string;
  selected: boolean;
  reviewed: boolean;
  started?: boolean;
  error?: string;
};

export function ReplySuggestions({
  list,
  thread,
  chat,
  close,
}: {
  list: ReplyList;
  thread: Thread;
  chat: Conversation;
  close: () => void;
}) {
  const host = useHost();
  const projects =
    useChats((s) => s.projectFolders)?.filter((p) => p.id && p.kind !== "scratch") ?? [];
  const agents = useAgents((s) => s.all).filter((a) => a.enabled && !a.account?.unavailable);
  const previews = useModelPreviews((s) => s.data);
  const { entry } = list;
  const current = entryAt(chat.entries, entry.position);
  const stale =
    current?.type !== "agent" ||
    current.suggestionsChanged ||
    current.time !== entry.time ||
    current.text !== entry.text;
  const [drafts, setDrafts] = useState<Draft[]>(() => {
    const project = projects.find((p) => p.root === thread.workspace);
    const agent = agents.find((a) => a.id === thread.provider);
    return list.items.map(({ line, original }) => ({
      line,
      original,
      selected: false,
      reviewed: false,
      position: entry.position,
      time: entry.time,
      reply: entry.text,
      prompt: original,
      root: project?.root ?? "",
      projectId: project?.id ?? "",
      provider: agent?.id ?? "",
      revision: agent?.revision ?? null,
      model: null,
      isolated: false,
    }));
  });
  const [running, setRunning] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const launched = (draft: Draft) =>
    draft.started ||
    (!stale &&
      current?.type === "agent" &&
      current.startedSuggestions?.some((s) => s.line === draft.line));
  const guard = useDiscard(
    drafts.some((d) => !d.started && (d.prompt !== d.original || !!d.error)),
  );
  const pending = drafts.filter((d) => d.selected && !launched(d));
  const projectFor = (d: Draft) => projects.find((p) => p.root === d.root && p.id === d.projectId);
  const agentFor = (d: Draft) =>
    agents.find((a) => a.id === d.provider && (a.revision ?? null) === d.revision);
  const valid = (d: Draft) =>
    !!(projectFor(d) && agentFor(d) && d.prompt.trim() && (!d.model || d.model.trim()));
  const blocked =
    running ||
    stale ||
    busy(chat) ||
    !pending.length ||
    pending.some((d) => !d.reviewed || !valid(d));
  function update(line: number, change: Partial<Draft>) {
    setDrafts((all) =>
      all.map((d) => (d.line === line ? { ...d, reviewed: false, ...change } : d)),
    );
  }
  async function start() {
    if (blocked) return;
    title.current?.focus();
    setRunning(true);
    setAttempted(true);
    for (const draft of pending) {
      const {
        position,
        time,
        reply,
        line,
        prompt,
        root,
        projectId,
        provider,
        revision,
        model,
        isolated,
      } = draft;
      try {
        await host.platform.remote.request({
          type: "launchSuggestion",
          threadId: entry.threadId,
          suggestion: {
            position,
            time,
            reply,
            line,
            prompt,
            root,
            projectId,
            provider,
            revision,
            model,
            isolated,
          },
        });
        update(line, { started: true, error: undefined });
      } catch (error) {
        update(line, {
          error: error instanceof Error ? error.message : "Could not create the thread.",
          reviewed: true,
        });
      }
    }
    setRunning(false);
  }
  return (
    <Dialog.Root
      open
      onOpenChange={() => {
        if (!running) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        {guard.dialog}
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog reply-review"
          onOpenAutoFocus={() => {
            origin.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            if (origin.current?.isConnected) {
              event.preventDefault();
              origin.current.focus();
            }
          }}
        >
          <Dialog.Title tabIndex={-1} ref={title}>
            Start separate threads
          </Dialog.Title>
          <Dialog.Description>
            Choose suggestions and review each prompt. Only the prompt goes to the new thread.
          </Dialog.Description>
          <div className="reply-list">
            {drafts.map((d) => {
              const done = launched(d);
              const options =
                d.root === thread.workspace &&
                d.provider === thread.provider &&
                chat.options.some((o) => o.id === "model")
                  ? chat.options
                  : previewFor(
                      previews?.workspace === d.root ? previews.providers : undefined,
                      agentFor(d),
                    );
              const models = options?.find((o) => o.id === "model")?.choices ?? [];
              const edit = (change: Partial<Draft>) => update(d.line, change);
              return (
                <fieldset key={d.line} disabled={running} aria-label={d.original}>
                  <label className="reply-choice">
                    <input
                      type="checkbox"
                      checked={!!done || d.selected}
                      disabled={stale || done || (attempted && !d.selected && !d.error)}
                      onChange={(e) => edit({ selected: e.target.checked })}
                    />
                    <span dir="auto">{d.original}</span>
                    {done && <strong>Created</strong>}
                  </label>
                  {!d.started && (d.selected || d.prompt !== d.original) && (
                    <label>
                      {done || !d.selected ? "Your unsent prompt" : "Prompt"}
                      <textarea
                        dir="auto"
                        rows={3}
                        readOnly={!d.selected || stale || !!done}
                        value={d.prompt}
                        onChange={(e) => edit({ prompt: e.target.value })}
                      />
                    </label>
                  )}
                  {d.selected && !done && !stale && (
                    <>
                      <div className="reply-options">
                        <label>
                          Project
                          <select
                            value={projectFor(d)?.root ?? ""}
                            onChange={(e) => {
                              const project = projects.find((p) => p.root === e.target.value);
                              edit({
                                root: project?.root ?? "",
                                projectId: project?.id ?? "",
                                model: null,
                                isolated: false,
                              });
                            }}
                          >
                            <option value="" disabled>
                              Choose project
                            </option>
                            {projects.map((p) => (
                              <option key={p.root} value={p.root}>
                                {p.name}
                                {p.primary ? "" : " · " + p.root}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Agent
                          <select
                            value={agentFor(d)?.id ?? ""}
                            onChange={(e) => {
                              const agent = agents.find((a) => a.id === e.target.value);
                              edit({
                                provider: e.target.value,
                                revision: agent?.revision ?? null,
                                model: null,
                              });
                            }}
                          >
                            <option value="" disabled>
                              Choose agent
                            </option>
                            {agents.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Model
                          {models.length === 0 ? (
                            <input
                              type="text"
                              placeholder="Agent default"
                              value={d.model ?? ""}
                              onChange={(e) => edit({ model: e.target.value || null })}
                            />
                          ) : (
                            <select
                              value={d.model ?? ""}
                              onChange={(e) => edit({ model: e.target.value || null })}
                            >
                              <option value="">Agent default</option>
                              {d.model && !models.some((m) => m.id === d.model) && (
                                <option value={d.model}>{d.model}</option>
                              )}
                              {models.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </label>
                      </div>
                      {host.platform.capabilities.manageHost && (
                        <label className="reply-choice">
                          <input
                            type="checkbox"
                            checked={d.isolated}
                            onChange={(e) => edit({ isolated: e.target.checked })}
                          />
                          Isolated checkout from the current Git commit
                        </label>
                      )}
                      {d.error && <div role="alert">{d.error}</div>}
                      <label className="reply-choice">
                        <input
                          type="checkbox"
                          disabled={!valid(d)}
                          checked={d.reviewed && valid(d)}
                          onChange={(e) => edit({ reviewed: e.target.checked })}
                        />
                        Reviewed
                      </label>
                    </>
                  )}
                </fieldset>
              );
            })}
          </div>
          {stale ? (
            <div role="alert">The reply changed. Copy your edits and review a fresh reply.</div>
          ) : (
            busy(chat) && <div role="status">Wait for the original thread to finish.</div>
          )}
          <div className="row">
            <Dialog.Close className="soft-btn" disabled={running}>
              {attempted ? "Close" : "Cancel"}
            </Dialog.Close>
            {(!attempted || pending.length > 0 || running) && (
              <button className="primary-btn" disabled={blocked} onClick={() => void start()}>
                {running
                  ? "Starting…"
                  : attempted
                    ? "Retry failed"
                    : `Start ${pending.length} thread${pending.length === 1 ? "" : "s"}`}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
