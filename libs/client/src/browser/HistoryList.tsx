import { useEffect, useState } from "react";
import { browser } from "./client";
import { useHost } from "../host/host";
import type { History } from "./history";

export function useHistory(show: boolean) {
  const { report } = useHost();
  const [data, setData] = useState<History>();
  useEffect(() => {
    if (!show) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void browser
        .readHistory()
        .then((value) => {
          if (current === revision) setData(value);
        })
        .catch(() => report("Could not read browser history on this device."));
    };
    refresh();
    const stop = browser.onHistory(refresh);
    return () => {
      revision++;
      stop();
      setData(undefined);
    };
  }, [show, report]);
  return show ? data : undefined;
}

export function HistoryList({ dismiss }: { dismiss: () => void }) {
  const { report } = useHost();
  const data = useHistory(true);
  return (
    <section
      className="bp-history"
      aria-label="Browsing history"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      <div>
        <button
          disabled={!data?.closed.length}
          onClick={() => void browser.reopen().then(dismiss).catch(report)}
        >
          Reopen closed tab
        </button>
        <button
          disabled={!data?.visits.length && !data?.closed.length}
          onClick={() => void browser.clearHistory().catch(report)}
        >
          Clear browsing history
        </button>
      </div>
      {data && !data.visits.length && <p>No browsing history</p>}
      {data?.visits.map(({ url }) => (
        <button
          key={url}
          title={url}
          onClick={() => void browser.open(url).then(dismiss).catch(report)}
        >
          {url}
        </button>
      ))}
    </section>
  );
}
