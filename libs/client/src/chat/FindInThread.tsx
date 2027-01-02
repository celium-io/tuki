import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { delegationNotice, promptSearchText, type Entry } from "./history";
import { steps } from "./planComments";
import stripAnsi from "strip-ansi";
import { threadMatches, type ReplyIndex } from "./threadMatches";
import "./find-in-thread.css";

const rendered = new WeakMap<Entry, ReplyIndex>();

// Use only fields available in the transcript. In particular, never search
// internal wake prompts, extension metadata or embedded visual source.
function searchText(entry: Entry) {
  switch (entry.type) {
    case "user":
      return delegationNotice(entry) ? undefined : promptSearchText(entry);
    case "agent":
    case "thought":
      return entry.text;
    case "work": {
      const text =
        entry.terminalId && entry.text === "Terminal " + entry.terminalId ? "" : entry.text;
      return [entry.title, entry.declinedPlan, stripAnsi(text ?? "")].filter(Boolean).join("\n");
    }
    case "tool":
      return [entry.title, stripAnsi(entry.detail ?? "")].join("\n");
    case "plan":
    case "activity":
      if (entry.type === "activity" && (!entry.planEntries?.length || entry.owner))
        return [entry.title, entry.text].join("\n");
      return steps(entry)
        .map((step) => step.content)
        .join("\n");
    case "subagent":
      return [
        entry.title,
        entry.description,
        entry.transcript,
        ...(entry.messages ?? []).map((item) => item.text),
      ]
        .filter(Boolean)
        .join("\n");
  }
}

// Parse each reply as one Markdown document off the UI thread. Finish the
// current batch even if streaming replaces the last entry in the meantime.
function useRenderedText(entries: readonly Entry[], open: boolean) {
  const [revision, refresh] = useState(0);
  const [pending, setPending] = useState(false);
  const worker = useRef<Worker | undefined>(undefined);
  useEffect(() => {
    if (!open) return;
    return () => {
      worker.current?.terminate();
      worker.current = undefined;
    };
  }, [open]);

  useEffect(() => {
    if (!open || worker.current?.onmessage) return;
    const missing = entries.filter(
      (e): e is Extract<Entry, { type: "agent" }> =>
        e.type === "agent" && /[*_~`[<&]/.test(e.text) && !rendered.has(e),
    );
    setPending(!!missing.length);
    if (!missing.length) return;
    function failed() {
      worker.current?.terminate();
      worker.current = undefined;
      setPending(false);
    }
    try {
      const index = (worker.current ??= new Worker(new URL("./search.worker.ts", import.meta.url), {
        type: "module",
      }));
      index.onmessage = ({ data }: { data: ReplyIndex[] }) => {
        index.onmessage = null;
        data.forEach((text, i) => rendered.set(missing[i]!, text));
        refresh((n) => n + 1);
      };
      index.onerror = failed;
      index.postMessage(missing.map((entry) => entry.text));
    } catch {
      failed();
    }
  }, [open, entries, revision]);
  return { revision, pending };
}

export function useThreadSearch(entries: readonly Entry[], onClose?: () => void) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const needle = onClose ? query.trim().toLocaleLowerCase() : "";
  const { revision, pending } = useRenderedText(entries, !!onClose);
  const { matches, count } = useMemo(() => {
    const matches: { entry: number; first: number; end: number; hidden?: number[] }[] = [];
    let count = 0;
    if (needle)
      entries.forEach((entry, index) => {
        const text = searchText(entry);
        if (!text) return;
        const first = count;
        const { total, hidden } = threadMatches(text, needle, rendered.get(entry));
        count += total;
        if (total) matches.push({ entry: index, first, end: count, hidden });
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
  const hit = useMemo(() => {
    if (!row) return;
    const occurrence = index - row.first;
    const visible = row.end - row.first - (row.hidden?.length ?? 0);
    const raw = occurrence >= visible ? row.hidden?.[occurrence - visible] : undefined;
    const entry = entries[row.entry]!;
    const detail = entry.type === "user" || entry.type === "agent" ? undefined : searchText(entry);
    return { text: needle, occurrence: raw ?? occurrence, source: raw !== undefined, detail };
  }, [row, index, needle, entries]);
  return {
    controls,
    match: row?.entry,
    needle: hit,
  };
}
