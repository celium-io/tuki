import { preparing } from "../model/state";
import { AgentSessions, SessionSetup, Checkpoints } from "../chat/SessionDialogs";
import type { useSessionDialog } from "./dialogs";
import { AgentAccount } from "../chat/AgentAccount";
import type { Thread } from "../chat/history";
import type { Conversation } from "../chat/store";
import { useHost } from "../host/host";

export function SessionDialogs({
  session: { dialog, closeDialog },
  thread,
  chat,
  providerEnabled,
}: {
  session: ReturnType<typeof useSessionDialog>;
  thread: Thread;
  chat: Conversation;
  providerEnabled: boolean;
}) {
  const host = useHost();
  const { manageHost } = host.platform.capabilities;
  return (
    <>
      {dialog?.kind === "checkpoints" && (
        <Checkpoints thread={thread} chat={chat} close={closeDialog} />
      )}
      {dialog?.kind === "setup" && (
        <SessionSetup
          thread={dialog.thread}
          canPreview={
            providerEnabled && !thread.pendingSession && (!thread.sessionId || preparing(chat))
          }
          close={closeDialog}
        />
      )}
      {dialog?.kind === "account" && <AgentAccount thread={dialog.thread} close={closeDialog} />}
      {manageHost && chat.listing && <AgentSessions thread={thread} listing={chat.listing} />}
    </>
  );
}
