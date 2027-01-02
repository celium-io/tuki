import { Command } from "cmdk";
import { useEffect, useState } from "react";
import type { MessageMatch, SearchScope, ThreadSearchHit, ThreadSearchPage } from "@tuki/protocol";
import { matchOffsets } from "../chat/revealMatch";
import { useChats } from "../chat/store";
import { useProjectLabel } from "../preferences/store";
import { primaryRoot } from "../model/projects";
import { chatTitle, sideChatLabels } from "../model/chatLabels";
import "./message-search.css";
import { useHost } from "../host/host";
import { useSwitcher } from "../host/HostSwitcher";

const scopes = [
  ["project", "This project"],
  ["all", "All projects"],
  ["archived", "Archived"],
] as const;

type Props = {
  scopeState?: [SearchScope, (scope: SearchScope) => void];
  threadId: string;
  root: string;
  query: string;
  openThread?: (id: string) => void;
  choose: (match: MessageMatch) => void;
};

export function MessageSearch(props: Props) {
  const host = useHost();
  const switcher = useSwitcher();
  const [retry, setRetry] = useState(0);
  const localScope = useState<SearchScope>("project");
  const [scope, setScope] = props.scopeState ?? localScope;
  const project = useProjectLabel();
  const needle = props.query.trim();
  const unavailable = useChats((s) => s.disconnected) || switcher?.hidden.has(host.id);
  const hint = unavailable
    ? "Search unavailable"
    : !needle
      ? "Search threads and messages"
      : Array.from(needle).length > 200
        ? "Use up to 200 characters"
        : undefined;
  return (
    <>
      <div
        className="search-scopes"
        role="radiogroup"
        aria-label="Search in"
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key.startsWith("Arrow")) event.stopPropagation();
        }}
      >
        {scopes.map(([value, label]) => (
          <label key={value}>
            <input
              type="radio"
              name="search-scope"
              value={value}
              checked={value === scope}
              onChange={() => setScope(value)}
            />
            {label}
          </label>
        ))}
      </div>
      {hint ? (
        <>
          <p className="message-search-status" role="status">
            {scope === "project" && (
              <>
                <bdi>{project(props.root)}</bdi> ·{" "}
              </>
            )}
            {hint}
          </p>
          <Command.List label="Search results" hidden />
        </>
      ) : (
        <Results
          key={JSON.stringify([host.id, props.threadId, props.root, scope, needle, retry])}
          restart={() => setRetry((n) => n + 1)}
          {...props}
          query={needle}
          scope={scope}
        />
      )}
    </>
  );
}

// A new query mounts a new list so late pages cannot replace another scope's results.
function Results({
  threadId,
  root,
  query,
  scope,
  choose,
  openThread,
  restart,
}: Props & { scope: SearchScope; restart: () => void }) {
  const host = useHost();
  const threads = useChats((s) => s.threads);
  const folders = useChats((s) => s.projectFolders);
  const project = useProjectLabel();
  const [page, setPage] = useState<ThreadSearchPage>();
  const [cursor, setCursor] = useState<string>();
  const [status, setStatus] = useState<"loading" | "failed" | "ready">("loading");
  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        void host.platform.remote
          .request({
            type: "searchThreads",
            threadId,
            root,
            query,
            scope,
            ...(cursor ? { cursor } : {}),
          })
          .then(
            (result) => {
              if (!current) return;
              setPage((previous) =>
                previous && cursor
                  ? { ...result, hits: [...previous.hits, ...result.hits] }
                  : result,
              );
              setStatus("ready");
            },
            () => {
              if (current) setStatus("failed");
            },
          );
      },
      cursor ? 0 : 180,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [host, threadId, root, query, scope, cursor]);

  const labels = sideChatLabels(Object.entries(threads));
  const activeRoot = primaryRoot(folders, root);
  const hits = page?.hits.filter((hit) => {
    const t = threads[hit.threadId];
    return (
      t &&
      !t.transient &&
      !!t.archived === (scope === "archived") &&
      (scope !== "project" || primaryRoot(folders, t.workspace) === activeRoot)
    );
  });
  const message =
    status === "failed"
      ? "Couldn’t search messages. Try again."
      : status === "loading"
        ? "Searching…"
        : !hits?.length
          ? "No matching messages"
          : hits.length + (hits.length === 1 ? " result" : " results");
  return (
    <>
      <p role="status" className="message-search-status">
        {message}
      </p>
      <Command.List label="Search results" hidden={!hits?.length}>
        {hits?.map(({ threadId: id, source, excerpt }) => {
          const t = threads[id]!;
          const parent = t.parentId && threads[t.parentId];
          const title = labels.get(id) ?? chatTitle(t);
          const key = id + "/" + (source.kind === "message" ? source.position : source.kind);
          return (
            <Command.Item
              key={key}
              value={key}
              className="message-hit"
              onSelect={() => {
                if (source.kind === "message")
                  choose({ threadId: id, position: source.position, excerpt });
                else openThread?.(id);
              }}
            >
              <small dir="auto">
                <bdi>{project(t.workspace)}</bdi> ·{" "}
                {t.sideChat && (
                  <>
                    {parent && (
                      <>
                        <bdi>{parent.title}</bdi> ·{" "}
                      </>
                    )}
                    Side chat ·{" "}
                  </>
                )}
                <bdi>{title}</bdi>
              </small>
              <Snippet source={source} excerpt={excerpt} query={query} />
            </Command.Item>
          );
        })}
      </Command.List>
      {status === "failed" && (
        <button
          className="soft-btn search-more"
          onKeyDown={(event) => {
            if (event.key === "Enter") event.stopPropagation();
          }}
          onClick={restart}
        >
          Search again
        </button>
      )}
      {page?.next && status !== "failed" && (
        <button
          className="soft-btn search-more"
          disabled={status === "loading"}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.stopPropagation();
          }}
          onClick={() => {
            setStatus("loading");
            setCursor(page.next);
          }}
        >
          Load more
        </button>
      )}
    </>
  );
}

function Snippet({
  source,
  excerpt,
  query,
}: Pick<ThreadSearchHit, "source" | "excerpt"> & { query: string }) {
  const match = matchOffsets(excerpt, query.toLowerCase(), "und");
  return (
    <span dir="auto">
      {source.kind === "branch"
        ? "Branch · "
        : source.kind === "pullRequest"
          ? "Pull request · "
          : ""}
      {!match ? (
        excerpt
      ) : (
        <>
          {excerpt.slice(0, match.start)}
          <mark>{excerpt.slice(match.start, match.end)}</mark>
          {excerpt.slice(match.end)}
        </>
      )}
    </span>
  );
}
