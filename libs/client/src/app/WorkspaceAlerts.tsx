import { SettingsLink, SettingsText } from "../preferences/SettingsLink";
import { useEffect, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { useChats, useChatActions } from "../chat/store";
import { useHost } from "../host/host";
import { RecoveredDrafts } from "../host/UnsavedEdits";
import { ViewerEdits } from "../host/HostSwitcher";
import { ExpiryWarning } from "../phone/Expiry";
import { AgentChanges } from "./AgentChanges";
import { IconButton } from "./IconButton";

export function WorkspaceAccess({ children }: { children: ReactNode }) {
  const drafts = useChats((s) => s.expiredDrafts);
  const selected = useChats((s) => s.selected);
  if (!drafts) return children;
  return (
    <main className="expired-viewer">
      <h1>This link has expired</h1>
      <p role="alert">
        Copy any unsent text below, then open a fresh link from the computer running Tuki. Changes
        in this tab can no longer be saved.
      </p>
      <div className="viewer-edits">
        <ViewerEdits />
      </div>
      <RecoveredDrafts />
      {drafts.map((t) => (
        <label key={t.id}>
          {t.title}
          <textarea
            aria-label={t.id === selected ? "Message" : t.title}
            readOnly
            value={t.draft}
            rows={4}
          />
        </label>
      ))}
    </main>
  );
}

// Keep the subscription alive while navigating between Home, Settings and chat.
export function useWorkspaceAlerts(openSettings: () => void) {
  const host = useHost();
  const { dismissError } = useChatActions();
  const error = useChats((s) => s.error);
  const warning = useChats((s) => s.hostWarning);
  const [backupError, setBackupError] = useState<string>();
  useEffect(() => {
    setBackupError(undefined);
    return host.platform.backups?.onDailyError?.(setBackupError);
  }, [host]);

  const errorStrip = (
    <>
      {host.platform.capabilities.manageHost && <AgentChanges />}
      <ExpiryWarning expires={host.platform.pairedHost?.expires} />
      {warning && (
        <div className="error-strip" role="alert">
          {warning.kind === "phone" ? (
            <span>
              Phone access couldn’t start.{" "}
              <SettingsLink page="devices">Connected devices</SettingsLink>
            </span>
          ) : (
            warning.message
          )}
        </div>
      )}
      {backupError && (
        <div className="error-strip" role="alert">
          {backupError}
          <button className="soft-btn" onClick={openSettings}>
            Settings
          </button>
          <IconButton
            title="Dismiss backup warning"
            icon={X}
            run={() => setBackupError(undefined)}
          />
        </div>
      )}
      {error && (
        <div className="error-strip" role="alert">
          <SettingsText text={error} />
          <IconButton title="Dismiss" icon={X} run={dismissError} />
        </div>
      )}
    </>
  );

  return { error, errorStrip };
}
