import { useState, useEffect, useRef } from "react";
import { createStore, useStore } from "zustand";
import { perHost, useHost } from "../host/host";

// A job belongs to the socket, even while its original panel is closed.
const jobs = perHost(() =>
  createStore<{ id: string; started: number } | undefined>(() => undefined),
);

export function useGitJob() {
  const host = useHost();
  const store = jobs(host);
  const job = useStore(store);
  const mine = useRef<string | undefined>(undefined);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!job) return;
    const tick = () => setSeconds(Math.floor((Date.now() - job.started) / 1000));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [job]);
  return {
    start() {
      if (store.getState())
        throw new Error("Wait for Git to finish or cancel the running operation.");
      const id = crypto.randomUUID();
      setSeconds(0);
      mine.current = id;
      store.setState({ id, started: Date.now() }, true);
      return id;
    },
    finish() {
      if (mine.current && mine.current === store.getState()?.id) store.setState(undefined, true);
      mine.current = undefined;
    },
    controls: job && (
      <div className="ws-bulk">
        <span>Git running · {seconds}s</span>
        <button
          className="soft-btn"
          onClick={() =>
            void host.platform.remote.request({ type: "cancelGit", job: job.id }).catch(host.report)
          }
        >
          Cancel Git operation
        </button>
      </div>
    ),
  };
}
