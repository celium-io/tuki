import { useAgents } from "../agents/agents";
import { useState } from "react";
import type { ConfigOption, ThreadDefaults } from "@tuki/protocol";
import { useHost } from "../host/host";
import { isFullAccess, savedAccessName } from "../chat/SessionOption";
import { effortOption } from "../chat/modelChoices";
import { usePreferences } from "./store";

export function ThreadOptions({
  scope,
  parent,
  agent,
  options,
}: {
  scope: string;
  parent: string;
  agent: string;
  options: ConfigOption[];
}) {
  const host = useHost();
  const all = usePreferences((s) => s.threadDefaults);
  const own = all[scope] ?? {};
  const savedAccess = usePreferences((s) => s.accessDefaults[agent]);
  const installed = useAgents((s) => s.all.find((a) => a.id === agent));
  const access =
    installed?.enabled && savedAccess?.installation === (installed.revision ?? null)
      ? savedAccess
      : undefined;
  const project = parent && parent !== scope ? all[parent] : undefined;
  const server = scope ? all[""] : undefined;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [reset, setReset] = useState(0);
  function inheritedFrom(key: keyof ThreadDefaults) {
    return [project, server].find((scope) =>
      key === "approvals" ? scope?.approvals?.provider === agent : scope?.[key] !== undefined,
    );
  }
  function source(key: keyof ThreadDefaults) {
    if (own[key] !== undefined)
      return !scope ? "Server default" : scope === parent ? "This project" : "This folder";
    const inherited = inheritedFrom(key);
    if (inherited)
      return inherited === project ? "Inherited from project" : "Inherited from server";
    return key === "effort" ? "Agent default" : "Tuki default";
  }
  async function save(patch: ThreadDefaults) {
    setPending(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "setThreadDefaults",
        root: scope || null,
        expected: own,
        defaults: { ...own, ...patch },
      });
    } catch (e) {
      setReset((previous) => previous + 1);
      setError(e instanceof Error ? e.message : "Could not save new thread settings.");
    } finally {
      setPending(false);
    }
  }
  function picker(key: "effort" | "approvals", label: string, option?: ConfigOption) {
    const saved = own[key];
    const inherited = inheritedFrom(key)?.[key];
    const otherAccount = key === "approvals" && saved && saved.provider !== agent;
    const selected = otherAccount ? inherited : (saved ?? inherited);
    const unavailable =
      selected &&
      (agent !== selected.provider ||
        (options.length > 0 && !option?.choices.some((c) => c.id === selected.value)));
    return (
      <div className="prefs-field">
        <div>
          <label htmlFor={"new-" + key}>{label}</label>
          <div id={"new-" + key + "-description"}>
            <small>{source(key)}</small>
            {otherAccount && (
              <small>
                Saved for another account.{" "}
                {inherited
                  ? "Inherited mode · " +
                    (option?.choices.find((c) => c.id === inherited.value)?.name ??
                      savedAccessName(inherited.value))
                  : "This account uses its default."}
              </small>
            )}
            {key === "approvals" && access && !selected && (
              <small>
                Account default ·{" "}
                {isFullAccess(access.value)
                  ? "Full access"
                  : (option?.choices.find((c) => c.id === access.value)?.name ??
                    savedAccessName(access.value))}
                . Manage in Account access.
              </small>
            )}
            {unavailable && (
              <small role="alert">Unavailable for this account. Choose another value.</small>
            )}
            {!option && agent && !selected && (
              <small>
                {options.length
                  ? "Not offered by this agent"
                  : "Connect the agent to see available choices"}
              </small>
            )}
            {key === "approvals" &&
              selected &&
              !(access?.value === selected.value && selected.provider === agent) &&
              !["default", "plan", "read-only"].includes(selected.value) && (
                <small>Confirm this mode in each new thread before sending.</small>
              )}
          </div>
        </div>
        <select
          id={"new-" + key}
          aria-describedby={"new-" + key + "-description"}
          disabled={pending || (!option && !saved)}
          value={saved?.value ?? ""}
          onChange={(e) =>
            void save({
              [key]: e.target.value ? { provider: agent, value: e.target.value } : undefined,
            })
          }
        >
          <option value="">
            {inherited
              ? "Inherit · " +
                (option?.choices.find((c) => c.id === inherited.value)?.name ?? inherited.value)
              : key === "approvals"
                ? "Account default"
                : "Agent default"}
          </option>
          {saved && !option?.choices.some((c) => c.id === saved.value) && (
            <option value={saved.value}>{saved.value}</option>
          )}
          {option?.choices.map((c) => (
            <option key={c.id} value={c.id}>
              {key === "approvals" && isFullAccess(c.id) ? "Full access" : c.name}
            </option>
          ))}
        </select>
      </div>
    );
  }
  const checkout = project?.checkout ?? server?.checkout ?? "current";
  const submodules = project?.submodules ?? server?.submodules;
  function fieldLabel(key: keyof ThreadDefaults, label: string) {
    return (
      <div>
        <label htmlFor={"new-" + key}>{label}</label>
        <small id={"new-" + key + "-description"}>{source(key)}</small>
      </div>
    );
  }
  function pathField(key: "branchPrefix" | "worktreeFolder", label: string, placeholder: string) {
    const value = own[key] ?? "";
    return (
      <div className="prefs-field">
        {fieldLabel(key, label)}
        <input
          key={reset + ":" + value}
          id={"new-" + key}
          aria-describedby={"new-" + key + "-description"}
          disabled={pending}
          type="text"
          defaultValue={value}
          placeholder={project?.[key] ?? server?.[key] ?? placeholder}
          onBlur={(e) => {
            const text = e.target.value.trim();
            if (text !== value) void save({ [key]: text || undefined });
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      </div>
    );
  }
  return (
    <>
      {picker("effort", "Effort", effortOption(options))}
      {picker(
        "approvals",
        "Approval mode",
        options.find((o) => o.id === "mode"),
      )}
      <div className="prefs-field">
        {fieldLabel("checkout", "Checkout")}
        <select
          id="new-checkout"
          aria-describedby="new-checkout-description"
          disabled={pending}
          value={own.checkout ?? ""}
          onChange={(e) =>
            void save({ checkout: (e.target.value || undefined) as ThreadDefaults["checkout"] })
          }
        >
          <option value="">
            {scope ? "Inherit · " : "Default · "}
            {checkout === "current" ? "Current folder" : "New worktree"}
          </option>
          <option value="current">Current folder</option>
          <option value="worktree">New worktree</option>
        </select>
      </div>
      <details>
        <summary>Worktrees</summary>
        {pathField("branchPrefix", "Branch prefix", "feature/")}
        {pathField("worktreeFolder", "Folder for new worktrees", "Managed by Tuki")}
        <div className="prefs-field">
          {fieldLabel("submodules", "Initialize nested submodules")}
          <select
            id="new-submodules"
            aria-describedby="new-submodules-description"
            disabled={pending}
            value={own.submodules === undefined ? "" : String(own.submodules)}
            onChange={(e) =>
              void save({ submodules: e.target.value ? e.target.value === "true" : undefined })
            }
          >
            <option value="">
              {scope ? "Inherit · " : "Default · "}
              {submodules ? "On" : "Off"}
            </option>
            <option value="true">On</option>
            <option value="false">Off</option>
          </select>
        </div>
      </details>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
