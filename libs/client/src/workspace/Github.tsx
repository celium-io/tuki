import { useChats } from "../chat/store";
import { GitSuggest, type GitTarget } from "./GitSuggest";
import { recoverable } from "../host/recovery";
import { useDiscard } from "../host/editorDrafts";
import * as Dialog from "@radix-ui/react-dialog";
import { Suspense, useState } from "react";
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

import type {
  GithubDetail,
  LocalCheck,
  GithubHistory,
  GithubTrends,
  GithubPeriod,
  GithubKind,
  GithubLink,
  GithubLinkMode,
  GithubWrite,
} from "@tuki/protocol";
import { GithubReview } from "./GithubApproval";
import { LineComment, ReviewThreads, useReviewReplies } from "./ReviewThreads";
import { WebLink } from "../WebLink";
import { failurePercent, rateChange, runDuration, runState, runSummary } from "./githubRuns";
import { useChatActions } from "../chat/store";
import { perHost, useHost } from "../host/host";
import {
  useGithubNavigation,
  tabs,
  type Project,
  type Tab,
  type allRuns,
} from "./githubNavigation";
import { useGithubDrafts, type Fields, type MessageDraft } from "./githubDrafts";
import { useGithubActions, type PanelAction } from "./githubActions";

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
const kinds = { pull: "Pull request", issue: "Issue", run: "Run" };
let nextHost = 0;
const panelHost = perHost(() => ++nextHost);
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
  const host = useHost();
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
            key={JSON.stringify([
              panelHost(host),
              threadId,
              trackedId,
              link?.repo,
              link?.kind,
              link?.id,
            ])}
            close={() => setOpen(false)}
            initialLink={link}
            trackedId={trackedId}
            threadId={threadId}
            setBusy={setRunning}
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
  setBusy,
}: {
  close: () => void;
  initialLink?: GithubLink;
  threadId: string;
  trackedId?: string;
  setBusy: (value: boolean) => void;
}) {
  const nav = useGithubNavigation(threadId, trackedId, initialLink);
  const { selection, project, result, navigate, link, root, defaultBranch } = nav;
  const following = useChats(
    (s) => !!link && !!s.threads[threadId]?.githubFollowing?.includes(link.revision),
  );
  const { target, tab, days } = selection;
  const [form, setForm] = useState<{
    visit: typeof nav.visit;
    type: "edit" | "draft";
  }>();
  const mode = form?.visit === nav.visit ? form.type : undefined;
  const drafts = useGithubDrafts(nav, mode === "draft");
  const {
    kind,
    earlier,
    issueDraft,
    writeIssue,
    linked,
    fields,
    writeFields,
    lineDraft,
    setLineDraft,
    message,
    setMessage,
    replies,
    messageKey,
  } = drafts;
  const {
    run,
    accepted,
    running,
    openDraft,
    review,
    setReview,
    error: actionError,
    setError,
    output,
    conversation,
    refreshRequired,
    checkedDiscussion,
  } = useGithubActions(nav, drafts, setBusy, close);
  const { selectThread } = useChatActions();
  const guard = useDiscard(false, true);
  const repo = project?.repo;
  const detail = result.type === "detail" ? result.detail : undefined;
  const loading = result.type === "loading";
  const error = actionError || (result.type === "error" ? result.error : "");
  const edit = () => setForm({ visit: nav.visit, type: "edit" });
  function changeLink(mode: GithubLinkMode) {
    if (target)
      void run({
        type: "link",
        ...target,
        mode,
        revision: link?.revision ?? null,
      });
  }
  return (
    <>
      <Dialog.Description>
        {repo ?? "Use the GitHub origin and GitHub CLI login on this host."}
      </Dialog.Description>
      {error && <div role="alert">{error}</div>}
      {accepted && <p role="status">GitHub accepted the action.</p>}
      {refreshRequired && detail?.moreReviewThreads && !error && (
        <div role="alert">
          The discussion list is incomplete. Check GitHub for your change before trying again.
          <button className="soft-btn" onClick={() => checkedDiscussion(messageKey)}>
            I checked GitHub
          </button>
        </div>
      )}
      {refreshRequired && detail && !detail.moreReviewThreads && !error && (
        <div role="alert">Refresh and check the discussion before trying again.</div>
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
        {!review && !mode && (
          <nav aria-label="GitHub">
            {(Object.keys(tabs) as Tab[]).map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => {
                  navigate({ tab: t, days: 0, page: 1, target: undefined });
                }}
              >
                {tabs[t]}
              </button>
            ))}
            <button
              onClick={() => {
                navigate({});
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
          {mode === "draft" && detail && repo && root ? (
            <IssueDraft
              saved={issueDraft}
              write={writeIssue}
              detail={detail}
              root={root}
              repo={repo}
              cancel={() => {
                const back = () => {
                  setForm(undefined);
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
          ) : mode === "edit" && project && (kind === "pull" || kind === "issue") ? (
            <Editor
              destination={{ threadId, trackedId }}
              defaultBranch={defaultBranch}
              fields={fields}
              write={writeFields}
              kind={kind}
              project={project}
              detail={detail}
              cancel={() => setForm(undefined)}
              review={setReview}
            />
          ) : target ? (
            <>
              <button className="soft-btn" onClick={() => navigate({ target: undefined })}>
                Back to {tabs[tab]}
              </button>
              {detail && (
                <Details
                  close={close}
                  detail={conversation ? { ...detail, conversation } : detail}
                  kind={target.kind}
                  edit={edit}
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
                          setForm({ visit: nav.visit, type: "draft" });
                        }}
                      >
                        Draft thread
                      </button>
                    ))
                  }
                  link={link}
                  following={following}
                  changeLink={changeLink}
                  run={run}
                  extra={output?.type === "text" ? output.text : undefined}
                  lineEditor={
                    <LineComment
                      root={nav.reviewRoot ?? ""}
                      target={trackedId ? { threadId, id: trackedId } : undefined}
                      reload={output?.type === "lines" ? output.reload : undefined}
                      item={detail.item}
                      changes={output?.type === "lines" ? output.lines : undefined}
                      draft={lineDraft}
                      setDraft={setLineDraft}
                      review={setReview}
                      refreshRequired={refreshRequired}
                    />
                  }
                  refreshRequired={refreshRequired}
                  review={setReview}
                  replies={replies}
                  message={message}
                  setMessage={setMessage}
                />
              )}
            </>
          ) : (
            <Listing nav={nav} run={run} edit={edit} close={close} />
          )}
        </div>
      </fieldset>
    </>
  );
}

function Listing({
  nav,
  run,
  edit,
  close,
}: {
  nav: ReturnType<typeof useGithubNavigation>;
  run: (action: PanelAction, repo?: string) => Promise<void>;
  edit: () => void;
  close: () => void;
}) {
  const {
    visit: { trackedId },
    selection: { tab, page, days, filter, runFilter },
    navigate,
    project,
    links,
    result,
  } = nav;
  const repo = project?.repo;
  const items = result.type === "list" ? result.page : undefined;
  const history = result.type === "history" ? result.history : undefined;
  const trends = result.type === "trends" ? result.trends : undefined;
  const listing = history ?? items;
  return tab === "linked" ? (
    <>
      {links.map((l) => (
        <div key={l.revision} className="gh-link">
          <button
            className="gh-item"
            disabled={l.trackedId !== trackedId || l.repo !== repo}
            onClick={() => navigate({ target: { kind: l.kind, id: l.id } })}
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
      {project && !links.length && <p>Link an issue or watch a pull request to follow it here.</p>}
    </>
  ) : (
    <>
      {tab !== "run" && project && (
        <div className="gh-tools">
          <select
            aria-label="Filter by state"
            value={filter}
            onChange={(e) => {
              navigate({ filter: e.target.value, page: 1 });
            }}
          >
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </select>
          <button className="primary-btn" onClick={edit}>
            {tab === "issue" ? "New issue" : "New pull request"}
          </button>
        </div>
      )}
      {tab === "run" ? (
        <RunHistory
          close={close}
          days={days}
          setDays={(days) => navigate({ days })}
          trends={trends}
          history={history}
          filter={runFilter}
          change={(next) => {
            navigate({ days: 0, runFilter: next, page: 1 });
          }}
          open={(id) => navigate({ target: { kind: "run", id } })}
        />
      ) : (
        items?.items.map((item) => (
          <button
            key={item.id}
            className="gh-item"
            onClick={() => navigate({ target: { kind: tab, id: item.id } })}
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
            onClick={() => navigate({ page: page - 1 })}
          >
            Previous
          </button>
          Page {page}
          <button
            className="soft-btn"
            disabled={!listing?.more}
            onClick={() => navigate({ page: page + 1 })}
          >
            Next
          </button>
        </div>
      )}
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
              change({
                ...filter,
                workflowId,
                workflow: workflows.get(workflowId) ?? "",
              });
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
  destination,
  defaultBranch,
  fields,
  write,
  kind,
  project,
  detail,
  review,
  cancel,
}: {
  destination: GitTarget;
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
          <GitSuggest
            target={destination}
            kind="pull"
            apply={(value) => {
              if (value.kind === "pull") change({ title: value.title, body: value.body });
            }}
          />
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
  following,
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
  following: boolean;
  changeLink: (mode: GithubLinkMode) => void;
  run: (action: PanelAction) => Promise<void>;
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
      {pull && link && (
        <p>
          Follow-up asks the thread agent about new failed checks and feedback from people with
          write access. Up to six turns per 24 hours. Uses your agent plan or API key.
        </p>
      )}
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
            {pull && link && (
              <button
                className="soft-btn"
                onClick={() => changeLink(following ? "stopFollowing" : "follow")}
              >
                {following ? "Stop agent follow-up" : "Let the agent follow up"}
              </button>
            )}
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
                    : {
                        type: "review",
                        id,
                        head,
                        base: item.base,
                        event,
                        body,
                      },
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
