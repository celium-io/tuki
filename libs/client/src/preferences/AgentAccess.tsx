import { SettingHelp } from "./SettingHelp";
import { useState } from "react";
import type { IdleAgentReview } from "@tuki/protocol";
import { useHost } from "../host/host";
import { usePreferences } from "./store";

export function IdleAgents() {
  const { platform } = useHost();
  const [review, setReview] = useState<IdleAgentReview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  if (!platform.capabilities.manageHost) return null;

  async function check(confirmed?: IdleAgentReview) {
    setPending(true);
    setNotice("");
    setError("");
    setReview(undefined);
    try {
      if (confirmed) {
        await platform.remote.request({
          type: "disconnectIdleAgents",
          revision: confirmed.revision,
        });
        const count = confirmed.threads.length;
        setNotice(count === 1 ? "Disconnected 1 agent." : "Disconnected " + count + " agents.");
      } else {
        const result = await platform.remote.request({ type: "reviewIdleAgents" });
        if (result.threads.length) setReview(result);
        else setNotice("No idle agents are available to disconnect.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check idle agents.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="idle-agents" data-setting="idle">
      {!review && (
        <button className="text-action" disabled={pending} onClick={() => void check()}>
          Review idle agents
        </button>
      )}
      {review && (
        <div role="group" aria-label="Disconnect idle agents">
          <p>
            Disconnect these agents? Tuki will check their model and approval mode before sending
            your next message.
          </p>
          <ul>
            {review.threads.map((item) => (
              <li key={item.id}>
                <bdi>{item.title || "Untitled thread"}</bdi>
                {item.granted && " · Session access will end"}
              </li>
            ))}
          </ul>
          <p>
            Browser control and workspace tools will need permission again. The agent may forget
            remembered choices.
          </p>
          <div className="access-choices">
            <button className="text-action" onClick={() => setReview(undefined)}>
              Cancel
            </button>
            <button className="text-action" onClick={() => void check(review)}>
              Disconnect idle agents
            </button>
          </div>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

const browserHelp =
  "Agents can open websites and local services, fill forms and upload project files. They can preview pages they create in Tuki even when this is off.";
const toolsHelp =
  "Agents can read chats in the same folder, change shared settings and start tasks. GitHub changes and credential requests still need approval.";
const messagesHelp =
  "Agents with access can start work in another idle thread with an empty queue, no extra permissions and no custom setup. Changing this cancels pending requests. Delegations, results and notices still work.";

export function AgentAccess() {
  const { agentMessages, defaultBrowserAccess, defaultWorkspaceTools, update } = usePreferences();
  return (
    <div className="agent-access">
      <section>
        <h2>
          Defaults for new threads
          <SettingHelp
            label="new thread permissions"
            text="Applies to main threads in all projects. Handoffs, delegated tasks and automated runs start with both off. For existing threads, open Thread details → Agent access."
          />
        </h2>
        <div className="prefs-field" data-setting="browser-default">
          <span>
            <label htmlFor="browser-default">Browser control</label>
            <SettingHelp label="browser control" text={browserHelp} />
          </span>
          <input
            id="browser-default"
            type="checkbox"
            role="switch"
            aria-label="Browser control for new threads"
            aria-description={browserHelp}
            checked={defaultBrowserAccess}
            onChange={(e) => update({ defaultBrowserAccess: e.target.checked })}
          />
        </div>
        <div className="prefs-field" data-setting="tools-default">
          <span>
            <label htmlFor="tools-default">Workspace tools</label>
            <SettingHelp label="workspace tools" text={toolsHelp} />
          </span>
          <input
            id="tools-default"
            type="checkbox"
            role="switch"
            aria-label="Workspace tools for new threads"
            aria-description={toolsHelp}
            checked={defaultWorkspaceTools}
            onChange={(e) => update({ defaultWorkspaceTools: e.target.checked })}
          />
        </div>
      </section>
      <section data-setting="messages">
        <h2>
          Agent messages <small>All agents on this host</small>
          <SettingHelp label="agent messages" text={messagesHelp} />
        </h2>
        <div
          className="access-choices"
          role="radiogroup"
          aria-label="Agent messages"
          aria-description={messagesHelp}
        >
          {(
            [
              ["off", "Off", "Block these messages, including follow-ups to delegated tasks."],
              ["onRequest", "On request", "Ask before sending each message. This is the default."],
              ["automatic", "Automatic", "Send without asking when the destination is eligible."],
            ] as const
          ).map(([mode, label, help]) => (
            <label key={mode}>
              <input
                type="radio"
                name="agent-messages"
                aria-label={label}
                aria-description={help}
                checked={agentMessages === mode}
                onChange={() => update({ agentMessages: mode })}
              />
              {label}
            </label>
          ))}
        </div>
      </section>
    </div>
  );
}
