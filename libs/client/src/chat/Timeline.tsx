import { memo, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { ArrowUpLeft, ChevronRight, Flag } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type {
  ActivityKind,
  ProfileCategory,
  ProfileSpan,
  ProfileTurn,
  ThreadProfile,
} from "@tuki/protocol";
import { busy, useChats, useChatActions } from "./store";
import { progressText } from "./state";
import "./timeline.css";
import { useHost } from "../host/host";

export type TranscriptJump = { threadId: string; position: number };
type TimelineProps = { threadId: string; onJump: (jump: TranscriptJump) => void };

const labels: Record<ActivityKind, string> = {
  waitingForModel: "Waiting for model",
  thinking: "Thinking",
  responding: "Responding",
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  execute: "Execute",
  fetch: "Fetch",
  think: "Think tool",
  switchMode: "Switch mode",
  other: "Other tool",
  approval: "Waiting for approval",
  question: "Waiting for answer",
  compacting: "Compacting",
  noOutput: "No output",
  stopping: "Stopping",
  childAgent: "Child agent",
  background: "Background",
};

function duration(ms: number) {
  if (!ms) return "0s";
  if (ms < 1000) return ms + "ms";
  if (ms < 60_000) return Math.round(ms / 100) / 10 + "s";
  const minutes = Math.floor(ms / 60_000);
  return minutes >= 60
    ? Math.floor(minutes / 60) + "h " + (minutes % 60) + "m"
    : minutes + "m " + (Math.floor(ms / 1000) % 60) + "s";
}

// A queued turn can start before an idle view arrives. Track the queue head
// and each live request without subscribing to the streaming text.
function useProfile(threadId: string, limit: number, beforeTurn?: string, turn?: string) {
  const host = useHost();
  const phase = useChats(
    useShallow((s) => {
      const chat = s.chats[threadId];
      if (s.disconnected || s.selected !== threadId || !chat) return;
      return {
        status: chat.status,
        queued: chat.queue[0]?.id,
        waiting: chat.permissions[0]?.type,
        request: chat.permissions[0]?.requestId,
        messageReview: chat.agentMessageRequest?.requestId,
        siteReview: chat.siteRequest?.requestId,
        github: chat.githubRequest?.requestId,
        secret: chat.secretRequest?.requestId,
        completed: s.threads[threadId]?.completedTurn,
        latest: busy(chat) ? undefined : chat.entries.at(-1)?.position,
      };
    }),
  );
  const [profile, setProfile] = useState<ThreadProfile | null>();
  const [attempt, retry] = useState(0);
  const previous = useRef<Promise<ThreadProfile | null>>(Promise.resolve(null));
  // Serialize refreshes and last-moment jump checks. Drop a superseded
  // request before it reaches the socket, even if it waited behind a read.
  const read = useCallback(
    (current: () => boolean) => {
      previous.current = previous.current.then(async () => {
        if (!current()) return null;
        try {
          const result = await host.platform.remote.request({
            type: "loadProfile",
            threadId,
            limit,
            beforeTurn,
            turn,
          });
          if (result?.threadId !== threadId || (turn && result.turns[0]?.id !== turn)) return null;
          return result;
        } catch {
          return null;
        }
      });
      return previous.current;
    },
    [threadId, limit, beforeTurn, turn],
  );
  useEffect(() => {
    if (!phase) {
      previous.current = Promise.resolve(null);
      setProfile(undefined);
      return;
    }
    const live = phase.status === "working" || phase.status === "stopping";
    let current = true;
    let scheduled = false;
    let timer: number | undefined;
    function load() {
      if (scheduled) return;
      scheduled = true;
      void read(() => current).then((result) => {
        if (!current) return;
        scheduled = false;
        setProfile(result);
        if (result && live && !document.hidden && (!turn || result.turns[0]?.active))
          timer = window.setTimeout(load, 5000);
      });
    }
    function visibility() {
      window.clearTimeout(timer);
      if (!document.hidden) load();
    }
    load();
    if (live) document.addEventListener("visibilitychange", visibility);
    return () => {
      current = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [read, turn, phase, attempt]);
  const notice =
    profile === null ? (
      <div className="row">
        <span role="alert">Couldn’t load timing data.</span>
        <button
          className="soft-btn"
          onClick={() => {
            setProfile(undefined);
            retry(attempt + 1);
          }}
        >
          Retry
        </button>
      </div>
    ) : !profile ? (
      <p role="status">{phase ? "Loading timing data…" : "Reconnecting…"}</p>
    ) : !profile.turns.length && !profile.more ? (
      <p>No timing data</p>
    ) : null;
  return { profile, notice, read };
}

function Breakdown({ categories }: { categories: ProfileCategory[] }) {
  const timed = categories.filter((item) => item.ms > 0);
  if (!timed.length) return null;
  return (
    <span
      className="time-bar"
      role="img"
      aria-label={timed.map(({ category, ms }) => labels[category] + " " + duration(ms)).join(", ")}
    >
      {timed.map(({ category, ms }) => (
        <span key={category} data-activity={category} style={{ flex: ms }} />
      ))}
    </span>
  );
}

function Totals({ totals, full }: { totals: ThreadProfile["totals"]; full?: boolean }) {
  const { workedMs, waitedMs } = totals;
  return (
    <>
      <dl className="time-totals">
        <div>
          <dt>
            <span className="time-worked" />
            Agent worked
          </dt>
          <dd>{duration(workedMs)}</dd>
        </div>
        <div>
          <dt>
            <span className="time-waited" />
            Waited on you
          </dt>
          <dd>{duration(waitedMs)}</dd>
        </div>
      </dl>
      {(workedMs > 0 || waitedMs > 0) && (
        <div
          className="time-bar"
          role="img"
          aria-label={`Agent worked ${duration(workedMs)}, Waited on you ${duration(waitedMs)}`}
        >
          {workedMs > 0 && <span className="time-worked" style={{ flex: workedMs }} />}
          {waitedMs > 0 && <span className="time-waited" style={{ flex: waitedMs }} />}
        </div>
      )}
      {full && (
        <p className="row">
          <span>Between turns</span>
          <strong>{duration(totals.betweenMs)}</strong>
        </p>
      )}
    </>
  );
}

export const Activity = memo(function Activity({
  threadId,
  open,
}: {
  threadId: string;
  open: (id: string) => void;
}) {
  const { profile, notice } = useProfile(threadId, 0);
  const status = useChats((s) => {
    const chat = s.chats[threadId];
    return !s.disconnected && chat && progressText(chat);
  });
  return (
    <section aria-label="Activity">
      <div className="row">
        <h3>Activity</h3>
        <button className="text-action" onClick={() => open("timeline")}>
          Open timeline
          <ChevronRight />
        </button>
      </div>
      {status && <p>{status}</p>}
      {notice ?? (profile && <Totals totals={profile.totals} />)}
    </section>
  );
});

function Categories({ categories }: { categories: ProfileCategory[] }) {
  const total = categories.reduce((sum, item) => sum + item.ms, 0);
  const tools = categories.reduce((sum, item) => sum + (item.toolMs ?? 0), 0);
  return (
    <>
      <table className="time-categories" aria-label="Time by activity">
        <thead>
          <tr>
            <th>Activity</th>
            <th>Time</th>
            <th>Share</th>
            <th>Count</th>
          </tr>
        </thead>
        <tbody>
          {categories.map(({ category, ms, count, toolMs }) => (
            <tr key={category}>
              <th scope="row">
                <span data-activity={category} />
                {labels[category]}
                {toolMs != null && toolMs !== ms && <small>{duration(toolMs)} combined</small>}
              </th>
              <td>{duration(ms)}</td>
              <td>
                {total && ms > 0 && ms < total / 100
                  ? "<1"
                  : total
                    ? Math.round((100 * ms) / total)
                    : 0}
                %
              </td>
              <td>{count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {categories.some((item) => item.toolMs != null) && (
        <p>
          Combined tool time <strong>{duration(tools)}</strong>. Overlapping tools count separately.
        </p>
      )}
    </>
  );
}

// The detail response is ordered by start time. Reuse the first free row so
// consecutive activities join up and simultaneous calls stay distinguishable.
function layout(spans: ProfileSpan[]) {
  const ends: number[] = [];
  const lastPart = new Map<number, number>();
  const rows = spans.map(({ offsetMs, ms, status, entry }, index) => {
    if (status && entry != null) lastPart.set(entry, index);
    if (!ms) return;
    const free = ends.findIndex((end) => end <= offsetMs);
    const row = free < 0 ? ends.length : free;
    ends[row] = offsetMs + ms;
    return row;
  });
  return { rows, count: ends.length, lastPart };
}

function Segments({ threadId, turnId, onJump }: TimelineProps & { turnId: string }) {
  const host = useHost();
  const { loadHistory } = useChatActions();
  const { profile, notice, read } = useProfile(threadId, 1, undefined, turnId);
  const turn = profile?.turns[0];
  const { rows, count, lastPart } = useMemo(() => layout(turn?.spans ?? []), [turn?.spans]);
  const [target, setTarget] = useState<number>();
  const [failed, setFailed] = useState(false);
  const start = useChats((s) => s.chats[threadId]?.historyStart);
  const later = useChats((s) => s.chats[threadId]?.historyLater);
  const promptEntry = turn?.rewound ? undefined : turn?.entry;
  const showEntry = useEffectEvent(onJump);
  // Only request the next page after the preceding view arrives. A reply alone
  // doesn't mean the viewer already has the requested entries.
  useEffect(() => {
    if (target == null) return;
    if (promptEntry == null) {
      setTarget(undefined);
      return;
    }
    const { selected, disconnected, chats } = host.chats.getState();
    const entries = chats[threadId]?.entries;
    if (selected !== threadId || disconnected || !entries) return;
    let current = true;
    function fail() {
      if (current) {
        setFailed(true);
        setTarget(undefined);
      }
    }
    if (later && target > (entries.at(-1)?.position ?? -1)) {
      // Stay in Timeline while the host restores the live window.
      void host.platform.remote
        .request({ type: "thread", threadId, action: { type: "selectThread" } })
        .catch(fail);
    } else if (start && entries[0] && target < entries[0].position) {
      void loadHistory(threadId, start).catch(fail);
    } else {
      // A rewind can reuse an entry position. Recheck the turn after paging,
      // immediately before allowing the transcript to highlight that position.
      void read(() => current).then((result) => {
        if (!current) return;
        const fresh = result?.turns[0];
        const state = host.chats.getState();
        if (
          state.selected !== threadId ||
          state.disconnected ||
          !fresh ||
          fresh.rewound ||
          fresh.entry !== promptEntry ||
          (target !== fresh.entry && !fresh.spans?.some((span) => span.entry === target)) ||
          !state.chats[threadId]?.entries.some((entry) => entry.position === target)
        )
          return fail();
        setTarget(undefined);
        showEntry({ threadId, position: target });
      });
    }
    return () => {
      current = false;
    };
  }, [start, later, target, threadId, promptEntry, read, host]);
  if (notice || !turn) return notice;
  const jump = (position: number) => {
    setFailed(false);
    setTarget(position);
  };
  return (
    <div className="time-segments">
      {turn.rewound ? (
        <p>Rewound. These messages are no longer in the thread.</p>
      ) : (
        <button className="text-action" disabled={target != null} onClick={() => jump(turn.entry)}>
          <ArrowUpLeft />
          Jump to prompt
        </button>
      )}
      {failed && <p role="alert">Couldn’t find this message. Try again.</p>}
      {target != null && <p role="status">Finding message…</p>}
      {count > 0 && (
        <div className="time-axis" aria-hidden="true">
          <span>0s</span>
          <span>{turn.durationMs > 1 && duration(Math.floor(turn.durationMs / 2))}</span>
          <span>{duration(turn.durationMs)}</span>
        </div>
      )}
      <ol aria-label="Turn timeline" style={{ paddingTop: count ? count * 14 + 8 : 0 }}>
        {turn.spans?.map(({ category, offsetMs, ms, entry, status }, index) => {
          const title = status && entry != null && !turn.rewound && profile.toolTitles?.[entry];
          const paused = status && entry != null && lastPart.get(entry) !== index;
          const row = rows[index];
          const content = (
            <>
              <span>+{duration(offsetMs)}</span>
              <span data-activity={category} />
              <span>
                {title || labels[category]}
                {status && (
                  <small>
                    {title && title !== labels[category] && labels[category] + " · "}
                    {paused ? "paused" : status}
                  </small>
                )}
              </span>
              <strong>{duration(ms)}</strong>
            </>
          );
          return (
            <li key={index}>
              {entry == null || turn.rewound ? (
                <div>{content}</div>
              ) : (
                <button
                  disabled={target != null}
                  onClick={() => jump(entry)}
                  title="Jump to message"
                  aria-description="Jump to message"
                >
                  {content}
                  <ArrowUpLeft />
                </button>
              )}
              {row != null && turn.durationMs > 0 && (
                <span
                  className="time-interval"
                  aria-hidden="true"
                  data-activity={category}
                  title={`${title || labels[category]} · +${duration(offsetMs)} · ${duration(ms)}`}
                  style={{
                    top: row * 14,
                    left: `min(${(offsetMs / turn.durationMs) * 100}%, 100% - 1px)`,
                    width: (ms / turn.durationMs) * 100 + "%",
                  }}
                />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function prompt(turn: ProfileTurn) {
  return turn.prompt?.split("\n", 1)[0] || (turn.rewound ? "Rewound turn" : "Untitled turn");
}

function TurnPage({
  threadId,
  onJump,
  beforeTurn,
  older,
  newer,
}: TimelineProps & {
  beforeTurn?: string;
  older: (id: string) => void;
  newer?: () => void;
}) {
  const { profile, notice } = useProfile(threadId, 50, beforeTurn);
  const [expanded, setExpanded] = useState<string>();
  const list = useRef<HTMLOListElement>(null);
  const turns = profile?.turns ?? [];
  const flags = turns.filter((turn) => turn.flags.length);
  return (
    <section className="thread-timeline" aria-label="Timeline">
      {notice ??
        (profile && (
          <>
            <Totals totals={profile.totals} full />
            <Categories categories={profile.totals.categories} />
            {flags.length > 0 && (
              <section aria-label="Flags">
                <h3>Flags on this page</h3>
                {flags.map((turn) => (
                  <button
                    key={turn.id}
                    className="time-flag row"
                    onClick={() => {
                      setExpanded(turn.id);
                      const summary =
                        list.current?.children[turns.indexOf(turn)]?.querySelector("summary");
                      summary?.focus();
                      summary?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <Flag aria-hidden="true" />
                    {turn.flags
                      .map((flag) => (flag === "interrupted" ? "Interrupted" : "Stalled"))
                      .join(", ")}
                    <span dir="auto">{prompt(turn)}</span>
                  </button>
                ))}
              </section>
            )}
            <h3>Turns</h3>
            <ol ref={list} aria-label="Turns, newest first">
              {turns.map((turn) => (
                <li key={turn.id}>
                  <details
                    open={expanded === turn.id}
                    onToggle={(event) => {
                      if (event.currentTarget.open) setExpanded(turn.id);
                      else setExpanded((id) => (id === turn.id ? undefined : id));
                    }}
                  >
                    <summary>
                      <span className="row">
                        <ChevronRight aria-hidden="true" />
                        <strong dir="auto" title={prompt(turn)}>
                          {prompt(turn)}
                        </strong>
                        {turn.active && <span>In progress</span>}
                        <b>{duration(turn.durationMs)}</b>
                      </span>
                      {expanded !== turn.id && <Breakdown categories={turn.categories} />}
                      <span className="time-meta">
                        <time>
                          {new Date(turn.started).toLocaleString(undefined, {
                            dateStyle: "short",
                            timeStyle: "short",
                          })}
                        </time>
                        {turn.queuedMs > 0 && <span>Queued {duration(turn.queuedMs)}</span>}
                        {turn.betweenMs > 0 && (
                          <span>Between turns {duration(turn.betweenMs)}</span>
                        )}
                      </span>
                    </summary>
                    {expanded === turn.id && (
                      <Segments threadId={threadId} turnId={turn.id} onJump={onJump} />
                    )}
                  </details>
                </li>
              ))}
            </ol>
          </>
        ))}
      <div className="row">
        {newer && (
          <button className="soft-btn" onClick={newer}>
            Newer turns
          </button>
        )}
        {profile?.more && turns.length > 0 && (
          <button className="soft-btn" onClick={() => older(turns.at(-1)!.id)}>
            Older turns
          </button>
        )}
      </div>
    </section>
  );
}

export const Timeline = memo(function Timeline(props: TimelineProps) {
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  return (
    <TurnPage
      key={cursor ?? ""}
      {...props}
      beforeTurn={cursor}
      older={(id) => setPages([...pages, id])}
      newer={cursor ? () => setPages(pages.slice(0, -1)) : undefined}
    />
  );
});
