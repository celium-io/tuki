import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import type { GithubAction, GithubRequest, GithubWrite } from "@tuki/protocol";
import "./github.css";
import { useHost } from "../host/host";

const labels: Record<GithubWrite["type"], string> = {
  createIssue: "Create issue",
  createPull: "Create pull request",
  update: "Save changes",
  comment: "Post comment",
  reply: "Post reply",
  startDiscussion: "Start discussion",
  resolveDiscussion: "Resolve discussion",
  review: "Submit review",
  merge: "Merge pull request",
  rerun: "Rerun failed jobs",
};

const fields: Record<string, string> = {
  head: "Commit",
  threadId: "Discussion",
  path: "File",
  line: "Line",
  commentCount: "Comments",
  side: "Side",
  text: "Code",
  originalBody: "In reply to",
  base: "Target branch",
  branch: "Source branch",
  method: "Merge method",
  updatedAt: "Last updated",
  event: "Review",
  attempt: "Run attempt",
  title: "Title",
  body: "Message",
  kind: "Type",
  state: "State",
  draft: "Draft",
  mode: "Action",
};

export function GithubReview({
  action,
  confirm,
  cancel,
  agent = false,
}: {
  action: GithubAction;
  confirm: () => void;
  cancel: () => void;
  agent?: boolean;
}) {
  if (action.type !== "write" && action.type !== "link") return null;
  const data = action.type === "link" ? action : action.change;
  const title =
    data.type === "link"
      ? {
          linked: "Link to this thread",
          watching: "Watch pull request",
          remove: "Unlink from this thread",
        }[data.mode]
      : labels[data.type];
  return (
    <section>
      <h3>
        {title} {"id" in data && "#" + data.id}
      </h3>
      <dl>
        {Object.entries(
          data.type === "startDiscussion"
            ? { head: data.head, ...data.target, body: data.body }
            : data,
        )
          .filter(([key]) => !["type", "id", "revision"].includes(key))
          .map(([key, value]) => (
            <div key={key}>
              <dt>
                {key === "originalBody" && data.type === "resolveDiscussion"
                  ? "Comment"
                  : (fields[key] ?? key)}
              </dt>
              <dd dir="auto">
                {key === "side" ? (
                  value === "RIGHT" ? (
                    "Added"
                  ) : (
                    "Removed"
                  )
                ) : key === "head" || key === "text" ? (
                  <code>{value}</code>
                ) : typeof value === "boolean" ? (
                  value ? (
                    "Yes"
                  ) : (
                    "No"
                  )
                ) : (
                  String(value) || "(empty)"
                )}
              </dd>
            </div>
          ))}
      </dl>
      <div className="row">
        <button className="soft-btn" onClick={cancel}>
          {agent ? "Decline" : "Back"}
        </button>
        <button className="primary-btn" onClick={confirm}>
          {agent ? "Approve once" : title}
        </button>
      </div>
    </section>
  );
}

export function GithubApproval({
  threadId,
  request,
}: {
  threadId: string;
  request: GithubRequest;
}) {
  const host = useHost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function answer(approve: boolean) {
    setBusy(true);
    try {
      await host.platform.remote.request({
        type: "answerGithub",
        threadId,
        requestId: request.requestId,
        approve,
      });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <div className="error-strip">
      <Dialog.Root>
        The agent requests a GitHub action.
        <Dialog.Trigger className="soft-btn">Review request</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="shade" />
          <Dialog.Content
            className="dialog ws-confirm ws-repo gh-panel"
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Dialog.Title>Agent request for {request.repo}</Dialog.Title>
            <Dialog.Description>
              Review the exact action. Approval expires after 45 seconds.
            </Dialog.Description>
            <fieldset disabled={busy}>
              <GithubReview
                action={request.action}
                confirm={() => void answer(true)}
                cancel={() => void answer(false)}
                agent
              />
            </fieldset>
            {error && <div role="alert">{error}</div>}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
