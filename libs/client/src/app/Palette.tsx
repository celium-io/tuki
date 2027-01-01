import { runLabel, scheduleRows, type ScheduleRow } from "../model/automationHistory";
import { useRef, useState } from "react";
import type { MessageMatch } from "@tuki/protocol";
import { menuKeys } from "../platform/keys";
import { ShortcutLabel } from "../ShortcutLabel";
import { MessageSearch } from "./MessageSearch";
import { hasDraft, hasWork, threadUpdated } from "../model/model";
import { AgentIcon } from "../agents/AgentIcon";
import { Archive, Search, X, type LucideIcon } from "lucide-react";
import { Command, defaultFilter, useCommandState } from "cmdk";
import { basename } from "../chat/history";
import { primaryRoot } from "../chat/state";
import { usePreferences } from "../preferences/store";
import { useChats, useChatActions } from "../chat/store";
import { IconButton } from "./IconButton";
import { useHost } from "../host/host";
import { useSwitcher } from "../host/HostSwitcher";

export interface Action {
  title: string;
  key?: string;
  icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
}
function MatchedText({ text }: { text: string }) {
  const query = useCommandState((state) => state.search.trim());
  const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  return index < 0 ? (
    text
  ) : (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}

export function Palette({
  actions,
  close,
  onNavigate,
  onAction,
  onDismiss = close,
  onMessage,
}: {
  onDismiss?: () => void;
  onAction?: (title: string) => void;
  onMessage?: (match: MessageMatch) => void;
  actions: Action[];
  close: () => void;
  onNavigate?: () => void;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const threads = useChats((s) => s.threads);
  const folders = useChats((s) => s.projectFolders);
  const titles = usePreferences((s) => s.projectTitles);
  const selected = useChats((s) => s.selected);
  const current = threads[selected];
  const [expanded, setExpanded] = useState<string>();
  const [messages, setMessages] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const hidden = useSwitcher()?.hidden.has(host.id);
  const canSearch = onMessage && current && !hidden;
  return (
    <Command.Dialog
      shouldFilter={!messages}
      filter={(value, search, keywords) =>
        defaultFilter(keywords?.length ? keywords.join(" ") : value, search)
      }
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
      label="Commands and threads"
      overlayClassName="shade"
      contentClassName="dialog palette"
    >
      <div className="row">
        <Search />
        <Command.Input
          ref={input}
          dir="auto"
          value={query}
          onValueChange={setQuery}
          placeholder={
            messages ? "Search threads and messages…" : "Search threads or run a command…"
          }
        />
        {canSearch && (
          <button
            className="soft-btn message-filter"
            onKeyDown={(event) => {
              if (event.key === "Enter") event.stopPropagation();
            }}
            aria-pressed={messages}
            onClick={() => {
              setMessages(!messages);
              input.current?.focus();
            }}
          >
            Messages
          </button>
        )}
        <IconButton icon={X} title="Close" run={onDismiss} />
      </div>
      {messages && canSearch ? (
        <MessageSearch
          key={JSON.stringify([selected, current.workspace])}
          threadId={selected}
          root={current.workspace}
          query={query}
          openThread={(id) => {
            close();
            onNavigate?.();
            void selectThread(id);
          }}
          choose={(match) => {
            close();
            onNavigate?.();
            onMessage(match);
          }}
        />
      ) : (
        <>
          <Command.Empty>
            {canSearch ? (
              <>
                <span role="status">No matching commands or threads</span>{" "}
                <button
                  className="soft-btn"
                  onKeyDown={(event) => event.stopPropagation()}
                  onClick={() => {
                    setMessages(true);
                    input.current?.focus();
                  }}
                >
                  Search messages
                </button>
              </>
            ) : (
              <span role="status">No matches</span>
            )}
          </Command.Empty>
          <Command.List>
            <Command.Group heading="Actions">
              {actions.map(({ title, key, icon: Icon, run, disabled, danger }) => (
                <Command.Item
                  value={title}
                  disabled={disabled}
                  className={danger ? "danger" : undefined}
                  key={title}
                  onSelect={() => {
                    close();
                    onNavigate?.();
                    onAction?.(title);
                    run();
                  }}
                >
                  <Icon />
                  <span>
                    <MatchedText text={title} />
                  </span>
                  {key && <ShortcutLabel>{menuKeys(key)}</ShortcutLabel>}
                </Command.Item>
              ))}
            </Command.Group>
            <Command.Group heading="Threads">
              {scheduleRows(
                Object.values(threads)
                  .filter((t) => !t.transient && hasWork(t))
                  .sort((a, b) => threadUpdated(b) - threadUpdated(a)),
                (root) => primaryRoot(folders, root),
              )
                .flatMap<ScheduleRow>((row) =>
                  row.id === expanded && row.scheduleRuns ? row.scheduleRuns : [row],
                )
                .map((t) => {
                  const runs =
                    t.scheduleRuns && t.scheduleRuns.length > 1 ? t.scheduleRuns.length : 0;
                  const when = t.scheduleId && !runs ? runLabel(t) : "";
                  const project =
                    titles[primaryRoot(folders, t.workspace)] ??
                    folders?.find((f) => f.root === t.workspace)?.name ??
                    basename(t.workspace);
                  return (
                    <Command.Item
                      key={t.id}
                      value={t.id}
                      keywords={[
                        t.title,
                        project,
                        when,
                        ...(t.scheduleRuns?.map((r) => r.title) ?? []),
                      ]}
                      onSelect={() => {
                        if (runs) {
                          setExpanded(t.id);
                          input.current?.focus();
                          return;
                        }
                        close();
                        onNavigate?.();
                        void selectThread(t.id);
                      }}
                    >
                      {t.archived ? <Archive /> : <AgentIcon provider={t.provider} />}
                      <div className="palette-thread">
                        <span dir="auto">
                          <MatchedText text={t.title} />
                        </span>
                        {runs || when ? <small>{runs ? runs + " runs" : when}</small> : null}
                      </div>
                      <small dir="auto">
                        <MatchedText text={project} />
                        {hasDraft(t) && " · Draft"}
                      </small>
                    </Command.Item>
                  );
                })}
            </Command.Group>
          </Command.List>
        </>
      )}
    </Command.Dialog>
  );
}
