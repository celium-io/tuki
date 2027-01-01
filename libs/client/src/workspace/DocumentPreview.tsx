import { Suspense, useEffect, useRef, useState } from "react";
import type { WorkspacePage } from "@tuki/protocol";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import { useHost } from "../host/host";
import { recoverable } from "../host/recovery";
import { readParts, type Part } from "./parts";
import { Csv, Grid } from "./Grid";
import { AreaSelection } from "../media/AreaSelection";
import { Media } from "../media/Media";
import "./preview.css";

const Pdf = recoverable(() => import("../browser/PdfPage"));
type Archive = Extract<WorkspacePage, { type: "archive" }>;

function Binary({
  root,
  first,
  choose,
}: {
  root: string;
  first: Part;
  choose: (text: string) => void;
}) {
  const host = useHost();
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer>>();
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [abort] = useState(() => new AbortController());
  const ext = first.path.split(".").at(-1)!.toLowerCase();
  useEffect(() => {
    if (ext === "pdf") return;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, abort.signal]);
    void readParts(host, root, first, signal, setProgress)
      .then(setBytes)
      .catch((reason) => {
        if (!request.signal.aborted)
          setError(abort.signal.aborted ? "Preview canceled." : reason.message);
      });
    return () => request.abort();
  }, [host, root, first, abort, ext]);
  if (ext === "pdf") return <Pdf source={{ root, first }} choose={choose} />;
  if (error) return <p role="alert">{error}</p>;
  if (!bytes)
    return (
      <div className="preview-tools">
        <span role="status">Opening… {progress}%</span>
        <button className="soft-btn" onClick={() => abort.abort()}>
          Cancel
        </button>
      </div>
    );
  if (ext === "csv") return <Csv bytes={bytes} choose={choose} />;
  return <LocalMedia bytes={bytes} name={first.path} choose={choose} />;
}

function LocalMedia({
  bytes,
  name,
  choose,
}: {
  bytes: Uint8Array<ArrayBuffer>;
  name: string;
  choose: (text: string) => void;
}) {
  const [file, setFile] = useState<{ name: string; mimeType: string; blob: Blob; url: string }>();
  useEffect(() => {
    const ext = name.split(".").at(-1)!.toLowerCase();
    const mimeType =
      ext === "webm" || ext === "mp4" ? "video/" + ext : "image/" + (ext === "jpg" ? "jpeg" : ext);
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    setFile({ name, mimeType, blob, url });
    return () => URL.revokeObjectURL(url);
  }, [bytes, name]);
  const [mark, setMark] = useState(false);
  if (!file) return null;
  if (!file.mimeType.startsWith("image/")) return <Media file={file} alt={name} />;
  return (
    <div className="preview-picture">
      <button className="soft-btn" aria-pressed={mark} onClick={() => setMark(!mark)}>
        {mark ? "Cancel selection" : "Select area"}
      </button>
      {mark ? (
        <div className="selection-surface">
          <img alt={name} draggable={false} src={file.url} />
          <AreaSelection
            label="Image"
            choose={(value) => {
              choose(value);
              setMark(false);
            }}
          />
        </div>
      ) : (
        <Media file={file} alt={name} />
      )}
    </div>
  );
}

const paragraphsPerPage = 250;

function Package({ page, choose }: { page: Archive; choose: (text: string) => void }) {
  const [index, setIndex] = useState(0);
  const [start, setStart] = useState(0);
  const section = page.sections[index];
  if (!section)
    return (
      <Grid
        label="ZIP contents"
        count={page.entries.length}
        row={(i) => page.entries[i]?.map(String)}
        choose={choose}
      />
    );
  const [label, rows] = section;
  const sheet = label.startsWith("Sheet");
  return (
    <>
      <div className="preview-tools">
        <select
          value={index}
          aria-label="Document section"
          onChange={(e) => {
            setIndex(Number(e.target.value));
            setStart(0);
          }}
        >
          {page.sections.map(([name], i) => (
            <option key={i} value={i}>
              {name}
            </option>
          ))}
        </select>
        {!sheet && rows.length > paragraphsPerPage && (
          <select
            aria-label="Paragraphs"
            value={start}
            onChange={(e) => setStart(Number(e.target.value))}
          >
            {Array.from({ length: Math.ceil(rows.length / paragraphsPerPage) }, (_, i) => {
              const offset = i * paragraphsPerPage;
              return (
                <option key={offset} value={offset}>
                  Paragraphs {offset + 1}–{Math.min(offset + paragraphsPerPage, rows.length)}
                </option>
              );
            })}
          </select>
        )}
        Read-only preview · Text and cached values
      </div>
      {sheet ? (
        <Grid key={index} label={label} count={rows.length} row={(i) => rows[i]} choose={choose} />
      ) : (
        <div className="preview-prose" key={index + ":" + start}>
          {rows.slice(start, start + paragraphsPerPage).map((cells, i) => (
            <p key={i}>{cells.join(" · ")}</p>
          ))}
        </div>
      )}
    </>
  );
}

