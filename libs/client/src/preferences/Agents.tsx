import { SettingHelp } from "./SettingHelp";
import type { AgentAccountStatus } from "@tuki/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  detectedAction,
  providerIdForRelease,
  registryInstallation,
  type DetectedAgent,
} from "../platform/agentRegistry";
import { AgentIcon } from "../agents/AgentIcon";
import {
  agentGroups,
  availableUpdate,
  checkAgentUpdates,
  setInstalled,
  useAgents,
} from "../agents/agents";
import { useChats } from "../chat/store";
import { AgentAccount } from "../chat/AgentAccount";
import { AgentCard } from "./AgentCard";
import "./agents.css";
import { useHost } from "../host/host";

const featured = [
  "claude-acp",
  "codex-acp",
  "antigravity-acp",
  "opencode",
  "gemini",
  "github-copilot-cli",
  "pi-acp",
  "cursor",
  "grok-build",
  "muse-code",
  "kiro",
];
function order(id: string) {
  const i = featured.indexOf(id);
  return i < 0 ? featured.length : i;
}

export function Agents() {
  const host = useHost();
  const { all, releases, checking, updating, installing, lastCheck, checkError } = useAgents();
  const api = host.platform.agents;
  const desktop = api.canInstall !== false;
  const threads = useChats((s) => s.threads);
  const [account, setAccount] = useState<{ provider: string; workspace: string }>();
  const [statuses, setStatuses] = useState<AgentAccountStatus[]>([]);
  useEffect(() => {
    if (desktop && !host.agents.getState().lastCheck) void checkAgentUpdates(host, "browse");
  }, [host, desktop]);
  useEffect(() => {
    // Show what each agent reported last. Opening settings must not start them all.
    let current = true;
    host.platform.remote.request({ type: "agentAccounts" }).then(
      (list) => current && setStatuses(list),
      () => current && setStatuses([]),
    );
    return () => {
      current = false;
    };
  }, [all, account]);
  const entries = useMemo(
    () => [...releases].sort((a, b) => order(a.id) - order(b.id) || a.name.localeCompare(b.name)),
    [releases],
  );
  const [catalogOpen, setCatalogOpen] = useState(!all.length);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState("");
  const [target, setTarget] = useState<string>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [detected, setDetected] = useState<DetectedAgent[]>();
  const { detect, useDetected } = api;
  const scan = useCallback(
    () =>
      detect?.().then(setDetected, () => {
        setDetected([]);
        setError("Could not check local programs. Refresh to retry.");
      }),
    [detect],
  );
  useEffect(() => {
    if (desktop && catalogOpen) void scan();
  }, [desktop, catalogOpen, scan]);

  async function run(label: string, work: () => Promise<void>, row?: string) {
    setTarget(row);
    setPending(label);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (e) {
      setError(String(e).replace(/^Error: Error invoking remote method '[^']+': Error: /, ""));
    } finally {
      setPending("");
    }
  }
  const groups = agentGroups(all);
  const matches = (...names: string[]) =>
    names.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const local = (useDetected ? (detected ?? []) : []).flatMap((agent) => {
    const action = detectedAction(all, agent.id, threads);
    return action && matches(agent.name, agent.id) ? [{ agent, action }] : [];
  });
  const found = entries.filter((entry) => matches(entry.name, entry.id));
  const added = found.filter((entry) => registryInstallation(all, entry.id));
  const offered = found.filter(
    (entry) =>
      !added.includes(entry) &&
      // Without a local adapter, the row above already installs this release.
      !local.some(({ agent }) => !agent.adapter && agent.id === providerIdForRelease(entry.id)),
  );

  // An install can also start in the background, without an action on this page.
  function placeOf(id: string) {
    if (groups.some(({ agent }) => agent.id === id)) return "agent/" + id;
    if (local.some(({ agent }) => agent.id === id)) return "local/" + id;
    return "registry/" + offered.find((entry) => providerIdForRelease(entry.id) === id)?.id;
  }
  const place = !pending && installing ? placeOf(installing.id) : target;
  const shown = [
    ...groups.map(({ agent }) => "agent/" + agent.id),
    ...(catalogOpen ? local.map(({ agent }) => "local/" + agent.id) : []),
    ...(catalogOpen ? offered.map((entry) => "registry/" + entry.id) : []),
  ].includes(place ?? "");
  const progress = installing?.progress;
  const busy = !!pending || !!installing || !!updating;
  const feedback = error ? (
    <p className="danger" role="alert">
      {error}
    </p>
  ) : progress ? (
    <div className="install-progress">
      <span role="status">{progress.stage}…</span>
      {progress.percent !== undefined && <span>{progress.percent}%</span>}
      <progress aria-label={pending || "Installing agent"} value={progress.percent} max={100} />
    </div>
  ) : pending || notice ? (
    <p role="status">{pending || notice}</p>
  ) : null;
  const feedbackAt = (key: string) => place === key && feedback;
  const failedAt = (key: string) => place === key && !!error;

  return (
    <>
      <section className="prefs-section agent-list">
        <h2 data-setting="accounts">
          Your agents
          {!desktop && (
            <SettingHelp
              label="desktop app actions"
              text="Use the Tuki desktop app to install or update agents and to add, rename, or remove accounts."
            />
          )}
        </h2>
        {!shown && feedback}
        {groups.map((group) => {
          const { agent } = group;
          const { id, revision } = agent;
          const name = agent.account?.agentName ?? agent.name;
          const update = desktop ? availableUpdate(agent, releases) : undefined;
          const at = "agent/" + id;
          const managed = !!agent.installId || id.startsWith("registry-");
          return (
            <AgentCard
              key={agent.installId ?? id}
              group={group}
              statuses={statuses}
              update={update?.version}
              desktop={desktop}
              busy={busy}
              feedback={feedbackAt(at)}
              run={(label, work) => run(label, work, at)}
              onAccount={(provider) => {
                // Sign-in needs an open working directory, never a conversation or its queue.
                const { projectFolders, projects, unavailableFolders } = host.chats.getState();
                const available = (root: string) => !unavailableFolders?.has(root);
                const workspace =
                  projectFolders?.find((f) => f.kind === "scratch" && available(f.root))?.root ??
                  projects.find(available);
                setError("");
                if (workspace) setAccount({ provider, workspace });
                else setError("Open a project before signing in.");
              }}
              onUpdate={() =>
                void run(
                  "Updating " + name + "…",
                  async () => {
                    const result = await api.install(update!.id, update!.version, revision);
                    if (result === "cancelled") return;
                    setInstalled(host, result);
                    setNotice(name + " " + update!.version + " installed.");
                  },
                  at,
                )
              }
              onToggle={() =>
                void run(
                  "Saving…",
                  async () => setInstalled(host, await api.enable(id, !agent.enabled, revision!)),
                  at,
                )
              }
              onRemove={() => {
                const kept =
                  group.accounts.length > 1
                    ? " Added accounts keep their folders and return if you add it again."
                    : "";
                if (
                  !window.confirm(
                    managed
                      ? `Uninstall ${name}? This removes its defaults. Conversation history stays.${kept} Clean up old versions separately to delete managed files.`
                      : `Remove ${name} from Tuki? Its defaults will be removed. Your local programs and conversation history will stay.${kept}`,
                  )
                )
                  return;
                void run(
                  managed ? "Uninstalling…" : "Removing…",
                  async () => {
                    const remaining = await api.uninstall(id, revision!);
                    setInstalled(host, remaining);
                    if (!remaining.length) setCatalogOpen(true);
                  },
                  at,
                );
              }}
            />
          );
        })}
      </section>
      {desktop && (
        <details
          className="agent-list agent-catalog"
          open={catalogOpen}
          onToggle={(event) => setCatalogOpen(event.currentTarget.open)}
        >
          <summary>Add an agent</summary>
          <div className="agent-search">
            <input
              dir="auto"
              type="search"
              placeholder="Search agents"
              data-setting="install"
              aria-label="Search agents"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              className="soft-btn"
              disabled={busy || checking}
              data-tooltip="Check this computer and the ACP Registry"
              onClick={() => {
                setError("");
                setNotice("");
                setTarget(undefined);
                void scan();
                void checkAgentUpdates(host, "refresh");
              }}
            >
              Refresh
            </button>
          </div>
          {checking && <p role="status">Loading the ACP Registry…</p>}
          {checkError && (
            <p className="danger" role="alert">
              {checkError}
            </p>
          )}
          {local.map(({ agent, action }) => {
            const at = "local/" + agent.id;
            return (
              <div className="prefs-field" key={at}>
                <div>
                  <strong>
                    <AgentIcon provider={agent.id} /> {agent.name}
                  </strong>
                  {action === "restore" && (
                    <small>
                      Saved chats use this provider. Your registry installation stays separate.
                    </small>
                  )}
                  <small>
                    Found on this computer.{" "}
                    {agent.adapter
                      ? "Its ACP adapter is installed."
                      : "Review the ACP adapter before downloading it."}
                  </small>
                  {feedbackAt(at)}
                </div>
                <button
                  className="soft-btn"
                  disabled={busy}
                  data-tooltip={
                    agent.adapter
                      ? "Review and enable " + agent.name
                      : "Review the adapter for " + agent.name
                  }
                  onClick={() =>
                    run(
                      "Setting up " + agent.name + "…",
                      async () => {
                        const result = await useDetected!(agent);
                        if (result === "cancelled") return;
                        setInstalled(host, result);
                        if (result.some((item) => item.id === agent.id && item.enabled))
                          setNotice(agent.name + " added.");
                      },
                      at,
                    )
                  }
                >
                  {failedAt(at)
                    ? "Try again"
                    : agent.adapter
                      ? "Use " + agent.name
                      : "Install adapter"}
                </button>
              </div>
            );
          })}
          {offered.map((entry) => {
            const at = "registry/" + entry.id;
            return (
              <div key={at} className="prefs-field">
                <div>
                  <div className="agent-summary">
                    <strong>
                      <AgentIcon provider={providerIdForRelease(entry.id)} /> {entry.name}
                    </strong>
                    <small>
                      {entry.version}
                      {entry.kind && " · "}
                      {entry.kind === "unsupported" ? "Unavailable on this platform" : entry.kind}
                    </small>
                  </div>
                  {entry.description && <p>{entry.description}</p>}
                  {feedbackAt(at)}
                </div>
                <button
                  className="soft-btn"
                  title={entry.source}
                  disabled={busy || checking || !entry.source}
                  onClick={() =>
                    run(
                      "Installing " + entry.name + "…",
                      async () => {
                        const result = await api.install(entry.id, entry.version);
                        if (result === "cancelled") return;
                        setInstalled(host, result);
                        setNotice(entry.name + " " + entry.version + " installed.");
                      },
                      at,
                    )
                  }
                >
                  {!entry.source ? "Unavailable" : failedAt(at) ? "Try again" : "Install"}
                </button>
              </div>
            );
          })}
          {!checking && lastCheck && !local.length && !offered.length && (
            <p>
              {added.length && query.trim()
                ? added.map((entry) => entry.name).join(", ") + " is already added."
                : added.length
                  ? "You added every available agent."
                  : "No agents found."}
            </p>
          )}
          <div className="agent-footer">
            {lastCheck && <small>Last checked {new Date(lastCheck).toLocaleString()}</small>}
            <button
              className="text-action"
              disabled={busy}
              onClick={() => {
                if (
                  !window.confirm(
                    "Permanently delete managed files for replaced or uninstalled agents? Active versions and unrecognized folders will stay.",
                  )
                )
                  return;
                void run("Cleaning up…", async () => {
                  const { removed, retained } = await api.clean();
                  setNotice(
                    `Removed ${removed} old installations. ${retained} could not be safely removed.`,
                  );
                });
              }}
            >
              Clean up old versions
            </button>
          </div>
        </details>
      )}
      {account && (
        <AgentAccount
          key={account.provider}
          provider={account.provider}
          workspace={account.workspace}
          close={() => setAccount(undefined)}
        />
      )}
    </>
  );
}
