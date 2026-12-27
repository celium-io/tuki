import { useState, useEffect, useEffectEvent, useRef } from "react";
import { createStore, useStore } from "zustand";
import { perHost, useHost } from "../host/host";

// A job belongs to the socket, even while its original panel is closed.
type Notice = { text: string; error?: boolean };
type State = {
  pending?: { id: string; started: number };
  completed?: { scope: string; notice: Notice };
};
const jobs = perHost(() => createStore<State>(() => ({})));

export function useGitJob(scope?: string, onResult?: (notice: Notice) => void) {
  const host = useHost();
  const store = jobs(host);
  const { pending: job, completed } = useStore(store);
  const deliver = useEffectEvent((notice: Notice) => onResult?.(notice));
  useEffect(() => {
    if (completed && completed.scope === scope && store.getState().completed === completed) {
      store.setState({}, true);
      deliver(completed.notice);
    }
  }, [store, scope, completed]);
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
    running: !!job,
    start() {
      if (store.getState().pending)
        throw new Error("Wait for Git to finish or cancel the running operation.");
      const id = crypto.randomUUID();
      setSeconds(0);
      mine.current = id;
      store.setState({ pending: { id, started: Date.now() } }, true);
      return id;
    },
    finish(notice?: Notice) {
      if (mine.current && mine.current === store.getState().pending?.id) {
        store.setState(scope && notice ? { completed: { scope, notice } } : {}, true);
      }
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
