import { useEffect, useRef, useState, useCallback } from "react";
import { useChats } from "../chat/store";
import { QRCodeSVG } from "qrcode.react";
import type { Platform } from "../platform/platform";
import { WarningDetail } from "./WarningDetail";

type Manage = NonNullable<Platform["managePhones"]>;

export function LinkedClients({
  manage,
  host,
  revision,
  name,
}: {
  manage: Manage;
  host: string;
  revision: string;
  name: string;
}) {
  const dispatch = useCallback<Manage>(
    (action) => {
      if (action.action === "linked" || action.action === "pairLocal")
        throw new Error("Unavailable");
      const operation =
        action.action === "pairWorkspace" ? { action: "pairWorkspace" as const } : action;
      return manage({ action: "linked", host, revision, operation });
    },
    [manage, host, revision],
  );
  return <Phones manage={dispatch} remote={name} />;
}

export function Phones({ manage, remote }: { manage: Manage; remote?: string }) {
  const warning = useChats((s) => (remote ? undefined : s.hostWarning));
  const [info, setInfo] = useState<Awaited<ReturnType<Manage>>>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
  const copyAttempt = useRef(0);
  const [pairing, setPairing] = useState<{ url: string; local: boolean; phone: boolean }>();
  const link = pairing?.url ?? "";
  if (pairing && warning && (!pairing.local || warning.kind === "web")) setPairing(undefined);
  function resetCopy() {
    copyAttempt.current++;
    setCopyStatus(undefined);
  }
  async function copyLink() {
    resetCopy();
    const attempt = copyAttempt.current;
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyStatus("failed");
        return;
      }
      await navigator.clipboard.writeText(link);
      if (attempt === copyAttempt.current) setCopyStatus("copied");
    } catch {
      if (attempt === copyAttempt.current) setCopyStatus("failed");
    }
  }
  useEffect(() => {
    let current = true;
    void manage({ action: "list" }).then(
      (data) => {
        if (current) setInfo(data);
      },
      () => {
        if (current) setError("Unable to list devices. Check the host version and connection.");
      },
    );
    return () => {
      current = false;
    };
  }, [manage]);
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => setPairing(undefined), 300000);
    return () => {
      clearTimeout(timer);
      resetCopy();
    };
  }, [link]);
  async function run(action: Parameters<Manage>[0]) {
    setBusy(true);
    setError("");
    setConfirm("");
    resetCopy();
    try {
      const local = action.action === "pairLocal";
      const request =
        local || action.action === "pair" || action.action === "pairWorkspace"
          ? { url: "", local, phone: action.action === "pair" }
          : undefined;
      setPairing(request);
      const { pair, origin, ...reply } = await manage(action);
      setInfo({ ...reply, origin: local ? (info?.origin ?? null) : origin });
      // A web restart can replace the listener while the link is being issued.
      if (request && pair && origin)
        setPairing((current) =>
          current === request ? { ...request, url: origin + "/#pair=" + pair } : current,
        );
    } catch {
      setPairing(undefined);
      setError("Could not update client access. Refresh and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="prefs-section">
      <h2>{remote ? <bdi>{remote}</bdi> : "This computer"}</h2>
      {warning && <WarningDetail warning={warning} />}
      {info ? (
        <>
          {!warning && <p className="client-origin">{info.origin || "Remote access off"}</p>}
          <div className="phone-pair-actions">
            {!remote && warning?.kind !== "web" && (
              <button
                className="soft-btn"
                disabled={busy}
                data-tooltip="Workspace in a browser on this computer. CLI: tuki pair --local"
                onClick={() => void run({ action: "pairLocal" })}
              >
                Pair local browser
              </button>
            )}
            {!warning && info.origin && (
              <>
                <button
                  className="soft-btn"
                  disabled={busy}
                  data-tooltip="Workspace with files and Git, without terminal access. CLI: tuki pair --workspace"
                  onClick={() => void run({ action: "pairWorkspace", terminal: false })}
                >
                  Pair web browser
                </button>
                <button
                  className="soft-btn"
                  disabled={busy}
                  data-tooltip="Chat, approvals and diffs. CLI: tuki pair"
                  onClick={() => void run({ action: "pair" })}
                >
                  Pair a phone
                </button>
              </>
            )}
            <button
              className="soft-btn"
              disabled={busy}
              onClick={() => void run({ action: "list" })}
            >
              Refresh devices
            </button>
          </div>
          {link && (
            <div>
              <p>
                {pairing?.phone
                  ? "Companion · Chat and approvals"
                  : "Workspace · Files and Git · No terminal"}{" "}
                · One use · 5 minutes
              </p>
              {!pairing?.local && (
                <QRCodeSVG
                  className="phone-code"
                  value={link}
                  size={208}
                  marginSize={4}
                  title={
                    pairing?.phone ? "Private phone pairing code" : "Private workspace pairing code"
                  }
                />
              )}
              <div aria-live="polite">
                <button className="soft-btn" disabled={busy} onClick={() => void copyLink()}>
                  {copyStatus === "copied" ? "Link copied" : "Copy private link"}
                </button>
              </div>
            </div>
          )}
          {info.revoked === false && (
            <p role="status">That pairing was already removed. Check for other pairings.</p>
          )}
          {info.devices.length === 0 && <p>No paired devices.</p>}
          {info.devices.map(({ name, id, expires, online, workspace, terminal }) => (
            <div className="prefs-field" key={id}>
              <span>
                <bdi>{name}</bdi>{" "}
                <small>
                  {online ? "Online" : "Offline"} · {workspace ? "Workspace" : "Companion"}
                  {terminal ? " + Terminal" : ""} · {id.slice(0, 8)}
                </small>
                {expires && (
                  <small> · Browser access expires {new Date(expires).toLocaleString()}</small>
                )}
              </span>
              {confirm === id ? (
                <div>
                  <button
                    className="soft-btn"
                    disabled={busy}
                    onClick={() => void run({ action: "revoke", id })}
                  >
                    Confirm revoke
                  </button>
                  <button className="soft-btn" disabled={busy} onClick={() => setConfirm("")}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button className="soft-btn" disabled={busy} onClick={() => setConfirm(id)}>
                  Revoke
                </button>
              )}
            </div>
          ))}
        </>
      ) : (
        !error && <p>Checking devices…</p>
      )}
      {link && copyStatus === "failed" && <p role="alert">Could not copy. Try again.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
