import { useChats } from "../chat/state";
import type { ManagedJob } from "@tuki/protocol";
import "./managed-jobs.css";

function Job({ job }: { job: ManagedJob }) {
  const title = useChats((s) => {
    if (job.threadId) return s.threads[job.threadId]?.title || "Conversation";
    if (job.workflowId)
      return s.workflows.find((w) => w.id === job.workflowId)?.definition.name || "Workflow";
    return "ACP session";
  });
  return (
    <div className="managed-job" role="listitem">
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

export function ManagedJobs() {
  const jobs = useChats((s) => s.jobs);
  const offline = useChats((s) => s.disconnected);
  if (!jobs?.length || offline) return null;
  return (
    <section className="managed-jobs" aria-label="Jobs on this host" aria-live="polite">
      <strong>Jobs on this host</strong>
      <div role="list">
        {jobs.map((job) => (
          <Job key={job.id} job={job} />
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
