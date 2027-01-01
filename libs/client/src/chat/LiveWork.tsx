import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, SquareTerminal, Bot } from "lucide-react";
import stripAnsi from "strip-ansi";
import type { LiveJob } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useChatActions, useChats } from "./store";

export function Elapsed({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return (
    <small aria-label="Elapsed time">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </small>
  );
}

export function useLiveJob(threadId: string, position: number, kind: LiveJob["kind"]) {
  return useChats((s) =>
    s.chats[threadId]?.activity?.find((j) => j.position === position && j.kind === kind),
  );
}

export function StopJob({
  threadId,
  job,
  inline = false,
}: {
  threadId: string;
  job: LiveJob;
  inline?: boolean;
}) {
  const host = useHost();
  const { stopWork } = useChatActions();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {
      setPending(false);
      setFailed(true);
    }, 11000);
    return () => clearTimeout(timer);
  }, [pending]);
  if (!host.platform.capabilities.controlSessions || !job.cancellable) return null;
  const kind = job.kind === "hosted" ? "command" : job.kind;
  return (
    <div className="job-stop">
      <button
        type="button"
        className="soft-btn"
        disabled={pending}
        aria-label={inline ? undefined : "Stop " + job.title}
        onClick={() => {
          setPending(true);
          setFailed(false);
          void stopWork(threadId, job.run).catch(() => {
            setFailed(true);
            setPending(false);
          });
        }}
      >
        {pending ? "Stopping…" : inline ? "Stop " + kind : "Stop"}
      </button>
      {failed && <small role="alert">Stop unconfirmed</small>}
    </div>
  );
}

function Output({ job }: { job: LiveJob }) {
  const ref = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [job.output]);
  return (
    <>
      {job.truncated && <small>Showing latest output</small>}
      <pre
        ref={ref}
        tabIndex={0}
        onScroll={({ currentTarget: node }) => {
          following.current = node.scrollTop + node.clientHeight >= node.scrollHeight - 2;
        }}
      >
        {stripAnsi(job.output) || "Waiting for output…"}
      </pre>
    </>
  );
}

function JobRow({ job, threadId }: { job: LiveJob; threadId: string }) {
  const [open, setOpen] = useState(false);
  const Icon = job.kind === "subagent" ? Bot : SquareTerminal;
  const last = stripAnsi(job.output)
    .trimEnd()
    .split(/[\n\r]/)
    .at(-1);
  return (
    <li>
      <div className="job-line">
        <button
          type="button"
          aria-expanded={open}
          className="job-toggle"
          onClick={() => setOpen(!open)}
        >
          <ChevronRight aria-hidden="true" />
          <Icon aria-hidden="true" />
          <bdi title={job.title}>{job.title}</bdi>
        </button>
        <Elapsed start={job.startedAt} />
        <StopJob threadId={threadId} job={job} />
      </div>
      {open ? (
        <Output job={job} />
      ) : (
        last && (
          <div className="job-latest" dir="auto">
            {last}
          </div>
        )
      )}
    </li>
  );
}

export function BackgroundWork({
  threadId,
  jobs,
  labels,
}: {
  threadId: string;
  jobs?: LiveJob[];
  labels?: string[];
}) {
  const active = jobs?.filter((j) => j.background) ?? [];
  const fallback = labels?.filter((_, i) => !active.some((j) => j.backgroundIndex === i)) ?? [];
  if (!active.length && !fallback.length) return null;
  return (
    <section className="background-work" aria-label="Background work">
      <strong>Background work ({active.length + fallback.length})</strong>
      <ul>
        {active.map((job) => (
          <JobRow key={job.run} job={job} threadId={threadId} />
        ))}
        {fallback.map((label, i) => (
          <li key={i}>{label}</li>
        ))}
      </ul>
    </section>
  );
}
