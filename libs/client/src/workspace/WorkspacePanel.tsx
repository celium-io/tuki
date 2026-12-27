import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  File,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  Paperclip,
  Pencil,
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
import type { GitAction, WorkspacePage, WorkspaceQuery } from "../platform/workspace";
import { Commit, StageButton } from "./SourceControl";
import { CodeCheckpoints } from "./CodeCheckpoints";
import { Repository } from "./Repository";
import { Github } from "./Github";
import { useChats, useChatActions } from "../chat/store";
import { usePreferences } from "../preferences/store";
import type { RepositoryTarget } from "@tuki/protocol";
import { closeFile, fileLocation, fileSessions, openFile } from "./fileTabs";
import { patchView, useDiffReview } from "./DiffReview";
import { reviewOrder, type Diff } from "./diffProgress";
import { useDiffProgress } from "./useDiffProgress";
import type { ChangedLine } from "./diffComments";
import { editorDrafts, useDiscard } from "../host/editorDrafts";
import { useHost } from "../host/host";

export interface WorkspacePanelProps {
  root: string;
  tab: "files" | "changes";
  initialPath?: string;
  onPreview?: (html: string, title: string) => void;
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
  line,
  editor,
  editable = false,
  changed,
  patch = false,
  comment,
}: {
  text: string;
  filename: string;
  line?: number;
  editor: RefObject<EditorView | null>;
  editable?: boolean;
  changed?: (dirty: boolean) => void;
  patch?: boolean;
  comment?: (line: ChangedLine) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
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
    if (line && line <= view.state.doc.lines) {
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
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [filename, line, text, editor, editable, comment, patch, changed]);

  return <div className="ws-editor" ref={host} />;
}

