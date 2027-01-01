import { Monitor, Moon, RotateCcw, Sun, TriangleAlert } from "lucide-react";
import { alertKey, alertMode, previewKey, previewMode } from "../transport/notifications";
import { useState, useEffect } from "react";
import { usePreferences, useProjectIcon, useProjectLabel } from "./store";
import { ProjectSettings } from "./ProjectSettings";
import { useAgents, useProviderName } from "../agents/agents";
import { useChats, primaryRoot } from "../chat/state";
import { keyLabel } from "../platform/keys";
import { UpdateSettings } from "../app/DesktopUpdates";
import { Backups } from "./Backups";
import { Phones } from "./Phones";
import { LinkedHosts } from "./LinkedHosts";
import { ContextUnifier } from "./ContextUnifier";
import { DictationSettings } from "./DictationSettings";
import { SuggestionSettings } from "./SuggestionSettings";
import { Choices } from "../Choices";
import { labFeatures } from "./lab";
import { useHost } from "../host/host";

const themes = [
  { value: "tuki", label: "Tuki", Icon: Moon },
  { value: "light", label: "Light", Icon: Sun },
  { value: "system", label: "System", Icon: Monitor },
] as const;

const modifiedEnter = keyLabel("Ctrl+Enter").replace("+", " + ");

function Alerts() {
  const host = useHost();
  const native = host.platform?.notifications;
  const [supported, setSupported] = useState(
    !native && window.isSecureContext && typeof Notification !== "undefined",
  );
  const [mode, setMode] = useState(alertMode);
  const [preview, setPreview] = useState<string>(previewMode);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (native)
      void native
        .supported()
        .then(setSupported)
        .catch(() => setSupported(false));
  }, [native]);
  async function change(value: string) {
    setPending(true);
    setError("");
    try {
      if (value !== "off" && !native && (await Notification.requestPermission()) !== "granted") {
        setError("Allow notifications in your browser to receive alerts.");
        value = "off";
      }
      localStorage.setItem(alertKey, value);
      setMode(value);
    } catch {
      setError("Could not enable notifications here. Check your system settings.");
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <section className="prefs-section">
        <h2>Notifications</h2>
        <div className="prefs-field">
          <span>On this device</span>
          <Choices
            label="On this device"
            value={mode}
            disabled={!supported || pending}
            onChange={(value) => void change(value)}
            choices={[
              { id: "off", name: "Off" },
              { id: "attention", name: "Needs attention" },
              { id: "all", name: "Attention and finished turns" },
            ]}
          />
        </div>
        {!supported && <p>Notifications are unavailable here.</p>}
        {error && <p role="alert">{error}</p>}
      </section>
      {supported && mode !== "off" && (
        <section className="prefs-section">
          <h2>Lock screen privacy</h2>
          <div className="prefs-field">
            <span>Notification details</span>
            <Choices
              label="Notification details"
              value={preview}
              choices={[
                { id: "private", name: "Private" },
                { id: "project", name: "Project name" },
                { id: "thread", name: "Project and title" },
              ]}
              onChange={(value) => {
                try {
                  localStorage.setItem(previewKey, value);
                  setPreview(value);
                  setError("");
                } catch {
                  setError("Could not save notification details on this device.");
                }
              }}
            />
          </div>
          <p>Names may appear on the lock screen. Thread titles can contain prompt text.</p>
        </section>
      )}
    </>
  );
}

