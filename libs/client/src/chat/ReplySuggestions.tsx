import { recoverable } from "../host/recovery";
import { Suspense, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import type { ConfigChoice, SuggestionLaunch } from "@tuki/protocol";
import { useAgents } from "../agents/agents";
import { useDiscard } from "../host/editorDrafts";
import { entryAt } from "../model/transcript";
import { useProjectChoices } from "../preferences/store";
import { useHost } from "../host/host";
import type { Entry, Thread } from "./history";
import { previewFor, useModelPreviews } from "./modelPreviews";
import { busy, useChats, type Conversation } from "./store";

const Answer = recoverable(() => import("./Answer"));

export type ReplyList = {
  entry: Extract<Entry, { type: "agent" }>;
  items: { line: number; original: string }[];
};
type Draft = SuggestionLaunch & {
  original: string;
  selected: boolean;
  initialPrompt: string;
  started?: boolean;
  error?: string;
};

function plainLabel(original: string) {
  return original.replace(/\*\*([^*]+)\*\*|`([^`]+)`/g, "$1$2");
}

function withCurrentModel(choices: ConfigChoice[], model?: string | null) {
  return model && !choices.some((choice) => choice.id === model)
    ? [{ id: model, name: model }, ...choices]
    : choices;
}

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
  const roots = new Set(useProjectChoices());
  const projects =
    useChats((s) => s.projectFolders)?.filter(
      (p) => p.id && p.kind !== "scratch" && roots.has(p.root),
    ) ?? [];
  const agents = useAgents((s) => s.all).filter((a) => a.enabled && !a.account?.unavailable);
  const previews = useModelPreviews((s) => s.data);
  const { entry } = list;
  const current = entryAt(chat.entries, entry.position);
  const stale =
    current?.type !== "agent" ||
    current.suggestionsChanged ||
    current.time !== entry.time ||
    current.text !== entry.text;
  const activeModel = chat.options.find((o) => o.id === "model");
  const [reviewed, setReviewed] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>(() => {
    const project = projects.find((p) => p.root === thread.workspace);
    const agent = agents.find((a) => a.id === thread.provider);
    return list.items.map(({ line, original }) => {
      const prompt =
        plainLabel(original).replace(/^\d+[.)]\s+/, "") +
        "\n\nSuggested in the conversation “" +
        thread.title +
        "”.";
      return {
        line,
        original,
        selected: false,
        initialPrompt: prompt,
        position: entry.position,
        time: entry.time,
        reply: entry.text,
        prompt,
        root: project?.root ?? "",
        projectId: project?.id ?? "",
        provider: agent?.id ?? "",
        revision: agent?.revision ?? null,
        model: activeModel?.value || thread.lastModelId || null,
        isolated: false,
      };
    });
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
    drafts.some((d) => !d.started && (d.prompt !== d.initialPrompt || !!d.branch || !!d.error)),
  );
  const pending = drafts.filter((d) => d.selected && !launched(d));
  const sharedModel = pending.every((d) => d.model === pending[0]?.model)
    ? (pending[0]?.model ?? "")
    : undefined;
  const projectFor = (d: Draft) => projects.find((p) => p.root === d.root && p.id === d.projectId);
  const agentFor = (d: Draft) =>
    agents.find((a) => a.id === d.provider && (a.revision ?? null) === d.revision);
  const valid = (d: Draft) =>
    !!(projectFor(d) && agentFor(d) && d.prompt.trim() && (!d.model || d.model.trim()));
  const invalid = pending.some((d) => !valid(d));
  const blocked = running || stale || busy(chat) || !pending.length || !reviewed || invalid;
  function apply(change: Partial<Draft>) {
    setReviewed(false);
    setDrafts((all) => all.map((d) => (pending.includes(d) ? { ...d, ...change } : d)));
  }
  function update(line: number, change: Partial<Draft>) {
    if (!change.started && !change.error) setReviewed(false);
    setDrafts((all) => all.map((d) => (d.line === line ? { ...d, ...change } : d)));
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
            branch: isolated ? draft.branch?.trim() || undefined : undefined,
          },
        });
        update(line, { started: true, error: undefined });
      } catch (error) {
        update(line, {
          error: error instanceof Error ? error.message : "Could not create the thread.",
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
            Select suggestions, then review what each agent will receive. You can edit the source
            note in each prompt.
          </Dialog.Description>
          <div className="reply-list">
            {pending.length > 1 && !stale && (
              <fieldset disabled={running} aria-label="Selected suggestions">
                <div className="reply-options">
                  {pending.every(
                    (d) => d.provider === thread.provider && d.root === thread.workspace,
                  ) && activeModel?.choices.length ? (
                    <label>
                      Model for selected
                      <select
                        value={sharedModel === undefined ? "" : ":" + sharedModel}
                        onChange={(e) => apply({ model: e.target.value.slice(1) || null })}
                      >
                        {/* Reserve the empty value for a mixed selection, regardless of model IDs. */}
                        <option value="" disabled>
                          Mixed models
                        </option>
                        <option value=":">Agent default</option>
                        {withCurrentModel(activeModel.choices, sharedModel).map((m) => (
                          <option key={m.id} value={":" + m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <label>
                      Model ID for selected
                      <input
                        type="text"
                        value={sharedModel ?? ""}
                        placeholder={sharedModel === undefined ? "Mixed models" : "Set model ID"}
                        onChange={(e) => apply({ model: e.target.value || null })}
                      />
                    </label>
                  )}
                  {host.platform.capabilities.manageHost && (
                    <label className="reply-choice">
                      <input
                        type="checkbox"
                        checked={pending.every((d) => d.isolated)}
                        ref={(el) => {
                          if (el)
                            el.indeterminate =
                              pending.some((d) => d.isolated) && !pending.every((d) => d.isolated);
                        }}
                        onChange={(e) => apply({ isolated: e.target.checked })}
                      />
                      Isolate selected checkouts
                    </label>
                  )}
                </div>
              </fieldset>
            )}
            {drafts.map((d) => {
              const done = launched(d);
              const editing = d.selected && !done && !stale;
              const editBranch = editing && d.isolated && host.platform.capabilities.manageHost;
              const label = plainLabel(d.original);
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
                <fieldset key={d.line} disabled={running} aria-label={label}>
                  <label className="reply-choice">
                    <input
                      type="checkbox"
                      aria-label={label}
                      checked={!!done || d.selected}
                      disabled={stale || done || (attempted && !d.selected && !d.error)}
                      onChange={(e) => edit({ selected: e.target.checked })}
                    />
                    <Suspense fallback={<span>{label}</span>}>
                      <Answer text={d.original.replace(/^\d+[.)]\s+/, "")} readOnly />
                    </Suspense>
                    {done && <strong>Created</strong>}
                  </label>
                  {!d.started && (d.selected || d.prompt !== d.initialPrompt) && (
                    <label>
                      {done || !d.selected ? "Your unsent prompt" : "Prompt"}
                      <textarea
                        dir="auto"
                        rows={3}
                        readOnly={!editing}
                        value={d.prompt}
                        onChange={(e) => edit({ prompt: e.target.value })}
                      />
                    </label>
                  )}
                  {editing && (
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
                                branch: undefined,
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
                              {withCurrentModel(models, d.model).map((m) => (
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
                    </>
                  )}
                  {!d.started && (editBranch || d.branch) && (
                    <label>
                      {editBranch ? "Branch name" : "Your unsent branch name"}
                      <input
                        type="text"
                        readOnly={!editBranch}
                        value={d.branch ?? ""}
                        placeholder="Automatic follow-up name"
                        onChange={(e) => edit({ branch: e.target.value || undefined })}
                      />
                    </label>
                  )}
                  {editing && d.error && <div role="alert">{d.error}</div>}
                </fieldset>
              );
            })}
          </div>
          {invalid && !stale && (
            <p role="alert">
              Check the project, agent, model and prompt for every selected suggestion.
            </p>
          )}
          {!!pending.length && !stale && (
            <label className="reply-choice">
              <input
                type="checkbox"
                disabled={running || invalid}
                checked={reviewed}
                onChange={(e) => setReviewed(e.target.checked)}
              />
              I reviewed the selected prompts and destinations
            </label>
          )}
          {stale ? (
            <div role="alert">The reply changed. Copy your edits and review a fresh reply.</div>
          ) : (
            busy(chat) && <div role="status">Wait for the original thread to finish.</div>
          )}
          <div className="row">
            <Dialog.Close className="soft-btn" disabled={running}>
              {attempted ? "Close" : "Cancel"}
            </Dialog.Close>
            {!pending.length && !attempted && <span>Select a suggestion to start</span>}
            {(pending.length > 0 || running) && (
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
