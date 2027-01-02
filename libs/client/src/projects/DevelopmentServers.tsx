import { useEffect, useState } from "react";
import type { DevelopmentServer, ServerAction } from "@tuki/protocol";
import { browser } from "../browser/client";
import { useHost } from "../host/host";
import { usePreferences } from "../preferences/store";

export function DevelopmentServers({
  threadId,
  close,
  inspect,
}: {
  threadId: string;
  close: () => void;
  inspect?: boolean;
}) {
  const host = useHost();
  const offer = usePreferences((state) => state.offerBrowserCheck);
  const [rows, setRows] = useState<DevelopmentServer[]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [stop, setStop] = useState<DevelopmentServer>();
  useEffect(() => {
    if (!inspect || !host.platform.capabilities.manageHost) return;
    let active = true;
    setPending(true);
    host.platform.remote
      .request({ type: "developmentServers", threadId, action: { type: "list" } })
      .then((rows) => {
        if (active) setRows(rows);
      })
      .catch(() => {
        if (active) setError("Could not check running servers.");
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [host, inspect, threadId]);
  if (!host.platform.capabilities.manageHost) return null;

  async function request(action: ServerAction) {
    setPending(true);
    setError("");
    setStop(undefined);
    try {
      const result = await host.platform.remote.request({
        type: "developmentServers",
        threadId,
        action,
      });
      if (action.type === "open") {
        const target = result[0];
        if (!target || host.chats.getState().selected !== threadId)
          throw new Error("Select the original thread and refresh servers.");
        await browser.open(target.address);
        close();
      } else if (action.type === "stop") {
        setRows(rows?.filter((row) => row.run !== action.server.run));
      } else setRows(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not check running servers.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label="Development servers">
      <button
        type="button"
        className="soft-btn"
        disabled={pending}
        onClick={() => void request({ type: "list" })}
      >
        {rows ? "Refresh servers" : "Servers"}
      </button>
      {rows?.length === 0 && <p>No local servers found in this thread’s terminals.</p>}
      {rows?.map((server) => (
        <div key={server.run + server.address + server.process}>
          <p>
            <bdi>{server.root}</bdi> · <bdi>{server.address}</bdi>
          </p>
          {stop === server ? (
            <>
              <p>Stop the terminal and all work running inside it?</p>
              <button type="button" className="soft-btn" onClick={() => setStop(undefined)}>
                Cancel
              </button>
              <button
                type="button"
                className="soft-btn"
                disabled={pending}
                onClick={() => void request({ type: "stop", server })}
              >
                Stop terminal
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="soft-btn"
                disabled={pending}
                onClick={() => void request({ type: "open", server })}
              >
                Open
              </button>
              <button
                type="button"
                className="soft-btn"
                disabled={pending}
                onClick={() => setStop(server)}
              >
                Stop
              </button>
            </>
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
      <label>
        <input
          type="checkbox"
          checked={offer}
          onChange={(event) =>
            host.preferences.setState({ offerBrowserCheck: event.target.checked })
          }
        />
        Offer to check changes in the browser after edits in this window
      </label>
    </section>
  );
}