function EditDocument({
  root,
  path,
  text,
  saved,
}: {
  root: string;
  path: string;
  text: string;
  saved: () => void;
}) {
  const host = useHost();
  const editor = useRef<EditorView>(null);
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const guard = useDiscard(open && dirty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const separator = useMemo(() => {
    // CodeMirror uses one separator. Keep mixed or bare CR endings read-only.
    if (!text.includes("\r")) return "\n";
    return /\r(?!\n)|(?<!\r)\n/.test(text) ? undefined : "\r\n";
  }, [text]);
  if (!separator) return null;
  async function save() {
    if (!editor.current || saving) return;
    const doc = editor.current.state.doc;
    const next = doc.sliceString(0, doc.length, separator);
    if (next === text) return setOpen(false);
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
      saved();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (saving) return;
        setError("");
        if (value) setOpen(true);
        else
          guard.confirm(() => {
            setDirty(false);
            setOpen(false);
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
          <div className="ws-edit-body" inert={saving}>
            <CodeView text={text} filename={path} editor={editor} editable changed={setDirty} />
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="row">
            <Dialog.Close className="soft-btn" disabled={saving}>
              Cancel
            </Dialog.Close>
            <button className="primary-btn" disabled={saving} onClick={() => void save()}>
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
          : undefined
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

const useCommitDraft = editorDrafts<string>();
function WorkspaceContents({
  repository,
  picker,
  root,
  tab,
  initialPath,
  onAttach,
  onPreview,
}: WorkspacePanelProps & { repository?: RepositoryTarget; picker: React.ReactNode }) {
  const host = useHost();
  const { setDraft } = useChatActions();
  const { editRepository, browseProject, editDocument, manageHost, previewHtml } =
    host.platform.capabilities;
  const threadId = useChats((s) => s.selected);
  const saved = tab === "files" ? fileSessions(host).get(root) : undefined;
  const target = initialPath ? fileLocation(initialPath) : undefined;
  const [tabs, setTabs] = useState(saved?.tabs ?? []);
  const [folder, setFolder] = useState(saved?.folder);
  const [query, setQuery] = useState<WorkspaceQuery>(() => {
    if (tab === "changes") return { type: "changes" };
    const path = target?.path ?? saved?.active;
    return path ? { type: "document", path } : { type: "files", path: folder ?? "" };
  });
  const [page, setPage] = useState<WorkspacePage>();
  const [reviewFiles, setReviewFiles] = useState<Diff[]>([]);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState(saved?.filter ?? "");
  const [message = "", writeMessage] = useCommitDraft(
    JSON.stringify([threadId, root, repository?.id]),
  );
  const setMessage = (text: string) => writeMessage(text || undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const editor = useRef<EditorView>(null);
  useEffect(() => {
    let current = true;
    void host.platform.workspace
      .query(root, query, repository)
      .then((result) => {
        if (!current) return;
        setPage(result);
        if (result.type === "changes") setReviewFiles(reviewOrder(result.changes));
        if (tab !== "files") return;
        if (result.type === "files") setFolder(result.path);
        if (result.type === "document" && query.type === "document") {
          const line = query.path === target?.path ? target.line : undefined;
          setTabs((previous) => openFile(previous, result.path, line));
          setFolder((previous) => previous ?? result.path.split("/").slice(0, -1).join("/"));
        }
      })
      .catch((reason: unknown) => {
        if (current) setError(errorText(reason));
      });
    return () => {
      current = false;
    };
  }, [root, query, tab, target?.path, target?.line, repository]);

  const active =
    query.type === "document" ? (page?.type === "document" ? page.path : query.path) : undefined;
  const selected = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tab !== "files" || folder === undefined) return;
    fileSessions(host).set(root, {
      folder,
      tabs,
      filter,
      active: tabs.find((item) => item.path === active)?.path,
    });
  }, [tab, root, folder, tabs, filter, active]);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, tabs]);

  function navigate(next: WorkspaceQuery) {
    setNotice(undefined);
    if (tab === "changes" || (next.type === "files" && next.path !== folder)) setFilter("");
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
      await host.platform.workspace.git(root, action, repository);
      navigate({ type: "changes" });
      if (action.type === "commit") {
        writeMessage(undefined, message);
        setNotice({ text: "Created local commit." });
      } else {
        setNotice({
          text: (action.type === "stage" ? "Staged " : "Unstaged ") + action.path,
        });
      }
    } catch (reason) {
      setNotice({ text: errorText(reason), error: true });
    } finally {
      setBusy(false);
    }
  }

  const path = page && "path" in page ? page.path : "path" in query ? query.path : "";
  const title = path || root.split(/[/\\]/).at(-1) || root;
  const revision = query.type === "document" ? query.revision : undefined;
  const patch = revision === "staged" || revision === "working";
  const progress = useDiffProgress(root, repository, reviewFiles, page, revision, busy, (file) =>
    navigate({ type: "document", path: file.path, revision: file.revision }),
  );
  const review = useDiffReview(threadId, root, repository, path, patch ? revision : undefined, () =>
    setNotice({ text: "Added comments to your draft. Review the message before sending." }),
  );
  const matches = (name: string) => name.toLowerCase().includes(filter.trim().toLowerCase());
  const entries = page?.type === "files" ? page.entries.filter((entry) => matches(entry.name)) : [];
  const changes =
    page?.type === "changes" ? page.changes.filter((entry) => matches(entry.path)) : [];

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
        <span className="ws-ellipsis ws-title" title={path || root}>
          {revision && labels[revision] + " / "}
          {page?.type === "changes" ? page.branch : title}
        </span>
        {editRepository && revision && page?.type === "document" && (!patch || page.text) && (
          <StageButton path={path} revision={revision} run={run} busy={busy} />
        )}
        {editDocument && tab === "files" && page?.type === "document" && (
          <EditDocument
            root={root}
            path={page.path}
            text={page.text}
            saved={() => {
              navigate({ ...query });
              setNotice({ text: "Saved " + page.path });
            }}
          />
        )}
        {page?.type === "document" && (
          <button
            className="ws-action"
            aria-label="Find in file"
            title="Find in file (Ctrl+F)"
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
                aria-label="Preview HTML"
                title="Preview HTML"
                onClick={() => onPreview(page.text, path.split("/").at(-1) ?? path)}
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
        {manageHost && !repository && query.type === "changes" && (
          <CodeCheckpoints
            key={JSON.stringify([threadId, root])}
            threadId={threadId}
            root={root}
            disabled={busy || !!error}
            restored={(path) => {
              navigate({ type: "changes" });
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
        {manageHost && query.type === "changes" && (
          <Repository
            target={repository}
            key={root}
            root={root}
            busy={busy || (!page && !error)}
            cloneOnly={!!error}
            changed={(text) => {
              navigate({ type: "changes" });
              setNotice({ text });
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
            navigate({ ...query });
          }}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {progress.controls}
      {tab === "changes" && review.controls}
      {notice && (
        <div className="ws-feedback" role={notice.error ? "alert" : "status"}>
          {notice.text}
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
        patch && !page.text ? (
          <p className="ws-message">No differences left in this file.</p>
        ) : (
          <CodeView
            text={page.text}
            filename={path}
            patch={patch}
            comment={review.comment}
            editor={editor}
            line={tabs.find((file) => file.path === path)?.line}
          />
        )
      ) : (
        <>
          {editRepository && page.type === "changes" && (
            <Commit page={page} message={message} setMessage={setMessage} busy={busy} run={run} />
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
          <div className="ws-list">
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
            {page.type === "changes" &&
              (["working", "staged", "untracked"] as const).map((group) => {
                const files = changes.filter((change) => change.revision === group);
                return (
                  files.length > 0 && (
                    <div key={group}>
                      <h3>
                        {labels[group]} <span>{files.length}</span>
                      </h3>
                      {files.map((change) => (
                        <div className="ws-change" key={change.path}>
                          <button
                            disabled={busy || (!browseProject && group === "untracked")}
                            className="ws-row"
                            title={change.path}
                            onClick={() =>
                              navigate({
                                type: "document",
                                path: change.path,
                                revision: change.revision,
                              })
                            }
                          >
                            <span className="ws-status" data-status={change.status}>
                              {change.status}
                            </span>
                            <span className="ws-ellipsis">{change.path}</span>
                            {progress.viewed(change) && (
                              <Check size={14} role="img" aria-label="Viewed" />
                            )}
                          </button>
                          {editRepository && change.status !== "U" && (
                            <StageButton {...change} run={run} busy={busy} />
                          )}
                        </div>
                      ))}
                    </div>
                  )
                );
              })}
            {!entries.length && !changes.length && (
              <p className="ws-message">
                {filter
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
