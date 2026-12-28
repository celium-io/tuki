import { useMemo, useState } from "react";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { delegationNotice, type Entry } from "./history";
import "./find-in-thread.css";

const markdown = unified().use(remarkParse).use(remarkGfm);
const rendered = new WeakMap<Entry, string>();
function searchText(entry: Extract<Entry, { type: "agent" | "user" }>, needle: string) {
  const raw = entry.text.toLocaleLowerCase();
  if (entry.type === "user" || !/[*_~`[]/.test(raw)) return raw;
  let visible = rendered.get(entry);
  if (visible === undefined) {
    visible = markdown
      .parse(entry.text)
      .children.map((node) => toString(node, { includeHtml: false }))
      .join("\n")
      .toLocaleLowerCase();
    rendered.set(entry, visible);
  }
  // Keep source-only hits such as link destinations searchable.
  return visible.includes(needle) &&
    (!raw.includes(needle) || visible.split(needle).length > raw.split(needle).length)
    ? visible
    : raw;
}

export function useThreadSearch(entries: readonly Entry[], onClose?: () => void) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const needle = onClose ? query.trim().toLocaleLowerCase() : "";
  const { matches, count } = useMemo(() => {
    const matches: { entry: number; first: number; end: number }[] = [];
    let count = 0;
    if (needle)
      entries.forEach((entry, index) => {
        if (entry.type !== "user" && entry.type !== "agent") return;
        if (delegationNotice(entry)) return;
        const text = searchText(entry, needle);
        const first = count;
        for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length))
          count++;
        if (count > first) matches.push({ entry: index, first, end: count });
      });
    return { matches, count };
  }, [entries, needle]);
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
      <output>{!needle ? "" : count ? `${index + 1} of ${count}` : "No matches"}</output>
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
