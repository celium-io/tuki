import * as Popover from "@radix-ui/react-popover";
import { Command, defaultFilter } from "cmdk";
import { ArrowDownWideNarrow, Check, Search } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type ComponentProps } from "react";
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

type ModelRow = ReturnType<typeof pickerChoices>["rows"][number];

export function ModelMenuContent({
  onOpenAutoFocus,
  ...props
}: ComponentProps<typeof Popover.Content>) {
  return (
    <Popover.Portal>
      <Popover.Content
        className="popup model-picker"
        align="end"
        sideOffset={8}
        collisionPadding={10}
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

export function ModelMenu(props: Props) {
  const {
    providers,
    provider,
    selectedId,
    previews,
    session,
    onSelect,
    onProvider,
    onClose,
    inherit: inherited,
    children,
  } = props;
  const host = useHost();
  const [query, setQuery] = useState("");
  const local = useState<string>();
  const [filter, setFilter] = session?.filter ?? local;
  const list = useRef<HTMLDivElement>(null);
  const keyboardChoice = useRef(false);
  const dates = useModelReleases((state) => state.dates);
  const { coding, setCoding } = useModelSort();
  const table = useCodingScores((state) => state.scores);
  const filtered = providers.some((a) => a.id === filter) ? filter : undefined;
  const { rows, connections } = pickerChoices(host, props, filtered, dates);
  // Sort within the default order, so ties and models without a score keep it.
  // Quota recovery below still puts similar models first.
  const ratings = new Map(coding ? rows.map((row) => [row, codingScore(table, row.choice)]) : []);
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
  const providerName = query.trim().toLowerCase();
  const matchesProvider = (agent: InstalledAgent) =>
    agent.name.trim().toLowerCase() === providerName;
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
  const visibleConnections = connections.filter((agent) =>
    byProvider
      ? matchesProvider(agent)
      : !query ||
        defaultFilter(agent.name, query, !session ? [agent.id, "Agent default"] : [agent.id]) > 0,
  );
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
              {rows.length > 0 && (
                <button
                  type="button"
                  aria-label="Sort by coding score"
                  title="Sort by coding score"
                  aria-pressed={coding}
                  onKeyDown={(event) => {
                    // The list around this button chooses a model on Enter.
                    if (event.key === "Enter") event.stopPropagation();
                  }}
                  onClick={() => setCoding(!coding)}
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
                    disabled={session?.disabled(agent.id)}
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
                    {alternatives.has(id) && <small>Similar</small>}
                    {recommended && <span className="model-default">Default</span>}
                    {hint && <small>{hint}</small>}
                    {coding && (
                      <span className="model-score">{ratings.get(row) ?? "No score"}</span>
                    )}
                    {selected && <Check className="model-check" aria-hidden />}
                  </Command.Item>
                );
              })}
              {visibleConnections.length > 0 && (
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
                          onProvider(id);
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
        <Popover.Close className="text-action model-done" onClick={session?.onDone}>
          Done
        </Popover.Close>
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
        <ScoreNote found={rows.some((row) => ratings.get(row) !== undefined)} onSidebar={onClose} />
      )}
    </>
  );
}
