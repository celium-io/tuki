import * as Popover from "@radix-ui/react-popover";
import { Command, defaultFilter } from "cmdk";
import { ArrowDownWideNarrow, Check, Search } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  type RefObject,
} from "react";
import { preserveNewFocus } from "../app/focusPrompt";
import type { ConfigChoice, ConfigOption } from "@tuki/protocol";
import type { InstalledAgent } from "../platform/session";
import { AgentIcon } from "../agents/AgentIcon";
import type { Thread } from "./history";
import type { Conversation } from "./store";
import { aliasTarget, displayName, effortOption, isDefault, modelRank } from "./modelChoices";
import {
  codingScore,
  refreshCodingScores,
  scoreSource,
  useCodingScores,
  useModelSort,
} from "./codingScores";
import { modelDate, refreshModelReleases, useModelReleases } from "./modelReleases";
import { previewFor, type Providers } from "./modelPreviews";
import { hostKey, useHost, type Host } from "../host/host";
import { WebLink } from "../WebLink";

type Props = {
  providers: InstalledAgent[];
  provider?: string;
  selectedId?: string;
  project: string | null;
  previews?: Providers;
  liveProvider?: string;
  model?: ConfigOption;
  onSelect: (row: ModelRow, keyboard: boolean) => void;
  onProvider: (agent: string) => void;
  onClose: () => void;
  inherit?: { label: string; onSelect: () => void };
  session?: {
    thread: Thread;
    chat: Conversation;
    current?: string;
    levelId?: string;
    showNote: boolean;
    canSwitch: boolean;
    disabled: (agent: string) => boolean;
    connectionDisabled: (agent: string) => boolean;
    onDone: () => void;
    onReset?: () => void;
    filter: [string | undefined, (agent?: string) => void];
  };
  children?: ReactNode;
};

export function providerKey(
  host: Host,
  project: string | null,
  id: string,
  revision?: InstalledAgent["revision"],
) {
  return "model-list:" + hostKey(host, JSON.stringify([project, id, revision]));
}

export function remembered(key: string): ConfigChoice[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (
      Array.isArray(list) &&
      list.every(
        (c) =>
          typeof c?.id === "string" &&
          typeof c.name === "string" &&
          (c.group == null || typeof c.group === "string") &&
          (c.resolvedModel == null || typeof c.resolvedModel === "string"),
      )
    )
      return list;
  } catch {
    /* Storage may be unavailable in a private window. */
  }
  return [];
}

function pickerChoices(
  host: Host,
  { providers, previews, project, provider, selectedId, liveProvider, model, session }: Props,
  filter: string | undefined,
  dates: ReadonlyMap<string, string>,
) {
  type Row = {
    agent: InstalledAgent;
    choice: ConfigChoice;
    name: string;
    date: string;
    rank: ReturnType<typeof modelRank>;
    selected: boolean;
    recommended: boolean;
    detail?: string;
  };
  const rows: Row[] = [];
  const connections: InstalledAgent[] = [];
  const names = new Map<string, Row[]>();
  const reconnect =
    session &&
    (session.thread.sessionId || session.thread.pendingSession || session.chat.queue.length);
  for (const agent of providers) {
    if (filter && agent.id !== filter) continue;
    const active = provider === agent.id;
    const live = liveProvider === agent.id;
    const preview = previewFor(previews, agent).find((option) => option.id === "model");
    const choices = live
      ? model?.choices
      : (preview?.choices ?? remembered(providerKey(host, project, agent.id, agent.revision)));
    if (
      !session ||
      !agent.enabled ||
      !choices?.length ||
      (active &&
        session.chat.status === "idle" &&
        !session.chat.pendingModel &&
        (reconnect || !preview))
    )
      connections.push(agent);
    if (!agent.enabled || !choices) continue;
    const alias = choices.find((c) => c.resolvedModel && isDefault(c));
    const target = alias && aliasTarget(choices, alias);
    for (const choice of choices) {
      if (choice === alias && target) continue;
      const selected =
        active && (choice.id === selectedId || (choice === target && alias?.id === selectedId));
      const name = displayName(choice);
      const row: Row = {
        agent,
        choice,
        name,
        selected,
        recommended: choice === target || isDefault(choice),
        rank: modelRank(name),
        date: modelDate(dates, choice.id, choice.name),
      };
      rows.push(row);
      const matches = names.get(name);
      if (matches) matches.push(row);
      else names.set(name, [row]);
    }
  }
  for (const matches of names.values()) {
    if (matches.length === 1) continue;
    for (const row of matches) {
      const sameProvider = matches.some((r) => r !== row && r.agent.id === row.agent.id);
      row.detail = sameProvider ? row.agent.name + " · " + row.choice.id : row.agent.name;
    }
  }
  rows.sort(
    (a, b) =>
      Number(b.selected) - Number(a.selected) ||
      b.rank.tier - a.rank.tier ||
      b.rank.major - a.rank.major ||
      b.rank.minor - a.rank.minor ||
      b.date.localeCompare(a.date),
  );
  return { rows, connections };
}

