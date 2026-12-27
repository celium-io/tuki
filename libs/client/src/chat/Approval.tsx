import { lazy, Suspense } from "react";
import { PatchExcerpt } from "../workspace/PatchExcerpt";
import { HostName } from "../host/HostSwitcher";
import { useReply } from "./useReply";
import { ShieldQuestion } from "lucide-react";
import type { ServerMessage } from "@tuki/protocol";

const Answer = lazy(() => import("./Answer"));

type Request = Extract<ServerMessage, { type: "permission" }>;
export function Approval({
  request,
  onAnswer,
}: {
  request: Request;
  onAnswer: (id: string | null) => void | Promise<unknown>;
}) {
  const { send, notice, disabled } = useReply();
  return (
    <section className="approval" role="group" aria-label="Approval required">
      <div className="request-body">
        <HostName />
        <small>
          {request.owner ? (
            <>
              Subagent <bdi>{request.owner}</bdi>
            </>
          ) : (
            "Main agent"
          )}{" "}
          · <span role="status">Waiting for approval</span>
        </small>
        <strong>
          <ShieldQuestion aria-hidden /> <bdi>{request.title || "Approval required"}</bdi>
        </strong>
        {request.presentation === "patch" ? (
          <PatchExcerpt label="Proposed changes" text={request.detail} />
        ) : request.presentation === "markdown" ? (
          <Suspense fallback={<pre>{request.detail}</pre>}>
            <Answer text={request.detail} />
          </Suspense>
        ) : (
          request.detail && <pre dir="ltr">{request.detail}</pre>
        )}
      </div>
      {notice && <small role="status">{notice}</small>}
      <div className="row">
        <button
          disabled={disabled}
          className="soft-btn"
          onClick={() => void send(() => onAnswer(null))}
        >
          Cancel request
        </button>
        {request.options.map((option) => (
          <button
            key={option.id}
            className={"soft-btn " + (option.kind === "allow_once" ? "approve" : "")}
            disabled={disabled}
            onClick={() => void send(() => onAnswer(option.id))}
          >
            <bdi>{option.name}</bdi>
          </button>
        ))}
      </div>
    </section>
  );
}
