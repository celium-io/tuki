import { SettingHelp } from "./SettingHelp";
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

function AccessHelp({ tools = false }: { tools?: boolean }) {
  const scheduled = usePreferences((state) => state.labScheduledTasks);
  return tools ? (
    <SettingHelp
      label="workspace tools"
      text={
        "Agents can manage projects, settings, " +
        (scheduled ? "schedules, " : "") +
        "and worktrees, read threads and GitHub data, edit queues, send messages and launch agents. Your agent may still ask for approval to start a task or wait for results. GitHub changes and credential requests need approval. Revoking access leaves tasks and saved schedules in place."
      }
    />
  ) : (
    <SettingHelp
      label="browser control"
      text="Agents can use websites and local services in separate tabs."
    />
  );
}

export function AgentAccess() {
  const { setBrowserAccess, setWorkspaceTools } = useChatActions();
  const { agentMessages, update } = usePreferences();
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
              <SettingHelp
                label="session permissions"
                text="Shared by all viewers until the agent disconnects."
              />
            </h2>
            <div className="access-choices">
              <span className="permission-choice">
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
                <AccessHelp />
              </span>
              <span className="permission-choice">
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
                <AccessHelp tools />
              </span>
            </div>

            <small>
              {chat.workspaceTools
                ? "MCP connected"
                : chat.pendingWorkspaceTools
                  ? "Waiting for MCP connection"
                  : "Workspace tools unavailable"}
            </small>
          </section>
        )}
      </div>
      <div data-setting="messages" className="prefs-field" role="group" aria-label="Agent messages">
        <span>
          Agent messages
          <SettingHelp
            label="agent messages"
            text="Let agents start turns in existing threads on this host. On request lets you review each message. Delegations, results and notices always work."
          />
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

export function NewThreadAccess() {
  const { defaultBrowserAccess, defaultWorkspaceTools, update } = usePreferences();
  return (
    <div className="access-scopes">
      {" "}
      <section className="prefs-section">
        <h2>
          Permissions for new threads <small>All projects</small>
          <SettingHelp
            label="new thread permissions"
            text="Handoffs, delegated tasks and automated runs start with both permissions off."
          />
        </h2>
        <div className="access-choices">
          <span className="permission-choice">
            <label data-setting="browser-default">
              <input
                type="checkbox"
                aria-label="Browser control for new threads"
                checked={defaultBrowserAccess}
                onChange={(e) => update({ defaultBrowserAccess: e.target.checked })}
              />{" "}
              Browser control
            </label>
            <AccessHelp />
          </span>
          <span className="permission-choice">
            <label data-setting="tools-default">
              <input
                type="checkbox"
                aria-label="Workspace tools for new threads"
                checked={defaultWorkspaceTools}
                onChange={(e) => update({ defaultWorkspaceTools: e.target.checked })}
              />{" "}
              Workspace tools
            </label>
            <AccessHelp tools />
          </span>
        </div>
      </section>
    </div>
  );
}
