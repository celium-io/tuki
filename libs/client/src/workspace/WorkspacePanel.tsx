import { FileActions } from "./FileActions";
import { useEffect, useState, useMemo, useRef, useLayoutEffect } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  File,
  FileCode2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  TextCursorInput,
  Plus,
  Trash2,
  Undo2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useGitJob } from "./useGitJob";
import { useWorkspaceOperation } from "./useWorkspaceOperation";
import { useWorkspacePage, type Workspace, errorText } from "./useWorkspacePage";
import { useDocument, htmlFile } from "./useDocument";
import { useChats } from "../chat/store";
import { Publish } from "./Publish";
import { editSource, useCommitDraft } from "../host/UnsavedEdits";
import type { Change, GitAction, WorkspaceQuery } from "../platform/workspace";
import { Commit, StageButton } from "./SourceControl";
import { ChangeScopes } from "./ChangeScopes";
import { CodeCheckpoints } from "./CodeCheckpoints";
import { GitHelp } from "./GitHelp";
import { Repository } from "./Repository";
import { Github } from "./Github";
import { usePreferences } from "../preferences/store";
import type { RepositoryTarget } from "@tuki/protocol";
import { closeFile, fileLocation, openFile, restoreFiles, saveFiles } from "./fileTabs";
import { useDiffReview } from "./DiffReview";
import { DiffViewer } from "./DiffViewer";
import { untrackedPatch } from "./diffRows";
import { canReview, groupChanges, reviewOrder } from "./diffProgress";
import { useDiffProgress } from "./useDiffProgress";
import { revealTab } from "../revealTab";
import { middleClickClose } from "../middleClickClose";
import { useHost } from "../host/host";

export interface WorkspacePanelProps {
  root: string;
  tab: "files" | "changes";
  initialPath?: string;
  initialTurn?: string;
  chooseHtml?: boolean;
  onRunProject?: () => void;
  onPreview?: (html: string, path: string) => void;
  onAttach?: (path: string) => void;
}

const labels = { staged: "Staged", working: "Changes", untracked: "Untracked" };

export default function WorkspacePanel(props: WorkspacePanelProps) {
  return props.tab === "files" ? <Files {...props} /> : <Repositories {...props} />;
}

function Repositories(props: WorkspacePanelProps) {
  const host = useHost();
  const threadId = useChats((s) => s.selected);
  const tracked = usePreferences((s) => s.trackedRepositories[props.root]);
  const [target, setTarget] = useState<RepositoryTarget>();
  const repo = target?.threadId === threadId ? tracked?.find((r) => r.id === target.id) : undefined;
  return (
    <ChangeScopes
      threadId={threadId}
      initialTurn={props.initialTurn}
      key={JSON.stringify([threadId, repo?.id, repo?.path ?? props.root])}
      root={repo?.path ?? props.root}
      repository={repo ? target : undefined}
      picker={
        host.platform.capabilities.manageHost &&
        !!tracked?.length && (
          <select
            className="ws-repository-picker"
            aria-label="Git repository folder"
            value={repo?.id ?? ""}
            onChange={(e) => setTarget({ threadId, id: e.target.value })}
          >
            <option value="">{props.root}</option>
            {tracked.map((r) => (
              <option key={r.id} value={r.id}>
                {r.path}
              </option>
            ))}
          </select>
        )
      }
    >
      <Changes {...props} root={repo?.path ?? props.root} repository={repo ? target : undefined} />
    </ChangeScopes>
  );
}