// Editions and checks are dates, so show the same day everywhere.
const scoreDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

function ScoreNote({ found, onSidebar }: { found: boolean; onSidebar: () => void }) {
  const { updatedAt, stale } = useCodingScores();
  const checked = scoreDate.format(updatedAt);
  return (
    <small className="handoff-note">
      <WebLink href={scoreSource.home} onSidebar={onSidebar}>
        {scoreSource.name}
      </WebLink>
      {", " + scoreDate.format(new Date(scoreSource.edition)) + " edition. "}
      Models work as agents to fix bugs from real pull requests, usually at their highest effort.{" "}
      <span role="status">
        {!found && "None of these models has a score. "}
        {stale
          ? "Couldn’t check for new scores. Showing those from " + checked + "."
          : "Scores from " + checked + "."}
      </span>
    </small>
  );
}

type Provider = Pick<InstalledAgent, "id" | "name">;
type ModelRow = {
  agent: Provider;
  choice: ConfigChoice;
  name: string;
  selected: boolean;
  recommended?: boolean;
  detail?: string;
};

type FixedMenu = Pick<Props, "provider" | "selectedId" | "onSelect"> & {
  providers: Provider[];
  rows: ModelRow[];
  disabled?: boolean;
  onDone?: () => void;
};

export function ModelMenuContent({
  onOpenAutoFocus,
  promptId,
  returnToPrompt,
  ...props
}: ComponentProps<typeof Popover.Content> & {
  promptId?: string;
  returnToPrompt?: RefObject<boolean>;
}) {
  return (
    <Popover.Portal>
      <Popover.Content
        className="popup model-picker"
        align="end"
        sideOffset={8}
        collisionPadding={10}
        onEscapeKeyDown={() => {
          if (returnToPrompt) returnToPrompt.current = true;
        }}
        onCloseAutoFocus={(event) => {
          // Leave focus on the outside target when clicking away.
          if (!returnToPrompt?.current || !promptId) return;
          preserveNewFocus(event);
          if (event.defaultPrevented) return;
          const prompt = document.getElementById(promptId);
          if (!prompt) return;
          event.preventDefault();
          prompt.focus({ preventScroll: true });
        }}
        onOpenAutoFocus={(event) => {
          if (!(event.target instanceof HTMLElement)) return;
          onOpenAutoFocus?.(event);
          if (event.defaultPrevented) return;
          const target = window.matchMedia("(pointer: coarse)").matches
            ? event.target
            : event.target.querySelector("input");
          if (target) {
            event.preventDefault();
            target.focus();
          }
        }}
        {...props}
      />
    </Popover.Portal>
  );
}

type Filtering = { filtered?: string; setFilter: (id?: string) => void };

export function ModelMenu(props: Props | FixedMenu) {
  const local = useState<string>();
  const [filter, setFilter] = "rows" in props ? local : (props.session?.filter ?? local);
  const filtered = props.providers.some((a) => a.id === filter) ? filter : undefined;
  // Fixed menus only offer the supplied models. Never consult workspace previews or caches.
  if ("rows" in props) {
    const rows = filtered ? props.rows.filter((row) => row.agent.id === filtered) : props.rows;
    return <ModelList {...props} rows={rows} filtered={filtered} setFilter={setFilter} />;
  }
  return <WorkspaceMenu {...props} filtered={filtered} setFilter={setFilter} />;
}

