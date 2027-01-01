import { Suspense } from "react";
import { recoverable } from "../host/recovery";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CodeXml, FileCode2, Paperclip, Pencil, Play, Quote, Search, X } from "lucide-react";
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
import { keyLabel } from "../platform/keys";
import { useChats, useChatActions } from "../chat/store";
import { fileSessions, saveFiles } from "./fileTabs";
import { useDiscard } from "../host/editorDrafts";
import { patchRows } from "./diffComments";
import { patchView, type useDiffReview } from "./DiffReview";
import { compactPatch } from "./diffComments";
import { useHost } from "../host/host";
import { errorText, type Workspace } from "./useWorkspacePage";
import type { WorkspacePanelProps } from "./WorkspacePanel";

const DocumentPreview = recoverable(() => import("./DocumentPreview"));
export const htmlFile = /\.html?$/i;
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
    text: string;
    selection: EditorState["selection"];
    focused: boolean;
  }>(undefined);
  useLayoutEffect(() => {
    const initial = Text.of(text.split(/\r?\n/));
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
        patch ? patchView(initial, comment) : lineNumbers(),
        syntaxHighlighting(classHighlighter),
      ],
    });
    editor.current = view;
    if (editable) view.focus();
    const previous = location.current;
    location.current = undefined;
    const restore = previous?.file === filename && !editable ? previous : undefined;
    const top =
      restore?.top ?? (root ? fileSessions(owner).get(root)?.positions.get(filename) : undefined);
    if (restore) {
      // A refresh supplies a whole file, with no edits to map the selection through.
      view.dispatch({
        selection:
          restore.text === text
            ? restore.selection
            : { anchor: Math.min(restore.selection.main.head, initial.length) },
      });
      if (restore.focused) view.focus();
    }
    if (top !== undefined) {
      // CodeMirror adjusts the scroll anchor when it measures the real line height.
      // Apply the saved offset after that first layout.
      view.requestMeasure({
        read: () => top,
        write: (offset) => {
          view.scrollDOM.scrollTo(restore?.left ?? 0, offset);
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
        text,
        selection: view.state.selection,
        focused: view.hasFocus,
      };
      editor.current = null;
      view.destroy();
    };
  }, [filename, line, text, editor, editable, comment, patch, changed, owner, root]);

  return <div className="ws-editor" ref={host} />;
}

// CodeMirror uses one separator. Keep mixed or bare CR endings read-only.
function fileFormat(text: string) {
  if (!text.includes("\r")) return { separator: "\n" };
  if (/\r(?!\n)/.test(text)) return { reason: "Bare CR line endings" };
  if (/(?<!\r)\n/.test(text)) return { reason: "Mixed line endings" };
  return { separator: "\r\n" };
}

function EditDocument({
  root,
  path,
  text: latest,
  separator: latestSeparator,
  reread,
  saved,
  warning,
}: {
  root: string;
  path: string;
  text: string;
  separator?: string;
  reread: () => Promise<string>;
  saved: () => void;
  warning?: string;
}) {
  const host = useHost();
  const editor = useRef<EditorView>(null);
  const [base, setBase] = useState<{ text: string; separator: string }>();
  const open = base !== undefined;
  const text = base?.text ?? latest;
  const stale = open && (text !== latest || !!warning);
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
  const separator = base?.separator ?? latestSeparator;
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
      const format = fileFormat(current);
      if (!format.separator) throw new Error("Read only · " + format.reason);
      setDirty(false);
      setCompare(false);
      setCopyStatus("");
      setReloadId((id) => id + 1);
      setBase({ text: current, separator: format.separator });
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
          setBase({ text: latest, separator });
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

export function useDocument(
  workspace: Workspace,
  { tab, onPreview, onAttach, onRunProject }: WorkspacePanelProps,
  line?: number,
  comment?: ReturnType<typeof useDiffReview>["comment"],
) {
  const {
    page,
    path,
    query,
    patch,
    repository,
    error,
    root,
    choosing,
    setChoosing,
    reload,
    setNotice,
  } = workspace;
  const host = useHost();
  const { editDocument, previewHtml, browseProject } = host.platform.capabilities;
  const fileText =
    editDocument && tab === "files" && page?.type === "document" ? page.text : undefined;
  const format = useMemo(
    () => (fileText === undefined ? undefined : fileFormat(fileText)),
    [fileText],
  );
  const { setDraft } = useChatActions();
  const threadId = useChats((s) => s.selected);
  const editor = useRef<EditorView>(null);
  const [showHeaders, setShowHeaders] = useState(false);
  const folded = useMemo(
    () => (patch && page?.type === "document" ? compactPatch(page.text) : undefined),
    [page, patch],
  );
  const [previewPath, showPreview] = useState("");
  const markdown =
    tab === "files" &&
    page?.type === "document" &&
    /\.m(?:d|arkdown)$/i.test(path) &&
    page.text.length <= 262144;
  const formatted = markdown && previewPath === path;
  const headersLabel = showHeaders ? "Hide Git headers" : "Show Git headers";

  const preview = choosing &&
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
    );
  const tools = (
    <>
      {markdown && (
        <button className="soft-btn" onClick={() => showPreview(formatted ? "" : path)}>
          {formatted ? "View source" : "Preview"}
        </button>
      )}
      {editDocument && tab === "files" && page?.type === "document" && (
        <EditDocument
          separator={format?.separator}
          warning={page.warning || error}
          root={root}
          path={page.path}
          text={page.text}
          reread={() => workspace.reread(page.path)}
          saved={() => {
            reload();
            setNotice({ text: "Saved " + page.path });
          }}
        />
      )}
      {!formatted && page?.type === "document" && (
        <button
          className="ws-action"
          aria-label="Find in file"
          title={"Find in file (" + keyLabel("Ctrl+F") + ")"}
          onClick={() => editor.current && openSearchPanel(editor.current)}
        >
          <Search size={15} />
        </button>
      )}
      {!formatted && page?.type === "document" && !patch && !repository && (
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
    </>
  );
  const view =
    page?.type === "part" ||
    page?.type === "archive" ||
    (page?.type === "document" && formatted) ? (
      <Suspense fallback={<p role="status">Opening…</p>}>
        <DocumentPreview key={JSON.stringify([root, path])} root={root} page={page} />
      </Suspense>
    ) : page?.type === "document" ? (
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
        <>
          {format?.reason && !page.warning && (
            <p role="status" className="ws-message">
              Read only · {format.reason}
            </p>
          )}
          <CodeView
            text={showHeaders ? page.text : (folded ?? page.text)}
            filename={path}
            root={tab === "files" ? root : undefined}
            patch={!!patch}
            comment={comment}
            editor={editor}
            line={line}
          />
        </>
      )
    ) : null;
  function selectedLine() {
    const state = editor.current?.state;
    if (!state || formatted) return;
    const row = state.doc.lineAt(state.selection.main.head);
    if (!patch) return row.number;
    // A deleted line belongs to the old file. Only jump to a live row.
    if (row.text.startsWith("-")) return;
    return patchRows(state.doc.toString()).numbers.get(row.number);
  }
  return { preview, tools, view, selectedLine };
}
