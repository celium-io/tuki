import { useState } from "react";
import type { SiteDecision, SiteRequest } from "@tuki/protocol";
import { useReply } from "../chat/useReply";
import { useHost } from "../host/host";

export function SiteApproval({ threadId, request }: { threadId: string; request: SiteRequest }) {
  const { platform } = useHost();
  const [error, setError] = useState("");
  const [answered, setAnswered] = useState(false);
  const { send, disabled, notice } = useReply((cause) => setError(String(cause)));
  const choice = (decision: SiteDecision, label: string) => (
    <button
      className="soft-btn"
      disabled={answered || disabled}
      onClick={() =>
        void send(async () => {
          setError("");
          await platform.remote.request({
            type: "answerSite",
            threadId,
            requestId: request.requestId,
            decision,
          });
          setAnswered(true);
        })
      }
    >
      {label}
    </button>
  );
  return (
    <div
      className="error-strip"
      role="group"
      aria-label="Site permission"
      style={{ flexWrap: "wrap" }}
    >
      <span>
        Allow this agent to{" "}
        {{ visit: "visit", upload: "upload to", download: "download from" }[request.operation]}{" "}
        <bdi>{request.origin}</bdi>
        {request.operation === "download" && " to a new project file"}?
      </span>
      {choice("decline", "Decline")}
      {request.canRemember && choice("block", "Block in this project")}
      {request.canRemember && choice("alwaysAllow", "Always allow in this project")}
      {choice("allowOnce", "Allow once")}
      {notice ? <span role="status">{notice}</span> : error && <span role="alert">{error}</span>}
    </div>
  );
}
