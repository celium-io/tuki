import { recoverable } from "../host/recovery";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import * as Dialog from "@radix-ui/react-dialog";
import { Suspense } from "react";
import { PatchExcerpt } from "./PatchExcerpt";
import { RelativeTime } from "../app/RelativeTime";
import {
  CircleCheck,
  CircleX,
  Clock,
  CircleDot,
  ExternalLink,
  GitPullRequest,
  Workflow,
  X,
} from "lucide-react";
import { useEffect, useState, useRef } from "react";
import type {
  GithubAction,
  GithubDetail,
  GithubConversation,
  LocalCheck,
  GithubHistory,
  GithubTrends,
  GithubPeriod,
  GithubKind,
  GithubItem,
  GithubLink,
  GithubLinkMode,
  GithubReviewLines,
  GithubWrite,
} from "@tuki/protocol";
import { GithubReview } from "./GithubApproval";
import { LineComment, type LineDraft, ReviewThreads, useReviewReplies } from "./ReviewThreads";
import { WebLink } from "../WebLink";
import { failurePercent, rateChange, runDuration, runState, runSummary } from "./githubRuns";
import { usePreferences } from "../preferences/store";
import { primaryRoot } from "../model/projects";
import { useChatActions, useChats } from "../chat/store";
import { useHost } from "../host/host";

const Description = recoverable(() => import("../chat/Answer"));
function Updated({ value }: { value: string }) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? (
    <span title={new Date(timestamp).toLocaleString()}>
      <RelativeTime timestamp={timestamp} />
    </span>
  ) : (
    <>Unknown date</>
  );
}
const tabs = { pull: "Pull requests", issue: "Issues", run: "Actions", linked: "Linked" };
const kinds = { pull: "Pull request", issue: "Issue", run: "Run" };
type Tab = keyof typeof tabs;
type MessageDraft = { body: string; event: string };
type Project = { repo: string; head: string; branch: string; links: GithubLink[] };
type Page = { items: GithubItem[]; more: boolean };
type Target = { kind: GithubKind; id: string };
function draftKey(repo?: string, kind?: GithubKind, item?: GithubItem) {
  return JSON.stringify([repo, kind, item?.id, item?.head, item?.base, item?.state]);
}
// A changed pull or issue must never receive stale text automatically. Keep the old
// version available to copy, even after the user starts a fresh draft.
function versionedDrafts<T>(describe: (draft: T) => string) {
  const useDraft = editorDrafts<Map<string, T>>();
  return function useVersion(key: string, version: string) {
    const [all, save, read] = useDraft(key);
    function write(next: T | undefined, ...expected: [] | [T | undefined]) {
      const entries = new Map(read());
      if (expected.length && entries.get(version) !== expected[0]) return;
      if (next === undefined) entries.delete(version);
      else entries.set(version, next);
      save(entries.size ? entries : undefined);
    }
    const earlier = Array.from(all ?? []).flatMap(([id, draft]) =>
      id === version
        ? []
        : [
            {
              text: describe(draft),
              discard: () => {
                const entries = new Map(read());
                if (entries.get(id) !== draft) return;
                entries.delete(id);
                save(entries.size ? entries : undefined);
              },
            },
          ],
    );
    return [all?.get(version), write, earlier] as const;
  };
}
const useMessageDraft = versionedDrafts<MessageDraft>((d) => d.body || d.event);
const useLineDraft = versionedDrafts<LineDraft>((d) => d.body);
type Fields = { title: string; body: string; state: string; base?: string; draft: boolean };
const useFields = versionedDrafts<Fields>((d) => [d.title, d.body].join("\n\n"));
const useIssueDraft = versionedDrafts<{ title: string; description: string }>((d) =>
  [d.title, d.description].join("\n\n"),
);
const allRuns = { workflowId: "", workflow: "", branch: "" };

