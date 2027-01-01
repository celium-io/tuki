import * as Popover from "@radix-ui/react-popover";
import { Command, defaultFilter } from "cmdk";
import { ArrowDownWideNarrow, Check, ChevronDown, Search, TriangleAlert } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { ConfigChoice, ConfigOption } from "@tuki/protocol";
import type { InstalledAgent } from "../platform/session";
import { preparing } from "../model/state";
import { useAgents } from "../agents/agents";
import { AgentIcon } from "../agents/AgentIcon";
import { preserveNewFocus } from "../app/focusPrompt";
import { useChats, useFolder } from "./state";
import type { Thread } from "./history";
import { busy, type Conversation, useChatActions } from "./store";
import {
  aliasTarget,
  displayName,
  effortOption,
  isDefault,
  modelName,
  modelRank,
} from "./modelChoices";
import {
  codingScore,
  refreshCodingScores,
  scoreSource,
  useCodingScores,
  useModelSort,
} from "./codingScores";
import { modelDate, refreshModelReleases, useModelReleases } from "./modelReleases";
import { previewFor, type Providers, useModelPreviews } from "./modelPreviews";
import { isFullAccess, SessionOption } from "./SessionOption";
import { hostKey, useHost, type Host } from "../host/host";
import { WebLink } from "../WebLink";

export type PickerVisibility = [boolean, (open: boolean) => void];

type Props = {
  anchor?: RefObject<HTMLElement | null>;
  visibility?: PickerVisibility;
  thread: Thread;
  chat: Conversation;
  onAgents: () => void;
  promptId?: string;
  onChoosing?: (model: string, name: string, request: Promise<unknown>) => void;
};

function providerKey(
  host: Host,
  project: string | null,
  id: string,
  revision?: InstalledAgent["revision"],
) {
  return "model-list:" + hostKey(host, JSON.stringify([project, id, revision]));
}

