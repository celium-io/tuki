import { useEffect, useState } from "react";
import { Download, FolderOpen, History } from "lucide-react";
import type { BackupReview, DailyBackup, Platform } from "../platform/platform";
import { useChats } from "../chat/state";
import { useHost } from "../host/host";
import { WarningDetail } from "./WarningDetail";

export function Backups({ api }: { api?: Platform["backups"] }) {
  const host = useHost();
  const warning = useChats((s) => s.backupWarning);
  const [daily, setDaily] = useState<DailyBackup>();
  const [review, setReview] = useState<BackupReview>();
  const [profile, setProfile] = useState("");
  const [checking, setChecking] = useState(!!api);
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api
      ?.restored()
      .then(
        (path) => active && setProfile(path ?? ""),
        () => active && setError("Could not restore the reviewed backup."),
      )
      .finally(() => active && setChecking(false));
    api?.daily().then(
      (value) => active && setDaily(value),
      () => {
        if (active && !host.chats.getState().backupWarning)
          setError("Could not check daily backups.");
      },
    );
    return () => {
      active = false;
    };
  }, [api, host]);

  async function run(label: string, work: () => Promise<void>) {
    setPending(label);
    setNotice("");
    setError("");
    try {
      await work();
    } catch (e) {
      const message = String(e).replace(
        /^Error: (Error invoking remote method '[^']+': Error: )?/,
        "",
      );
      if (message !== host.chats.getState().backupWarning?.message) setError(message);
    } finally {
      setPending("");
    }
  }

  const busy = checking || !!pending;
  return (
    <section className="prefs-section prefs-backups">
      <h2>Backup and restore</h2>
      <p>
        Save conversation history, drafts, queues, attachments, project paths, settings and
        scheduled tasks. Project files, agent installations, sign-ins and live sessions stay on this
        computer.
      </p>
      {!api ? (
        <p>Open Settings in the Tuki desktop app to export, restore or schedule local backups.</p>
      ) : (
        <>
          <p>
            Backups are unencrypted and may contain sensitive text and files. Wait for edits on
            other windows to sync. Choose a local drive. If you replace a backup, Tuki checks the
            new copy first.
          </p>
          <div className="prefs-reset">
            <button
              disabled={busy}
              onClick={() =>
                run("Saving backup…", async () => {
                  const path = await api.export();
                  if (path) setNotice("Backup saved to " + path);
                })
              }
            >
              <Download />
              Export backup
            </button>
            <button
              disabled={busy}
              onClick={() =>
                run("Checking backup…", async () => {
                  setReview(undefined);
                  setReview(await api.review());
                })
              }
            >
              <History />
              Review backup
            </button>
          </div>
          {review && (
            <div className="backup-review">
              <strong>{review.name}</strong>
              <p className="backup-summary">
                <time>{new Date(review.created).toLocaleString()}</time> ·{" "}
                <span>
                  {review.threads} {review.threads === 1 ? "thread" : "threads"}
                </span>
                {" · "}
                <span>
                  {review.entries} {review.entries === 1 ? "entry" : "entries"}
                </span>
                {" · "}
                <span>{review.queued} queued</span> · <span>{review.schedules} scheduled</span>
              </p>
              <details>
                <summary>Project paths ({review.projects.length})</summary>
                <ul>
                  {review.projects.map((path) => (
                    <li key={path}>{path}</li>
                  ))}
                </ul>
              </details>
              <p>
                Only restore a trusted backup. Check the project paths on this computer, then choose
                a parent folder for the new profile. Your current profile stays open and unchanged.
                Agents start fresh sessions. Queues and schedules stay paused until you resume them.
              </p>
              <div className="prefs-reset">
                <button disabled={busy} onClick={() => setReview(undefined)}>
                  Cancel
                </button>
                <button
                  className="prefs-confirm"
                  disabled={busy}
                  onClick={() =>
                    run("Restoring…", async () => {
                      setReview(undefined);
                      const path = await api.restore(review.id);
                      if (path) setProfile(path);
                    })
                  }
                >
                  Restore to new profile
                </button>
              </div>
            </div>
          )}
          {profile && (
            <div className="backup-review">
              <p role="status">
                Restored to <code>{profile}</code>. To reopen later, set <code>TUKI_DATA_DIR</code>{" "}
                to this folder before starting Tuki.
              </p>
              <div className="prefs-reset">
                <button
                  disabled={busy}
                  onClick={() =>
                    run("Opening copy…", async () => {
                      await api.open(profile);
                      setNotice("Started a separate Tuki window for " + profile);
                      setProfile("");
                    })
                  }
                >
                  <FolderOpen />
                  Open restored profile
                </button>
              </div>
            </div>
          )}
          {(checking || pending || notice) && (
            <p role="status">{checking ? "Checking restore…" : pending || notice}</p>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="prefs-field">
            <label htmlFor="daily-backup">
              Daily local backup
              <small>
                Save once per UTC day while the desktop app is running. Remove old copies manually.
              </small>
              {daily?.enabled && (
                <small>
                  {daily.saved && !warning ? "Last saved to " + daily.saved : daily.directory}
                </small>
              )}
            </label>
            <input
              id="daily-backup"
              type="checkbox"
              disabled={busy || !daily}
              checked={!!daily?.enabled}
              onChange={(event) => {
                const enabled = event.target.checked;
                void run("Updating daily backups…", async () => setDaily(await api.daily(enabled)));
              }}
            />
          </div>
          {warning ? (
            <WarningDetail warning={warning} />
          ) : (
            !api.onDailyError && daily?.error && <p role="alert">{daily.error}</p>
          )}
        </>
      )}
    </section>
  );
}