export function Github({
  threadId,
  disabled,
  trackedId,
  link,
}: {
  threadId: string;
  disabled: boolean;
  trackedId?: string;
  link?: GithubLink;
}) {
  const [running, setRunning] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={(value) => !running && setOpen(value)}>
      {link ? (
        <Dialog.Trigger className="detail-link" disabled={disabled || !threadId}>
          {link.kind === "pull" ? (
            <GitPullRequest />
          ) : link.kind === "issue" ? (
            <CircleDot />
          ) : (
            <Workflow />
          )}
          <span>
            <bdi>{link.title}</bdi>
            <small>
              {link.repo} · {kinds[link.kind]} #{link.id}
            </small>
            <small>
              {link.watching && "Watching · "}
              {link.status}
            </small>
          </span>
        </Dialog.Trigger>
      ) : (
        <Dialog.Trigger
          className="icon"
          title="GitHub"
          aria-label="GitHub"
          disabled={disabled || !threadId}
        >
          <GitPullRequest size={15} />
        </Dialog.Trigger>
      )}
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog ws-confirm ws-repo gh-panel"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Dialog.Title>GitHub</Dialog.Title>
          <Dialog.Close
            className="ws-action ws-repo-close"
            aria-label="Close GitHub"
            disabled={running}
          >
            <X size={16} />
          </Dialog.Close>
          <GithubPanel
            key={JSON.stringify([threadId, trackedId])}
            close={() => setOpen(false)}
            initialLink={link}
            trackedId={trackedId}
            threadId={threadId}
            running={running}
            setRunning={setRunning}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function GithubPanel({
  close,
  initialLink,
  trackedId,
  threadId,
  running,
  setRunning,
}: {
  close: () => void;
  initialLink?: GithubLink;
  threadId: string;
  trackedId?: string;
  running: boolean;
  setRunning: (value: boolean) => void;
}) {
  const host = useHost();
  const [project, setProject] = useState<Project>();
  const [tab, setTab] = useState<Tab>(initialLink ? "linked" : "pull");
  const [filter, setFilter] = useState("open");
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<Target | undefined>(
    () => initialLink && { kind: initialLink.kind, id: initialLink.id },
  );
  const [items, setItems] = useState<Page>();
  const [history, setHistory] = useState<GithubHistory>();
  const [days, setDays] = useState(0);
  const [trends, setTrends] = useState<GithubTrends>();
  const [runFilter, setRunFilter] = useState(allRuns);
  const [detail, setDetail] = useState<GithubDetail>();
  const [extra, setExtra] = useState<string>();
  const [changes, setChanges] = useState<GithubReviewLines>();
  const scope = JSON.stringify([threadId, trackedId]);
  const [uncertain, setUncertain] = useState(() => new Set<string>());
  const [drafting, setDrafting] = useState(false);
  const [edit, setEdit] = useState(false);
  const [review, setReview] = useState<GithubWrite>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const repo = project?.repo;
  const replies = useReviewReplies(repo, scope);
  const [base, setBase] = useState<{ repo: string; branch: string }>();
  useEffect(() => {
    if (!repo || tab !== "pull" || target) return;
    let current = true;
    void host.platform.remote
      .request<string>({
        type: "github",
        threadId,
        trackedId,
        repo,
        action: { type: "defaultBranch" },
      })
      .then((branch) => {
        if (current) setBase({ repo, branch });
      })
      .catch(() => {
        if (current) setBase(undefined);
      });
    return () => {
      current = false;
    };
  }, [host, threadId, trackedId, repo, tab, target]);

  const item = detail?.item;
  const messageKey = draftKey(repo, target?.kind, item);
  const key = JSON.stringify([scope, messageKey]);
  const [emptyLine, selectLine] = useState<{ key: string; line: LineDraft }>();
  const kind = target?.kind ?? tab;
  const identity = JSON.stringify([
    scope,
    repo,
    kind,
    item?.id,
    !item && kind === "pull" ? project?.branch : undefined,
  ]);
  const [lineDraft, writeLine, lines] = useLineDraft(identity, messageKey);
  const [message, writeMessage, messages] = useMessageDraft(identity, messageKey);
  const [fields, writeFields, edits] = useFields(
    identity,
    JSON.stringify([item?.updatedAt, item?.head, item?.state]),
  );
  const refreshRequired = uncertain.has(messageKey);
  function checkedDiscussion(key: string) {
    setUncertain((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  }
  function setLineDraft(line?: LineDraft) {
    selectLine(line ? { key, line } : undefined);
    writeLine(line?.body ? line : undefined);
  }
  function setMessage(next?: MessageDraft) {
    writeMessage(next && (next.body || next.event !== "comment") ? next : undefined);
  }
  const thread = useChats((s) => s.threads[threadId]);
  const folders = usePreferences((s) => s.trackedRepositories[thread?.workspace ?? ""]);
  const links = (thread?.githubLinks ?? project?.links ?? []).filter(
    (l) =>
      l.trackedId === trackedId ||
      (!trackedId && !folders?.some((folder) => folder.id === l.trackedId)),
  );
  const link = links.find(
    (l) =>
      l.trackedId === trackedId && l.repo === repo && l.kind === target?.kind && l.id === target.id,
  );
  const pullRevision = link?.kind === "pull" ? link.revision : undefined;
  // An old linked number must never be opened against a replacement origin.
  const origin = useRef(initialLink?.repo);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    setExtra(undefined);
    setChanges(undefined);
    setItems(undefined);
    if (!days) setHistory(undefined);
    setTrends(undefined);
    setDetail(undefined);
    async function load() {
      const info = await host.platform.remote.request<Project>({
        type: "github",
        trackedId,
        threadId,
        repo: "",
        action: { type: "project" },
      });
      if (!current) return;
      setProject(info);
      const changed = origin.current && origin.current !== info.repo;
      origin.current = info.repo;
      if (changed) {
        setTarget(undefined);
        setDays(0);
        setRunFilter(allRuns);
        setPage(1);
        setEdit(false);
        setReview(undefined);
        setNotice("");
        setRefresh((n) => n + 1);
        return;
      }
      if (target) {
        const data = await host.platform.remote.request<GithubDetail>({
          type: "github",
          trackedId,
          threadId,
          repo: info.repo,
          action: { type: "read", ...target },
        });
        if (current) {
          setDetail(data);
          // A pull can load successfully while its discussion request failed.
          if (data.reviewThreads && !data.moreReviewThreads)
            checkedDiscussion(draftKey(info.repo, target.kind, data.item));
        }
      } else if (tab === "run") {
        const { workflowId, branch } = runFilter;
        if (days) {
          const data = await host.platform.remote.request<GithubTrends>({
            type: "github",
            trackedId,
            threadId,
            repo: info.repo,
            action: { type: "trends", workflowId, branch, days },
          });
          if (current) setTrends(data);
          return;
        }
        const data = await host.platform.remote.request<GithubHistory>({
          type: "github",
          trackedId,
          threadId,
          repo: info.repo,
          action: { type: "history", workflowId, branch, page },
        });
        if (current) setHistory(data);
      } else if (tab !== "linked") {
        const data = await host.platform.remote.request<Page>({
          type: "github",
          trackedId,
          threadId,
          repo: info.repo,
          action: { type: "list", kind: tab, state: filter, page },
        });
        if (current) setItems(data);
      }
    }
    void load()
      .catch((e) => {
        if (current) setError(String(e));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [threadId, trackedId, tab, page, filter, target, refresh, runFilter, days, pullRevision]);

  async function run(action: GithubAction, repository = repo) {
    if (!repository || running) return;
    setError("");
    setNotice("");
    setRunning(true);
    try {
      const cmd = { type: "github", trackedId, threadId, repo: repository, action } as const;
      if (action.type === "conversation") {
        const page = await host.platform.remote.request<GithubConversation>(cmd);
        setDetail((current) => {
          if (
            current?.item.id !== action.id ||
            current.item.head !== action.head ||
            current.conversation?.before !== action.before
          )
            return current;
          const existing = new Set(current.conversation.entries.map((e) => e.id));
          return {
            ...current,
            conversation: {
              ...page,
              entries: [
                ...page.entries.filter((e) => !existing.has(e.id)),
                ...current.conversation.entries,
              ],
            },
          };
        });
      } else if (action.type === "reviewLines") {
        setChanges(await host.platform.remote.request<GithubReviewLines>(cmd));
        setExtra(undefined);
      } else if (action.type === "link") {
        await host.platform.remote.request(cmd);
      } else if (action.type === "write") {
        const result = await host.platform.remote.request<{ number: number | null }>(cmd);
        setReview(undefined);
        setEdit(false);
        const kind = action.change.type;
        if (kind === "update" || kind === "createIssue" || kind === "createPull")
          writeFields(undefined, fields);
        if (kind === "reply") replies.set(action.change);
        if (kind === "startDiscussion") {
          selectLine(undefined);
          writeLine(undefined, lineDraft);
        }
        if (kind === "comment" || kind === "review") writeMessage(undefined, message);
        if ((kind === "createPull" || kind === "createIssue") && result.number)
          setTarget({ kind: kind === "createPull" ? "pull" : "issue", id: String(result.number) });
        setNotice("GitHub accepted the action.");
        setRefresh((n) => n + 1);
      } else {
        setExtra(await host.platform.remote.request<string>(cmd));
        setChanges(undefined);
      }
    } catch (e) {
      if (
        action.type === "write" &&
        (action.change.type === "startDiscussion" || action.change.type === "resolveDiscussion")
      ) {
        setUncertain((previous) => new Set(previous).add(messageKey));
        setError(String(e) + " Refresh and check the discussion before trying again.");
      } else
        setError(
          action.type === "write" && action.change.type === "reply"
            ? String(e) + " Refresh the discussion and check for your reply before trying again."
            : String(e),
        );
      setReview(undefined);
    } finally {
      setRunning(false);
    }
  }
  function reset() {
    setEdit(false);
    setTarget(undefined);
    setReview(undefined);
    setNotice("");
    setError("");
  }
  function changeLink(mode: GithubLinkMode) {
    if (target) void run({ type: "link", ...target, mode, revision: link?.revision ?? null });
  }
  const { draftIssue, selectThread } = useChatActions();
  const root = thread?.workspace;
  const linked = useChats(({ threads, projectFolders }) => {
    if (!root || !repo || target?.kind !== "issue") return;
    const projectRoot = primaryRoot(projectFolders, root);
    return Object.values(threads).find(
      (t) =>
        !t.sideChat &&
        !t.archived &&
        t.githubLinks?.some(
          (l) =>
            l.kind === "issue" && l.repo.toLowerCase() === repo.toLowerCase() && l.id === target.id,
        ) &&
        primaryRoot(projectFolders, t.workspace) === projectRoot,
    );
  });
  const [issueDraft, writeIssue, issues] = useIssueDraft(
    identity,
    JSON.stringify([detail?.issueRevision, !!linked && !drafting]),
  );
  const earlier = [
    ...lines,
    ...messages,
    ...edits,
    ...issues,
    ...(detail && kind === "pull" ? replies.earlier(detail) : []),
  ];
  const guard = useDiscard(false, true);
  async function openDraft(title: string, description: string) {
    if (!repo || !root || !item || !detail?.issueRevision || running) return;
    setRunning(true);
    setError("");
    try {
      await draftIssue({
        threadId,
        trackedId,
        root,
        repo,
        id: item.id,
        revision: detail.issueRevision,
        title,
        description,
      });
      writeIssue(undefined, issueDraft);
      close();
    } catch (reason) {
      setError(String(reason) + " To refresh the issue, cancel this draft first.");
    } finally {
      setRunning(false);
    }
  }

  const listing = tab === "run" ? history : items;
  return (
    <>
      <Dialog.Description>
        {repo ?? "Use the GitHub origin and GitHub CLI login on this host."}
      </Dialog.Description>
      {error && <div role="alert">{error}</div>}
      {notice && <p role="status">{notice}</p>}
      {refreshRequired && detail?.moreReviewThreads && !error && (
        <div role="alert">
          The discussion list is incomplete. Check GitHub for your change before trying again.
          <button className="soft-btn" onClick={() => checkedDiscussion(messageKey)}>
            I checked GitHub
          </button>
        </div>
      )}
      {guard.dialog}
      <fieldset disabled={running || (loading && !days)}>
        {!loading &&
          !review &&
          earlier.map(({ text, discard }, index) => (
            <section key={index}>
              <p>This item changed. Copy any text you want to keep into a new draft.</p>
              <textarea readOnly aria-label="Earlier draft" value={text} />
              <button className="soft-btn" onClick={() => guard.confirm(discard, true)}>
                Discard earlier draft
              </button>
            </section>
          ))}
        {!review && !edit && !drafting && (
          <nav aria-label="GitHub">
            {(Object.keys(tabs) as Tab[]).map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => {
                  reset();
                  setDays(0);
                  setTab(t);
                  setPage(1);
                }}
              >
                {tabs[t]}
              </button>
            ))}
            <button
              onClick={() => {
                setRefresh((n) => n + 1);
                setNotice("");
              }}
            >
              Refresh
            </button>
          </nav>
        )}
        {(running || loading) && <p role="status">Contacting GitHub…</p>}
        {review && (
          <GithubReview
            repo={repo}
            threadId={threadId}
            trackedId={trackedId}
            action={{ type: "write", change: review }}
            confirm={() => void run({ type: "write", change: review })}
            cancel={() => setReview(undefined)}
          />
        )}
        <div hidden={!!review}>
          {drafting && detail && repo && root ? (
            <IssueDraft
              saved={issueDraft}
              write={writeIssue}
              detail={detail}
              root={root}
              repo={repo}
              cancel={() => {
                const back = () => {
                  setDrafting(false);
                  setError("");
                };
                // Refresh is only available outside the form. Keep rejected edits for comparison.
                if (error) return back();
                guard.confirm(() => {
                  writeIssue(undefined);
                  back();
                }, !!issueDraft);
              }}
              linked={!!linked}
              confirm={openDraft}
            />
          ) : edit && project && (kind === "pull" || kind === "issue") ? (
            <Editor
              defaultBranch={base?.repo === project.repo ? base.branch : ""}
              fields={fields}
              write={writeFields}
              kind={kind}
              project={project}
              detail={detail}
              cancel={() => setEdit(false)}
              review={setReview}
            />
          ) : target ? (
            <>
              <button className="soft-btn" onClick={reset}>
                Back to {tabs[tab]}
              </button>
              {detail && (
                <Details
                  close={close}
                  detail={detail}
                  kind={target.kind}
                  edit={() => setEdit(true)}
                  issueAction={
                    target.kind === "issue" &&
                    (linked ? (
                      <button
                        className="soft-btn"
                        onClick={() => {
                          if (linked.id !== threadId) void selectThread(linked.id);
                          close();
                        }}
                      >
                        {linked.id === threadId ? "Back to linked thread" : "Open linked thread"}
                      </button>
                    ) : (
                      <button
                        className="soft-btn"
                        disabled={!root || !detail.issueRevision}
                        onClick={() => {
                          setError("");
                          setNotice("");
                          setDrafting(true);
                        }}
                      >
                        Draft thread
                      </button>
                    ))
                  }
                  link={link}
                  changeLink={changeLink}
                  run={run}
                  extra={extra}
                  lineEditor={
                    <LineComment
                      item={detail.item}
                      changes={changes}
                      draft={lineDraft ?? (emptyLine?.key === key ? emptyLine.line : undefined)}
                      setDraft={setLineDraft}
                      review={setReview}
                      refreshRequired={refreshRequired}
                    />
                  }
                  refreshRequired={refreshRequired}
                  review={setReview}
                  replies={replies}
                  message={message ?? { body: "", event: "comment" }}
                  setMessage={setMessage}
                />
              )}
            </>
          ) : tab === "linked" ? (
            <>
              {links.map((l) => (
                <div key={l.revision} className="gh-link">
                  <button
                    className="gh-item"
                    disabled={l.trackedId !== trackedId || l.repo !== repo}
                    onClick={() => setTarget({ kind: l.kind, id: l.id })}
                  >
                    <strong>
                      #{l.id} <bdi>{l.title}</bdi>
                    </strong>
                    <span>
                      {l.trackedId !== trackedId || l.repo !== repo
                        ? l.repo + " · watch inactive"
                        : l.watching
                          ? "Watching"
                          : l.kind}{" "}
                      · {l.status}
                    </span>
                  </button>
                  <button
                    className="soft-btn"
                    aria-label={"Unlink #" + l.id}
                    onClick={() =>
                      void run(
                        {
                          type: "link",
                          mode: "remove",
                          id: l.id,
                          kind: l.kind,
                          revision: l.revision,
                        },
                        l.repo,
                      )
                    }
                  >
                    Unlink
                  </button>
                </div>
              ))}
              {project && !links.length && (
                <p>Link an issue or watch a pull request to follow it here.</p>
              )}
            </>
          ) : (
            <>
              {tab !== "run" && project && (
                <div className="gh-tools">
                  <select
                    aria-label="Filter by state"
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value);
                      setPage(1);
                    }}
                  >
                    <option value="open">Open</option>
                    <option value="closed">Closed</option>
                    <option value="all">All</option>
                  </select>
                  <button className="primary-btn" onClick={() => setEdit(true)}>
                    {tab === "issue" ? "New issue" : "New pull request"}
                  </button>
                </div>
              )}
              {tab === "run" ? (
                <RunHistory
                  close={close}
                  days={days}
                  setDays={setDays}
                  trends={trends}
                  history={history}
                  filter={runFilter}
                  change={(next) => {
                    setDays(0);
                    setRunFilter(next);
                    setPage(1);
                  }}
                  open={(id) => setTarget({ kind: "run", id })}
                />
              ) : (
                items?.items.map((item) => (
                  <button
                    key={item.id}
                    className="gh-item"
                    onClick={() => setTarget({ kind: tab, id: item.id })}
                  >
                    <strong>
                      #{item.id} <bdi>{item.title}</bdi>
                    </strong>
                    <span>
                      {item.author} · {item.state} · <Updated value={item.updatedAt} />
                    </span>
                  </button>
                ))
              )}
              {!days && listing && !listing.items.length && <p>No items on this page.</p>}
              {!days && (listing?.more || page > 1) && (
                <div className="row">
                  <button
                    className="soft-btn"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </button>
                  Page {page}
                  <button
                    className="soft-btn"
                    disabled={!listing?.more}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </fieldset>
    </>
  );
}

function TrendResults({ data, close }: { data: GithubTrends; close: () => void }) {
  const { current, previous, incomplete, end } = data;
  const delta =
    current.failureRate === null || previous.failureRate === null || incomplete
      ? null
      : current.failureRate - previous.failureRate;
  return (
    <section className="gh-trends" aria-label="Failure trends">
      {incomplete && (
        <p role="alert">
          Incomplete results. Some runs could not be verified. Rates and durations cover verified
          runs only.
        </p>
      )}
      {delta !== null && <strong>{rateChange(delta)}</strong>}
      <div className="gh-periods">
        <Period label="Latest" data={current} end={end} close={close} />
        <Period label="Previous" data={previous} end={current.start} close={close} />
      </div>
      <small>Complete UTC days by creation date · Latest attempt only</small>
    </section>
  );
}

function Period({
  label,
  data,
  end,
  close,
}: {
  label: string;
  data: GithubPeriod;
  end: string;
  close: () => void;
}) {
  const { runs, medianSeconds, failureRate } = data;
  const [visible, setVisible] = useState(20);
  const date = new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  const missing = runs.filter((r) => r.durationSeconds === null).length;
  return (
    <div className="gh-period">
      <small>
        {label} · {date.formatRange(Date.parse(data.start), Date.parse(end) - 1)}
      </small>
      {failureRate === null ? (
        <strong>No counted runs</strong>
      ) : (
        <>
          <strong>{failurePercent(failureRate)} failed</strong>
          <div className="gh-rate" aria-hidden="true">
            <div style={{ width: failureRate + "%" }} />
          </div>
          <span>
            {runs.filter((r) => r.state !== "success").length} failed out of {runs.length}
          </span>
          <span>
            {medianSeconds === null ? "Median unavailable" : "Median " + runDuration(medianSeconds)}
            {missing > 0 && medianSeconds !== null && " · " + missing + " missing"}
          </span>
          <details>
            <summary>
              {label} runs ({runs.length})
            </summary>
            {runs.slice(0, visible).map((r) => (
              <WebLink key={r.id} href={r.url} onSidebar={close}>
                #{r.id} · Attempt {r.attempt} · {runState(r.state)} ·{" "}
                {r.durationSeconds === null
                  ? "Duration unavailable"
                  : runDuration(r.durationSeconds)}
              </WebLink>
            ))}
            {visible < runs.length && (
              <button className="soft-btn" onClick={() => setVisible(visible + 20)}>
                Show more runs
              </button>
            )}
          </details>
        </>
      )}
    </div>
  );
}

function RunHistory({
  days,
  setDays,
  trends,
  close,
  history,
  filter,
  change,
  open,
}: {
  close: () => void;
  days: number;
  setDays: (days: number) => void;
  trends?: GithubTrends;
  history?: GithubHistory;
  filter: typeof allRuns;
  change: (filter: typeof allRuns) => void;
  open: (id: string) => void;
}) {
  const runs = history?.items ?? [];
  const workflows = new Map(runs.map((run) => [run.workflowId, run.workflow]));
  const branches = new Set(runs.map((run) => run.branch).filter(Boolean));
  if (filter.workflowId) workflows.set(filter.workflowId, filter.workflow);
  if (filter.branch) branches.add(filter.branch);
  return (
    <>
      <div className="gh-tools gh-filters">
        <label>
          Workflow
          <select
            value={filter.workflowId}
            onChange={(e) => {
              const workflowId = e.target.value;
              change({ ...filter, workflowId, workflow: workflows.get(workflowId) ?? "" });
            }}
          >
            <option value="">All workflows</option>
            {Array.from(workflows, ([id, name]) => (
              <option key={id} value={id} dir="auto">
                {name} (#{id})
              </option>
            ))}
          </select>
        </label>
        <label>
          Branch
          <select
            value={filter.branch}
            onChange={(e) => change({ ...filter, branch: e.target.value })}
          >
            <option value="">All branches</option>
            {Array.from(branches, (branch) => (
              <option key={branch} dir="auto">
                {branch}
              </option>
            ))}
          </select>
        </label>
      </div>
      {filter.branch && filter.workflowId ? (
        <div className="gh-tools gh-filters">
          <button className="soft-btn" aria-pressed={!!days} onClick={() => setDays(days ? 0 : 7)}>
            {days ? "Back to run history" : "Compare failure rates"}
          </button>
          {!!days && (
            <label>
              Period
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[7, 14, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} days
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      ) : (
        <small className="gh-hint">Choose a workflow and branch to compare failure rates.</small>
      )}
      {!!days && trends && <TrendResults data={trends} close={close} />}
      {!days && !!runs.length && (
        <div className="gh-summary">
          <strong>{runSummary(runs)}</strong>
          <small>Latest attempt of each run on this page</small>
        </div>
      )}
      {!days &&
        runs.map((run) => (
          <div className="gh-link gh-run" key={run.id}>
            <button className="gh-item" onClick={() => open(run.id)}>
              <strong>
                #{run.id} <bdi>{run.title}</bdi>
              </strong>
              <span>
                <bdi>{run.workflow}</bdi> · <bdi>{run.branch || "No branch"}</bdi> ·{" "}
                {run.head.slice(0, 8)}
              </span>
              <span>
                <b data-state={run.state}>{runState(run.state)}</b> · Attempt {run.attempt}
                {run.durationSeconds !== null && " · " + runDuration(run.durationSeconds)}
                {run.startedAt &&
                  " · " + run.startedAt.replace("T", " ").replace(/:\d\dZ$/, " UTC")}
              </span>
            </button>
            <WebLink href={run.url} onSidebar={close}>
              <ExternalLink
                role="img"
                aria-label={"Open run #" + run.id + " on GitHub"}
                size={15}
              />
            </WebLink>
          </div>
        ))}
    </>
  );
}

function Editor({
  defaultBranch,
  fields,
  write,
  kind,
  project,
  detail,
  review,
  cancel,
}: {
  defaultBranch: string;
  fields?: Fields;
  write: (next: Fields | undefined) => void;
  kind: "pull" | "issue";
  project: Project;
  detail?: GithubDetail;
  review: (change: GithubWrite) => void;
  cancel: () => void;
}) {
  const defaults = {
    title: detail?.item.title ?? "",
    body: detail?.body ?? "",
    state: detail?.item.state ?? "open",
    base: undefined,
    draft: false,
  };
  const current = fields ?? defaults;
  const { title, body, state, base = defaultBranch, draft } = current;
  const guard = useDiscard(!!fields, true);
  function change(patch: Partial<Fields>) {
    const next = { ...current, ...patch };
    write(JSON.stringify(next) === JSON.stringify(defaults) ? undefined : next);
  }
  const { branch, head } = project;
  const creatingPull = !detail && kind === "pull";
  function submit() {
    if (detail)
      review({
        type: "update",
        kind,
        id: detail.item.id,
        title,
        body,
        state,
        updatedAt: detail.item.updatedAt,
      });
    else if (kind === "issue") review({ type: "createIssue", title, body });
    else review({ type: "createPull", title, body, branch, head, base, draft });
  }
  return (
    <>
      <label>
        Title
        <input
          dir="auto"
          value={title}
          maxLength={256}
          onChange={(e) => change({ title: e.target.value })}
        />
      </label>
      <label>
        Description
        <textarea dir="auto" value={body} onChange={(e) => change({ body: e.target.value })} />
      </label>
      {detail && (
        <label>
          State
          <select value={state} onChange={(e) => change({ state: e.target.value })}>
            <option value="open">Open</option>
            <option value="closed">Closed</option>
          </select>
        </label>
      )}
      {creatingPull && (
        <>
          <p>
            Publish {branch || "a local branch"} at {head.slice(0, 10) || "a commit"} before opening
            a pull request.
          </p>
          <label>
            Base branch
            <input value={base} onChange={(e) => change({ base: e.target.value })} />
          </label>
          <label className="gh-tools">
            <input
              type="checkbox"
              checked={draft}
              onChange={(e) => change({ draft: e.target.checked })}
            />{" "}
            Draft pull request
          </label>
        </>
      )}
      <div className="row">
        {guard.dialog}
        <button
          className="soft-btn"
          onClick={() =>
            guard.confirm(() => {
              write(undefined);
              cancel();
            })
          }
        >
          Cancel
        </button>
        <button
          className="primary-btn"
          disabled={
            !title.trim() || (creatingPull && (!base.trim() || !branch || !head || branch === base))
          }
          onClick={submit}
        >
          Review changes
        </button>
      </div>
    </>
  );
}

function bounded(value: string, limit: number) {
  return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

function IssueDraft({
  saved,
  write,
  linked,
  detail,
  root,
  repo,
  confirm,
  cancel,
}: {
  detail: GithubDetail;
  root: string;
  repo: string;
  saved?: { title: string; description: string };
  write: (value: { title: string; description: string } | undefined) => void;
  linked: boolean;
  confirm: (title: string, description: string) => Promise<void>;
  cancel: () => void;
}) {
  const original = {
    title: bounded(detail.item.title, 256),
    description: bounded(detail.body, 4000),
  };
  const { title, description } = saved ?? original;
  function change(title: string, description: string) {
    write(
      title === original.title && description === original.description
        ? undefined
        : { title, description },
    );
  }
  const url = "https://github.com/" + repo + "/issues/" + detail.item.id;
  return (
    <>
      <h3>Draft thread</h3>
      <dl>
        <div>
          <dt>Folder</dt>
          <dd>
            <bdi>{root}</bdi>
          </dd>
        </div>
        <div>
          <dt>Issue</dt>
          <dd>
            <WebLink href={url}>{url}</WebLink>
          </dd>
        </div>
      </dl>
      <label>
        Thread title
        <input
          dir="auto"
          maxLength={256}
          value={title}
          onChange={(e) => change(e.target.value, description)}
        />
      </label>
      <label>
        Description
        <textarea
          rows={3}
          dir="auto"
          maxLength={4000}
          value={description}
          onChange={(e) => change(title, e.target.value)}
        />
      </label>
      {detail.item.title.length > 256 && <p>Long title shortened to 256 characters.</p>}
      {detail.body.length > 4000 && <p>Long description shortened to 4,000 characters.</p>}
      <p>
        Review the unsent draft before asking for a fix. Issue text is quoted as untrusted
        background. Comments stay on GitHub.
      </p>
      {linked && (
        <p role="status">
          This issue is already linked. Copy any edits you want to keep, then cancel to open the
          linked thread.
        </p>
      )}
      <div className="row">
        <button className="soft-btn" onClick={cancel}>
          Cancel
        </button>
        <button
          className="primary-btn"
          disabled={linked || !title.trim()}
          onClick={() => void confirm(title, description)}
        >
          Open draft
        </button>
      </div>
    </>
  );
}

function LocalResult({ check, head }: { check: LocalCheck; head: string }) {
  const { checkout, commit, exit, startedAt } = check;
  const date = new Date(startedAt);
  const result = {
    passed: checkout === "clean" && commit && head === commit ? "Passed" : "Exited 0",
    failed: "Failed",
    interrupted: "Interrupted",
    unconfirmed: "No confirmed exit",
  }[exit];
  const state = {
    clean: "Clean",
    modified: "Local changes",
    unknown: "Checkout unknown",
    changed: "Checkout changed during run",
  }[checkout];
  const status = !commit || !head ? "Commit unknown" : commit !== head ? "Stale" : "PR head";
  return (
    <div className="gh-local-check">
      <strong>{check.actionId}</strong> · {check.scope === "full" ? "Full suite" : "Focused check"}{" "}
      · {result}
      <div>
        {status} · {state}
      </div>
      <code>
        {check.repo} {commit}
      </code>
      {Number.isFinite(date.getTime()) && startedAt > 0 ? (
        <time dateTime={date.toISOString()}>Started {date.toLocaleString()}</time>
      ) : (
        <div>Start time unknown</div>
      )}
    </div>
  );
}

function Details({
  close,
  issueAction,
  lineEditor,
  refreshRequired,
  kind,
  detail,
  edit,
  link,
  changeLink,
  run,
  extra,
  review,
  replies,
  message,
  setMessage,
}: {
  close: () => void;
  issueAction: React.ReactNode;
  lineEditor: React.ReactNode;
  refreshRequired: boolean;
  kind: GithubKind;
  detail: GithubDetail;
  edit: () => void;
  link?: GithubLink;
  changeLink: (mode: GithubLinkMode) => void;
  run: (action: GithubAction) => Promise<void>;
  extra?: string;
  review: (change: GithubWrite) => void;
  replies: ReturnType<typeof useReviewReplies>;
  message: MessageDraft;
  setMessage: (message: MessageDraft) => void;
}) {
  const { body, event } = message;
  const [method, setMethod] = useState("squash");
  const { item, checks, comments, conversation } = detail;
  const before = conversation?.before;
  const { id, head, attempt, state } = item;
  const pull = kind === "pull" && state === "open";
  return (
    <>
      <h3>
        #{id} <bdi>{item.title}</bdi>
      </h3>
      <p>
        {state} · {item.author} · <Updated value={item.updatedAt} />
      </p>
      {head && (
        <p title={head}>
          {item.branch} {item.base && "→ " + item.base} · {head.slice(0, 10)}
        </p>
      )}
      <div className="gh-tools">
        {kind !== "run" && (
          <>
            {state !== "merged" && (
              <button className="soft-btn" onClick={edit}>
                Edit
              </button>
            )}
            <button className="soft-btn" onClick={() => changeLink(link ? "remove" : "linked")}>
              {link ? "Unlink" : "Link to thread"}
            </button>
            {issueAction}
            {kind === "pull" && (
              <button
                className="soft-btn"
                onClick={() => changeLink(link?.watching ? "linked" : "watching")}
              >
                {link?.watching ? "Stop watching" : "Watch checks"}
              </button>
            )}
          </>
        )}
        {kind === "pull" && (
          <button
            className="soft-btn"
            onClick={() => void run({ type: pull ? "reviewLines" : "diff", id, head })}
          >
            View diff
          </button>
        )}
        {pull && (
          <button className="soft-btn" onClick={() => void run({ type: "diff", id, head })}>
            View raw diff
          </button>
        )}
        {kind === "run" && (
          <>
            <button className="soft-btn" onClick={() => void run({ type: "logs", id, attempt })}>
              Failed logs
            </button>
            {["failure", "cancelled", "timed_out"].includes(state) && (
              <button
                className="soft-btn"
                onClick={() => review({ type: "rerun", id, head, attempt })}
              >
                Rerun failed jobs
              </button>
            )}
          </>
        )}
      </div>
      {extra !== undefined &&
        (kind === "pull" && extra ? (
          <PatchExcerpt label="Pull request diff" text={extra} />
        ) : (
          <pre aria-label={kind === "pull" ? "Pull request diff" : "Failed logs"}>
            {extra || "No output available."}
          </pre>
        ))}
      {pull && lineEditor}
      {detail.body && (
        <div className="gh-description">
          <Suspense fallback={<p>{detail.body}</p>}>
            <Description text={detail.body} readOnly onSidebar={close} />
          </Suspense>
        </div>
      )}
      {checks.length > 0 && (
        <section>
          <h4>{link && detail.localChecks ? "GitHub checks" : "Checks"}</h4>
          {checks.map((c, i) => {
            const Icon =
              c.status === "success"
                ? CircleCheck
                : ["error", "failure", "timed_out", "action_required", "startup_failure"].includes(
                      c.status,
                    )
                  ? CircleX
                  : ["queued", "in_progress", "pending", "waiting"].includes(c.status)
                    ? Clock
                    : CircleDot;
            const label = c.name + " · " + c.status.replaceAll("_", " ");
            return (
              <div key={i} className="gh-check" data-state={c.status}>
                <Icon aria-hidden size={15} />
                {c.url ? (
                  <WebLink href={c.url} onSidebar={close}>
                    {label}
                  </WebLink>
                ) : (
                  <span>{label}</span>
                )}
              </div>
            );
          })}
        </section>
      )}
      {kind === "pull" && link && detail.localChecks && (
        <section>
          <h4>Local project actions</h4>
          <p>
            Only recorded runs appear here. Refresh to compare with the latest PR head. Local
            results cannot authorize a merge.
          </p>
          {detail.localChecks
            .filter((check) => check.linkRevision === link.revision && check.repo === link.repo)
            .map((check) => (
              <LocalResult key={check.id} check={check} head={head} />
            ))}
          {!detail.localChecks.length && (
            <p>Choose this pull request in Project actions to record a run.</p>
          )}
        </section>
      )}
      {kind === "pull" && (
        <ReviewThreads
          detail={detail}
          review={review}
          replies={replies}
          refreshRequired={refreshRequired}
        />
      )}
      {kind === "pull" &&
        (conversation ? (
          (conversation.entries.length > 0 || before) && (
            <section aria-label="Conversation">
              <h4>Conversation</h4>
              {before && (
                <button
                  className="soft-btn"
                  onClick={() =>
                    void run({
                      type: "conversation",
                      id,
                      head,
                      before,
                    })
                  }
                >
                  Load earlier
                </button>
              )}
              {conversation.entries.map((entry) => (
                <article className="gh-description gh-entry" key={entry.id}>
                  <strong>
                    <bdi>{entry.author}</bdi>
                  </strong>
                  {entry.state && " · " + entry.state.toLowerCase().replaceAll("_", " ")} ·{" "}
                  <Updated value={entry.time} />
                  {entry.body && (
                    <Suspense fallback={<p dir="auto">{entry.body}</p>}>
                      <Description text={entry.body} readOnly onSidebar={close} />
                    </Suspense>
                  )}
                </article>
              ))}
            </section>
          )
        ) : (
          <p>
            Conversation unavailable. Showing up to the first 30 comments and 30 reviews separately.
            Check GitHub for newer replies.
          </p>
        ))}
      {comments.map((c, i) => (
        <p dir="auto" className="gh-body" key={i}>
          {c}
        </p>
      ))}
      {kind !== "run" && (
        <>
          <label>
            Message
            <textarea
              dir="auto"
              value={body}
              onChange={(e) => setMessage({ body: e.target.value, event })}
            />
          </label>
          <div className="gh-tools">
            {pull && (
              <select
                aria-label="Review type"
                value={event}
                onChange={(e) => setMessage({ body, event: e.target.value })}
              >
                <option value="comment">Comment</option>
                <option value="COMMENT">Review with comment</option>
                <option value="APPROVE">Approve</option>
                <option value="REQUEST_CHANGES">Request changes</option>
              </select>
            )}
            <button
              className="primary-btn"
              disabled={event !== "APPROVE" && !body.trim()}
              onClick={() =>
                review(
                  event === "comment"
                    ? { type: "comment", id, body }
                    : { type: "review", id, head, base: item.base, event, body },
                )
              }
            >
              Review message
            </button>
          </div>
        </>
      )}
      {pull && (
        <div className="gh-tools">
          <select
            aria-label="Merge method"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            <option value="squash">Squash</option>
            <option value="rebase">Rebase</option>
            <option value="merge">Merge commit</option>
          </select>
          <button
            className="soft-btn"
            onClick={() => review({ type: "merge", id, head, base: item.base, method })}
          >
            Review merge
          </button>
        </div>
      )}
    </>
  );
}
