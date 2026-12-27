import { useChats, useChatActions } from "../chat/store";
import { usePreferences } from "./store";

export function AgentAccess() {
  const { setBrowserAccess, setWorkspaceTools } = useChatActions();
  const { agentMessages, defaultBrowserAccess, defaultWorkspaceTools, labScheduledTasks, update } =
    usePreferences();
  const thread = useChats((s) => s.threads[s.selected]);
  const chat = useChats((s) => s.chats[s.selected]);
  const grant = chat?.workspaceTools ?? chat?.pendingWorkspaceTools;
  return (
    <section className="prefs-section agent-access">
      {thread && chat && (
        <p>
          Session changes apply to everyone viewing “<bdi>{thread.title}</bdi>”. Access ends when
          the agent disconnects.
        </p>
      )}
      <div className="prefs-field" role="group" aria-label="Browser control">
        <span>
          Browser control
          <small>Allow agents to interact with websites and local services in separate tabs.</small>
        </span>
        <div className="access-choices">
          {thread && chat && (
            <label>
              <input
                type="checkbox"
                aria-label="Browser control for this session"
                checked={chat.browserAccess}
                disabled={thread.archived}
                onChange={(e) => void setBrowserAccess(thread.id, e.target.checked)}
              />
              This session
            </label>
          )}
          <label>
            <input
              type="checkbox"
              aria-label="Browser control for new threads"
              checked={defaultBrowserAccess}
              onChange={(e) => update({ defaultBrowserAccess: e.target.checked })}
            />
            New threads
          </label>
        </div>
      </div>
      <div className="prefs-field" role="group" aria-label="Workspace tools">
        <span>
          Workspace tools
          <small>
            Allow agents to manage projects, settings, {labScheduledTasks && "schedules, "}and
            worktrees, read threads, edit queues, send messages and attachments, read GitHub data
            and launch agents. GitHub changes and credential requests still need approval.
          </small>
          <small>Your agent may still ask for approval to start a task or wait for results.</small>
          {thread && chat && (
            <small>
              {chat.workspaceTools
                ? "The agent is connected to Tuki’s MCP server."
                : chat.pendingWorkspaceTools
                  ? "This choice takes effect only if the agent connects to Tuki’s MCP server."
                  : "Connect an agent with Tuki MCP support to use workspace tools."}
            </small>
          )}
        </span>
        <div className="access-choices">
          {thread && chat && (
            <label>
              <input
                type="checkbox"
                aria-label="Workspace tools for this session"
                checked={grant?.enabled ?? false}
                disabled={!grant || thread.archived}
                onChange={(e) => {
                  if (grant) setWorkspaceTools(thread.id, grant.revision, e.target.checked);
                }}
              />
              This session
            </label>
          )}
          <label>
            <input
              type="checkbox"
              aria-label="Workspace tools for new threads"
              checked={defaultWorkspaceTools}
              onChange={(e) => update({ defaultWorkspaceTools: e.target.checked })}
            />
            New threads
          </label>
        </div>
      </div>
      <div className="prefs-field" role="group" aria-label="Agent messages">
        <span>
          Agent messages
          <small>
            Let agents with workspace tools start a turn in an existing thread on this host. On
            request asks you to review each message in the sending thread.
          </small>
          <small>
            New delegations, task results and completion notices still work in every mode.
          </small>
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
      <p>
        New thread defaults apply to chats you start on this host. Handoffs, delegated tasks and
        automated runs start with both permissions off. Revoking access leaves running tasks and
        saved schedules in place.
      </p>
    </section>
  );
}
