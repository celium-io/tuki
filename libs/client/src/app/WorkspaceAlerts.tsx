import { SettingsLink, SettingsText } from "../preferences/SettingsLink";
import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { acknowledge, reportBackupWarning, type WorkspaceWarning } from "../host/warnings";
import { focusPrompt } from "./focusPrompt";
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

function WarningRow({ warning }: { warning: WorkspaceWarning }) {
  const host = useHost();
  const backup = warning.kind === "backup";
  const label = backup ? "backup" : warning.kind === "phone" ? "phone access" : "web access";
  return (
    <div className="error-strip workspace-warning" role={backup ? "alert" : "status"}>
      <span>
        <span>
          {backup
            ? "Daily backup failed."
            : warning.kind === "phone"
              ? "Phone access couldn’t start."
              : warning.message}
        </span>{" "}
        {backup ? (
          <SettingsLink page="backups">Backups &amp; reset</SettingsLink>
        ) : (
          <SettingsLink page="devices">Connected devices</SettingsLink>
        )}
      </span>
      <IconButton
        title={"Dismiss " + label + " warning"}
        icon={X}
        run={() => {
          acknowledge(host, warning);
          requestAnimationFrame(() => {
            if (document.activeElement !== document.body) return;
            const next = document.querySelector<HTMLButtonElement>(".workspace-warning .icon");
            if (next) next.focus();
            else focusPrompt();
          });
        }}
      />
    </div>
  );
}

// Keep the subscription alive while navigating between Home, Settings and chat.
export function useWorkspaceAlerts() {
  const host = useHost();
  const { dismissError } = useChatActions();
  const error = useChats((s) => s.error);
  const access = useChats((s) => s.hostWarning);
  const backup = useChats((s) => s.backupWarning);
  const warnings = [access, backup].filter((w): w is WorkspaceWarning => !!w && !w.acknowledged);
  useEffect(() => {
    if (!host.platform.capabilities.manageHost) return;
    return host.platform.backups?.onDailyError?.((warning) => reportBackupWarning(host, warning));
  }, [host]);

  const errorStrip = (
    <>
      {host.platform.capabilities.manageHost && <AgentChanges />}
      <ExpiryWarning expires={host.platform.pairedHost?.expires} />
      {host.platform.capabilities.manageHost &&
        (warnings.length > 1 ? (
          <div className="workspace-warnings">
            <details>
              <summary>{warnings.length} warnings</summary>
              {warnings.map((warning) => (
                <WarningRow key={warning.kind} warning={warning} />
              ))}
            </details>
            <IconButton
              title="Dismiss both warnings"
              icon={X}
              run={() => {
                for (const warning of warnings) acknowledge(host, warning);
                focusPrompt();
              }}
            />
          </div>
        ) : (
          warnings[0] && <WarningRow warning={warnings[0]} />
        ))}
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