function WorkspaceMenu(props: Props & Filtering) {
  const { provider, previews, session, filtered } = props;
  const host = useHost();
  const dates = useModelReleases((state) => state.dates);
  const { coding, setCoding } = useModelSort();
  const table = useCodingScores((state) => state.scores);
  const { rows, connections } = pickerChoices(host, props, filtered, dates);
  // Sort within the default order, so ties and models without a score keep it.
  // Quota recovery below still puts similar models first.
  const ratings = new Map<ModelRow, number | undefined>(
    coding ? rows.map((row) => [row, codingScore(table, row.choice)]) : [],
  );
  if (coding)
    rows.sort(
      (a, b) =>
        Number(b.selected) - Number(a.selected) || (ratings.get(b) ?? -1) - (ratings.get(a) ?? -1),
    );
  // A model name is only a hint. Prefer the same model on another provider,
  // then a similar tier with the current reasoning setting when advertised.
  const interrupted = session?.thread.quotaPause?.source;
  const original = interrupted ? displayName(interrupted) : session?.current;
  const alternatives = new Set<string>();
  if (session?.thread.quotaPause && original) {
    const { thread, chat, levelId, canSwitch } = session;
    const tier = modelRank(original).tier;
    const score = (row: (typeof rows)[number]) => {
      if (row.selected) return 100;
      if (
        thread.quotaPause?.limited?.some(
          ([agent, model]) => row.agent.id === agent && row.choice.id === model,
        )
      )
        return 0;
      const same = original === row.name && original !== "Automatic";
      const similar = tier > 0 && row.rank.tier === tier;
      if (!same && !similar) return 0;
      const otherProvider = row.agent.id !== provider;
      const settings = otherProvider ? previewFor(previews, row.agent) : chat.options;
      const reasoning = levelId && effortOption(settings)?.choices.some((c) => c.id === levelId);
      return (same ? 8 : 4) + (otherProvider ? 2 : 0) + (reasoning ? 1 : 0);
    };
    const scores = new Map(rows.map((row) => [row, score(row)]));
    rows.sort((a, b) => scores.get(b)! - scores.get(a)!);
    for (const row of rows) {
      if (!row.selected && scores.get(row) && (row.agent.id === provider || canSwitch))
        alternatives.add(JSON.stringify([row.agent.id, row.choice.id]));
    }
  }
  const needsDates = rows.length > 1;
  useEffect(() => {
    if (needsDates) void refreshModelReleases();
  }, [needsDates]);
  useEffect(() => {
    if (coding) void refreshCodingScores();
  }, [coding]);
  return (
    <ModelList
      {...props}
      rows={rows}
      workspace={{
        connections,
        coding,
        setCoding,
        ratings,
        alternatives,
        onProvider: props.onProvider,
        onClose: props.onClose,
      }}
    />
  );
}

