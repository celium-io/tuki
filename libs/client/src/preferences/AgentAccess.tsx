import { useState } from "react";
import type { IdleAgentReview } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useChats, useChatActions } from "../chat/store";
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
      <div className="prefs-field">
        <span>
          Idle agents
          <small>
            Eligible agents disconnect after 15 minutes out of view. Send a message to reconnect.
          </small>
        </span>
        {!review && (
          <button className="text-action" disabled={pending} onClick={() => void check()}>
            Review idle agents
          </button>
        )}
      </div>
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
  const { setBrowserAccess, setWorkspaceTools } = useChatActions();
  const { agentMessages, defaultBrowserAccess, defaultWorkspaceTools, labScheduledTasks, update } =
    usePreferences();
  const thread = useChats((s) => s.threads[s.selected]);
  const chat = useChats((s) => s.chats[s.selected]);
  const grant = chat?.workspaceTools ?? chat?.pendingWorkspaceTools;
  return (
    <section className="prefs-section agent-access">
      <div className="access-scopes">
        {thread && chat && (
          <section className="prefs-section">
            <h2>
              This session{" "}
              <small>
                <bdi>{thread.title}</bdi>
              </small>
            </h2>
            <p>Shared by all viewers until the agent disconnects.</p>
            <div className="access-choices">
              <label data-setting="browser-session">
                <input
                  type="checkbox"
                  aria-label="Browser control for this session"
                  checked={chat.browserAccess}
                  disabled={thread.archived}
                  onChange={(e) => void setBrowserAccess(thread.id, e.target.checked)}
                />{" "}
                Browser control
              </label>
              <label data-setting="tools-session">
                <input
                  type="checkbox"
                  aria-label="Workspace tools for this session"
                  checked={grant?.enabled ?? false}
                  disabled={!grant || thread.archived}
                  onChange={(e) => {
                    if (grant) setWorkspaceTools(thread.id, grant.revision, e.target.checked);
                  }}
                />{" "}
                Workspace tools
              </label>
            </div>

            <small>
              {chat.workspaceTools
                ? "Connected to Tuki’s MCP server."
                : chat.pendingWorkspaceTools
                  ? "Tools work only if the agent connects to Tuki’s MCP server."
                  : "Connect an agent with Tuki MCP support to use workspace tools."}
            </small>
          </section>
        )}
        <section className="prefs-section">
          <h2>
            New threads <small>Server defaults</small>
          </h2>
          <p>Handoffs, delegated tasks and automated runs start with both permissions off.</p>
          <div className="access-choices">
            <label data-setting="browser-default">
              <input
                type="checkbox"
                aria-label="Browser control for new threads"
                checked={defaultBrowserAccess}
                onChange={(e) => update({ defaultBrowserAccess: e.target.checked })}
              />{" "}
              Browser control
            </label>
            <label data-setting="tools-default">
              <input
                type="checkbox"
                aria-label="Workspace tools for new threads"
                checked={defaultWorkspaceTools}
                onChange={(e) => update({ defaultWorkspaceTools: e.target.checked })}
              />{" "}
              Workspace tools
            </label>
          </div>
        </section>
      </div>
      <section className="prefs-section">
        <h2>What agents can do</h2>
        <p>
          <strong>Browser control</strong> lets agents use websites and local services in separate
          tabs.
        </p>
        <p>
          <strong>Workspace tools</strong> let agents manage projects, settings,{" "}
          {labScheduledTasks && "schedules, "}and worktrees, read threads, edit queues, send
          messages and attachments, read GitHub data and launch agents. GitHub changes and
          credential requests still need approval.
        </p>
        <p>
          Your agent may still ask for approval to start a task or wait for results. Revoking access
          leaves running tasks and saved schedules in place.
        </p>
      </section>
      <div data-setting="messages" className="prefs-field" role="group" aria-label="Agent messages">
        <span>
          Agent messages
          <small>
            Let agents start turns in existing threads on this host. On request lets you review each
            message before sending.
          </small>
          <small>Delegations, task results and notices always work.</small>
        </span>
        <div className="access-choices">
          {(["off", "onRequest", "automatic"] as const).map((mode) => (
            <label key={mode}>
              <input
                type="radio"
                name="agent-messages"
                checked={agentMessages === mode}
                onChange={() => update({ agentMessages: mode })}
              />
              {{ off: "Off", onRequest: "On request", automatic: "Automatic" }[mode]}
            </label>
          ))}
        </div>
      </div>
    </section>
  );
}
