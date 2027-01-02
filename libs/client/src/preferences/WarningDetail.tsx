import { useHost } from "../host/host";
import { acknowledge, type WorkspaceWarning } from "../host/warnings";
import { setChatAcknowledged } from "../host/chatWarnings";
import type { ChatWarning } from "../model/state";
import { useChats } from "../chat/store";
import { SettingsText } from "./SettingsLink";

export function ChatWarningDetails() {
  const warnings = useChats((s) => s.chatWarnings);
  if (!warnings?.length) return null;
  return (
    <section aria-label="Chat warnings">
      <h3>Recent chat warnings</h3>
      {warnings.map((warning) => (
        <WarningDetail key={warning.id} warning={warning} />
      ))}
    </section>
  );
}

export function WarningDetail({ warning }: { warning: WorkspaceWarning | ChatWarning }) {
  const host = useHost();
  const chat = "source" in warning;
  const title = useChats((s) => (chat ? s.threads[warning.threadId]?.title : undefined));
  return (
    <div className="warning-detail">
      {title && <strong>{title}</strong>}
      <p role={chat ? undefined : "alert"}>
        <SettingsText text={warning.message} />
      </p>
      {!chat && warning.kind === "backup" && (
        <p>
          {warning.reason === "review"
            ? "Keep the existing copy. Move it out of the backups folder before trying again."
            : "Check disk space and write access to the profile folder."}{" "}
          Reopen Backups &amp; reset to check again.
        </p>
      )}
      {(chat || !warning.acknowledged) && (
        <button
          className="soft-btn"
          onClick={() =>
            chat
              ? setChatAcknowledged(host, warning, !warning.acknowledged)
              : acknowledge(host, warning)
          }
        >
          {warning.acknowledged ? "Show in chat" : "Dismiss from chat"}
        </button>
      )}
    </div>
  );
}