function Panel({
  workspace,
  busy,
  back,
  tools,
  refresh,
  banner,
  children,
}: {
  workspace: Workspace;
  busy: boolean;
  back: () => void;
  tools: React.ReactNode;
  refresh?: () => void;
  banner?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { page, query, path, root, revision, notice, error, setNotice, reload } = workspace;
  const { manageHost } = useHost().platform.capabilities;
  const threadId = useChats((s) => s.selected);
  const scratch = useChats((s) =>
    s.projectFolders?.some((f) => f.root === root && f.kind === "scratch"),
  );
  const title = path || (scratch && "No Project") || root.split(/[/\\]/).at(-1) || root;

  return (
    <>
      <div className="ws-toolbar">
        {path && (
          <button
            className="ws-action"
            aria-label="Go back"
            disabled={busy}
            title="Go back"
            onClick={back}
          >
            <ArrowLeft size={16} />
          </button>
        )}
        {query.type === "changes" && <GitBranch size={14} />}
        <span className="ws-ellipsis ws-title" title={path || (scratch ? "No Project" : root)}>
          {revision && labels[revision] + " / "}
          {page?.type === "changes" ? page.branch : title}
        </span>
        {tools}
        <button
          className="ws-action"
          aria-label="Refresh"
          disabled={busy}
          title="Refresh"
          onClick={() => {
            refresh?.();
            setNotice(undefined);
            reload();
          }}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {page?.type === "document" && page.warning && (
        <p className="ws-message" role="status">
          {page.warning}
        </p>
      )}
      {banner}
      {notice && (
        <div className="ws-feedback" role={notice.error ? "alert" : "status"}>
          {notice.commitError && manageHost ? (
            <>
              <strong>{notice.text.split("\n")[0]}</strong>
              {notice.text.includes("\n") && (
                <details>
                  <summary>Show output</summary>
                  <pre>{notice.text.slice(notice.text.indexOf("\n") + 1)}</pre>
                </details>
              )}
              <GitHelp
                threadId={threadId}
                root={root}
                target={workspace.repository}
                failure={notice.text}
                done={() =>
                  setNotice({ text: "Added the error to your draft. Review before sending." })
                }
              />
            </>
          ) : (
            notice.text
          )}
        </div>
      )}
      {error ? (
        <p className="ws-message" role="alert">
          {error}
        </p>
      ) : !page ? (
        <p className="ws-message" role="status">
          Loading…
        </p>
      ) : (
        children
      )}
    </>
  );
}

function Filter({
  label,
  filter,
  setFilter,
}: {
  label: string;
  filter: string;
  setFilter: (text: string) => void;
}) {
  return (
    <label className="ws-filter">
      <Search size={14} />
      <input
        dir="auto"
        type="search"
        placeholder={label}
        aria-label="Filter files"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
    </label>
  );
}

function Files(props: WorkspacePanelProps) {
  const { root, initialPath, chooseHtml } = props;
  const host = useHost();
  const { manageHost } = host.platform.capabilities;
  const [saved] = useState(() => restoreFiles(host, root));
  const [positions] = useState(() => saved?.positions ?? new Map<string, number>());
  const target = useRef(initialPath ? fileLocation(initialPath) : undefined);
  const [tabs, setTabs] = useState(saved?.tabs ?? []);
  const [folder, setFolder] = useState(saved?.folder);
  const [filter, setFilter] = useState(saved?.filter ?? "");
  const linkedFolder = useRef<string | undefined>(undefined);

  const workspace = useWorkspacePage(
    root,
    () => {
      if (target.current) return { type: "document", path: target.current.path, allowFolder: true };
      const path = saved?.active;
      return path ? { type: "document", path } : { type: "files", path: folder ?? "" };
    },
    (result, requested) => {
      if (result.type === "files") {
        setFolder(result.path);
        if (requested.type === "document" && linkedFolder.current !== result.path) {
          linkedFolder.current = result.path;
          setFilter("");
        }
      }
      if (
        (result.type === "document" || result.type === "part" || result.type === "archive") &&
        requested.type === "document"
      ) {
        const line = requested.path === target.current?.path ? target.current.line : undefined;
        target.current = undefined;
        if (line) positions.delete(result.path);
        setTabs((previous) => openFile(previous, result.path, line));
        setFolder((previous) => previous ?? result.path.split("/").slice(0, -1).join("/"));
      }
    },
    { chooseHtml: !!chooseHtml && target.current?.line === undefined },
  );
  const { query, page, path, error, working: busy } = workspace;
  const active =
    query.type === "document" ? (page && "path" in page ? page.path : query.path) : undefined;
  const selected = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (folder === undefined) return;
    for (const file of positions.keys())
      if (!tabs.some((t) => t.path === file)) positions.delete(file);
    saveFiles(host, root, {
      positions,
      folder,
      tabs,
      filter,
      active: tabs.find((item) => item.path === active)?.path,
    });
  }, [host, root, folder, tabs, filter, active, positions]);
  useLayoutEffect(() => {
    const current = selected.current;
    if (current?.parentElement) return revealTab(current.parentElement, current, ".ws-file-tab");
  }, [active, tabs]);

  function navigate(next: WorkspaceQuery) {
    target.current = undefined;
    if (next.type === "files" && next.path !== folder) setFilter("");
    workspace.navigate(next);
  }
  function back() {
    if (query.type === "document") return navigate({ type: "files", path: folder ?? "" });
    navigate({
      type: "files",
      path: error ? "" : path.split("/").slice(0, -1).join("/"),
    });
  }

  function close(file: string) {
    const { remaining, next } = closeFile(tabs, file);
    setTabs(remaining);
    if (file === active) {
      if (next) navigate({ type: "document", path: next.path });
      else back();
    }
  }

  const { prepare, dialog } = useWorkspaceOperation({ ...workspace, navigate }, busy, (file) =>
    setTabs((prev) => prev.filter((t) => t.path !== file)),
  );
  const doc = useDocument(workspace, props, tabs.find((file) => file.path === path)?.line);
  const needle = filter.trim().toLowerCase();
  const entries =
    page?.type === "files"
      ? page.entries.filter((entry) => entry.name.toLowerCase().includes(needle))
      : [];
  return (
    <section className="ws-panel" aria-label="Project files">
      {doc.preview}
      {dialog}
      {tabs.length > 0 && (
        <nav className="ws-file-tabs" aria-label="Open files">
          <button
            className="ws-action"
            aria-label="Browse files"
            title="Browse files"
            aria-pressed={!active}
            onClick={() => navigate({ type: "files", path: folder ?? "" })}
          >
            <FolderOpen size={15} />
          </button>
          <div className="ws-file-strip">
            {tabs.map(({ path: file }) => (
              <div
                key={file}
                className="ws-file-tab"
                {...middleClickClose(() => close(file))}
                data-active={file === active}
                ref={file === active ? selected : null}
              >
                <button
                  className="ws-ellipsis"
                  aria-pressed={file === active}
                  aria-label={"File tab " + file}
                  title={"Open " + file}
                  onClick={() => {
                    if (file !== active) navigate({ type: "document", path: file });
                  }}
                >
                  {file.split("/").at(-1)}
                </button>
                <button
                  className="ws-action"
                  aria-label={"Close file " + file}
                  title={"Close " + file}
                  onClick={() => close(file)}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
        </nav>
      )}
      <Panel
        workspace={workspace}
        busy={busy}
        back={back}
        tools={
          <>
            {manageHost && page?.type === "files" && (
              <>
                <button
                  className="ws-action"
                  aria-label="New folder"
                  title="New folder"
                  disabled={busy}
                  onClick={() => void prepare("createFolder", path)}
                >
                  <FolderPlus size={16} />
                </button>
                <button
                  className="ws-action"
                  aria-label="New file"
                  title="New file"
                  disabled={busy}
                  onClick={() => void prepare("create", path)}
                >
                  <Plus size={16} />
                </button>
              </>
            )}
            {manageHost && query.type === "document" && (page || error) && (
              <>
                <button
                  className="ws-action"
                  aria-label="Rename file"
                  title="Rename file"
                  disabled={busy}
                  onClick={() => void prepare("rename", path)}
                >
                  <TextCursorInput size={15} />
                </button>
                <button
                  className="ws-action"
                  aria-label="Delete file"
                  title="Delete file"
                  disabled={busy}
                  onClick={() => void prepare("delete", path)}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}

            {doc.tools}
            {query.type === "document" && !error && page && (
              <FileActions
                root={root}
                path={path}
                line={tabs.find((t) => t.path === path)?.line}
                selectedLine={doc.selectedLine}
              />
            )}
          </>
        }
      >
        {page?.type === "document" || page?.type === "part" || page?.type === "archive"
          ? doc.view
          : page?.type === "files" && (
              <>
                <Filter label="Filter this folder" filter={filter} setFilter={setFilter} />
                <div className="ws-list">
                  {entries.map(({ name, directory }) => {
                    const file = page.path ? page.path + "/" + name : name;
                    const Icon = directory ? Folder : htmlFile.test(name) ? FileCode2 : File;
                    return (
                      <FileActions key={name} root={root} path={file} folder={directory}>
                        <button
                          className="ws-row"
                          title={file}
                          onClick={() =>
                            navigate(
                              directory
                                ? { type: "files", path: file }
                                : { type: "document", path: file },
                            )
                          }
                        >
                          <Icon size={15} className={directory ? "ws-folder" : ""} />
                          <span className="ws-ellipsis">{name}</span>
                          {directory && <ChevronRight size={13} />}
                        </button>
                      </FileActions>
                    );
                  })}

                  {!entries.length && (
                    <p className="ws-message">
                      {filter ? "No matching files." : "This folder is empty."}
                    </p>
                  )}
                </div>
              </>
            )}
      </Panel>
    </section>
  );
}

function Changes(props: WorkspacePanelProps & { repository?: RepositoryTarget }) {
  const { root, repository } = props;
  const host = useHost();
  const { manageHost, browseProject, editRepository } = host.platform.capabilities;
  const threadId = useChats((s) => s.selected);
  // Keep the last list while the selected patch replaces the displayed page.
  const [changes, setChanges] = useState<Change[]>([]);
  const reviewFiles = useMemo(() => reviewOrder(changes, browseProject), [changes, browseProject]);

  const [filter, setFilter] = useState("");
  const workspace = useWorkspacePage(
    root,
    () => ({ type: "changes", staging: editRepository }),
    (result) => {
      if (result.type === "changes") {
        setChanges(result.changes);
        setNotice((last) =>
          last?.staging && !result.changes.some((c) => c.revision === "staged") ? undefined : last,
        );
      }
    },
    { repository },
  );
  const { path, query, page, error, revision, patch, reload, setNotice, working, setBusy } =
    workspace;
  const gitRevision = useChats((state) => state.gitRevisions?.[root]);
  const listed = useRef(gitRevision);
  useEffect(() => {
    // Opening a diff cancels any pending list read, even after the revision changed.
    if (page?.type !== "document" || listed.current === gitRevision) return;
    let active = true;
    void host.platform.workspace.query(root, { type: "changes" }, repository).then(
      (result) => {
        if (active && result.type === "changes") {
          listed.current = gitRevision;
          setChanges(result.changes);
        }
      },
      () => {
        if (active) setChanges([]);
      },
    );
    return () => {
      active = false;
    };
  }, [host, root, repository, gitRevision, page]);
  const commitKey = JSON.stringify([threadId, root, repository?.id]);
  const [commit, writeMessage] = useCommitDraft(commitKey);
  const message = commit?.message ?? "";
  function setMessage(text: string) {
    writeMessage(
      text
        ? { source: commit?.source ?? editSource(host, threadId, root), message: text }
        : undefined,
    );
  }
  const list = useRef<HTMLDivElement>(null);
  const focusRow = useRef<{ top: number; index: number } | undefined>(undefined);
  const job = useGitJob(commitKey, (result) => {
    setNotice({ ...result, commitError: result.error });
    reload();
  });
  const busy = working || job.running;

  const { prepare, dialog } = useWorkspaceOperation(workspace, busy);
  function navigate(next: WorkspaceQuery) {
    if (query.type === "changes" && next.type === "document" && list.current) {
      const index = rows.findIndex(
        (r) => !("group" in r) && r.path === next.path && r.revision === next.revision,
      );
      focusRow.current = { top: list.current.scrollTop, index };
    }
    workspace.navigate(next);
  }
  async function run(action: GitAction) {
    if (busy) return;
    setBusy(true);
    setNotice({
      text: action.type === "commit" ? "Committing…" : "Updating the index…",
    });
    try {
      const key = document.activeElement?.closest<HTMLElement>(".ws-change")?.dataset.index;
      if (key !== undefined && list.current)
        focusRow.current = { top: list.current.scrollTop, index: Number(key) };
      if (action.type === "commit") {
        const id = job.start();
        try {
          await host.platform.workspace.git(root, { ...action, job: id }, repository);
          writeMessage(undefined, commit);
          job.finish({ text: "Created local commit." });
        } catch (reason) {
          job.finish({ text: errorText(reason), error: true });
        }
        return;
      }
      await host.platform.workspace.git(root, action, repository);
      if (query.type !== "changes") navigate({ type: "changes", staging: editRepository });
      else reload();
      if (action.type === "stageAll" || action.type === "unstageAll") {
        setNotice({
          staging: action.type === "stageAll",
          text:
            (action.type === "stageAll" ? "Staged " : "Unstaged ") +
            action.paths.length +
            " files.",
        });
      } else if (action.type === "stage" || action.type === "unstage") {
        setNotice({
          staging: action.type === "stage",
          text: (action.type === "stage" ? "Staged " : "Unstaged ") + action.path,
        });
      }
    } catch (reason) {
      setNotice({ text: errorText(reason), error: true });
      reload();
    } finally {
      setBusy(false);
    }
  }
  const conflict =
    revision === "working" && reviewFiles.some((f) => f.path === path && f.status === "U");
  const needle = filter.trim().toLowerCase();
  const filteredChanges = useMemo(
    () => (needle ? changes.filter((file) => file.path.toLowerCase().includes(needle)) : changes),
    [changes, needle],
  );
  const filteredReview = useMemo(
    () => (needle ? reviewOrder(filteredChanges, browseProject) : reviewFiles),
    [browseProject, filteredChanges, needle, reviewFiles],
  );
  const progress = useDiffProgress(
    root,
    repository,
    reviewFiles,
    filteredReview,
    page,
    revision,
    busy,
    (file) => navigate({ type: "document", path: file.path, revision: file.revision }),
  );
  const review = useDiffReview(threadId, root, repository, path, patch, () =>
    setNotice({ text: "Added comments to your draft. Review the message before sending." }),
  );
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [all, setAll] = useState(false);
  const sources = useMemo(
    () =>
      filteredReview.map(({ path, revision }) => ({
        path,
        revision,
        async load() {
          const page = await host.platform.workspace.query(
            root,
            { type: "document", path, revision },
            repository,
          );
          if (page.type !== "document" || page.path !== path || page.comparison || page.warning)
            throw Error();
          const patch = revision === "untracked" ? untrackedPatch(page.text) : page.text;
          return { patch, version: page.version };
        },
      })),
    [filteredReview, host, root, repository],
  );
  const rows = useMemo(() => {
    if (page?.type !== "changes") return [];
    return (["working", "staged", "untracked"] as const).flatMap((group) => {
      const filtered = filteredChanges.filter((item) => item.revision === group);
      if (!filtered.length) return [];
      const rows: (
        { group: typeof group; count: number; folder?: string } | (typeof filtered)[number]
      )[] = [{ group, count: filtered.length }];
      for (const item of groupChanges(filtered)) {
        if (!("folder" in item)) {
          rows.push(item);
          continue;
        }
        const { folder, files } = item;
        if (!needle) {
          rows.push({ group, count: files.length, folder });
          if (collapsed.has(group + ":" + folder)) continue;
        }
        rows.push(...files);
      }
      return rows;
    });
  }, [page, filteredChanges, needle, collapsed]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => list.current,
    estimateSize: () => 34,
    overscan: 8,
    enabled: rows.length > 100,
  });
  useLayoutEffect(() => {
    const node = list.current,
      focus = focusRow.current;
    if (!node || !focus || page?.type !== "changes") return;
    focusRow.current = undefined;
    node.scrollTop = focus.top;
    const buttons = Array.from(
      node.querySelectorAll<HTMLButtonElement>(".ws-change .ws-action[data-index]"),
    );
    const next = buttons.find((b) => Number(b.dataset.index) >= focus.index) ?? buttons.at(-1);
    (next ?? node.parentElement?.querySelector<HTMLInputElement>(".ws-filter input"))?.focus({
      preventScroll: true,
    });
  }, [page]);
  function row(index: number) {
    const item = rows[index]!;
    if ("group" in item && item.folder) {
      const id = item.group + ":" + item.folder;
      return (
        <button
          key={id}
          className="ws-row ws-folder"
          aria-expanded={!collapsed.has(id)}
          onClick={() =>
            setCollapsed((old) => {
              const next = new Set(old);
              if (!next.delete(id)) next.add(id);
              return next;
            })
          }
        >
          {collapsed.has(id) ? <Folder size={15} /> : <FolderOpen size={15} />}
          <span className="ws-ellipsis">{item.folder}</span> ({item.count})
        </button>
      );
    }
    if ("group" in item)
      return (
        <h3 key={item.group}>
          {labels[item.group]} <span>{item.count}</span>
        </h3>
      );
    const { revision: group, path: file, status } = item;
    const readable = canReview(group, browseProject);
    const split = file.lastIndexOf("/") + 1;
    return (
      <div className="ws-change" data-index={index} key={group + ":" + file}>
        <button
          disabled={busy || !readable}
          className="ws-row"
          title={file}
          onClick={() => navigate({ type: "document", path: file, revision: group })}
        >
          <span className="ws-status" data-status={status}>
            {status}
          </span>
          <span className="ws-path">
            {split > 0 && !!filter.trim() && (
              <span className="ws-parent">{file.slice(0, split)}</span>
            )}
            <bdi>{file.slice(split)}</bdi>
          </span>
          {readable && progress.viewed(item) && <Check size={14} role="img" aria-label="Viewed" />}
        </button>
        {readable && !repository && (
          <FileActions
            root={root}
            path={file}
            deleted={status === "D"}
            staged={group === "staged"}
          />
        )}
        {manageHost && group !== "staged" && status !== "U" && (
          <button
            className="ws-action"
            disabled={busy}
            title={"Discard changes to " + file}
            aria-label={"Discard changes to " + file}
            onClick={() => void prepare("discard", file)}
          >
            <Undo2 size={14} />
          </button>
        )}
        {editRepository && status !== "U" && (
          <StageButton {...item} index={index} run={run} busy={busy} />
        )}
      </div>
    );
  }

  const doc = useDocument(workspace, props, undefined, review.comment);
  return (
    <section
      className={manageHost ? "ws-uncommitted" : "ws-panel"}
      aria-label="Git changes"
      ref={review.panel}
      tabIndex={-1}
    >
      {doc.preview}
      {dialog}
      {job.controls}
      <Panel
        workspace={workspace}
        busy={busy}
        back={() => navigate({ type: "changes", staging: editRepository })}
        tools={
          <>
            {editRepository &&
              !conflict &&
              !error &&
              revision &&
              page?.type === "document" &&
              (!patch || page.text || page.comparison) && (
                <StageButton
                  path={path}
                  revision={revision}
                  version={page.stageVersion}
                  run={run}
                  busy={busy}
                />
              )}
            {doc.tools}
            {query.type === "document" && !repository && (
              <FileActions
                root={root}
                path={path}
                selectedLine={doc.selectedLine}
                staged={query.revision === "staged"}
                deleted={
                  !!error || changes.some((item) => item.path === path && item.status === "D")
                }
              />
            )}
            {manageHost && !repository && query.type === "changes" && (
              <CodeCheckpoints
                key={JSON.stringify([threadId, root])}
                threadId={threadId}
                root={root}
                disabled={busy || !!error}
                restored={(path) => {
                  reload();
                  setNotice({ text: "Restored " + path });
                }}
              />
            )}
            {manageHost && query.type === "changes" && (
              <Github
                key={threadId}
                trackedId={repository?.id}
                threadId={threadId}
                disabled={busy || !!error}
              />
            )}
            {manageHost && (query.type === "changes" || conflict) && (
              <Repository
                initial={conflict ? path : undefined}
                threadId={threadId}
                target={repository}
                key={root}
                root={root}
                busy={busy || (!page && !error)}
                cloneOnly={
                  query.type === "changes" && error === "This folder is not a Git repository."
                }
                changed={(text) => {
                  reload();
                  setNotice({ text });
                  if (conflict) navigate({ type: "changes", staging: editRepository });
                }}
              />
            )}
          </>
        }
        refresh={patch ? progress.invalidate : undefined}
        banner={
          <>
            {manageHost &&
              error === "This folder is not a Git repository." &&
              query.type === "changes" && (
                <button className="soft-btn" onClick={() => void prepare("initialize", "")}>
                  Initialize Git
                </button>
              )}
            {page?.type === "changes" && rows.length > 0 && !filteredReview.length && (
              <p className="ws-message" role="status">
                Review untracked files on your computer.
              </p>
            )}
            {editRepository &&
              page?.type === "changes" &&
              page.changes.some(
                (row) => row.revision !== "staged" && row.status !== "U" && !row.version,
              ) && (
                <p className="ws-message" role="status">
                  Some files could not be checked for staging. Refresh or review them in Git.
                </p>
              )}
            {progress.controls}
            {review.controls}
          </>
        }
      >
        {page?.type === "document" ? (
          doc.view
        ) : page?.type === "changes" && all && sources.length ? (
          <DiffViewer
            files={sources}
            allFiles={reviewFiles}
            scope="Local changes"
            root={root}
            target={repository}
            close={() => setAll(false)}
            comment={review.openLine}
            comments={review.count}
            viewed={(file, version) => {
              const current = filteredReview.find(
                (f) => f.path === file.path && f.revision === file.revision,
              );
              return (
                current &&
                version && (
                  <label>
                    <input
                      type="checkbox"
                      disabled={progress.checking || busy}
                      checked={progress.viewed(current)}
                      onChange={() => void progress.toggle(current, version)}
                    />
                    Viewed
                  </label>
                )
              );
            }}
          />
        ) : (
          page?.type === "changes" && (
            <>
              {editRepository && page.changes.length > 0 && (
                <Commit
                  target={manageHost ? { threadId, trackedId: repository?.id } : undefined}
                  page={page}
                  message={message}
                  setMessage={setMessage}
                  busy={busy}
                  run={run}
                />
              )}
              {manageHost && (
                <Publish
                  key={commitKey}
                  draftKey={commitKey}
                  target={{ threadId, trackedId: repository?.id }}
                  page={page}
                  message={message}
                  busy={busy}
                  complete={(number, submitted) => {
                    if (commit?.message === submitted) writeMessage(undefined, commit);
                    setNotice({ text: "Opened pull request #" + number });
                    reload();
                  }}
                />
              )}
              {manageHost && !page.blocked && page.changes.length > 0 && (
                <div className="ws-bulk">
                  {(["stageAll", "unstageAll"] as const).map((type) => {
                    const files = page.changes.filter(
                      (item) => (item.revision === "staged") === (type === "unstageAll"),
                    );
                    const paths = files.map((item) => item.path);
                    const versions = files.flatMap((item) => (item.version ? [item.version] : []));
                    return (
                      paths.length > 0 && (
                        <button
                          className="soft-btn"
                          key={type}
                          disabled={
                            busy || (type === "stageAll" && versions.length !== paths.length)
                          }
                          onClick={() =>
                            void run(
                              type === "stageAll" ? { type, paths, versions } : { type, paths },
                            )
                          }
                        >
                          {type === "stageAll" ? "Stage all" : "Unstage all"} ({paths.length})
                        </button>
                      )
                    );
                  })}
                </div>
              )}
              <Filter label="Filter changes" filter={filter} setFilter={setFilter} />
              {!!sources.length && (
                <button className="soft-btn" onClick={() => setAll(true)}>
                  View all diffs
                </button>
              )}
              <div className="ws-list" ref={list}>
                {rows.length > 100 ? (
                  <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
                    {virtual.getVirtualItems().map((item) => (
                      <div
                        key={item.key}
                        data-index={item.index}
                        ref={virtual.measureElement}
                        style={{
                          position: "absolute",
                          width: "100%",
                          top: 0,
                          transform: "translateY(" + item.start + "px)",
                        }}
                      >
                        {row(item.index)}
                      </div>
                    ))}
                  </div>
                ) : (
                  rows.map((_, i) => row(i))
                )}

                {!rows.length && (
                  <p className="ws-message">
                    {page.blocked && !page.changes.length
                      ? page.blocked
                      : filter
                        ? "No matching files."
                        : "No local changes."}
                  </p>
                )}
              </div>
            </>
          )
        )}
      </Panel>
    </section>
  );
}
