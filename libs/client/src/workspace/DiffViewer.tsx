import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import type { RepositoryTarget } from "@tuki/protocol";
import { ChevronDown, ChevronRight, MessagesSquare } from "lucide-react";
import {
  type Cell,
  type DiffSource,
  type ParsedPatch,
  type Row,
  displayRows,
  fileKey,
  parsePatch,
} from "./diffRows";
import { type ChangedLine, lineLabel } from "./diffComments";
import { useAgentReview } from "./useAgentReview";
import "./diffViewer.css";

type Loaded = { patch: ParsedPatch; version?: string; error?: string };
type Item = { file: DiffSource; key: string; row?: Row; header: number };
type Props = {
  title?: string;
  files: DiffSource[];
  allFiles?: readonly Pick<DiffSource, "path" | "revision">[];
  scope: string;
  turnId?: string;
  root: string;
  target?: RepositoryTarget;
  comment?: (file: DiffSource, line: ChangedLine) => void;
  comments?: (file: DiffSource, line: ChangedLine) => number;
  label?: (file: DiffSource, line: ChangedLine) => string;
  viewed?: (file: DiffSource, version?: string) => ReactNode;
  close?: () => void;
};

export function DiffViewer({
  title = "All changes",
  files,
  allFiles = files,
  scope,
  turnId,
  root,
  target,
  comment,
  comments,
  label,
  viewed,
  close,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(new Map<string, Loaded>());
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [split, setSplit] = useState(() => {
    try {
      return localStorage.getItem("tuki.diff.layout") === "split";
    } catch {
      return false;
    }
  });
  const [wrap, setWrap] = useState(true);
  const [hideSpace, setHideSpace] = useState(false);
  const [list, setList] = useState(false);
  const [search, setSearch] = useState("");
  const [revision, refresh] = useState(0);
  const pending = useRef(new Set<string>());
  const jumpTarget = useRef<string | null>(null);
  const generation = useRef(0);
  useLayoutEffect(() => {
    pending.current.clear();
    setLoaded(new Map());
    return () => {
      generation.current++;
    };
  }, [files, revision]);

  const rows = useMemo(() => {
    const items: Item[] = [];
    const headers = new Map<string, number>();
    let width = 0;
    for (const file of files) {
      const key = fileKey(file);
      const header = items.length;
      headers.set(key, header);
      items.push({ file, key, header });
      if (collapsed.has(key)) continue;
      const data = loaded.get(key);
      if (!data) continue;
      for (const row of displayRows(data.patch.cells, split, hideSpace)) {
        items.push({ file, key: key + "/" + row.key, row, header });
        if (!wrap) width = Math.max(width, row.left?.text.length ?? 0, row.right?.text.length ?? 0);
      }
    }
    return { items, headers, width };
  }, [files, loaded, collapsed, split, hideSpace, wrap]);

  const virtual = useVirtualizer({
    count: rows.items.length,
    getItemKey: useCallback((i: number) => rows.items[i]!.key, [rows]),
    getScrollElement: () => scroll.current,
    estimateSize: (i) => (rows.items[i]!.row ? 23 : 36),
    overscan: 12,
    rangeExtractor: (range) => {
      const visible = defaultRangeExtractor(range);
      const header = rows.items[range.startIndex]?.header;
      if (header !== undefined && header < visible[0]!) visible.unshift(header);
      return visible;
    },
  });
  const visible = virtual.getVirtualItems();
  const active = rows.items[virtual.range?.startIndex ?? 0]?.header;
  useLayoutEffect(() => {
    const key = jumpTarget.current;
    if (key === null) return;
    const index = rows.headers.get(key);
    if (index !== undefined) virtual.scrollToIndex(index, { align: "start" });
  }, [rows, virtual]);
  function releaseJump() {
    jumpTarget.current = null;
  }
  const anchor = useRef<{ file: string; line?: number; offset: number } | null>(null);
  function remember() {
    releaseJump();
    const top = scroll.current?.scrollTop ?? 0;
    const item = visible.find((v) => v.end > top + 36);
    if (!item) return;
    const entry = rows.items[item.index]!;
    anchor.current = {
      file: fileKey(entry.file),
      line: entry.row?.left?.change?.row ?? entry.row?.right?.change?.row,
      offset: item.start - top,
    };
  }
  useLayoutEffect(() => {
    const saved = anchor.current;
    // Keep measured heights for context rows. Their width can stay unchanged
    // across a split, so ResizeObserver won't report those rows a second time.
    if (!saved) return;
    anchor.current = null;
    const header = rows.headers.get(saved.file);
    if (header === undefined) return;
    const index =
      saved.line === undefined
        ? header
        : rows.items.findIndex(
            (item) =>
              item.header === header &&
              (item.row?.left?.change?.row === saved.line ||
                item.row?.right?.change?.row === saved.line),
          );
    const offset = virtual.getOffsetForIndex(index < 0 ? header : index, "start");
    if (offset) virtual.scrollToOffset(Math.max(0, offset[0] - saved.offset));
  }, [split, wrap, hideSpace, collapsed, virtual, rows]);
  useEffect(() => {
    const epoch = generation.current;
    const wanted = jumpTarget.current;
    const indexes = visible.map((v) => v.index);
    if (wanted && rows.headers.has(wanted)) indexes.unshift(rows.headers.get(wanted)!);
    for (const index of indexes) {
      if (pending.current.size >= 3) break;
      const entry = rows.items[index];
      if (
        !entry ||
        entry.row ||
        collapsed.has(entry.key) ||
        pending.current.has(entry.key) ||
        loaded.has(entry.key)
      )
        continue;
      pending.current.add(entry.key);
      const finish = (data: Loaded) => {
        if (epoch !== generation.current) return;
        pending.current.delete(entry.key);
        setLoaded((old) => new Map(old).set(entry.key, data));
      };
      void entry.file.load().then(
        ({ patch, version }) => finish({ patch: parsePatch(patch), version }),
        () =>
          finish({
            patch: parsePatch(""),
            error: "Comparison unavailable. Refresh or open the file separately.",
          }),
      );
    }
  }, [visible, rows, loaded, collapsed]);
  const review = useAgentReview(
    files,
    allFiles,
    loaded,
    scope,
    root,
    target,
    () => refresh((n) => n + 1),
    turnId,
  );
  function toggle(key: string) {
    remember();
    setCollapsed((old) => {
      const next = new Set(old);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
  function jump(file: DiffSource) {
    const key = fileKey(file);
    jumpTarget.current = key;
    setList(false);
    if (collapsed.has(key)) {
      const next = new Set(collapsed);
      next.delete(key);
      setCollapsed(next);
    }
    virtual.scrollToIndex(rows.headers.get(key)!, { align: "start" });
    scroll.current?.focus({ preventScroll: true });
  }
  function cell(file: DiffSource, cell?: Cell) {
    if (!cell) return <span aria-hidden="true" />;
    const line = cell.change;
    const count = line && comments?.(file, line);
    return (
      <div className="dv-cell" data-change={line?.text[0]}>
        {line && review.selector(file, line)}
        <span className="dv-number">{cell.number}</span>
        {line && comment && file.revision !== "untracked" && (
          <button
            className="dv-comment"
            aria-label={label?.(file, line) ?? "Comment on " + lineLabel(line)}
            aria-description={count ? (count === 1 ? "1 comment" : count + " comments") : undefined}
            onClick={() => comment(file, line)}
          >
            {count || <MessagesSquare size={13} />}
          </button>
        )}
        <code data-sign={line?.text[0]}>
          {cell.text}
          {cell.noNewline && <small className="dv-ending">No final newline</small>}
        </code>
      </div>
    );
  }
  return (
    <section className="diff-viewer" aria-label={title}>
      <div className="dv-tools">
        {close && <button onClick={close}>Back to changes</button>}
        <button aria-expanded={list} onClick={() => setList(!list)}>
          Files ({files.length})
        </button>
        <button
          aria-pressed={split}
          onClick={() => {
            remember();
            setSplit(!split);
            try {
              localStorage.setItem("tuki.diff.layout", split ? "unified" : "split");
            } catch {
              /* Session only. */
            }
          }}
        >
          Split
        </button>
        <button
          aria-pressed={wrap}
          onClick={() => {
            remember();
            setWrap(!wrap);
          }}
        >
          Wrap
        </button>
        <button
          aria-pressed={hideSpace}
          onClick={() => {
            remember();
            setHideSpace(!hideSpace);
          }}
        >
          Hide whitespace
        </button>
        <button
          onClick={() => {
            releaseJump();
            setCollapsed(collapsed.size === files.length ? new Set() : new Set(files.map(fileKey)));
          }}
        >
          {collapsed.size === files.length ? "Expand all" : "Collapse all"}
        </button>
        {review.trigger}
      </div>
      {list && (
        <div className="dv-files">
          <input
            aria-label="Find changed file"
            placeholder="Find changed file"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {files
            .filter((f) => f.path.toLowerCase().includes(search.toLowerCase()))
            .map((file) => {
              const key = fileKey(file);
              const data = loaded.get(key);
              return (
                <button
                  key={key}
                  aria-current={rows.headers.get(key) === active}
                  onClick={() => jump(file)}
                >
                  <bdi>{file.path}</bdi> · {file.revision}{" "}
                  {data && " · " + data.patch.changes.length + " changes"} {review.count(key)}
                </button>
              );
            })}
        </div>
      )}
      {review.panel}
      <div
        className="dv-scroll"
        ref={scroll}
        role="region"
        tabIndex={0}
        aria-label="Changed lines"
        onWheel={releaseJump}
        onPointerDown={releaseJump}
        onKeyDown={releaseJump}
      >
        <div
          className="dv-content"
          data-wrap={wrap}
          style={{
            height: virtual.getTotalSize(),
            minWidth: wrap ? undefined : (rows.width + 16) * (split ? 2 : 1) + "ch",
          }}
        >
          {visible.map((v) => {
            const { file, key, row } = rows.items[v.index]!;
            const data = loaded.get(fileKey(file));
            const sticky = active === v.index;
            const folded = collapsed.has(key);
            return (
              <div
                key={key}
                data-index={v.index}
                ref={virtual.measureElement}
                className={sticky ? "dv-sticky" : "dv-item"}
                style={sticky ? undefined : { transform: "translateY(" + v.start + "px)" }}
              >
                {!row ? (
                  <>
                    <div className="dv-header">
                      <button aria-expanded={!folded} onClick={() => toggle(key)}>
                        {folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                        <bdi>{file.path}</bdi>
                        <small>{file.revision}</small>
                      </button>
                      {review.count(key)}
                      {viewed?.(file, data?.version)}
                    </div>
                    {!folded && (!data || data.error || !data.patch.cells.length) && (
                      <div className="ws-message">
                        {!data ? "Loading diff…" : (data.error ?? "No text changes.")}
                      </div>
                    )}
                  </>
                ) : row.hidden ? (
                  <button
                    className="dv-hidden"
                    onClick={() => {
                      remember();
                      setHideSpace(false);
                    }}
                  >
                    Show {row.hidden} whitespace-only changes
                  </button>
                ) : (
                  <>
                    <div
                      className="dv-line"
                      data-split={split && !!(row.left?.change || row.right)}
                    >
                      {cell(file, row.left)}
                      {split && (row.left?.change || row.right) && cell(file, row.right)}
                    </div>
                    {review.annotations(file, row)}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
