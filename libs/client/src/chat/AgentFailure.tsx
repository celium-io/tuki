import { SettingsText } from "../preferences/SettingsLink";
import { ChatWarning } from "./ChatWarning";
import { useProviderName } from "../agents/agents";
import { useHost } from "../host/host";
import type { Thread } from "./history";
import { type Conversation, busy, useChatActions, useChats } from "./store";

/** Why the agent cannot answer, with the one action that can fix it. */
export function AgentFailure({
  thread,
  chat,
  signIn,
  onAgents,
  onSetup,
  switchAgent,
}: {
  thread: Thread;
  chat: Conversation;
  signIn: () => void;
  onAgents?: () => void;
  onSetup?: () => void;
  switchAgent?: () => void;
}) {
  const host = useHost();
  const providerName = useProviderName();
  const failure = thread.agentFailure;
  // A retry replaces the reason, so an old one would only mislead meanwhile.
  if (!failure || busy(chat)) return null;
  const local = host.platform.capabilities.configureAgents;
  return (
    <section className="queued agent-failure" role="alert" aria-live="off">
      <ChatWarning
        key={failure.id ?? failure.text}
        threadId={thread.id}
        source={{ kind: "failure", message: failure.text, id: failure.id }}
      >
        <div>
          <SettingsText text={failure.text} />
        </div>
      </ChatWarning>
      {failure.kind === "sessionSetup" ? (
        onSetup ? (
          <div className="quota-actions">
            <button className="soft-btn" onClick={onSetup}>
              Session setup
            </button>
          </div>
        ) : (
          <small>Open this thread on the computer running Tuki and review Session setup.</small>
        )
      ) : !local ? (
        <small>
          {failure.kind === "signIn"
            ? "Sign in on the computer running Tuki. Then resume here."
            : "Check the agent on the computer running Tuki."}
        </small>
      ) : (
        <div className="quota-actions">
          {failure.kind === "signIn" ? (
            <button className="soft-btn" onClick={signIn}>
              Sign in to {providerName(thread.provider)}
            </button>
          ) : (
            // Tuki explains any other problem and where to fix it.
            failure.kind !== "other" &&
            onAgents && (
              <button className="soft-btn" onClick={onAgents}>
                Agent Providers
              </button>
            )
          )}
          {switchAgent && (
            <button className="soft-btn" onClick={switchAgent}>
              Switch agent
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** An archived conversation keeps its draft but cannot reach an agent. */
export function ArchivedConversation({ thread, chat }: { thread: Thread; chat: Conversation }) {
  const host = useHost();
  const { restoreThread } = useChatActions();
  const offline = useChats((s) => s.disconnected);
  const unsent = !!thread.draft.trim() || chat.images.length > 0 || chat.queue.length > 0;
  return (
    <div className="composer-area">
      <section className="queued archived-conversation" aria-label="Archived conversation">
        <div>
          <strong>This conversation is archived</strong>
          {unsent && <div>Your unsent message is saved with it.</div>}
        </div>
        {host.platform.capabilities.browseProject ? (
          <button
            className="soft-btn"
            disabled={offline}
            onClick={() => void restoreThread(thread)}
          >
            Restore conversation
          </button>
        ) : (
          <small>Restore it on the computer running Tuki to continue.</small>
        )}
      </section>
    </div>
  );
}