function ModelList({
  providers,
  provider,
  selectedId,
  rows,
  disabled,
  onDone,
  session,
  onSelect,
  inherit: inherited,
  filtered,
  setFilter,
  children,
  workspace,
}: FixedMenu &
  Filtering &
  Pick<Props, "session" | "inherit" | "children"> & {
    workspace?: Pick<Props, "onProvider" | "onClose"> & {
      connections: InstalledAgent[];
      alternatives: Set<string>;
      ratings: Map<ModelRow, number | undefined>;
      coding: boolean;
      setCoding: (value: boolean) => void;
    };
  }) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  const keyboardChoice = useRef(false);
  const coding = workspace?.coding;
  const providerName = query.trim().toLowerCase();
  const matchesProvider = (agent: Provider) => agent.name.trim().toLowerCase() === providerName;
  const byProvider = !filtered && providerName && providers.some(matchesProvider);
  const visibleRows = rows.filter(({ agent, choice, name, recommended }) => {
    if (byProvider) return matchesProvider(agent);
    return (
      !query ||
      defaultFilter(name, query, [
        agent.name,
        choice.name,
        choice.id,
        choice.group ?? "",
        recommended ? "default" : "",
      ]) > 0
    );
  });
  const visibleConnections =
    workspace?.connections.filter((agent) =>
      byProvider
        ? matchesProvider(agent)
        : !query ||
          defaultFilter(agent.name, query, !session ? [agent.id, "Agent default"] : [agent.id]) > 0,
    ) ?? [];
  useEffect(() => {
    list.current?.scrollTo({ top: 0 });
  }, [provider, selectedId, query, filtered, coding]);
  const inherit =
    inherited && !filtered && (!query || defaultFilter("Inherit", query, [inherited.label]) > 0)
      ? inherited
      : undefined;
  return (
    <>
      {" "}
      <section className="model-selection">
        <Command
          loop
          label="Models"
          shouldFilter={false}
          onKeyDownCapture={(event) => {
            keyboardChoice.current = event.key === "Enter" && !event.nativeEvent.isComposing;
          }}
          onPointerDownCapture={() => {
            keyboardChoice.current = false;
          }}
        >
          <div className="model-search">
            <Search aria-hidden />
            <Command.Input
              dir="auto"

              value={query}
              onValueChange={setQuery}
              placeholder="Search models"
            />
          </div>
          <section className="model-results">
            <span>
              Model
              {workspace && rows.length > 0 && (
                <button
                  type="button"
                  aria-label="Sort by coding score"
                  title="Sort by coding score"
                  aria-pressed={coding}
                  onKeyDown={(event) => {
                    // The list around this button chooses a model on Enter.
                    if (event.key === "Enter") event.stopPropagation();
                  }}
                  onClick={() => workspace.setCoding(!coding)}
                >
                  <ArrowDownWideNarrow aria-hidden />
                  Coding score
                </button>
              )}
            </span>
            <Command.List ref={list}>
              {!visibleRows.length && !visibleConnections.length && !inherit && (
                <div cmdk-empty="" role="option" aria-disabled="true" aria-selected="false">
                  No matching models
                </div>
              )}
              {inherit && (
                <Command.Item
                  value="[inherit]"
                  aria-current={!provider || undefined}
                  onSelect={inherit.onSelect}
                >
                  <span>Inherit</span>
                  <small>{inherit.label}</small>
                  {!provider && <Check className="model-check" aria-hidden />}
                </Command.Item>
              )}
              {visibleRows.map((row) => {
                const { agent, choice, name, detail, selected, recommended } = row;
                const active = provider === agent.id;
                const pending = active && session?.chat.pendingModel === choice.id;
                const hint =
                  detail ?? (!session || (!active && session?.showNote) ? agent.name : null);
                const id = JSON.stringify([agent.id, choice.id]);
                return (
                  <Command.Item
                    key={id}
                    value={id}
                    title={[agent.name, recommended ? name : choice.name, choice.group]
                      .filter(Boolean)
                      .join(" / ")}
                    disabled={disabled || session?.disabled(agent.id)}
                    aria-busy={pending || undefined}
                    aria-current={selected || undefined}
                    onSelect={() => {
                      const keyboard = keyboardChoice.current;
                      keyboardChoice.current = false;
                      setQuery("");
                      onSelect(row, keyboard);
                    }}
                  >
                    <AgentIcon provider={agent.id} />
                    <span>{name}</span>
                    {pending && <small>Applying…</small>}
                    {workspace?.alternatives.has(id) && <small>Similar</small>}
                    {recommended && <span className="model-default">Default</span>}
                    {hint && <small>{hint}</small>}
                    {coding && (
                      <span className="model-score">
                        {workspace.ratings.get(row) ?? "No score"}
                      </span>
                    )}
                    {selected && <Check className="model-check" aria-hidden />}
                  </Command.Item>
                );
              })}
              {workspace && visibleConnections.length > 0 && (
                <Command.Group heading={session ? "Load models" : "Agent default"}>
                  {visibleConnections.map(({ id, name, enabled }) => {
                    const active = provider === id && (!!session || !selectedId);
                    return (
                      <Command.Item
                        key={id}
                        value={id}
                        aria-current={active || undefined}
                        disabled={!enabled || session?.connectionDisabled(id)}
                        onSelect={() => {
                          setQuery("");
                          workspace.onProvider(id);
                        }}
                      >
                        <AgentIcon provider={id} />
                        <span>{name}</span>
                        {active && !session && <Check className="model-check" aria-hidden />}
                        {active && session && (
                          <small>
                            {!enabled
                              ? "Disabled"
                              : session.chat.status === "idle"
                                ? "Start session"
                                : session.chat.status === "starting"
                                  ? "Starting…"
                                  : "No model list"}
                          </small>
                        )}
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              )}
            </Command.List>
          </section>
        </Command>
        <div className="model-actions">
          {session?.onReset && (
            <button
              type="button"
              className="text-action"
              disabled={!!session.chat.applyingModel}
              onClick={() => {
                done.current?.focus({ preventScroll: true });
                session.onReset?.();
              }}
            >
              Reset
            </button>
          )}
          <Popover.Close ref={done} className="text-action" onClick={session?.onDone ?? onDone}>
            Done
          </Popover.Close>
        </div>
        {providers.length > 1 && (
          <div role="group" aria-label="Filter by provider" className="model-filters">
            <button type="button" aria-pressed={!filtered} onClick={() => setFilter(undefined)}>
              All
            </button>
            {providers.map((agent) => (
              <button
                type="button"
                key={agent.id}
                aria-pressed={filtered === agent.id}
                title={"Filter by " + agent.name}
                onClick={() => setFilter(filtered === agent.id ? undefined : agent.id)}
              >
                <AgentIcon provider={agent.id} />
                {agent.name}
              </button>
            ))}
          </div>
        )}
        {children}
      </section>
      {coding && rows.length > 0 && (
        <ScoreNote
          found={rows.some((row) => workspace.ratings.get(row) !== undefined)}
          onSidebar={workspace.onClose}
        />
      )}
    </>
  );
}
