import { useState } from "react";
import { useProviderName } from "../agents/agents";
import { threadUpdated, type Thread } from "./history";

const title = (thread: Thread) => thread.title.trim() || "Untitled thread";

export function useDestination(threads: Thread[], onSelect?: () => void) {
  const [choice, choose] = useState<Thread>();
  const [stale, setStale] = useState(false);
  const selected =
    choice &&
    threads.find(
      (item) =>
        item.id === choice.id &&
        item.workspace === choice.workspace &&
        item.title === choice.title &&
        item.provider === choice.provider &&
        item.handoffPosition === choice.handoffPosition,
    );
  if (choice && !selected) {
    choose(undefined);
    setStale(true);
  }
  function select(item?: Thread) {
    onSelect?.();
    choose(item);
    setStale(false);
  }
  function start(currentId: string) {
    const current = threads.find((item) => item.id === currentId);
    select(
      current && !threads.some((item) => item !== current && title(item) === title(current))
        ? current
        : threads.length === 1
          ? threads[0]
          : undefined,
    );
  }
  return { threads, selected, stale, select, start };
}

function destinationNames(threads: Thread[]) {
  const names = new Map<string, number>();
  const prefixes = new Set<string>();
  const collisions = new Set<string>();
  for (const item of threads) {
    names.set(title(item), (names.get(title(item)) ?? 0) + 1);
    const key = item.id.slice(0, 8);
    if (prefixes.has(key)) collisions.add(key);
    prefixes.add(key);
  }
  const duplicate = (item: Thread) => names.get(title(item))! > 1;
  function shortId(item: Thread) {
    const key = item.id.slice(0, 8);
    return "#" + (collisions.has(key) ? item.id : key);
  }
  return { duplicate, shortId };
}

export function destinationName(threads: Thread[], target: Thread) {
  const { duplicate, shortId } = destinationNames(threads);
  return duplicate(target) ? title(target) + " · " + shortId(target) : title(target);
}

export function ThreadDestination({
  destination,
  disabled,
  label,
  autoFocus,
}: {
  destination: ReturnType<typeof useDestination>;
  disabled: boolean;
  label: string;
  autoFocus?: boolean;
}) {
  const providerName = useProviderName();
  const { threads, selected, select, stale } = destination;
  const sorted = threads.toSorted(
    (a, b) => Number(!!b.pinned) - Number(!!a.pinned) || threadUpdated(b) - threadUpdated(a),
  );
  const { duplicate, shortId } = destinationNames(threads);
  function preview(item: Thread) {
    const text = item.draft.trim() || item.promptPreview;
    return text?.slice(0, 80).replace(/\s+/g, " ");
  }
  function describe(item: Thread) {
    const name = title(item);
    if (!duplicate(item))
      return label === "Thread" ? name : name + " (" + providerName(item.provider) + ")";
    return [
      shortId(item),
      name,
      preview(item),
      providerName(item.provider),
      new Date(threadUpdated(item)).toLocaleString(),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return (
    <>
      <select
        autoFocus={autoFocus}
        aria-label={label}
        value={selected?.id ?? ""}
        disabled={disabled}
        onChange={(event) => select(threads.find((item) => item.id === event.target.value))}
      >
        <option value="">Choose a thread</option>
        {sorted.map((item) => (
          <option dir="auto" key={item.id} value={item.id}>
            {describe(item)}
          </option>
        ))}
      </select>
      {selected && duplicate(selected) && (
        <small role="status" style={{ overflowWrap: "anywhere" }}>
          <strong>
            <bdi>{title(selected)}</bdi> · {shortId(selected)}
          </strong>
          {" · "}
          {providerName(selected.provider)}
          {selected.worktreeBranch && (
            <>
              {" "}
              · <bdi>{selected.worktreeBranch}</bdi>
            </>
          )}
          {" · Updated "}
          {new Date(threadUpdated(selected)).toLocaleString()}
          {preview(selected) && (
            <>
              <br />
              {selected.draft.trim() ? "Draft" : "Prompt"} · <bdi>{preview(selected)}</bdi>
            </>
          )}
        </small>
      )}
      {stale && <small role="alert">The destination changed. Choose the thread again.</small>}
    </>
  );
}
