import { useState } from "react";
import type { ProjectTaskRequest, ProjectTaskReview } from "@tuki/protocol";
import * as Dialog from "../Dialog";
import { useChats } from "../chat/state";
import { useReply } from "../chat/useReply";
import { useHost } from "../host/host";
import "./agent-message.css";

export function ProjectTaskApproval({
  threadId,
  request,
}: {
  threadId: string;
  request: ProjectTaskRequest;
}) {
  const host = useHost();
  const folders = useChats((s) => s.projectFolders);
  const source = useChats((s) => s.threads[threadId]?.workspace);
  const current = folders?.find((f) => f.root === source)?.id;
  const choices = folders?.filter(
    (f) => f.primary && f.id && f.id !== current && f.kind !== "scratch",
  );
  const [error, setError] = useState("");
  const [project, setProject] = useState("");
  const [review, setReview] = useState<ProjectTaskReview>();
  const [answered, setAnswered] = useState(false);
  const { send, disabled, notice } = useReply((cause) => setError(String(cause)));
  const key = { threadId, requestId: request.requestId };
  const destination = choices?.find((f) => f.id === project);
  const ready = review && destination?.root === review.root;
  function choose(projectId: string) {
    setProject(projectId);
    setReview(undefined);
    setError("");
    if (!projectId) return;
    void send(async () => {
      const result = await host.platform.remote.request({
        type: "reviewProjectTask",
        ...key,
        projectId,
      });
      setReview(result);
    });
  }
  function answer(start: boolean) {
    if (answered || (start && !ready)) return;
    void send(async () => {
      setError("");
      await host.platform.remote.request(
        start && review
          ? { type: "startProjectTask", ...key, reviewId: review.reviewId }
          : { type: "declineProjectTask", ...key },
      );
      setAnswered(true);
    });
  }
  return (
    <div className="error-strip">
      <Dialog.Root>
        The agent wants to start a task in another project.
        <Dialog.Trigger className="soft-btn">Review project task</Dialog.Trigger>
        <Dialog.Surface
          className="dialog message-review project-task-review"
          onKeyDown={Dialog.containKeys}
        >
          <Dialog.Title>
            <bdi>{request.title}</bdi>
          </Dialog.Title>
          <Dialog.Description>
            Start one task with <bdi>{request.provider}</bdi> using{" "}
            <bdi>{request.model ?? "the agent’s default model"}</bdi>. This request expires after
            two minutes.
          </Dialog.Description>
          <div
            className="message-review-body"
            tabIndex={0}
            role="region"
            aria-label="Task instructions"
          >
            <p dir="auto">{request.task}</p>
          </div>
          <label>
            Destination project
            <select
              disabled={disabled || answered}
              value={destination ? project : ""}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Choose a project</option>
              {choices?.map((f) => (
                <option key={f.id} value={f.id!}>
                  {f.name} ({f.root})
                </option>
              ))}
            </select>
          </label>
          {!choices?.length && <p>Open another local Git project to start this task.</p>}
          {ready && (
            <dl>
              <dt>Folder</dt>
              <dd>
                <bdi>{review.root}</bdi>
              </dd>
              <dt>Repository</dt>
              <dd>
                <bdi>{review.repository}</bdi>
              </dd>
              <dt>Base</dt>
              <dd>
                <bdi>{review.base.branch ?? "Detached HEAD"}</bdi> <code>{review.base.head}</code>
              </dd>
              <dt>New worktree</dt>
              <dd>
                <bdi>{review.branch}</bdi>
              </dd>
            </dl>
          )}
          <p>
            Only committed files go into the new worktree. Workspace tools and browser control start
            off. The parent receives the final answer and can cancel this run.
          </p>
          {notice ? <div role="status">{notice}</div> : error && <div role="alert">{error}</div>}
          <div className="message-review-actions">
            <button
              className="soft-btn"
              disabled={disabled || answered}
              onClick={() => answer(false)}
            >
              Decline
            </button>
            <button
              className="primary-btn"
              disabled={disabled || answered || !ready}
              onClick={() => answer(true)}
            >
              Start task
            </button>
          </div>
        </Dialog.Surface>
      </Dialog.Root>
    </div>
  );
}
