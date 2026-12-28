import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { delegationNotice, type Entry } from "./history";
import "./find-in-thread.css";

const rendered = new WeakMap<Entry, string>();

// A first search can include thousands of formatted replies. Keep source
// hits available and yield to typing between short batches of immutable rows.
function useRenderedText(entries: readonly Entry[], open: boolean) {
  const [revision, refresh] = useState(0);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) return;
    const missing = entries.filter(
      (e): e is Extract<Entry, { type: "agent" }> =>
        e.type === "agent" && /[*_~`[<]/.test(e.text) && !rendered.has(e),
    );
    setPending(!!missing.length);
    if (!missing.length) return;
    let timer: number | undefined;
    let cancelled = false;
    void import("./visibleText").then(
      ({ visibleChunks }) => {
        if (cancelled) return;
        function* indexReplies() {
          for (const entry of missing) {
            let text = "";
            for (const chunk of visibleChunks(entry.text)) {
              text += chunk;
              yield;
            }
            rendered.set(entry, text);
          }
        }
        const index = indexReplies();
        function batch() {
          const end = performance.now() + 5;
          while (performance.now() < end) {
            if (index.next().done) {
              setPending(false);
              refresh((n) => n + 1);
              return;
            }
          }
          timer = window.setTimeout(batch);
        }
        timer = window.setTimeout(batch);
      },
      () => {
        if (!cancelled) setPending(false);
      },
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, entries]);
  return { revision, pending };
}

function occurrences(text: string, needle: string) {
  let count = 0;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length))
    count++;
  return count;
}

export function useThreadSearch(entries: readonly Entry[], onClose?: () => void) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const needle = onClose ? query.trim().toLocaleLowerCase() : "";
  const { revision, pending } = useRenderedText(entries, !!onClose);
  const { matches, count } = useMemo(() => {
    const matches: { entry: number; first: number; end: number }[] = [];
    let count = 0;
    if (needle)
      entries.forEach((entry, index) => {
        if (entry.type !== "user" && entry.type !== "agent") return;
        if (delegationNotice(entry)) return;
        const first = count;
        const source = occurrences(entry.text.toLocaleLowerCase(), needle);
        const visible = rendered.get(entry);
        count += visible ? Math.max(source, occurrences(visible, needle)) : source;
        if (count > first) matches.push({ entry: index, first, end: count });
      });
    return { matches, count };
  }, [entries, needle, revision]);
  const index = Math.min(selected, count - 1);

  function move(direction: number) {
    if (count) setSelected((index + direction + count) % count);
  }

  // The viewer can also close search from outside the input, e.g. on reconnect.
  if (!onClose && query) setQuery("");
  const controls = onClose && (
    <search className="thread-find row" aria-label="Search this conversation">
      <Search aria-hidden="true" />
      <input
        dir="auto"
        type="search"
        autoFocus
        aria-label="Find in thread"
        placeholder="Find in thread"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            move(event.shiftKey ? -1 : 1);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      />
      <output>
        {!needle ? "" : count ? `${index + 1} of ${count}` : pending ? "Searching…" : "No matches"}
      </output>
      <button
        className="icon"
        title="Previous match (Shift+Enter)"
        aria-label="Previous match"
        disabled={count < 2}
        onClick={() => move(-1)}
      >
        <ChevronUp />
      </button>
      <button
        className="icon"
        title="Next match (Enter)"
        aria-label="Next match"
        disabled={count < 2}
        onClick={() => move(1)}
      >
        <ChevronDown />
      </button>
      <button
        className="icon"
        title="Close search (Esc)"
        aria-label="Close search"
        onClick={onClose}
      >
        <X />
      </button>
    </search>
  );
  const row = useMemo(() => matches.find((item) => item.end > index), [matches, index]);
  const occurrence = row && index - row.first;
  const total = row && row.end - row.first;
  const hit = useMemo(
    () => (occurrence === undefined || !total ? undefined : { text: needle, occurrence, total }),
    [needle, occurrence, total],
  );
  return {
    controls,
    match: row?.entry,
    needle: hit,
  };
}
