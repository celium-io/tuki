import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { IconButton } from "../app/IconButton";
import { focusPrompt } from "../app/focusPrompt";
import { readOption } from "../preferences/notificationOptions";

export const expiryAcknowledgement = "tuki.acknowledgedExpiry";
export const renewal = "Get a fresh link from your computer, then disconnect and pair again.";

export function ExpiryWarning({
  expires,
  visible = true,
}: {
  expires?: number;
  visible?: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const [dismissed, setDismissed] = useState(() => Number(readOption(expiryAcknowledgement)));
  const warn = expires && expires - 7 * 86400000;
  useEffect(() => {
    if (!warn || warn <= now) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(86400000, Math.max(0, warn - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [warn, now]);
  if (!visible || !expires || !warn || now < warn || dismissed === expires) return null;
  return (
    <div className="error-strip workspace-warning" role="status">
      <span>
        Browser access expires {new Date(expires).toLocaleString()}. {renewal}
      </span>
      <IconButton
        title="Dismiss browser expiry warning"
        icon={X}
        run={() => {
          setDismissed(expires);
          try {
            localStorage.setItem(expiryAcknowledgement, String(expires));
          } catch {
            // Keep this session quiet even if the browser blocks storage.
          }
          focusPrompt();
        }}
      />
    </div>
  );
}
