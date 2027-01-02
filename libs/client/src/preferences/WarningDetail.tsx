import { useHost } from "../host/host";
import { acknowledge, type WorkspaceWarning } from "../host/warnings";

export function WarningDetail({ warning }: { warning: WorkspaceWarning }) {
  const host = useHost();
  return (
    <div className="warning-detail">
      <p role="alert">{warning.message}</p>
      {warning.kind === "backup" && (
        <p>
          {warning.reason === "review"
            ? "Keep the existing copy. Move it out of the backups folder before trying again."
            : "Check disk space and write access to the profile folder."}{" "}
          Reopen Backups &amp; reset to check again.
        </p>
      )}
      {!warning.acknowledged && (
        <button className="soft-btn" onClick={() => acknowledge(host, warning)}>
          Dismiss from chat
        </button>
      )}
    </div>
  );
}
