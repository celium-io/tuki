import { useFormDiscard } from "../host/editorDrafts";
import { useEffect, useMemo, useState } from "react";
import { InitialOptions, parseInitial } from "./InitialOptions";
import * as Dialog from "@radix-ui/react-dialog";
import {
  basename,
  delegationNotice,
  inCurrentSession,
  wakeLabel,
  type Entry,
  type Thread,
} from "./history";
import { useChats, type Conversation, anchorFor, useChatActions } from "./store";

const sessionTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function updated(value: string) {
  const date = Date.parse(value);
  if (!value.includes("T") || !Number.isFinite(date)) return value;
  return (
    <time dateTime={value} title={value}>
      {sessionTime.format(date)}
    </time>
  );
}

function SessionDetails({ lines }: { lines: string[] }) {
  if (!lines.length) return <p>No details reported</p>;
  const groups: Record<"command" | "skill" | "setting", string[]> = {
    command: [],
    skill: [],
    setting: [],
  };
  for (const line of lines) {
    const key = line.startsWith("Command /")
      ? "command"
      : line.startsWith("Skill /")
        ? "skill"
        : "setting";
    groups[key].push(line);
  }
  if (lines.length === 1 && groups.setting.length) return <p>{lines[0]}</p>;
  return (
    <>
      {groups.setting.map((line, i) => (
        <div key={i} dir="auto">
          {line}
        </div>
      ))}
      {(["command", "skill"] as const).map((kind) => {
        const items = groups[kind];
        return (
          items.length > 0 && (
            <details key={kind}>
              <summary>
                {items.length} {kind}
                {items.length === 1 ? "" : "s"}
              </summary>
              {items.map((item, i) => (
                <div key={i} dir="auto">
                  {item}
                </div>
              ))}
            </details>
          )
        );
      })}
    </>
  );
}

