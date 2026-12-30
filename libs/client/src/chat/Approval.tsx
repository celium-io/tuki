import { recoverable } from "../host/recovery";
import { useHost } from "../host/host";
import { Suspense, useMemo, useRef, useState, useLayoutEffect } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { commandDetail, patchSummary, toolDetail } from "./approvalDetail";
import { PatchExcerpt } from "../workspace/PatchExcerpt";
import { HostName } from "../host/HostSwitcher";
import { useProjectLabel } from "../preferences/store";
import { useReply } from "./useReply";
import { Expand, ShieldQuestion, X } from "lucide-react";
import type { ServerMessage } from "@tuki/protocol";

const Answer = recoverable(() => import("./Answer"));

type Request = Extract<ServerMessage, { type: "permission" }>;
export function Approval({
  request,
  workspace = "",
  onAnswer,
  onComment,
}: {
  request: Request;
  workspace?: string;
  onComment?: (step: import("./planComments").Step) => void;
  onAnswer: (id: string | null) => void | Promise<unknown>;
}) {
  const { send, notice, disabled } = useReply();
  const phone = useHost().platform?.phone;
  const label = useProjectLabel("compact");
  const name = useProjectLabel();
  const project =
    phone && workspace && label(workspace) !== name(workspace) ? label(workspace) : undefined;
  const body = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const expand = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const element = body.current;
    if (
      expanded ||
      !element ||
      request.presentation === "markdown" ||
      request.presentation === "patch"
    )
      return;
    function measure() {
      const el = body.current;
      if (!el) return;
      setOverflow(el.clientHeight + 1 < el.scrollHeight);
      setMore(!!phone && el.scrollTop + el.clientHeight + 1 < el.scrollHeight);
    }
    element.scrollTop = 0;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [phone, expanded, project, request.detail, request.presentation]);
  const command = useMemo(() => commandDetail(request), [request]);
  const tool = useMemo(() => toolDetail(request), [request]);
  const hostWrite = request.requestId.startsWith("host-") && request.presentation === "patch";
  const patch = useMemo(() => {
    if (hostWrite) return request.detail;
    if (request.presentation === "patch") return patchSummary(request.detail, workspace);
  }, [hostWrite, request.presentation, request.detail, workspace]);
  const card = (
    <section
      className="approval"
      role="group"
      aria-label="Approval required"
      aria-description={project}
    >
      {overflow && !expanded && (
        <button
          className="approval-expand"
          aria-label="Expand review"
          title="Expand review"
          ref={expand}
          onClick={() => setExpanded(true)}
        >
          <Expand size={16} />
        </button>
      )}
      <div className="request-body" ref={body} tabIndex={overflow ? 0 : undefined}>
        <HostName />
        {project && (
          <div className="approval-host">
            <bdi>{project}</bdi>
          </div>
        )}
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
          <ShieldQuestion aria-hidden />{" "}
          <bdi>{command ? "Run command" : tool?.title || request.title || "Approval required"}</bdi>
        </strong>
        {tool ? (
          <>
            <small dir="ltr">{tool.name}</small>
            {tool.title !== request.title &&
              request.title &&
              request.title !== tool.name.replace(/^mcp__([^_]+)__/, "$1: ") && (
                <div dir="auto">{request.title}</div>
              )}
            {tool.callTitle && <div dir="auto">{tool.callTitle}</div>}
            {tool.description && <p dir="auto">{tool.description}</p>}
            <dl className="approval-fields">
              {tool.fields.map(({ key, text, source }) => (
                <div key={key}>
                  <dt dir="auto">{key}</dt>
                  <dd dir="ltr">
                    {source ? (
                      <details open={text.length <= 256}>
                        <summary>HTML source ({text.length} characters)</summary>
                        <pre>{text}</pre>
                      </details>
                    ) : (
                      text
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <details>
              <summary>Full input</summary>
              <pre dir="ltr">{request.detail}</pre>
            </details>
          </>
        ) : patch !== undefined ? (
          <>
            <PatchExcerpt label="Proposed changes" text={patch} />
            {patch !== request.detail && (
              <details>
                <summary>Full patch</summary>
                <pre dir="ltr">{request.detail}</pre>
              </details>
            )}
          </>
        ) : request.presentation === "markdown" ? (
          <Suspense fallback={<pre>{request.detail}</pre>}>
            <Answer
              text={request.detail}
              onComment={request.owner ? undefined : onComment}
              planSource={request.requestId}
            />
          </Suspense>
        ) : (
          request.detail && <pre dir="ltr">{command ?? request.detail}</pre>
        )}
      </div>
      {!expanded && more && !notice && <small role="status">Scroll for more</small>}
      {notice && <small role="status">{notice}</small>}
      <div className="row">
        <button
          disabled={disabled}
          className="soft-btn"
          onClick={() => void send(() => onAnswer(null))}
        >
          {hostWrite ? "Deny" : "Cancel request"}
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
  if (!expanded) return card;
  return (
    <Dialog.Root open onOpenChange={setExpanded}>
      <Dialog.Portal>
        <Dialog.Overlay className="shade approval-shade" />
        <Dialog.Content
          className="dialog expanded-review"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            body.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            expand.current?.focus();
          }}
        >
          <header>
            <Dialog.Title>Review request</Dialog.Title>
            <Dialog.Close className="soft-btn" aria-label="Close review">
              <X size={16} />
            </Dialog.Close>
          </header>
          {card}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