export function Settings({ projects }: { projects: string[] }) {
  const host = useHost();
  const providerName = useProviderName();
  const preferences = usePreferences();
  const {
    theme,
    customThemes,
    fontSize,
    provider,
    autoResume,
    openLinksExternally,
    sendKey,
    overrides,
    update,
    setProjectProvider,
    reset,
  } = preferences;
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = (...terms: string[]) => {
    const text = terms.join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const [requestedScope, setScope] = useState("");
  const folders = useChats((s) => s.projectFolders);
  const linking = useChats((s) => !!s.hosts);
  const projectLabel = useProjectLabel();
  const projectIcon = useProjectIcon();
  const scope = projects.includes(requestedScope) ? requestedScope : "";
  const [confirm, setConfirm] = useState(false);
  const [failure, setFailure] = useState<{ field: string; message: string }>();
  function chooseTheme(theme: string) {
    setFailure(undefined);
    update({ theme }, (error) => setFailure({ field: "theme", message: error.message }));
  }
  const selected = scope ? overrides[scope] : provider;
  const fallback = primaryRoot(folders, scope);
  const agents = useAgents((state) => state.all);
  const enabled = agents.filter((a) => a.enabled);
  const only =
    enabled.length === 1 && selected && enabled[0]?.id !== selected ? enabled[0] : undefined;
  function changeProvider(value: string) {
    if (value && !agents.some((a) => a.id === value && a.enabled)) return;
    if (scope) setProjectProvider(scope, value || null);
    else if (value) update({ provider: value });
  }

  return (
    <>
      <p>Settings are shared across clients except where noted.</p>
      <input
        className="settings-search"
        type="search"
        aria-label="Search settings"
        placeholder="Search settings"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="settings-results">
        {host.platform?.updates &&
          matches("updates nightly version download automatically release notes") && (
            <UpdateSettings updates={host.platform.updates} />
          )}
        <section
          className="prefs-section"
          hidden={
            !matches(
              "appearance theme dark chat font size",
              ...themes.map(({ label }) => label),
              ...Object.keys(customThemes),
            )
          }
        >
          <h2>Appearance</h2>
          <div className="prefs-field prefs-themes">
            <span>Theme</span>
            <div className="prefs-choice" role="radiogroup" aria-label="Theme">
              {themes.map(({ value, label, Icon }) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="theme"
                    value={value}
                    checked={value === theme}
                    onChange={() => chooseTheme(value)}
                  />
                  <Icon />
                  {label}
                </label>
              ))}
              {Object.entries(customThemes).map(([name, { colors }]) => (
                <label key={name}>
                  <input
                    type="radio"
                    name="theme"
                    value={name}
                    checked={name === theme}
                    onChange={() => chooseTheme(name)}
                  />
                  <i aria-hidden="true" style={{ backgroundColor: colors.accent }} />
                  {name}
                </label>
              ))}
            </div>
          </div>
          {failure?.field === "theme" && <p role="alert">{failure.message}</p>}
          <div className="prefs-field">
            <label htmlFor="chat-size">Chat font size</label>
            <div className="prefs-size">
              <input
                id="chat-size"
                type="range"
                min={12}
                max={22}
                value={fontSize}
                onChange={(event) => update({ fontSize: event.target.valueAsNumber })}
              />
              <output htmlFor="chat-size">{fontSize} px</output>
            </div>
          </div>
          <div className="prefs-preview" style={{ fontSize }}>
            <span aria-hidden="true">›</span>
            <span>
              Run <code>cargo test</code> in this project.
            </span>
          </div>
        </section>
        {linking &&
          host.platform?.manageHosts &&
          matches("linked hosts link computer private access share revoke refresh") && (
            <LinkedHosts manage={host.platform.manageHosts} />
          )}
        {host.platform?.managePhones && (
          <div
            hidden={
              !matches("phone access pair a phone paired devices revoke refresh copy private link")
            }
          >
            <Phones manage={host.platform.managePhones} />
          </div>
        )}

        <div
          hidden={
            !matches(
              "notifications on this device off needs attention and finished turns alerts lock screen privacy notification details private project name title",
            )
          }
        >
          <Alerts />
        </div>
        {(!host.platform || host.platform.capabilities.openLinks) && (
          <section
            className="prefs-section"
            hidden={!matches("links open web links in browser sidebar external")}
          >
            <h2>Links</h2>
            <div className="prefs-field">
              <span>
                Open web links in
                <small>Right-click a link to choose where to open it once.</small>
              </span>
              <Choices
                label="Open web links in"
                value={openLinksExternally ? "external" : "sidebar"}
                onChange={(value) => update({ openLinksExternally: value === "external" })}
                choices={[
                  { id: "sidebar", name: "Sidebar browser" },
                  { id: "external", name: "External browser" },
                ]}
              />
            </div>
          </section>
        )}
        <section
          className="prefs-section"
          hidden={
            !matches(
              "composer send message keyboard shortcut shift ctrl + enter cmd command",
              "suggest next prompt suggestions model tab",
              modifiedEnter,
            )
          }
        >
          <h2>Composer</h2>
          <div className="prefs-field">
            <span>
              Send message<small>Shift + Enter always adds a new line.</small>
            </span>
            <Choices
              label="Send message"
              value={sendKey}
              onChange={(value) => update({ sendKey: value === "enter" ? "enter" : "mod-enter" })}
              choices={[
                { id: "enter", name: "Enter" },
                { id: "mod-enter", name: modifiedEnter },
              ]}
            />
          </div>
          <SuggestionSettings />
        </section>

        <div
          hidden={
            !matches(
              "dictation on this device voice microphone speech spoken language recognizer model download",
            )
          }
        >
          <DictationSettings />
        </div>

        <section
          className="prefs-section"
          hidden={
            !matches(
              "threads automatically resume interrupted settle idle days pull request merged closed",
            )
          }
        >
          <h2>Threads</h2>
          <div className="prefs-field">
            <label htmlFor="settle-idle">
              Settle idle threads automatically
              <small>Only when all work is finished. Pinned and snoozed threads stay put.</small>
            </label>
            <input
              type="checkbox"
              id="settle-idle"
              checked={!!preferences.settleIdleDays}
              onChange={(e) => update({ settleIdleDays: e.target.checked ? 14 : 0 })}
            />
          </div>
          {!!preferences.settleIdleDays && (
            <div className="prefs-field">
              <label htmlFor="idle-days">Days without activity</label>
              <input
                key={preferences.settleIdleDays}
                id="idle-days"
                type="number"
                min="1"
                max="3650"
                required
                defaultValue={preferences.settleIdleDays}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                onBlur={(e) => {
                  const input = e.currentTarget;
                  if (input.validity.valid && input.valueAsNumber !== preferences.settleIdleDays)
                    update({ settleIdleDays: input.valueAsNumber });
                  else input.value = String(preferences.settleIdleDays);
                }}
              />
            </div>
          )}
          <div className="prefs-field">
            <label htmlFor="settle-pr">
              Settle after a pull request merges or closes
              <small>
                This host checks linked pull requests on startup and every five minutes. Unfinished
                work stays active.
              </small>
            </label>
            <input
              type="checkbox"
              id="settle-pr"
              checked={preferences.settleClosedPulls}
              onChange={(e) => update({ settleClosedPulls: e.target.checked })}
            />
          </div>
          <div className="prefs-field">
            <label htmlFor="auto-resume">
              Automatically resume interrupted threads
              <small>
                When the server restarts, ask the same agent to check progress and continue. This
                can use additional tokens.
              </small>
            </label>
            <input
              type="checkbox"
              id="auto-resume"
              checked={autoResume}
              onChange={(event) => update({ autoResume: event.target.checked })}
            />
          </div>
        </section>
        <section
          className="prefs-section"
          hidden={!matches("new threads apply to default provider agent project server override")}
        >
          <h2>New threads</h2>
          <div className="prefs-field">
            <label htmlFor="project-scope">
              Apply to<small>Project choices override the server default.</small>
            </label>
            <select
              id="project-scope"
              value={scope}
              title={scope || "Server default"}
              onChange={(event) => setScope(event.target.value)}
            >
              <option value="">Server default</option>
              {projects.map((path) => (
                <option key={path} value={path}>
                  {projectIcon(path) && projectIcon(path) + " "}
                  {projectLabel(path)}
                  {overrides[path] ? " · " + providerName(overrides[path]) : ""} — {path}
                </option>
              ))}
            </select>
          </div>
          <div className="prefs-field">
            <label htmlFor="default-provider">
              Default provider
              <small>
                {only
                  ? "New threads use " + only.name + " while it is the only enabled agent."
                  : "Existing threads keep their current agent."}
              </small>
            </label>
            <select
              id="default-provider"
              disabled={!agents.length}
              value={agents.length ? (selected ?? "") : ""}
              onChange={(event) => changeProvider(event.target.value)}
            >
              {!agents.length && <option value="">No agents enabled</option>}
              {!!agents.length && scope && (
                <option value="">
                  Inherit {providerName((scope !== fallback && overrides[fallback]) || provider)}
                </option>
              )}
              {!!agents.length && selected && !agents.some((a) => a.id === selected) && (
                <option value={selected} disabled>
                  {providerName(selected)} (unavailable)
                </option>
              )}
              {agents
                .filter((a) => a.enabled || a.id === selected)
                .map((a) => (
                  <option key={a.id} value={a.id} disabled={!a.enabled}>
                    {a.name}
                    {!a.enabled && " (disabled)"}
                  </option>
                ))}
            </select>
          </div>
        </section>

        <div hidden={!matches("projects display name and icon remove reopen")}>
          <ProjectSettings />
        </div>

        <section
          className="prefs-section prefs-lab"
          hidden={!matches("lab experimental", ...labFeatures.map(({ title }) => title))}
          aria-labelledby="lab"
          aria-describedby="lab-warning lab-scope"
        >
          <h2 id="lab">Lab</h2>
          <p id="lab-warning" className="lab-warning">
            <TriangleAlert aria-hidden="true" />
            <span>
              <strong>These features are experimental.</strong> They may change or stop working.
              Workflows and scheduled tasks can edit files and use agent credits without you
              present.
            </span>
          </p>
          <p id="lab-scope">
            These switches affect everyone on this server. Save edits before turning a feature off.
            Tuki closes it in all windows, keeps saved items and pauses any tasks or triggers it
            controls. Resume each task or trigger individually.
          </p>
          {labFeatures.map(({ setting, title, description }) => (
            <label key={setting} className="prefs-field">
              <span>
                {title}
                <small id={setting}>{description}</small>
                {failure?.field === setting && <small role="alert">{failure.message}</small>}
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-label={title}
                aria-describedby={setting}
                checked={preferences[setting]}
                onChange={(event) => {
                  setFailure(undefined);
                  update({ [setting]: event.target.checked }, (error) =>
                    setFailure({ field: setting, message: error.message }),
                  );
                }}
              />
            </label>
          ))}
        </section>
        <div hidden={!matches("context unifier skills instructions memories sync")}>
          <ContextUnifier />
        </div>
        <div hidden={!matches("backup and restore export import")}>
          <Backups api={host.platform?.backups} />
        </div>
        <div className="prefs-reset" hidden={!matches("reset restore defaults")}>
          {confirm ? (
            <>
              <span>
                Reset shared settings and project provider overrides? This turns off all Lab
                features, restores the original Home layout, pauses scheduled tasks and workflow
                triggers, and turns on browser control and workspace tools for new threads.
              </span>
              <button onClick={() => setConfirm(false)}>Cancel</button>
              <button
                className="prefs-confirm"
                onClick={() => {
                  setFailure(undefined);
                  reset((error) => setFailure({ field: "reset", message: error.message }));
                  setScope("");
                  setConfirm(false);
                }}
              >
                Reset settings
              </button>
            </>
          ) : (
            <button
              onClick={() => {
                setFailure(undefined);
                setConfirm(true);
              }}
            >
              <RotateCcw />
              Restore defaults
            </button>
          )}
          {failure?.field === "reset" && <p role="alert">{failure.message}</p>}
        </div>
        <p className="settings-empty" role="status">
          No matching settings
        </p>
      </div>
    </>
  );
}