function remembered(key: string): ConfigChoice[] {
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
  providers: InstalledAgent[],
  previews: Providers | undefined,
  project: string | null,
  provider: string,
  status: Conversation["status"],
  reconnect: boolean,
  dates: ReadonlyMap<string, string>,
  selectedId?: string,
  model?: ConfigOption,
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
  for (const agent of providers) {
    const active = provider === agent.id;
    const live = active && (status === "ready" || status === "working");
    const preview = previewFor(previews, agent).find((option) => option.id === "model");
    const choices = live
      ? model?.choices
      : (preview?.choices ?? remembered(providerKey(host, project, agent.id, agent.revision)));
    if (
      !agent.enabled ||
      !choices?.length ||
      (active && status === "idle" && (reconnect || !preview))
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

// Both the picker and the read-only phone summary describe the next send.
// Permission warnings follow the confirmed mode, even during a pending change.
export function modelSummary(chat: Conversation, thread: Thread) {
  const model = chat.options.find((o) => o.id === "model");
  const effort = effortOption(chat.options);
  const mode = chat.options.find((o) => o.id === "mode");
  const next = chat.nextModel;
  const selectedId = next?.model ?? model?.value;
  const last =
    chat.status === "idle" && thread.sessionId && typeof thread.lastModel === "string"
      ? displayName({ id: thread.lastModel, name: thread.lastModel })
      : undefined;
  const current = selectedId ? modelName(model, selectedId) : last;
  const levelId = next?.effort ?? (selectedId === model?.value ? effort?.value : undefined);
  const level = effort?.choices.find((c) => c.id === levelId)?.name || levelId;
  const warning = mode && isFullAccess(mode.value) && "Full access";
  const summary = [next && "Next", current, level].filter(Boolean).join(" ");
  return { model, effort, mode, next, selectedId, current, levelId, level, warning, summary };
}

// Providers can offer non-ordinal modes such as Auto. Keep their labels without a meter.
function EffortBars({ level }: { level: string }) {
  const count = ["low", "medium", "high", "xhigh", "max"].indexOf(level.toLowerCase()) + 1;
  if (!count) return null;
  return (
    <svg className="effort-bars" viewBox="0 0 19 16" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((bar) => (
        <rect
          key={bar}
          x={(bar - 1) * 4}
          y={16 - bar * 3}
          width="2.5"
          height={bar * 3}
          rx="1"
          fill="currentColor"
          opacity={bar <= count ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}

export function ModelEffort({ level }: { level: string }) {
  return (
    <span className="model-effort">
      <EffortBars level={level} />
      {" " + level}
    </span>
  );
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

export function ModelPicker({
  anchor,
  thread,
  chat,
  onAgents,
  promptId,
  visibility,
  onChoosing,
}: Props) {
  const host = useHost();
  const { selectModel, setNextModel, setOption } = useChatActions();
  const local = useState(false);
  const [open, setOpen] = visibility ?? local;
  const [filter, setFilter] = useState<string>();
  const staging = useRef<{ model: string }[]>([]);
  const disconnected = useChats((s) => s.disconnected);
  const all = useAgents((state) => state.all);
  const { provider, workspace } = thread;
  const previews = useModelPreviews((state) =>
    state.data?.workspace === workspace ? state.data.providers : undefined,
  );
  const folder = useFolder(workspace);
  // No Project creates a new folder for each draft. Share only the display
  // list, never a selection. The new session verifies the requested model.
  const project = folder?.kind === "scratch" ? null : (folder?.id ?? workspace);
  const { model, effort, mode, next, selectedId, current, levelId, level, warning, summary } =
    modelSummary(chat, thread);
  const other = chat.options.filter((o) => o !== model && o !== effort && o !== mode);
  const applying = !!chat.applyingModel;
  const changing = !!chat.pendingModel;
  const working = chat.status === "working" && !applying;
  const defer = working || !!next;
  // Acknowledgements can arrive before the updated chat. Keep model clicks
  // in order so a late patch for an earlier choice can't redirect effort.
  const live = working || chat.status === "ready";
  useLayoutEffect(() => {
    staging.current = [];
  }, [thread.id, provider, thread.sessionId, thread.handoffPosition, live, applying, disconnected]);
  useLayoutEffect(() => {
    const seen = staging.current.findIndex((choice) => choice.model === selectedId);
    // A snapshot may skip intermediate choices. An unrelated selection
    // from another viewer supersedes the local sequence.
    staging.current = seen < 0 ? [] : staging.current.slice(seen + 1);
  }, [selectedId]);
  function pendingModel() {
    return staging.current.at(-1)?.model;
  }
  function stage(id: string, level?: string) {
    const pending = { model: id };
    if (id !== (pendingModel() ?? selectedId)) staging.current.push(pending);
    void setNextModel(thread, id, level).catch((error) => {
      staging.current = staging.current.filter((choice) => choice !== pending);
      host.report(error);
    });
  }
  const history = open && chat.entries.some((e) => e.type === "user" || e.type === "agent");
  const canSwitch =
    !applying &&
    !defer &&
    (history
      ? chat.canHandoff === true
      : !thread.pendingSession && (!thread.sessionId || preparing(chat)));
  const activeAgent = all.find((a) => a.id === provider);
  const key = providerKey(host, project, provider, activeAgent?.revision);
  useEffect(() => {
    if (chat.status !== "ready") return;
    try {
      if (!model) {
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(key + ":effort");
        return;
      }
      sessionStorage.setItem(key, JSON.stringify(model.choices));
      sessionStorage.setItem(key + ":effort", JSON.stringify(effort?.choices ?? []));
    } catch {
      /* The live list still works when storage is full. */
    }
  }, [key, model, effort, chat.status]);
  const providers = all.filter((a) => a.enabled || a.id === provider);
  const available = providers.some((a) => a.enabled);
  const label = activeAgent?.name ?? "Select model";
  const dates = useModelReleases((state) => state.dates);
  const { coding, setCoding } = useModelSort();
  const table = useCodingScores((state) => state.scores);
  const filtered = providers.some((a) => a.id === filter) ? filter : undefined;
  const awaitingSettings = changing && !model;
  const noteId = useId();
  const paused = chat.paused && chat.queue.length > 0;
  const showNote =
    (history || paused) && canSwitch && providers.some((a) => a.enabled && a.id !== provider);
  const { rows, connections } = pickerChoices(
    host,
    open ? providers.filter((agent) => !filtered || agent.id === filtered) : [],
    previews,
    project,
    provider,
    awaitingSettings ? "starting" : chat.status,
    !!thread.sessionId || !!thread.pendingSession || chat.queue.length > 0,
    dates,
    selectedId,
    model,
  );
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
  const interrupted = thread.quotaPause?.source;
  const source = interrupted ? displayName(interrupted) : current;
  const alternatives = new Set<string>();
  if (thread.quotaPause && source) {
    const tier = modelRank(source).tier;
    const score = (row: (typeof rows)[number]) => {
      if (row.selected) return 100;
      if (
        thread.quotaPause?.limited?.some(
          ([agent, model]) => row.agent.id === agent && row.choice.id === model,
        )
      )
        return 0;
      const same = source === row.name && source !== "Automatic";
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
  const needsScores = open && coding;
  useEffect(() => {
    if (needsScores) void refreshCodingScores();
  }, [needsScores]);
  // Show choices immediately. Only the live session may enable controls or
  // supply the selected effort, provider defaults and approval permissions.
  const inspecting =
    open && (chat.status === "idle" || chat.status === "starting" || awaitingSettings);
  const previewAgent = inspecting
    ? (providers.find((a) => a.id === (changing ? provider : filtered)) ??
      activeAgent ??
      (providers.length === 1 ? providers[0] : undefined))
    : undefined;
  const preview = previewFor(previews, previewAgent);
  const speed = preview.find((option) => option.id === "fast");
  const levels = inspecting
    ? (effortOption(preview)?.choices ??
      (previewAgent?.enabled
        ? remembered(providerKey(host, project, previewAgent.id, previewAgent.revision) + ":effort")
        : []))
    : (chat.status === "ready" || (working && model)) && effort
      ? effort.choices
      : [];
  const account = chat.accountState && "Account " + chat.accountState.replaceAll("_", " ");
  const changeOpen = (value: boolean) => {
    setOpen(value);
    if (!value) setFilter(undefined);
  };
  return (
    <ModelMenu
      anchor={anchor}
      promptId={promptId}
      visibility={[open, changeOpen]}
      provider={provider}
      selectedId={selectedId}
      filtered={filtered}
      providers={providers}
      description={showNote ? noteId : undefined}
      onAgents={available ? undefined : onAgents}
      coding={coding}
      setCoding={setCoding}
      trigger={{
        "aria-label": [activeAgent && "Select model", label, activeAgent && summary, warning]
          .filter(Boolean)
          .join(", "),
        title: [label, next && "Next message", current, level, warning, account]
          .filter(Boolean)
          .join(" / "),
        disabled: applying || (busy(chat) && !working && !preparing(chat)),
        children: (
          <>
            {current && activeAgent && <AgentIcon provider={provider} />}
            {next && <span className="model-next">Next </span>}
            <span className="model-label">{current || "Select model"}</span>
            {current && level && <ModelEffort level={level} />}
            {warning && <TriangleAlert className="model-access-warning" size={14} aria-hidden />}
            <ChevronDown className="model-chevron" aria-hidden />
          </>
        ),
      }}
      rows={rows.map((row) => {
        const { agent, choice, name, selected } = row;
        const active = provider === agent.id;
        const handoff = !active && history;
        return {
          ...row,
          disabled: changing || (active ? busy(chat) && !working : !canSwitch),
          pending: active && chat.pendingModel === choice.id,
          similar: alternatives.has(JSON.stringify([agent.id, choice.id])),
          rating: ratings.get(row),
          select() {
            if (selected && !pendingModel() && !chat.modelError) return;
            if (defer || (active && pendingModel())) stage(choice.id);
            else {
              const request = selectModel(thread, agent.id, choice.id, handoff);
              if (onChoosing) onChoosing(choice.id, name, request);
              else void request.catch(host.report);
            }
          },
        };
      })}
      connections={connections}
      renderConnections={(visibleConnections, clearQuery) => (
        <>
          {visibleConnections.length > 0 && (
            <Command.Group heading="Load models">
              {visibleConnections.map(({ id, name, enabled }) => {
                const active = provider === id;
                return (
                  <Command.Item
                    key={id}
                    value={id}
                    aria-current={active || undefined}
                    disabled={
                      applying ||
                      changing ||
                      !enabled ||
                      (active ? chat.status !== "idle" : !canSwitch)
                    }
                    onSelect={() => {
                      clearQuery();
                      void selectModel(thread, id, null, !active && history).catch(host.report);
                    }}
                  >
                    <AgentIcon provider={id} />
                    <span>{name}</span>
                    {active && (
                      <small>
                        {!enabled
                          ? "Disabled"
                          : chat.status === "idle"
                            ? "Start session"
                            : chat.status === "starting"
                              ? "Starting…"
                              : "No model list"}
                      </small>
                    )}
                  </Command.Item>
                );
              })}
            </Command.Group>
          )}
        </>
      )}
      filters={
        <>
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
        </>
      }
      notice={
        <>
          {open && chat.modelError && (
            <div role="alert" className="model-error">
              {chat.modelError}
            </div>
          )}
          {defer && (
            <section className="next-model" aria-live="polite">
              <strong>Next message</strong>
              {chat.queue.length > 0
                ? "Already queued messages stay unchanged."
                : working && "The current turn stays unchanged."}
              {next && model && (
                <button
                  className="text-action"
                  disabled={applying}
                  onClick={() => stage(model.value)}
                >
                  Reset
                </button>
              )}
            </section>
          )}
        </>
      }
      options={
        <>
          {levels.length > 0 && (
            <section className="model-options" role="group" aria-label="Effort">
              <span>Effort</span>
              <div>
                {levels.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    title={choice.group ?? undefined}
                    aria-pressed={!inspecting && choice.id === levelId}
                    disabled={applying || changing || inspecting}
                    onClick={() => {
                      if (inspecting || !effort) return;
                      const pending = pendingModel();
                      if (choice.id === levelId && !pending) return;
                      const target = pending ?? (defer && selectedId);
                      if (target) stage(target, choice.id);
                      else void setOption(thread.id, effort.id, choice.id);
                    }}
                  >
                    <EffortBars level={choice.name} />
                    {choice.name}
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      }
    >
      {speed && (
        <footer className="model-footer">
          <SessionOption thread={thread} option={speed} pending />
        </footer>
      )}
      {thread.quotaPause && (
        <small className="handoff-note">
          Similar models are estimates. Models on one account may share a limit.
        </small>
      )}
      {showNote && (
        <small id={noteId} className="handoff-note">
          {paused
            ? history
              ? "Switching providers resets access. Queued messages stay paused. Resuming sends them and conversation history to the provider you choose."
              : "Queued messages stay paused. Resuming sends them to the provider you choose."
            : "Switching providers resets access and shares history on your next message."}
        </small>
      )}
      {chat.status === "ready" && (mode || other.length > 0) && (
        <footer className="model-footer">
          {mode && (
            <SessionOption
              thread={thread}
              option={mode}
              revision={chat.approvalRevision}
              pending={applying || changing || !!chat.pendingMode}
            />
          )}
          {other.map((option) => (
            <SessionOption
              key={option.id}
              thread={thread}
              option={option}
              pending={applying || changing}
            />
          ))}
        </footer>
      )}
    </ModelMenu>
  );
}

type ModelProvider = Pick<InstalledAgent, "id" | "name">;
type MenuRow = {
  agent: ModelProvider;
  choice: ConfigChoice;
  name: string;
  selected: boolean;
  detail?: string;
  recommended?: boolean;
  pending?: boolean;
  disabled?: boolean;
  similar?: boolean;
  rating?: number;
  select: () => void;
};

export function ModelMenu({
  anchor,
  promptId,
  visibility,
  provider,
  selectedId,
  providers,
  rows,
  trigger,
  closeOnChoice,
  connections = [],
  renderConnections,
  onAgents,
  description,
  filtered,
  filters,
  coding,
  setCoding,
  notice,
  options,
  children,
}: {
  anchor?: Props["anchor"];
  promptId?: string;
  visibility: PickerVisibility;
  provider: string;
  selectedId?: string;
  providers: ModelProvider[];
  rows: MenuRow[];
  trigger: { "aria-label": string; title: string; disabled: boolean; children: ReactNode };
  closeOnChoice?: boolean;
  connections?: InstalledAgent[];
  renderConnections?: (connections: InstalledAgent[], clearQuery: () => void) => ReactNode;
  onAgents?: () => void;
  description?: string;
  filtered?: string;
  filters?: ReactNode;
  coding?: boolean;
  setCoding?: (value: boolean) => void;
  notice?: ReactNode;
  options?: ReactNode;
  children?: ReactNode;
}) {
  const [open, setOpen] = visibility;
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const keyboardChoice = useRef(false);
  const returnToPrompt = useRef(false);
  const providerName = query.trim().toLowerCase();
  const matchesProvider = (agent: ModelProvider) =>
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
      : !query || defaultFilter(agent.name, query, [agent.id]) > 0,
  );
  useEffect(() => {
    list.current?.scrollTo({ top: 0 });
  }, [provider, selectedId, query, filtered, coding]);
  function changeOpen(value: boolean) {
    setOpen(value);
    if (value) returnToPrompt.current = false;
    if (!value) {
      setQuery("");
    }
  }
  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      {anchor && <Popover.Anchor virtualRef={anchor} />}
      <Popover.Trigger className="text-action provider" type="button" {...trigger} />
      <Popover.Portal>
        <Popover.Content
          className="popup model-picker"
          align="end"
          side="top"
          sideOffset={8}
          collisionPadding={10}
          aria-label="Select model"
          aria-describedby={description}
          onOpenAutoFocus={(event) => {
            if (!input.current) return;
            event.preventDefault();
            if (window.matchMedia("(pointer: coarse)").matches) {
              if (event.target instanceof HTMLElement) event.target.focus();
            } else input.current.focus();
          }}
          onEscapeKeyDown={() => {
            returnToPrompt.current = true;
          }}
          onCloseAutoFocus={(event) => {
            // Leave focus on the outside target when clicking away.
            if (!returnToPrompt.current || !promptId) return;
            preserveNewFocus(event);
            if (event.defaultPrevented) return;
            const prompt = document.getElementById(promptId);
            if (!prompt) return;
            event.preventDefault();
            prompt.focus({ preventScroll: true });
          }}
        >
          {onAgents ? (
            <section className="no-providers">
              <span>No providers available</span>
              <button
                className="soft-btn"
                onClick={() => {
                  changeOpen(false);
                  onAgents();
                }}
              >
                Manage providers
              </button>
            </section>
          ) : (
            <>
              {notice}
              <section className="model-selection">
                <Command
                  loop
                  label="Models"
                  shouldFilter={false}
                  onKeyDownCapture={(event) => {
                    keyboardChoice.current =
                      event.key === "Enter" && !event.nativeEvent.isComposing;
                  }}
                  onPointerDownCapture={() => {
                    keyboardChoice.current = false;
                  }}
                >
                  <div className="model-search">
                    <Search aria-hidden />
                    <Command.Input
                      dir="auto"
                      ref={input}
                      value={query}
                      onValueChange={setQuery}
                      placeholder="Search models"
                    />
                  </div>
                  <section className="model-results">
                    <span>
                      Model
                      {setCoding && rows.length > 0 && (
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
                      {!visibleRows.length && !visibleConnections.length && (
                        <div cmdk-empty="" role="option" aria-disabled="true" aria-selected="false">
                          No matching models
                        </div>
                      )}
                      {visibleRows.map((row) => {
                        const { agent, choice, name, detail, selected, recommended } = row;
                        const active = provider === agent.id;
                        const hint = detail ?? (!active && description ? agent.name : null);
                        const id = JSON.stringify([agent.id, choice.id]);
                        return (
                          <Command.Item
                            key={id}
                            value={id}
                            title={[agent.name, recommended ? name : choice.name, choice.group]
                              .filter(Boolean)
                              .join(" / ")}
                            disabled={row.disabled}
                            aria-busy={row.pending || undefined}
                            aria-current={selected || undefined}
                            onSelect={() => {
                              if (keyboardChoice.current || closeOnChoice) {
                                keyboardChoice.current = false;
                                returnToPrompt.current = true;
                                changeOpen(false);
                              } else setQuery("");
                              row.select();
                            }}
                          >
                            <AgentIcon provider={agent.id} />
                            <span>{name}</span>
                            {row.pending && <small>Applying…</small>}
                            {row.similar && <small>Similar</small>}
                            {recommended && <span className="model-default">Default</span>}
                            {hint && <small>{hint}</small>}
                            {coding && (
                              <span className="model-score">{row.rating ?? "No score"}</span>
                            )}
                            {selected && <Check className="model-check" aria-hidden />}
                          </Command.Item>
                        );
                      })}
                      {renderConnections?.(visibleConnections, () => setQuery(""))}
                    </Command.List>
                  </section>
                </Command>
                <Popover.Close
                  className="text-action model-done"
                  onClick={() => {
                    returnToPrompt.current = true;
                    if (promptId) document.getElementById(promptId)?.focus({ preventScroll: true });
                  }}
                >
                  Done
                </Popover.Close>
                {filters}
                {options}
              </section>
              {coding && rows.length > 0 && (
                <ScoreNote
                  found={rows.some((row) => row.rating !== undefined)}
                  onSidebar={() => changeOpen(false)}
                />
              )}
              {children}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