export function MarkdownPreview({ text }: { text: string }) {
  return (
    <div className="preview-prose prose">
      <Markdown
        skipHtml
        remarkPlugins={[gfm]}
        allowedElements={[
          "p",
          "h1",
          "h2",
          "h3",
          "h4",
          "h5",
          "h6",
          "table",
          "thead",
          "tbody",
          "tr",
          "th",
          "td",
          "blockquote",
          "pre",
          "code",
          "ul",
          "ol",
          "li",
          "strong",
          "em",
          "del",
          "hr",
          "br",
        ]}
        unwrapDisallowed
      >
        {text}
      </Markdown>
    </div>
  );
}

export default function DocumentPreview({
  root,
  page,
}: {
  root: string;
  page: Part | Archive | Extract<WorkspacePage, { type: "document" }>;
}) {
  const host = useHost();
  const [threadId] = useState(() => host.chats.getState().selected);
  const [selection, setSelection] = useState("");
  const revision = page.type === "document" ? page.text : page.version;
  const [version, setVersion] = useState(revision);
  const receipt = useRef<{ id: string; revision: number; feedback: string } | undefined>(undefined);
  const [note, setNote] = useState("");
  const [notice, setNotice] = useState("");
  const view = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  function choose(text: string) {
    if (pending) return;
    setSelection(text);
    setVersion(revision);
    setNotice("");
    receipt.current = undefined;
  }
  async function append() {
    if (version !== revision) {
      setNotice("The document changed. Review your selection again.");
      return;
    }
    setPending(true);
    try {
      const current = await host.platform.workspace.query(
        root,
        page.type === "part"
          ? { type: "part", path: page.path, offset: 0, version: page.version }
          : { type: page.type, path: page.path },
      );
      if (!view.current) return;
      const state = host.chats.getState();
      const thread = state.threads[threadId];
      if (
        state.selected !== threadId ||
        thread?.workspace !== root ||
        current.type !== page.type ||
        (page.type === "document"
          ? current.type !== "document" || current.text !== page.text
          : !("version" in current) || page.version !== current.version)
      )
        throw Error("The document or conversation changed. Review your selection again.");
      const feedback = page.path + "\n> " + selection.replaceAll("\n", "\n> ") + "\n" + note.trim();
      if (new TextEncoder().encode(feedback).length > 32000)
        throw Error("Shorten the comment or selection.");
      // The existing review receipt makes a retry after a lost response idempotent.
      if (receipt.current?.feedback !== feedback) {
        receipt.current = { id: crypto.randomUUID(), revision: thread.diffRevision ?? 0, feedback };
      }
      await host.platform.remote.request({
        type: "thread",
        threadId,
        handoffPosition: thread.handoffPosition,
        action: {
          type: "appendDiffComments",
          draft: thread.draft,
          feedback: { comments: [receipt.current] },
        },
      });
      setSelection("");
      receipt.current = undefined;
      setNote("");
      setNotice("Added to draft.");
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "Could not add the comment.");
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="document-preview" ref={view}>
      <Suspense fallback={<p role="status">Opening…</p>}>
        {page.type === "part" ? (
          <Binary key={page.version} first={page} root={root} choose={choose} />
        ) : page.type === "archive" ? (
          <Package key={page.version} page={page} choose={choose} />
        ) : (
          <MarkdownPreview text={page.text} />
        )}
      </Suspense>
      <div className="preview-tools">
        <button
          className="soft-btn"
          disabled={pending}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const selected = window.getSelection();
            if (
              selected &&
              !selected.isCollapsed &&
              view.current?.contains(selected.anchorNode) &&
              view.current.contains(selected.focusNode)
            ) {
              choose(selected.toString());
              setNotice("");
            } else setNotice("Select document text or a cell first.");
          }}
        >
          Comment on selection
        </button>
        {notice && <span role="status">{notice}</span>}
      </div>
      {selection && (
        <div className="preview-comment">
          <blockquote>{selection}</blockquote>
          <textarea
            aria-label="Document comment"
            value={note}
            disabled={pending}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            className="soft-btn"
            disabled={pending || !note.trim()}
            onClick={() => void append()}
          >
            Add to draft
          </button>
          <button
            className="soft-btn"
            disabled={pending}
            onClick={() => {
              choose("");
              setNote("");
            }}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
