import { useEffect, useRef, useState } from "react";
import { useChats } from "../chat/state";
import type { ManagedJob } from "@tuki/protocol";
import "./managed-jobs.css";

const reasons = {
  earlierJobs: "Waiting for earlier jobs to finish. Performance jobs run alone.",
  slots: "Waiting for a free job slot.",
  memory: "Waiting for more available memory.",
  cpu: "Waiting for CPU usage to drop.",
  capacity: "Waiting for available resources.",
};

export function JobWaitNotice({ jobId, cancel }: { jobId?: string; cancel: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const jobs = useChats((s) => (s.disconnected ? undefined : s.jobs));
  const reason = jobs?.find((j) => j.id === jobId)?.waiting;
  const blocker = typeof reason === "object" && jobs?.find((j) => j.id === reason.job);
  return (
    <div className="job-wait">
      <div className="job-wait-row">
        <span role="status">
          {blocker ? (
            <>
              Waiting for <strong dir="auto">{blocker.label}</strong>{" "}
              {blocker.running ? "to finish." : "to start."}
              {blocker.resource === "performance" && " Performance jobs run alone."}
            </>
          ) : typeof reason === "string" ? (
            reasons[reason]
          ) : (
            "Checking available resources…"
          )}
        </span>
        {!!jobs?.length && (
          <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "Hide jobs" : "View jobs"}
          </button>
        )}
        <button onClick={cancel}>Cancel</button>
      </div>
      {expanded && <ManagedJobs highlight={blocker ? blocker.id : jobId} />}
    </div>
  );
}

function Job({ job, highlight }: { job: ManagedJob; highlight: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlight) row.current?.scrollIntoView({ block: "nearest" });
  }, [highlight]);
  const title = useChats((s) => {
    if (job.threadId) return s.threads[job.threadId]?.title || "Conversation";
    if (job.workflowId)
      return s.workflows.find((w) => w.id === job.workflowId)?.definition.name || "Workflow";
    return "ACP session";
  });
  return (
    <div className="managed-job" role="listitem" ref={row} aria-current={highlight || undefined}>
      <div>
        <strong dir="auto">{job.label}</strong>
        <div className="job-owner">
          <bdi>{title}</bdi>
          {" · "}
          {job.resource === "performance" ? "Performance" : "Heavy"}
        </div>
      </div>
      <span data-running={job.running}>{job.running ? "Running" : "Waiting"}</span>
    </div>
  );
}

export function ManagedJobs({ highlight }: { highlight?: string }) {
  const jobs = useChats((s) => s.jobs);
  const offline = useChats((s) => s.disconnected);
  if (!jobs?.length || offline) return null;
  return (
    <section className="managed-jobs" aria-label="Jobs on this host" aria-live="polite">
      <strong>Jobs on this host</strong>
      <div role="list">
        {jobs.map((job) => (
          <Job key={job.id} job={job} highlight={highlight === job.id} />
        ))}
      </div>
      <div className="job-owner">
        {jobs.some((job) => job.resource === "performance")
          ? "Performance jobs run alone. Later builds and tests wait their turn."
          : "Builds and tests start automatically when CPU and memory allow."}
      </div>
    </section>
  );
}
