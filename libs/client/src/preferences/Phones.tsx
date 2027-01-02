import { useEffect, useRef, useState } from "react";
import { useChats } from "../chat/store";
import { QRCodeSVG } from "qrcode.react";
import type { Platform } from "../platform/platform";
import { WarningDetail } from "./WarningDetail";

type Manage = NonNullable<Platform["managePhones"]>;

export function Phones({ manage }: { manage: Manage }) {
  const warning = useChats((s) => s.hostWarning);
  const [info, setInfo] = useState<Awaited<ReturnType<Manage>>>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
  const copyAttempt = useRef(0);
  const link = !warning && info?.pair && info.origin ? info.origin + "/#pair=" + info.pair : "";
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
    const timer = setTimeout(
      () => setInfo((previous) => previous && { ...previous, pair: undefined }),
      300000,
    );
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
      setInfo(await manage(action));
    } catch {
      setError("Could not update phone access. Refresh the device list and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="prefs-section">
      <h2>Phone access</h2>
      {warning && <WarningDetail warning={warning} />}
      {info ? (
        <>
          {warning ? null : info.origin ? (
            <>
              <p>
                Only pair devices you trust. They can read chats and diffs, send prompts and approve
                actions that run on this computer. Keep this host awake and connected to your
                private network.
              </p>
              <p>{info.origin}</p>
            </>
          ) : (
            <p>
              Off. Start a host with a private HTTPS address and a dedicated phone port to pair a
              device.
            </p>
          )}
          <div className="phone-pair-actions">
            {!warning && info.origin && (
              <button
                className="soft-btn"
                disabled={busy}
                onClick={() => void run({ action: "pair" })}
              >
                Pair a phone
              </button>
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
                Scan with Tuki or your phone camera. This private code works once for five minutes.
                Refresh devices after pairing.
              </p>
              <QRCodeSVG
                className="phone-code"
                value={link}
                size={208}
                marginSize={4}
                title="Private phone pairing code"
              />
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
          {info.devices.map(({ name, id, expires }) => (
            <div className="prefs-field" key={id}>
              <span>
                <bdi>{name}</bdi> <small>Device {id.slice(0, 8)}</small>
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
      {link && copyStatus === "failed" && (
        <p role="alert">Could not copy. Scan the code instead.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
