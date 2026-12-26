import { Command } from "cmdk";
import { useEffect, useState } from "react";
import type { MessageMatch } from "@tuki/protocol";
import { matchOffsets } from "../chat/revealMatch";
import { useChats } from "../chat/store";
import { useProjectLabel } from "../preferences/store";
import "./message-search.css";
import { useHost } from "../host/host";

type Results = { query: string; hits?: MessageMatch[] };

export function MessageSearch({
  threadId,
  root,
  query,
  choose,
}: {
  threadId: string;
  root: string;
  query: string;
  choose: (match: MessageMatch) => void;
}) {
  const host = useHost();
  const [results, setResults] = useState<Results>();
  const threads = useChats((s) => s.threads);
  const project = useProjectLabel();
  const needle = query.trim();
  useEffect(() => {
    setResults(undefined);
    if (!needle || Array.from(needle).length > 200) return;
    let current = true;
    const timer = setTimeout(() => {
      void host.platform.remote
        .request<MessageMatch[]>({
          type: "searchMessages",
          threadId,
          root,
          query: needle,
        })
        .then(
          (hits) => {
            if (current) setResults({ query: needle, hits });
          },
          () => {
            if (current) setResults({ query: needle });
          },
        );
    }, 180);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [threadId, root, needle]);

  const hits =
    results?.query === needle
      ? results.hits?.filter((hit) => {
          const thread = threads[hit.threadId];
          return thread?.workspace === root && !thread.archived && !thread.sideChat;
        })
      : undefined;
  const status = !needle
    ? "Search messages in this working folder"
    : Array.from(needle).length > 200
      ? "Use up to 200 characters"
      : results?.query !== needle
        ? "Searching…"
        : !hits
          ? "Couldn’t search messages. Try again."
          : !hits.length
            ? "No matching messages"
            : undefined;
  return (
    <>
      {status && (
        <p className="message-search-status" role="status">
          <bdi>{project(root)}</bdi> · {status}
        </p>
      )}
      <Command.List label="Project messages" hidden={!!status}>
        <Command.Group heading={project(root)}>
          {hits?.map((hit) => {
            const title = threads[hit.threadId]!.title;
            const match = matchOffsets(hit.excerpt, needle.toLowerCase(), "und");
            const id = hit.threadId + "/" + hit.position;
            return (
              <Command.Item
                key={id}
                value={id}
                className="message-hit"
                onSelect={() => choose(hit)}
              >
                <small dir="auto">{title}</small>
                <span dir="auto">
                  {!match ? (
                    hit.excerpt
                  ) : (
                    <>
                      {hit.excerpt.slice(0, match.start)}
                      <mark>{hit.excerpt.slice(match.start, match.end)}</mark>
                      {hit.excerpt.slice(match.end)}
                    </>
                  )}
                </span>
              </Command.Item>
            );
          })}
        </Command.Group>
      </Command.List>
      {hits?.length === 40 && (
        <p className="message-search-status">
          Showing the first 40 matches. Refine your search to narrow results.
        </p>
      )}
    </>
  );
}
