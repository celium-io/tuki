import { useEffect, useState } from "react";

export function ExpiryWarning({ expires }: { expires?: number }) {
  const [now, setNow] = useState(Date.now);
  const warn = expires && expires - 7 * 86400000;
  useEffect(() => {
    if (!warn || warn <= now) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(86400000, Math.max(0, warn - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [warn, now]);
  if (!expires || !warn || now < warn) return null;
  return (
    <div className="error-strip" role="status">
      Browser access expires {new Date(expires).toLocaleString()}. Get a fresh link from your
      computer, then disconnect and pair again.
    </div>
  );
}