export function AgentSessions({
  thread,
  listing,
}: {
  thread: Thread;
  listing: NonNullable<Conversation["listing"]>;
}) {
  const {
    archiveSession,
    closeListing,
    deleteSession,
    importSession,
    inspectSession,
    listSessions,
  } = useChatActions();
  const listingId = listing.requestId;
  const target = (sessionId: string) => ({ listingId, sessionId });
  const close = () => closeListing(thread, listingId);
  const details = useChats((s) => s.chats[thread.id]?.details);
  const threads = useChats((s) => s.threads);
  const [confirm, setConfirm] = useState<{ listingId: string; sessionId: string }>();
  // A pending fork protects its source from deletion, but opening the source
  // only selects an existing thread for the same account and workspace.
  const referenced = new Set<string>();
  const local = new Set<string>();
  for (const t of Object.values(threads)) {
    if (t.provider !== thread.provider) continue;
    if (t.sessionId) referenced.add(t.sessionId);
    if (t.pendingSession) referenced.add(t.pendingSession.sessionId);
    const id = t.pendingSession?.type === "import" ? t.pendingSession.sessionId : t.sessionId;
    if (id && t.workspace === thread.workspace) local.add(id);
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog agent-sessions">
          <Dialog.Title>Agent sessions</Dialog.Title>
          <Dialog.Description>
            Open a saved conversation in {basename(thread.workspace)}.
          </Dialog.Description>
          {listing.sessions.map((s) => (
            <div className="row" key={s.sessionId}>
              <button
                className="soft-btn"
                disabled={!listing.canLoad && !listing.canResume}
                title={
                  local.has(s.sessionId) && (listing.canLoad || listing.canResume)
                    ? "Open existing thread"
                    : listing.canLoad
                      ? "Load conversation"
                      : listing.canResume
                        ? "Resume without history"
                        : "Listing only"
                }
                onClick={() => importSession(thread, target(s.sessionId))}
              >
                <bdi>{s.title ?? s.sessionId}</bdi>
                {local.has(s.sessionId)
                  ? " · Already in Tuki"
                  : !listing.canLoad && listing.canResume && " · Resume without history"}
                {s.updatedAt && <small> · {updated(s.updatedAt)}</small>}
                {!!s.directories.length && (
                  <small>
                    {" "}
                    · <bdi>{s.directories.join(", ")}</bdi>
                  </small>
                )}
              </button>
              {listing.canInspect && (
                <button
                  className="soft-btn"
                  onClick={() => inspectSession(thread, target(s.sessionId))}
                >
                  Details
                </button>
              )}
              {listing.canArchive && !referenced.has(s.sessionId) && (
                <button
                  className="soft-btn"
                  onClick={() => archiveSession(thread, target(s.sessionId), !s.archived)}
                >
                  {s.archived ? "Unarchive on agent" : "Archive on agent"}
                </button>
              )}
              {listing.canDelete &&
                !referenced.has(s.sessionId) &&
                (confirm?.listingId === listingId && confirm.sessionId === s.sessionId ? (
                  <>
                    <button
                      className="soft-btn danger"
                      onClick={() => {
                        deleteSession(thread, confirm);
                        setConfirm(undefined);
                      }}
                    >
                      Permanently delete from agent
                    </button>
                    <button className="soft-btn" onClick={() => setConfirm(undefined)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button className="soft-btn" onClick={() => setConfirm(target(s.sessionId))}>
                    Delete
                  </button>
                ))}
            </div>
          ))}
          {details && (
            <div>
              <strong dir="auto">
                {listing.sessions.find((s) => s.sessionId === details.sessionId)?.title ??
                  details.sessionId}
              </strong>
              <SessionDetails key={details.sessionId} lines={details.details} />
              {details.foreground && <p>Foreground / {details.foreground.replaceAll("_", " ")}</p>}
              {!!details.background.length && <p>Background / {details.background.join(", ")}</p>}
            </div>
          )}
          {!listing.sessions.length && <p>No sessions on this page.</p>}
          {listing.cursor && (
            <button
              className="soft-btn"
              onClick={() => listSessions(thread.id, listing.cursor, listingId)}
            >
              Next page
            </button>
          )}
          <Dialog.Close className="soft-btn">Close</Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function SessionSetup({
  thread,
  canPreview,
  close,
}: {
  thread: Thread;
  canPreview?: boolean;
  close: () => void;
}) {
  const { setSetup } = useChatActions();
  const [initialText, setInitial] = useState(thread.setup?.initial ?? "");
  const guard = useFormDiscard(initialText);
  const [saving, setSaving] = useState(false);
  const [folders, setFolders] = useState(thread.setup?.directories ?? []);
  const projects = useChats((s) => s.projects);
  const directories = projects.filter((p) => p !== thread.workspace && folders.includes(p));
  const [error, setError] = useState("");
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog agent-sessions">
          {guard.dialog}
          <Dialog.Title>Session setup</Dialog.Title>
          <Dialog.Description>
            Optional settings for this thread. The agent must support your selections.
          </Dialog.Description>
          <form
            {...guard.form}
            inert={saving}
            className="question"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const instructions = String(data.get("instructions") ?? "").trim();
              const servers = String(data.get("servers") ?? "").trim() || undefined;
              const initial = String(data.get("initial") ?? "").trim() || undefined;
              try {
                if (servers && !Array.isArray(JSON.parse(servers))) throw Error();
              } catch {
                setError("Use a JSON array for MCP servers.");
                return;
              }
              if (!parseInitial(initialText)) {
                setError(
                  "Use a JSON array with a unique configId and a valid value for each initial option.",
                );
                return;
              }
              const setup =
                instructions || directories.length || servers || initial
                  ? { servers, initial, instructions, replace: data.has("replace"), directories }
                  : undefined;
              setSaving(true);
              void setSetup(thread, setup).then(
                () => {
                  setSaving(false);
                  close();
                },
                (reason: unknown) => {
                  setSaving(false);
                  setError(
                    reason instanceof Error ? reason.message : "Could not save session setup.",
                  );
                },
              );
            }}
          >
            <label>
              Additional instructions
              <textarea
                dir="auto"
                name="instructions"
                rows={5}
                maxLength={32000}
                defaultValue={thread.setup?.instructions}
              />
            </label>
            <label>
              <span>
                <input type="checkbox" name="replace" defaultChecked={thread.setup?.replace} />{" "}
                Replace the agent's system prompt
              </span>
            </label>
            {projects
              .filter((p) => p !== thread.workspace)
              .map((p) => (
                <label key={p}>
                  <span>
                    <input
                      name="folder"
                      type="checkbox"
                      value={p}
                      checked={folders.includes(p)}
                      onChange={(event) =>
                        setFolders(
                          event.target.checked
                            ? [...folders, p]
                            : folders.filter((folder) => folder !== p),
                        )
                      }
                    />{" "}
                    Give the agent access to {p}
                  </span>
                </label>
              ))}
            {canPreview && (
              <InitialOptions
                key={JSON.stringify(directories)}
                thread={thread}
                directories={directories}
                initial={initialText}
                onChange={setInitial}
              />
            )}
            <details open={!!(thread.setup?.servers || thread.setup?.initial)}>
              <summary>External tools and initial settings</summary>
              <small>
                Saved with this thread. Use trusted commands only. Keep secrets out of these fields.
              </small>
              <label>
                MCP servers
                <textarea
                  name="servers"
                  rows={3}
                  maxLength={32768}
                  defaultValue={thread.setup?.servers}
                  placeholder={'[{"name":"docs","type":"http","url":"https://example.org/mcp"}]'}
                />
              </label>
              <label>
                Initial session options
                <textarea
                  name="initial"
                  rows={3}
                  maxLength={8192}
                  value={initialText}
                  onChange={(event) => setInitial(event.target.value)}
                  placeholder={'[{"configId":"model","value":"model-id"}]'}
                />
              </label>
            </details>
            {error && <p role="alert">{error}</p>}
            <button disabled={saving} className="soft-btn">
              Save session setup
            </button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function checkpointLabel(entry: Entry) {
  if (entry.type === "user" && delegationNotice(entry)) return wakeLabel(entry);
  const raw = "text" in entry ? entry.text : entry.type === "tool" ? entry.title : entry.type;
  const text = raw.replaceAll("`", "").replace(/\s+/g, " ").trim();
  if (!text) return "Message";
  if (text.length <= 120) return text;
  const words = new Intl.Segmenter(undefined, { granularity: "word" });
  const end = words.segment(text).containing(120)?.index ?? 120;
  if (end) return text.slice(0, end).trimEnd() + "…";
  const boundary = new Intl.Segmenter().segment(text).containing(120)?.index ?? 0;
  return text.slice(0, boundary) + "…";
}

export function Checkpoints({
  thread,
  chat,
  close,
}: {
  thread: Thread;
  chat: Conversation;
  close: () => void;
}) {
  const { forkThread, rewindThread } = useChatActions();
  const [confirm, setConfirm] = useState<string>();
  const points = chat.cursors
    ?.flatMap((c) => {
      const entry = chat.entries.find(
        (e) => inCurrentSession(thread, e) && anchorFor(e, thread.sessionId) === c.anchor,
      );
      return entry && (c.rewind || (c.fork && thread.canFork)) ? [{ entry, c }] : [];
    })
    .sort((a, b) => b.entry.position - a.entry.position);
  const canRewind = points?.some(({ c }) => c.rewind);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog agent-sessions">
          <Dialog.Title>Conversation checkpoints</Dialog.Title>
          <Dialog.Description>
            {thread.canFork && points?.some(({ c }) => c.fork) && "Fork creates a subthread. "}
            {canRewind && "Rewind removes later messages from this session. "}
            Project files stay as they are.
          </Dialog.Description>
          {canRewind && chat.uncertainPrompt && (
            <p>Resolve the previous prompt before rewinding.</p>
          )}
          {!points?.length && <p>No available checkpoints in the local transcript.</p>}
          {points?.map(({ entry, c }) => (
            <section key={c.cursorId}>
              <p>
                {c.before ? "Before" : "After"} / <bdi>{checkpointLabel(entry)}</bdi>
              </p>
              <div className="row">
                {c.fork && thread.canFork && (
                  <button
                    className="soft-btn"
                    onClick={() => {
                      close();
                      forkThread(thread, c.cursorId);
                    }}
                  >
                    Fork here
                  </button>
                )}
                {c.rewind && (
                  <button
                    className="soft-btn"
                    disabled={
                      !!chat.uncertainPrompt || !!chat.applyingModel || chat.status !== "ready"
                    }
                    onClick={() => {
                      if (confirm !== c.cursorId) setConfirm(c.cursorId);
                      else {
                        close();
                        rewindThread(thread, c.cursorId);
                      }
                    }}
                  >
                    {confirm === c.cursorId ? "Confirm rewind" : "Rewind here"}
                  </button>
                )}
              </div>
            </section>
          ))}
          <Dialog.Close className="soft-btn">Close</Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ModelProviders({ thread }: { thread: Thread }) {
  const { manageProviders } = useChatActions();
  const list = useChats((s) => s.chats[thread.id]?.providers);
  const revision = useChats((s) => s.chats[thread.id]?.providersRevision);
  const [name, setName] = useState("");
  const [review, setReview] = useState<{
    action: "set" | "disable";
    data: string;
    revision: string;
  }>();
  // A refresh from another viewer invalidates the decision, but keeps the draft.
  useEffect(() => setReview(undefined), [revision]);
  const providerId = name.trim();
  const providers = useMemo<{ providerId: string; required: boolean; current?: unknown }[]>(
    () => (list ? JSON.parse(list) : []),
    [list],
  );
  const selected = providers.find((p) => p.providerId === providerId);
  const canDisable = selected?.required === false && !!selected.current;
  const [error, setError] = useState("");
  return (
    <details
      className="provider-settings"
      onToggle={(e) => {
        if (e.currentTarget.open) void manageProviders(thread, "list");
        else setReview(undefined);
      }}
    >
      <summary>Model providers</summary>
      {!list ? (
        <p>Requires an agent with provider management enabled.</p>
      ) : (
        <>
          <pre>{list}</pre>
          {!revision && <p>Reopen Model providers to refresh these settings before editing.</p>}
          <form
            className="question"
            onSubmit={(e) => {
              e.preventDefault();
              if (!providerId || review || !revision) return;
              setError("");
              const action = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
              if (action === "disable") {
                if (canDisable) setReview({ action, data: providerId, revision });
                return;
              }
              try {
                const data = new FormData(e.currentTarget);
                const config = JSON.parse(String(data.get("config")));
                if (typeof config.apiType !== "string" || typeof config.baseUrl !== "string")
                  throw Error();
                setReview({
                  action: "set",
                  data: JSON.stringify({ ...config, providerId }),
                  revision,
                });
              } catch {
                setError("Provide apiType and baseUrl in a JSON object.");
              }
            }}
          >
            <label>
              Provider ID
              <input
                required
                name="id"
                autoComplete="off"
                value={name}
                readOnly={!!review}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Provider configuration
              <textarea
                autoComplete="off"
                name="config"
                readOnly={!!review}
                rows={3}
                placeholder={'{"apiType":"openai","baseUrl":"https://example.org/v1","headers":{}}'}
              />
            </label>
            <small>Changes apply to this agent. Tuki does not save this form.</small>
            {error && <p role="alert">{error}</p>}
            {review && review.revision === revision ? (
              <>
                <p role="status">
                  {review.action === "set" ? "Update" : "Disable"} {providerId} for this agent?
                </p>
                <div className="row">
                  <button
                    autoFocus
                    type="button"
                    className="soft-btn"
                    onClick={() => setReview(undefined)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="soft-btn danger"
                    onClick={(e) => {
                      void manageProviders(thread, review.action, review.data, review.revision);
                      if (review.action === "set") {
                        e.currentTarget.form?.reset();
                        setName("");
                      }
                      setReview(undefined);
                    }}
                  >
                    {review.action === "set" ? "Confirm update" : "Confirm disable"}
                  </button>
                </div>
              </>
            ) : (
              <div className="row">
                <button className="soft-btn" value="set" disabled={!revision}>
                  Update provider
                </button>
                <button
                  className="soft-btn danger"
                  value="disable"
                  disabled={!revision || !canDisable}
                >
                  Disable provider
                </button>
              </div>
            )}
          </form>
        </>
      )}
    </details>
  );
}
