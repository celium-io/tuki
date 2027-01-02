import { recoverable } from "../host/recovery";
import { useHost } from "../host/host";
import { Suspense, useMemo, useRef, useState, useLayoutEffect } from "react";
import { ExpandedReview } from "./ExpandedReview";
import { commandDetail, patchSummary, toolDetail } from "./approvalDetail";
import { PatchExcerpt } from "../workspace/PatchExcerpt";
import { HostName } from "../host/HostSwitcher";
import { useProjectLabel } from "../preferences/store";
import { useReply } from "./useReply";
import { approvalKeys } from "./approvalKeys";
import { useBindings } from "../app/bindings";
import { ariaKeys, keyLabel } from "../platform/keys";
import { ShortcutLabel } from "../ShortcutLabel";
import { Expand, ShieldQuestion } from "lucide-react";
import type { ServerMessage } from "@tuki/protocol";

const Answer = recoverable(() => import("./Answer"));

type Request = Extract<ServerMessage, { type: "permission" }>;
export function Approval({
  request,
  workspaceToolsEnabled,
  workspace = "",
  onAnswer,
  onDeny,
  onComment,
}: {
  request: Request;
  workspaceToolsEnabled?: boolean;
  workspace?: string;
  onComment?: (step: import("./planComments").Step) => void;
  onDeny?: (note: string) => Promise<unknown>;
  onAnswer: (id: string | null) => void | Promise<unknown>;
}) {
  const { send, notice, disabled } = useReply();
  const [note, setNote] = useState<string>();
  const focusKey = useBindings().focusApproval;
  const digits = useRef("");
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
  const keys = approvalKeys(request.options, hostWrite);
  const canFocus = !phone && !disabled && note === undefined && !expanded;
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
      tabIndex={-1}
      data-approval-focus={canFocus || undefined}
      aria-keyshortcuts={canFocus && focusKey ? ariaKeys(focusKey) : undefined}
      onBlur={() => {
        digits.current = "";
      }}
      onKeyDown={(event) => {
        if (
          disabled ||
          event.defaultPrevented ||
          !(event.target instanceof HTMLElement) ||
          !event.currentTarget.contains(event.target) ||
          event.target.closest("input, textarea, select, [contenteditable]")
        )
          return;
        const modified = event.metaKey || event.ctrlKey || event.altKey;
        const prefix = digits.current;
        digits.current = "";
        if (event.key === "Enter" || event.key === " ") {
          // Ignoring a repeat alone still lets the browser activate a button.
          if (
            event.target.closest(".approval-actions button, .denial-note button") &&
            (event.repeat || event.nativeEvent.isComposing || modified || event.shiftKey)
          )
            event.preventDefault();
          return;
        }
        if (note !== undefined || modified || event.repeat || event.nativeEvent.isComposing) return;
        const key = /^(?:Key[A-Z]|Digit[0-9])$/.test(event.code)
          ? event.code.slice(-1)
          : event.key.toUpperCase();
        if (!/^[ACDN0-9]$/.test(key)) return;
        const shortcut = event.shiftKey ? "Shift+" + key : /^\d$/.test(key) ? prefix + key : key;
        const actions = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            ".approval-actions button:enabled",
          ),
        );
        const action = actions.find((button) => button.dataset.shortcut === shortcut);
        event.preventDefault();
        event.stopPropagation();
        if (!action) {
          // Never leave an earlier grant focused after an unavailable or partial choice.
          event.currentTarget.focus();
          if (actions.some((button) => button.dataset.shortcut?.startsWith(shortcut)))
            digits.current = shortcut;
        } else if (shortcut === "N") action.click();
        else action.focus();
      }}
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
          ·{" "}
          <span role="status" aria-live="off">
            Waiting for approval
          </span>
          {canFocus && focusKey && (
            <span className="approval-focus-key" title="Focus approval request" aria-hidden>
              <ShortcutLabel>{keyLabel(focusKey)}</ShortcutLabel>
            </span>
          )}
        </small>
        <strong>
          <ShieldQuestion aria-hidden />{" "}
          <bdi>{command ? "Run command" : tool?.title || request.title || "Approval required"}</bdi>
        </strong>
        {tool ? (
          <>
            {tool.name && <small dir="ltr">{tool.name}</small>}
            {tool.title !== request.title &&
              request.title &&
              request.title !== tool.name.replace(/^mcp__([^_]+)__/, "$1: ") && (
                <div dir="auto">{request.title}</div>
              )}
            {tool.callTitle && <div dir="auto">{tool.callTitle}</div>}
            {tool.description && (
              <div>
                <bdi>{tool.description}</bdi>{" "}
                {tool.missing && <span>The agent didn’t include the tool arguments.</span>}
              </div>
            )}
            {request.presentation === "workspaceTool" && workspaceToolsEnabled === false && (
              <p>
                Workspace tools are off for this thread. Allowing this request won’t enable them.
                Review access in Thread details → Workspace tools.
              </p>
            )}
            {!tool.missing && (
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
            )}
            <details>
              <summary>{tool.missing ? "Details" : "Full input"}</summary>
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
      {onDeny && note !== undefined ? (
        <div className="denial-note">
          <label>
            Note to the agent
            <textarea
              autoFocus
              rows={2}
              dir="auto"
              value={note}
              maxLength={32000}
              disabled={disabled}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <small>Sent after denial, in this turn if possible or as the next message.</small>
          <div className="row">
            <button
              type="button"
              className="soft-btn"
              disabled={disabled}
              onClick={() => setNote(undefined)}
            >
              Back
            </button>
            <button
              type="button"
              className="soft-btn"
              disabled={disabled || !note.trim()}
              onClick={() => void send(() => onDeny(note))}
            >
              Deny and send note
            </button>
          </div>
        </div>
      ) : (
        <div className="row approval-actions">
          <ApprovalAction
            shortcut={hostWrite ? "D" : "C"}
            disabled={disabled}
            onClick={() => void send(() => onAnswer(null))}
          >
            {hostWrite ? "Deny" : "Cancel request"}
          </ApprovalAction>
          {request.options.map((option, index) => (
            <ApprovalAction
              key={option.id}
              shortcut={keys[index]}
              approve={option.kind === "allow_once"}
              disabled={disabled}
              onClick={() => void send(() => onAnswer(option.id))}
            >
              {option.name}
            </ApprovalAction>
          ))}
          {onDeny && (
            <ApprovalAction shortcut="N" disabled={disabled} onClick={() => setNote("")}>
              Deny with a note
            </ApprovalAction>
          )}
        </div>
      )}
    </section>
  );
  if (!expanded) return card;
  return (
    <ExpandedReview
      title="Review request"
      closeLabel="Close review"
      body={body}
      expand={expand}
      onOpenChange={setExpanded}
    >
      {card}
    </ExpandedReview>
  );
}

function ApprovalAction({
  shortcut,
  children,
  disabled,
  approve,
  onClick,
}: {
  shortcut: string | undefined;
  children: string;
  disabled: boolean;
  approve?: boolean;
  onClick: () => void;
}) {
  const label = shortcut && keyLabel(shortcut);
  return (
    <button
      type="button"
      disabled={disabled}
      className={approve ? "soft-btn approve" : "soft-btn"}
      data-shortcut={shortcut}
      aria-keyshortcuts={disabled || (shortcut && /^\d{2,}$/.test(shortcut)) ? undefined : shortcut}
      title={
        !label || disabled
          ? undefined
          : shortcut === "N"
            ? "Press N to write a note"
            : `Press ${label} to focus, then Enter or Space to confirm`
      }
      onClick={onClick}
    >
      <bdi>{children}</bdi>
      {label && (
        <span aria-hidden>
          <ShortcutLabel>{label}</ShortcutLabel>
        </span>
      )}
    </button>
  );
}
