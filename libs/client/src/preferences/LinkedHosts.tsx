import { LinkedClients } from "./Phones";
import { useEffect, useState } from "react";
import type { HostAction, HostSettings } from "@tuki/protocol";
import type { Platform } from "../platform/platform";
import { hasWorkspaceCode } from "../host/host";
import { hostStatus } from "../host/LinkedProjects";

type Manage = NonNullable<Platform["manageHosts"]>;
type Removal = Extract<HostAction, { action: "unlink" | "revoke" }>;

export function LinkedHosts({
  manage,
  clients,
}: {
  manage: Manage;
  clients?: Platform["managePhones"];
}) {
  const [info, setInfo] = useState<HostSettings>();
  const [name, setName] = useState("");
  const [invitation, setInvitation] = useState("");
  const [confirm, setConfirm] = useState<Removal>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string>();
  const [manager, setManager] = useState(false);
  const [issuedManager, setIssuedManager] = useState(false);
  const [control, setControl] = useState(false);
  const [issuedControl, setIssuedControl] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let active = true;
    void manage({ action: "list" }).then(
      (data) => {
        if (!active) return;
        setInfo(data);
        setName(data.name ?? "");
      },
      (cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error && hasWorkspaceCode(cause, "linkedHostsDisabled")
              ? cause.message
              : "Could not load linked hosts.",
          );
      },
    );
    return () => {
      active = false;
    };
  }, [manage]);
  const link = info?.invitation;
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(
      () => setInfo((old) => old && { ...old, invitation: undefined }),
      300000,
    );
    return () => clearTimeout(timer);
  }, [link]);
  async function run(action: HostAction) {
    setBusy(true);
    setConfirm(undefined);
    setCopied(false);
    setError("");
    setInvitation("");
    setInfo((old) => old && { ...old, invitation: undefined });
    try {
      const data = await manage(action);
      setInfo(data);
      setIssuedControl(control);
      setIssuedManager(manager);
      setName(data.name ?? "");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not update linked hosts. Refresh and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  function remove(action: Removal) {
    const label = action.action === "unlink" ? "Unlink" : "Revoke";
    return confirm?.id === action.id && confirm.action === action.action ? (
      <div className="host-actions">
        <button className="soft-btn" onClick={() => void run(confirm)}>
          Confirm {label.toLowerCase()}
        </button>
        <button className="soft-btn" onClick={() => setConfirm(undefined)}>
          Cancel
        </button>
      </div>
    ) : (
      <button className="soft-btn" disabled={busy} onClick={() => setConfirm(action)}>
        {label}
      </button>
    );
  }
  const changed = name.trim() !== (info?.name ?? "");
  return (
    <section
      className="prefs-section linked-settings"
      data-unsaved-setting={changed || invitation ? "" : undefined}
    >
      <h2>Linked hosts</h2>
      {info && (
        <>
          <div className="host-actions">
            <input
              aria-label="This host’s name"
              placeholder="Name this host"
              dir="auto"
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              className="soft-btn"
              disabled={busy || !changed || !name.trim()}
              onClick={() => void run({ action: "rename", name: name.trim() })}
            >
              Save name
            </button>
          </div>

          <div className="host-actions">
            <input
              aria-label="Private host link"
              type="password"
              autoComplete="off"
              placeholder="Paste a private host link"
              value={invitation}
              disabled={busy}
              onChange={(e) => setInvitation(e.target.value)}
            />
            <button
              className="soft-btn"
              disabled={busy || changed || !info.name || !invitation.trim()}
              onClick={() => void run({ action: "link", invitation: invitation.trim() })}
            >
              Link host
            </button>
          </div>
          {!info.name && <p>Save a name for this host before linking.</p>}
          {info.links.map(({ id, revision, name, origin, status, control, manageClients }) => (
            <div key={revision}>
              <div className="prefs-field">
                <span>
                  <bdi>{name}</bdi>
                  <small>
                    {hostStatus[status]} · {control ? "Control" : "View only"} · <bdi>{origin}</bdi>
                  </small>
                </span>
                {manageClients && clients && (
                  <button
                    className="soft-btn"
                    disabled={busy}
                    aria-expanded={expanded === revision}
                    onClick={() => setExpanded(expanded === revision ? undefined : revision)}
                  >
                    Manage clients
                  </button>
                )}
                {remove({ action: "unlink", id, revision })}
              </div>
              {manageClients && clients && expanded === revision && (
                <LinkedClients manage={clients} host={id} revision={revision} name={name} />
              )}
            </div>
          ))}
          {info.unreachable && (
            <p role="status">Removed here. Revoke access on the other host when it is available.</p>
          )}
          <h3>Share this host</h3>
          {info.origin ? (
            <>
              <label className="host-control">
                <input
                  type="checkbox"
                  aria-label="Allow control on the other computer and its paired devices"
                  checked={control}
                  disabled={busy}
                  onChange={(e) => {
                    setControl(e.target.checked);
                    setCopied(false);
                  }}
                />
                Allow control
              </label>
              <label className="host-control">
                <input
                  type="checkbox"
                  checked={manager}
                  disabled={busy}
                  onChange={(e) => {
                    setManager(e.target.checked);
                    setCopied(false);
                  }}
                />
                Manage clients
              </label>
              {manager && (
                <p role="status">The other desktop can pair and revoke any client on this host.</p>
              )}
              {control && (
                <p role="status">
                  Includes paired devices, approvals, files and Git. Terminal access stays off.
                </p>
              )}
              <div className="host-actions">
                <button
                  className="soft-btn"
                  disabled={busy || changed}
                  onClick={() =>
                    void run(
                      manager
                        ? { action: "inviteManager", control }
                        : { action: control ? "inviteControl" : "invite" },
                    )
                  }
                >
                  {link
                    ? "Replace private link"
                    : manager
                      ? "Create management link"
                      : control
                        ? "Create control link"
                        : "Create private link"}
                </button>
                {link && issuedControl === control && issuedManager === manager && (
                  <button
                    className="soft-btn"
                    disabled={busy}
                    onClick={() =>
                      void navigator.clipboard.writeText(link).then(
                        () => setCopied(true),
                        () => setError("Could not copy the link. Check clipboard access."),
                      )
                    }
                  >
                    {copied ? "Link copied" : "Copy host link"}
                  </button>
                )}
              </div>
              {link && (issuedControl !== control || issuedManager !== manager) ? (
                <p role="status">Previous link still active. Replace it to change access.</p>
              ) : (
                link && (
                  <p role="status">
                    Shares project paths, thread titles and activity. Works once for five minutes.
                  </p>
                )
              )}
            </>
          ) : (
            <p>Set up a private HTTPS address to share this host.</p>
          )}
          {info.revoked === false && (
            <p role="status">That grant was already removed. Check for other grants.</p>
          )}
          {info.grants.map(({ id, name, connected, used, control, manageClients }) => (
            <div className="prefs-field" key={id}>
              <span>
                <bdi>{name}</bdi>
                <small>
                  {connected ? "Connected" : "Last used " + new Date(used).toLocaleString()} ·{" "}
                  {control ? "Control" : "View only"} {manageClients ? " · Manage clients" : ""} ·{" "}
                  {id.slice(0, 8)}
                </small>
              </span>
              {remove({ action: "revoke", id })}
            </div>
          ))}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {!info && !error ? (
        <p>Checking linked hosts…</p>
      ) : (
        <button className="soft-btn" disabled={busy} onClick={() => void run({ action: "list" })}>
          {busy ? "Updating…" : "Refresh hosts"}
        </button>
      )}
    </section>
  );
}
