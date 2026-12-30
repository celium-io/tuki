import { useWorkspaceRefresh } from "./useWorkspaceRefresh";
import { useGitJob } from "./useGitJob";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CodeXml,
  File,
  FileCode2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Paperclip,
  Pencil,
  TextCursorInput,
  Plus,
  Trash2,
  Undo2,
  Quote,
  Play,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import {
  closeSearchPanel,
  searchPanelOpen,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import { EditorState, StateEffect, Text } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import type { Change, GitAction, WorkspacePage, WorkspaceQuery } from "../platform/workspace";
import { keyLabel } from "../platform/keys";
import { Commit, StageButton } from "./SourceControl";
import { CodeCheckpoints } from "./CodeCheckpoints";
import { GitHelp } from "./GitHelp";
import { Repository } from "./Repository";
import { Github } from "./Github";
import { useChats, useChatActions } from "../chat/store";
import { usePreferences } from "../preferences/store";
import type { RepositoryTarget } from "@tuki/protocol";
import {
  closeFile,
  fileLocation,
  fileSessions,
  openFile,
  restoreFiles,
  saveFiles,
} from "./fileTabs";
import { patchView, useDiffReview } from "./DiffReview";
import { canReview, groupChanges, reviewOrder } from "./diffProgress";
import { useDiffProgress } from "./useDiffProgress";
import { compactPatch } from "./diffComments";
import { useDiscard } from "../host/editorDrafts";
import { gitEditTitle, useCommitDraft } from "../host/UnsavedEdits";
import { revealTab } from "../revealTab";
import { useHost } from "../host/host";

export interface WorkspacePanelProps {
  root: string;
  tab: "files" | "changes";
  initialPath?: string;
  chooseHtml?: boolean;
  onRunProject?: () => void;
  onPreview?: (html: string, path: string) => void;
  onAttach?: (path: string) => void;
}

const htmlFile = /\.html?$/i;
const labels = { staged: "Staged", working: "Changes", untracked: "Untracked" };

function errorText(reason: unknown) {
  return reason instanceof Error
    ? reason.message.replace(/^Error invoking remote method .*?: (?:Error: )?/, "")
    : "The operation failed. Refresh and try again.";
}

function CodeView({
  text,
  filename,
  root,
  line,
  editor,
  editable = false,
  changed,
  patch = false,
  comment,
}: {
  text: string;
  filename: string;
  root?: string;
  line?: number;
  editor: RefObject<EditorView | null>;
  editable?: boolean;
  changed?: (dirty: boolean) => void;
  patch?: boolean;
  comment?: ReturnType<typeof useDiffReview>["comment"];
}) {
  const owner = useHost();
  const host = useRef<HTMLDivElement>(null);
  const location = useRef<{
    file: string;
    top: number;
    left: number;
    anchor: number;
    head: number;
    focused: boolean;
  }>(undefined);
  useLayoutEffect(() => {
    const doc = patch ? Text.of(text.split(/\r?\n/)) : undefined;
    const initial = doc ?? Text.of(text.split(/\r?\n/));
    const view = new EditorView({
      parent: host.current!,
      doc: initial,
      extensions: [
        EditorState.readOnly.of(!editable),
        EditorView.editable.of(editable),
        editable ? [history(), keymap.of(historyKeymap)] : [],
        changed
          ? EditorView.updateListener.of((update) => {
              if (update.docChanged) changed(!update.state.doc.eq(initial));
            })
          : [],
        EditorView.contentAttributes.of({
          tabindex: "0",
          "aria-label": editable ? "Edit file contents" : "File contents",
        }),
        keymap.of([...searchKeymap, ...defaultKeymap]),
        search({ top: true }),
        doc ? patchView(doc, comment) : lineNumbers(),
        syntaxHighlighting(classHighlighter),
      ],
    });
    editor.current = view;
    if (editable) view.focus();
    const top = root ? fileSessions(owner).get(root)?.positions.get(filename) : undefined;
    const previous = location.current;
    if (previous?.file === filename && !editable) {
      const limit = view.state.doc.length;
      view.dispatch({
        selection: {
          anchor: Math.min(previous.anchor, limit),
          head: Math.min(previous.head, limit),
        },
      });
      if (previous.focused) view.focus();
      view.scrollDOM.scrollTo(previous.left, previous.top);
    } else if (top !== undefined) {
      // CodeMirror adjusts the scroll anchor when it measures the real line height.
      // Apply the saved offset after that first layout.
      view.requestMeasure({
        read: () => top,
        write: (offset) => {
          view.scrollDOM.scrollTop = offset;
        },
      });
    } else if (line && line <= view.state.doc.lines) {
      const position = view.state.doc.line(line).from;
      view.dispatch({
        selection: { anchor: position },
        effects: EditorView.scrollIntoView(position, { y: "center" }),
      });
    }
    const language = patch ? undefined : LanguageDescription.matchFilename(languages, filename);
    void language
      ?.load()
      .then((support) => {
        if (editor.current === view)
          view.dispatch({ effects: StateEffect.appendConfig.of(support) });
      })
      .catch((error) => console.warn("Syntax highlighting unavailable", error));
    function remember() {
      const session = root && fileSessions(owner).get(root);
      if (!root || !session || !session.tabs.some((t) => t.path === filename)) return;
      session.positions.set(filename, view.scrollDOM.scrollTop);
      saveFiles(owner, root, session);
    }
    if (root) window.addEventListener("pagehide", remember);
    return () => {
      if (root) {
        window.removeEventListener("pagehide", remember);
        remember();
      }
      location.current = {
        file: filename,
        top: view.scrollDOM.scrollTop,
        left: view.scrollDOM.scrollLeft,
        anchor: view.state.selection.main.anchor,
        head: view.state.selection.main.head,
        focused: view.hasFocus,
      };
      editor.current = null;
      view.destroy();
    };
  }, [filename, line, text, editor, editable, comment, patch, changed, owner, root]);

  return <div className="ws-editor" ref={host} />;
}

// CodeMirror uses one separator. Keep mixed or bare CR endings read-only.
function lineSeparator(text: string) {
  if (!text.includes("\r")) return "\n";
  return /\r(?!\n)|(?<!\r)\n/.test(text) ? undefined : "\r\n";
}

function EditDocument({
  root,
  path,
  text: latest,
  reread,
  saved,
  warning,
}: {
  root: string;
  path: string;
  text: string;
  reread: () => Promise<string>;
  saved: () => void;
  warning?: string;
}) {
  const host = useHost();
  const editor = useRef<EditorView>(null);
  const [base, setBase] = useState<string>();
  const open = base !== undefined;
  const text = base ?? latest;
  const stale = open && (base !== latest || !!warning);
  const [dirty, setDirty] = useState(false);
  const guard = useDiscard(open && dirty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [compare, setCompare] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const changed = useCallback((dirty: boolean) => {
    setDirty(dirty);
    setCopyStatus("");
  }, []);
  const [reloadId, setReloadId] = useState(0);
  const [reloading, setReloading] = useState(false);
  const busy = saving || reloading;
  const separator = useMemo(() => lineSeparator(text), [text]);
  if (!separator || (!open && warning)) return null;
  async function copy() {
    const doc = editor.current?.state.doc;
    if (!doc) return;
    let status = "Copied your changes.";
    try {
      await navigator.clipboard.writeText(doc.sliceString(0, doc.length, separator));
    } catch {
      status = "Could not copy. Select and copy your changes manually.";
    }
    if (editor.current?.state.doc === doc) setCopyStatus(status);
  }
  async function reloadLatest() {
    setReloading(true);
    setError("");
    try {
      const current = await reread();
      if (!lineSeparator(current)) throw new Error("This file now has unsupported line endings.");
      setDirty(false);
      setCompare(false);
      setCopyStatus("");
      setReloadId((id) => id + 1);
      setBase(current);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setReloading(false);
    }
  }
  async function save() {
    if (!editor.current || busy || stale) return;
    const doc = editor.current.state.doc;
    const next = doc.sliceString(0, doc.length, separator);
    if (next === text) return setBase(undefined);
    setSaving(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "saveDocument",
        root,
        path,
        expected: text,
        text: next,
      });
      setDirty(false);
      setBase(undefined);
      saved();
    } catch (reason) {
      // A rejection may be the first signal another viewer saved this file.
      try {
        const current = await reread();
        setError(current === text ? errorText(reason) : "");
      } catch (failure) {
        setError(errorText(failure));
      }
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (busy) return;
        if (value) {
          setError("");
          setCopyStatus("");
          setCompare(false);
          setBase(latest);
        } else
          guard.confirm(() => {
            setDirty(false);
            setBase(undefined);
          });
      }}
    >
      <Dialog.Trigger className="ws-action" aria-label="Edit file" title="Edit file">
        <Pencil size={15} />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog ws-edit"
          data-conflict={stale || undefined}
          onEscapeKeyDown={(event) => {
            const view = editor.current;
            if (view && searchPanelOpen(view.state)) {
              event.preventDefault();
              closeSearchPanel(view);
              view.focus();
            }
          }}
          onInteractOutside={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") {
              e.preventDefault();
              void save();
            }
          }}
        >
          {guard.dialog}
          <Dialog.Title>Edit file</Dialog.Title>
          <Dialog.Description>{path}</Dialog.Description>
          <div className="ws-edit-body" inert={busy}>
            <div className="ws-draft">
              {stale && compare && !warning && <strong>Your changes</strong>}
              <CodeView
                key={reloadId}
                text={text}
                filename={path}
                editor={editor}
                editable
                changed={changed}
              />
            </div>
            {stale && compare && !warning && (
              <section className="ws-latest" aria-label="Latest on disk" tabIndex={0}>
                <strong>Latest on disk</strong>
                <pre dir="ltr">{latest}</pre>
              </section>
            )}
          </div>
          {stale ? (
            <>
              <p role="alert">
                {warning || error || "The file changed on disk. Your edits are still here."}
              </p>
              <div className="row ws-recovery">
                {!warning && (
                  <button
                    className="soft-btn"
                    disabled={busy}
                    aria-pressed={compare}
                    onClick={() => setCompare(!compare)}
                  >
                    {compare ? "Hide comparison" : "Compare"}
                  </button>
                )}
                <button className="soft-btn" disabled={busy} onClick={() => void copy()}>
                  Copy my changes
                </button>
                <button
                  className="soft-btn"
                  disabled={busy}
                  onClick={() => guard.confirm(() => void reloadLatest())}
                >
                  {reloading ? "Reloading..." : "Reload latest"}
                </button>
              </div>
              {copyStatus && <small role="status">{copyStatus}</small>}
            </>
          ) : (
            error && <p role="alert">{error}</p>
          )}
          <div className="row">
            <Dialog.Close className="soft-btn" disabled={busy}>
              Cancel
            </Dialog.Close>
            <button className="primary-btn" disabled={busy || stale} onClick={() => void save()}>
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default function WorkspacePanel(props: WorkspacePanelProps) {
  const host = useHost();
  const threadId = useChats((s) => s.selected);
  const tracked = usePreferences((s) => s.trackedRepositories[props.root]);
  const [target, setTarget] = useState<RepositoryTarget>();
  const repo =
    props.tab === "changes" && target?.threadId === threadId
      ? tracked?.find((r) => r.id === target.id)
      : undefined;
  return (
    <WorkspaceContents
      {...props}
      key={
        props.tab === "changes"
          ? JSON.stringify([threadId, repo?.id, repo?.path ?? props.root])
          : props.root
      }
      root={repo?.path ?? props.root}
      repository={repo ? target : undefined}
      picker={
        props.tab === "changes" &&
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
    />
  );
}

function WorkspaceContents({
  repository,
  picker,
  root,
  tab,
  initialPath,
  chooseHtml,
  onRunProject,
  onAttach,
  onPreview,
}: WorkspacePanelProps & { repository?: RepositoryTarget; picker: React.ReactNode }) {
  const host = useHost();
  const { setDraft } = useChatActions();
  const { editRepository, browseProject, editDocument, manageHost, previewHtml } =
    host.platform.capabilities;
  const threadId = useChats((s) => s.selected);
  const [saved] = useState(() => (tab === "files" ? restoreFiles(host, root) : undefined));
  const [positions] = useState(() => saved?.positions ?? new Map<string, number>());
  const target = useRef(initialPath ? fileLocation(initialPath) : undefined);
  const [choosing, setChoosing] = useState(!!chooseHtml && target.current?.line === undefined);
  const [tabs, setTabs] = useState(saved?.tabs ?? []);
  const [folder, setFolder] = useState(saved?.folder);
  const [requested, setQuery] = useState<WorkspaceQuery>(() => {
    if (tab === "changes") return { type: "changes" };
    if (target.current) return { type: "document", path: target.current.path, allowFolder: true };
    const path = saved?.active;
    return path ? { type: "document", path } : { type: "files", path: folder ?? "" };
  });
  const [page, setPage] = useState<WorkspacePage>();
  const [changes, setChanges] = useState<Change[]>([]);
  const reviewFiles = useMemo(() => reviewOrder(changes, browseProject), [changes, browseProject]);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState(saved?.filter ?? "");
  const linkedFolder = useRef<string | undefined>(undefined);
  const commitKey = JSON.stringify([threadId, root, repository?.id]);
  const [commit, writeMessage] = useCommitDraft(commitKey);
  const message = commit?.message ?? "";
  function setMessage(text: string) {
    writeMessage(text ? { title: gitEditTitle(host, threadId, root), message: text } : undefined);
  }
  const [working, setBusy] = useState(false);
  const [refresh, reload] = useWorkspaceRefresh(root);
  const readId = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const focusRow = useRef<{ top: number; index: number } | undefined>(undefined);
  const [operation, setOperation] = useState<{
    type: "create" | "createFolder" | "rename" | "delete" | "discard" | "initialize";
    path: string;
    version?: string;
    tracked?: boolean;
    deleted?: boolean;
  }>();
  const [name, setName] = useState("");
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState<{
    text: string;
    error?: boolean;
    staging?: boolean;
    commitError?: boolean;
  }>();
  const job = useGitJob(tab === "changes" ? commitKey : undefined, (result) => {
    setNotice({ ...result, commitError: result.error });
    reload();
  });
  const busy = working || (tab === "changes" && job.running);
  const editor = useRef<EditorView>(null);
  // A project link may initially resolve to a folder. Once editing a file,
  // refreshing it must never replace the editor with a directory listing.
  const readQuery = useEffectEvent((): WorkspaceQuery =>
    requested.type === "document" && requested.allowFolder && page?.type === "document"
      ? { type: "document", path: page.path }
      : requested,
  );
  useEffect(() => {
    const id = ++readId.current;
    void host.platform.workspace
      .query(root, readQuery(), repository)
      .then((result) => {
        if (id !== readId.current) return;
        setError("");
        setPage(result);
        if (result.type === "changes") {
          setChanges(result.changes);
          setNotice((last) =>
            last?.staging && !result.changes.some((c) => c.revision === "staged")
              ? undefined
              : last,
          );
        }
        if (tab !== "files") return;
        if (result.type === "files") {
          setFolder(result.path);
          if (requested.type === "document" && linkedFolder.current !== result.path) {
            linkedFolder.current = result.path;
            setFilter("");
          }
        }
        if (result.type === "document" && requested.type === "document") {
          const line = requested.path === target.current?.path ? target.current.line : undefined;
          target.current = undefined;
          if (line) positions.delete(result.path);
          setTabs((previous) => openFile(previous, result.path, line));
          setFolder((previous) => previous ?? result.path.split("/").slice(0, -1).join("/"));
        }
      })
      .catch((reason: unknown) => {
        if (id !== readId.current) return;
        setChoosing(false);
        setError(errorText(reason));
      });
    return () => {
      readId.current++;
    };
  }, [root, requested, tab, repository, refresh, positions]);

  // A project link already returned the folder listing. Use it without a second read.
  const query: WorkspaceQuery =
    requested.type === "document" && page?.type === "files"
      ? { type: "files", path: page.path }
      : requested;
  const active =
    query.type === "document" ? (page?.type === "document" ? page.path : query.path) : undefined;
  const selected = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (tab !== "files" || folder === undefined) return;
    for (const file of positions.keys())
      if (!tabs.some((t) => t.path === file)) positions.delete(file);
    saveFiles(host, root, {
      positions,
      folder,
      tabs,
      filter,
      active: tabs.find((item) => item.path === active)?.path,
    });
  }, [host, tab, root, folder, tabs, filter, active, positions]);
  useLayoutEffect(() => {
    const current = selected.current;
    if (current?.parentElement) return revealTab(current.parentElement, current, ".ws-file-tab");
  }, [active, tabs]);

  function navigate(next: WorkspaceQuery) {
    setChoosing(false);
    target.current = undefined;
    setNotice(undefined);
    if (next.type === "files" && next.path !== folder) setFilter("");
    if (query.type === "changes" && next.type === "document" && list.current) {
      const index = rows.findIndex(
        (r) => !("group" in r) && r.path === next.path && r.revision === next.revision,
      );
      focusRow.current = { top: list.current.scrollTop, index };
    }
    setPage(undefined);
    setError("");
    setQuery(next);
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
      if (query.type !== "changes") navigate({ type: "changes" });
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

  const path = page && "path" in page ? page.path : "path" in query ? query.path : "";
  const scratch = useChats((s) =>
    s.projectFolders?.some((f) => f.root === root && f.kind === "scratch"),
  );
  const title = path || (scratch && "No Project") || root.split(/[/\\]/).at(-1) || root;
  const revision = query.type === "document" ? query.revision : undefined;
  const [showHeaders, setShowHeaders] = useState(false);
  const conflict =
    revision === "working" && reviewFiles.some((f) => f.path === path && f.status === "U");
  const patch = revision === "staged" || revision === "working";
  const folded = useMemo(
    () => (patch && page?.type === "document" ? compactPatch(page.text) : undefined),
    [page, patch],
  );
  const headersLabel = showHeaders ? "Hide Git headers" : "Show Git headers";
  const needle = filter.trim().toLowerCase();
  const matches = useCallback((name: string) => name.toLowerCase().includes(needle), [needle]);
  const filteredChanges = useMemo(
    () => (needle ? changes.filter((file) => matches(file.path)) : changes),
    [changes, matches, needle],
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
  const review = useDiffReview(threadId, root, repository, path, patch ? revision : undefined, () =>
    setNotice({ text: "Added comments to your draft. Review the message before sending." }),
  );
  const entries = page?.type === "files" ? page.entries.filter((entry) => matches(entry.name)) : [];

  const [collapsed, setCollapsed] = useState(new Set<string>());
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
  async function prepare(type: NonNullable<typeof operation>["type"], file: string) {
    setFailure("");
    setName(type === "rename" ? file : "");
    setBusy(true);
    try {
      if (type === "discard") {
        const review = await host.platform.remote.request<{
          version: string;
          tracked: boolean;
          deleted: boolean;
        }>({
          type: "git",
          root,
          target: repository,
          action: { type: "reviewDiscard", path: file },
        });
        setOperation({ type, path: file, ...review });
      } else if (type === "delete" || type === "rename") {
        const version = await host.platform.remote.request<string>({
          type: "file",
          root,
          action: { type: "review", path: file },
        });
        setOperation({ type, path: file, version });
      } else setOperation({ type, path: file });
    } catch (e) {
      setNotice({ text: errorText(e), error: true });
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!operation || busy) return;
    const { type, path: file, version } = operation;
    setBusy(true);
    setFailure("");
    try {
      if (type === "initialize") {
        await host.platform.remote.request({
          type: "repository",
          root,
          target: repository,
          action: { type: "initialize" },
        });
      } else if (type === "discard") {
        await host.platform.remote.request({
          type: "git",
          root,
          target: repository,
          action: { type: "discard", path: file, version: version! },
        });
      } else {
        const to = type === "rename" ? name : file ? file + "/" + name : name;
        await host.platform.remote.request({
          type: "file",
          root,
          action:
            type === "create" || type === "createFolder"
              ? { type, path: to }
              : type === "rename"
                ? { type, path: file, to, version: version! }
                : { type, path: file, version: version! },
        });
        if (type === "rename" || type === "delete")
          setTabs((prev) => prev.filter((t) => t.path !== file));
        if (type === "createFolder") navigate({ type: "files", path: to });
        else if (type === "delete")
          navigate({ type: "files", path: file.split("/").slice(0, -1).join("/") });
        else navigate({ type: "document", path: to });
      }
      setOperation(undefined);
      setNotice(undefined);
      reload();
    } catch (e) {
      setFailure(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const naming =
    operation &&
    (operation.type === "create" ||
      operation.type === "createFolder" ||
      operation.type === "rename");
  const invalidName =
    !name.trim() ||
    name.includes("\\") ||
    name
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git" ||
          /[. ]$|:/.test(part),
      ) ||
    (operation?.type !== "rename" && name.includes("/"));
  const actionLabel =
    operation &&
    {
      create: "Create file",
      createFolder: "Create folder",
      rename: "Rename file",
      delete: "Move to Trash",
      discard: "Discard changes",
      initialize: "Initialize Git",
    }[operation.type];
  function back() {
    if (revision) return navigate({ type: "changes" });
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

  return (
    <section className="ws-panel" aria-label={tab === "changes" ? "Git changes" : "Project files"}>
      {picker}
      {choosing &&
        !error &&
        previewHtml &&
        onPreview &&
        page?.type === "document" &&
        htmlFile.test(page.path) && (
          <Dialog.Root open onOpenChange={setChoosing}>
            <Dialog.Portal>
              <Dialog.Overlay className="shade" />
              <Dialog.Content
                className="dialog html-options"
                onKeyDown={(event) => event.stopPropagation()}
              >
                <div className="row">
                  <Dialog.Title>Open HTML</Dialog.Title>
                  <span className="spacer" />
                  <Dialog.Close className="icon" aria-label="Close HTML options">
                    <X size={16} />
                  </Dialog.Close>
                </div>
                <Dialog.Description dir="auto">{page.path}</Dialog.Description>
                <Dialog.Close className="soft-btn">
                  <CodeXml size={17} />
                  <span>
                    View source<small>Inspect the file without running scripts.</small>
                  </span>
                </Dialog.Close>
                <button
                  className="soft-btn"
                  onClick={() => {
                    setChoosing(false);
                    onPreview(page.text, page.path);
                  }}
                >
                  <FileCode2 size={17} />
                  <span>
                    Offline preview
                    <small>
                      Run inline scripts only. Linked files, network and storage are blocked.
                    </small>
                  </span>
                </button>
                {onRunProject && (
                  <button
                    className="soft-btn"
                    onClick={() => {
                      setChoosing(false);
                      onRunProject();
                    }}
                  >
                    <Play size={17} />
                    <span>
                      Run project<small>Open a local app or review a command to start it.</small>
                    </span>
                  </button>
                )}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        )}
      {operation && (
        <Dialog.Root
          open
          onOpenChange={(value) => {
            if (!busy && !value) setOperation(undefined);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="shade" />
            <Dialog.Content
              className="dialog ws-confirm"
              onKeyDown={(event) => event.stopPropagation()}
            >
              <Dialog.Title>{actionLabel}</Dialog.Title>
              <Dialog.Description>{operation.path || root}</Dialog.Description>
              {operation.type === "discard" && (
                <p>
                  {operation.deleted
                    ? "Restore the deleted file from the index."
                    : operation.tracked
                      ? "Move the working copy to Trash and restore the staged version. Staged changes stay intact."
                      : "This file is untracked. Move it to Trash."}
                </p>
              )}
              {operation.type === "delete" && (
                <p>
                  Recover this file from the host computer’s Trash until it is emptied. Staged
                  changes stay intact.
                </p>
              )}
              {operation.type === "initialize" && (
                <p>Create a Git repository here. No files will be staged.</p>
              )}
              {naming && (
                <label>
                  {operation.type === "createFolder" ? "Folder name" : "File name"}
                  <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
                </label>
              )}
              {operation.type === "rename" && (
                <p>
                  Use a project-relative path to move the file, for example src/helpers.js. Create
                  the destination folder first.
                </p>
              )}
              {naming && name && invalidName && (
                <p role="alert">
                  {operation.type === "rename"
                    ? "Use / between valid folder and file names inside this project."
                    : "Use one name without slashes or reserved characters."}
                </p>
              )}
              {failure && <p role="alert">{failure}</p>}
              <div className="row">
                <Dialog.Close className="soft-btn" disabled={busy}>
                  Cancel
                </Dialog.Close>
                <button
                  className="primary-btn"
                  disabled={busy || !!(naming && invalidName)}
                  onClick={() => void confirm()}
                >
                  {actionLabel}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
      {tab === "changes" && job.controls}
      {tab === "files" && tabs.length > 0 && (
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
        {editRepository &&
          !conflict &&
          revision &&
          page?.type === "document" &&
          (!patch || page.text || page.comparison) && (
            <StageButton path={path} revision={revision} run={run} busy={busy} />
          )}
        {manageHost && tab === "files" && page?.type === "files" && (
          <button
            className="ws-action"
            aria-label="New folder"
            title="New folder"
            onClick={() => void prepare("createFolder", path)}
          >
            <FolderPlus size={16} />
          </button>
        )}
        {manageHost && tab === "files" && page?.type === "files" && (
          <button
            className="ws-action"
            aria-label="New file"
            title="New file"
            onClick={() => void prepare("create", path)}
          >
            <Plus size={16} />
          </button>
        )}
        {manageHost && tab === "files" && query.type === "document" && (page || error) && (
          <>
            <button
              className="ws-action"
              aria-label="Rename file"
              title="Rename file"
              onClick={() => void prepare("rename", path)}
            >
              <TextCursorInput size={15} />
            </button>
            <button
              className="ws-action"
              aria-label="Delete file"
              title="Delete file"
              onClick={() => void prepare("delete", path)}
            >
              <Trash2 size={15} />
            </button>
          </>
        )}
        {editDocument && tab === "files" && page?.type === "document" && (
          <EditDocument
            warning={page.warning || error}
            root={root}
            path={page.path}
            text={page.text}
            reread={async () => {
              const id = ++readId.current;
              try {
                const result = await host.platform.workspace.query(root, {
                  type: "document",
                  path: page.path,
                });
                if (
                  id !== readId.current ||
                  result.type !== "document" ||
                  result.path !== page.path
                )
                  throw new Error("The file changed again. Try reloading it.");
                if (result.warning) throw new Error(result.warning);
                setError("");
                setPage(result);
                return result.text;
              } catch (reason) {
                if (id === readId.current) setError(errorText(reason));
                throw reason;
              }
            }}
            saved={() => {
              reload();
              setNotice({ text: "Saved " + page.path });
            }}
          />
        )}
        {page?.type === "document" && (
          <button
            className="ws-action"
            aria-label="Find in file"
            title={"Find in file (" + keyLabel("Ctrl+F") + ")"}
            onClick={() => editor.current && openSearchPanel(editor.current)}
          >
            <Search size={15} />
          </button>
        )}
        {page?.type === "document" && !patch && !repository && (
          <>
            <button
              className="ws-action"
              aria-label="Quote selection"
              title="Quote selected lines in the message"
              onClick={() => {
                const state = host.chats.getState();
                const thread = state.threads[threadId];
                const view = editor.current;
                if (
                  !view ||
                  !thread ||
                  thread.workspace !== root ||
                  state.selected !== threadId ||
                  query.type !== "document" ||
                  query.path !== path
                )
                  return;
                const { from, to, empty } = view.state.selection.main;
                if (empty) return setNotice({ text: "Select text in the file first." });
                const doc = view.state.doc;
                const start = doc.lineAt(from).number;
                const end = doc.lineAt(to - 1).number;
                const quote =
                  path +
                  ":" +
                  start +
                  (end === start ? "" : "-" + end) +
                  "\n" +
                  doc
                    .sliceString(from, to)
                    .split("\n")
                    .map((line) => "> " + line)
                    .join("\n");
                const next = (thread.draft ? thread.draft + "\n\n" : "") + quote + "\n";
                if (new TextEncoder().encode(next).length > 32000)
                  return setNotice({ text: "Select fewer lines to fit the message.", error: true });
                setDraft(threadId, next);
                setNotice({ text: "Added the selection to your draft." });
              }}
            >
              <Quote size={15} />
            </button>
            {previewHtml && onPreview && htmlFile.test(path) && (
              <button
                className="ws-action"
                aria-label="Open HTML"
                title="Open HTML"
                disabled={!!error}
                onClick={() => setChoosing(true)}
              >
                <Play size={15} />
              </button>
            )}
            {browseProject && onAttach && (
              <button
                className="ws-action"
                aria-label="Attach file"
                title="Attach file to message"
                onClick={() => onAttach(path)}
              >
                <Paperclip size={15} />
              </button>
            )}
          </>
        )}
        {page?.type === "document" && folded !== undefined && folded !== page.text && (
          <button
            className="ws-action"
            aria-label={headersLabel}
            title={headersLabel}
            onClick={() => setShowHeaders(!showHeaders)}
          >
            <CodeXml size={15} />
          </button>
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
            cloneOnly={query.type === "changes" && error === "This folder is not a Git repository."}
            changed={(text) => {
              reload();
              setNotice({ text });
              if (conflict) navigate({ type: "changes" });
            }}
          />
        )}
        <button
          className="ws-action"
          aria-label="Refresh"
          disabled={busy}
          title="Refresh"
          onClick={() => {
            if (patch) progress.invalidate();
            setNotice(undefined);
            reload();
          }}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {manageHost &&
        error === "This folder is not a Git repository." &&
        query.type === "changes" && (
          <button className="soft-btn" onClick={() => void prepare("initialize", "")}>
            Initialize Git
          </button>
        )}
      {page?.type === "document" && page.warning && (
        <p className="ws-message" role="status">
          {page.warning}
        </p>
      )}
      {page?.type === "changes" && rows.length > 0 && !filteredReview.length && (
        <p className="ws-message" role="status">
          Review untracked files on your computer.
        </p>
      )}
      {progress.controls}
      {tab === "changes" && review.controls}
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
      ) : page.type === "document" ? (
        page.comparison ? (
          <div className="ws-comparison">
            <strong>{page.comparison.format} · Read only</strong>
            {(["before", "after"] as const).map((side) => {
              const value = page.comparison![side];
              const label = side === "before" ? "Before" : "After";
              return (
                <section key={side}>
                  <h3>{label}</h3>
                  {value === null ? (
                    <p>File absent</p>
                  ) : page.comparison!.format === "Image" ? (
                    <img src={value} alt={label + " " + path} />
                  ) : (
                    <pre>{value}</pre>
                  )}
                </section>
              );
            })}
          </div>
        ) : patch && !page.text ? (
          page.warning ? null : (
            <p className="ws-message">No differences left in this file.</p>
          )
        ) : (
          <CodeView
            text={showHeaders ? page.text : (folded ?? page.text)}
            filename={path}
            root={tab === "files" ? root : undefined}
            patch={patch}
            comment={review.comment}
            editor={editor}
            line={tabs.find((file) => file.path === path)?.line}
          />
        )
      ) : (
        <>
          {editRepository && page.type === "changes" && page.changes.length > 0 && (
            <Commit page={page} message={message} setMessage={setMessage} busy={busy} run={run} />
          )}
          {manageHost && page.type === "changes" && !page.blocked && page.changes.length > 0 && (
            <div className="ws-bulk">
              {(["stageAll", "unstageAll"] as const).map((type) => {
                const paths = page.changes
                  .filter((item) => (item.revision === "staged") === (type === "unstageAll"))
                  .map((item) => item.path);
                return (
                  paths.length > 0 && (
                    <button
                      className="soft-btn"
                      key={type}
                      disabled={busy}
                      onClick={() => void run({ type, paths })}
                    >
                      {type === "stageAll" ? "Stage all" : "Unstage all"} ({paths.length})
                    </button>
                  )
                );
              })}
            </div>
          )}
          <label className="ws-filter">
            <Search size={14} />
            <input
              dir="auto"
              type="search"
              placeholder={page.type === "files" ? "Filter this folder" : "Filter changes"}
              aria-label="Filter files"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>
          <div className="ws-list" ref={list}>
            {page.type === "files" &&
              entries.map(({ name, directory }) => {
                const file = page.path ? page.path + "/" + name : name;
                const Icon = directory ? Folder : htmlFile.test(name) ? FileCode2 : File;
                return (
                  <button
                    className="ws-row"
                    key={name}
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
                );
              })}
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
            {!entries.length && !rows.length && (
              <p className="ws-message">
                {page.type === "changes" && page.blocked && !page.changes.length
                  ? page.blocked
                  : filter
                    ? "No matching files."
                    : page.type === "changes"
                      ? "No local changes."
                      : "This folder is empty."}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
