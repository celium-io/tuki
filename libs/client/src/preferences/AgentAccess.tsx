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

export function AgentAccess() {
  const { agentMessages, defaultBrowserAccess, defaultWorkspaceTools, update } = usePreferences();
  return (
    <div className="agent-access">
      <section>
        <h2>Defaults for new threads</h2>
        <p>
          Applies to new main threads you create in any project. Existing threads stay unchanged.
        </p>
        <label data-setting="browser-default">
          Browser control
          <input
            type="checkbox"
            role="switch"
            aria-label="Browser control for new threads"
            aria-describedby="browser-default-help"
            checked={defaultBrowserAccess}
            onChange={(e) => update({ defaultBrowserAccess: e.target.checked })}
          />
        </label>
        <p id="browser-default-help">
          Let agents open websites and local services in separate tabs, fill forms and upload
          project files. When off, agents can still preview pages they create in Tuki.
        </p>
        <label data-setting="tools-default">
          Workspace tools
          <input
            type="checkbox"
            role="switch"
            aria-label="Workspace tools for new threads"
            aria-describedby="tools-default-help"
            checked={defaultWorkspaceTools}
            onChange={(e) => update({ defaultWorkspaceTools: e.target.checked })}
          />
        </label>
        <p id="tools-default-help">
          Let agents read other chats in the same folder, change shared settings and start tasks.
          GitHub changes and credential requests still need approval.
        </p>
        <p>Handoffs, delegated tasks and automated runs start with both off.</p>
      </section>
      <section data-setting="messages">
        <h2>
          Agent messages <small>All agents on this host</small>
        </h2>
        <p id="messages-help">
          When can an agent with workspace access send a message like “Review this fix” to start
          work in another existing thread?
        </p>
        <div role="radiogroup" aria-label="Agent messages" aria-describedby="messages-help">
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
                aria-describedby={"message-" + mode}
                checked={agentMessages === mode}
                onChange={() => update({ agentMessages: mode })}
              />
              {label}
              <span id={"message-" + mode}>{help}</span>
            </label>
          ))}
        </div>
        <p>New delegations, task results and notices still work in every mode.</p>
        <details>
          <summary>Which threads can receive messages?</summary>
          <p>
            The agent must already have access. The thread must be idle, with an empty queue, no
            extra permissions and no custom setup. Changing this setting cancels pending requests.
            Work already started can finish.
          </p>
        </details>
      </section>
      <details>
        <summary>Where do I change access for an existing thread?</summary>
        <p>
          Use <strong>Thread details → Agent access</strong> for browser and workspace access. For
          command and file approvals, open the model picker beside Send and choose{" "}
          <strong>Approvals</strong> if available.
        </p>
      </details>
    </div>
  );
}
