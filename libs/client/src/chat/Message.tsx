import { Elapsed, StopJob, useLiveJob } from "./LiveWork";
import { DocumentAttachment } from "../media/DocumentAttachment";
import { Media } from "../media/Media";
import { SettingsText } from "../preferences/SettingsLink";
import { recoverable } from "../host/recovery";
import stripAnsi from "strip-ansi";
import type { ReplyList } from "./ReplySuggestions";
import { useCallback, Fragment, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { CopyButton, preview } from "./MessageActions";
import type { CheckpointReview, MessagePoint } from "./MessageCheckpoint";
import { PatchExcerpt } from "../workspace/PatchExcerpt";
import { canOpenWebLinks, linkedText, WebLink } from "../WebLink";
import { webLink } from "../platform/webLink";
import { revealMatch, type SearchHit } from "./revealMatch";
import { commandOutcome } from "../model/transcript";
import {
  ArrowUpRight,
  GitBranch,
  ShieldQuestion,
  ArrowRightLeft,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleSlash,
  Clock,
  Code2,
  CornerUpLeft,
  FileCode2,
  Laptop,
  LoaderCircle,
  MessageSquarePlus,
  Pencil,
  Play,
  TriangleAlert,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import type { Visual } from "../platform/session";
import {
  delegationNotice,
  wakeLabel,
  childMessages,
  imageUrl,
  playable,
  promptParts,
  documentLabel,
  type UserPrompt,
  type Entry,
} from "./history";
import { useChats, useChatActions } from "./store";
import { useFolder } from "./state";
import { useSwitcher } from "../host/HostSwitcher";
import { requestThread, useHost } from "../host/host";
import { useReply } from "./useReply";
import { useProviderName } from "../agents/agents";
import { steps, type Step } from "./planComments";

const Answer = recoverable(() => import("./Answer"));

// Runs only in the sandboxed copy. Let local anchors work without navigating
// the frame to a document blocked by the parent's content security policy.
const visualLinks = `<script>
{
  const follow = event => {
    if (event.defaultPrevented || event.button > 1) return;
    const link = event.composedPath().find(node => node.matches?.("a[href], area[href]"));
    if (!link) return;
    const url = link.getAttribute("href").trim();
    if (url.startsWith("#")) return;
    event.preventDefault();
    if (event.isTrusted) parent.postMessage({type:"visualLink",url}, "*");
  };
  addEventListener("click", follow);
  addEventListener("auxclick", follow);
}
</script>`;

export function InlineVisual({ html, title }: Visual) {
  const host = useHost();
  const [url, setUrl] = useState<string>();
  const enabled = host.platform.capabilities.previewHtml;
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let current: string | undefined;
    void host.platform
      .visual(html + visualLinks)
      .then((next) => {
        if (disposed) void host.platform.releaseVisual(next);
        else {
          current = next;
          setUrl(next);
        }
      })
      .catch(host.report);
    return () => {
      disposed = true;
      if (current) void host.platform.releaseVisual(current);
    };
  }, [host, html, enabled]);
  return (
    <VisualCard
      html={html}
      title={title}
      url={url}
      onOpen={enabled ? () => preview(host, html, title) : undefined}
    />
  );
}

export function VisualCard({
  html,
  title,
  url,
  onOpen,
}: Visual & { url?: string; onOpen?: () => void }) {
  const [source, setSource] = useState(false);
  return (
    <section className="inline-visual">
      <div className="code-header">
        <FileCode2 />
        <span dir="auto">{title}</span>
        {onOpen && (
          <button
            className="icon"
            title={source ? "Show preview" : "View source"}
            aria-label={source ? "Show preview" : "View source"}
            onClick={() => setSource(!source)}
          >
            {source ? <Laptop /> : <Code2 />}
          </button>
        )}
        <CopyButton getText={() => html} />
        {onOpen && (
          <button
            className="icon"
            aria-label="Open in browser panel"
            title="Open in browser panel"
            onClick={onOpen}
          >
            <ArrowUpRight />
          </button>
        )}
      </div>
      {!onOpen || source ? (
        <pre tabIndex={0}>{html}</pre>
      ) : (
        url && <VisualFrame key={url} title={title} url={url} />
      )}
    </section>
  );
}

function VisualFrame({ title, url }: { title: string; url: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [link, setLink] = useState<string>();
  useEffect(() => {
    function receive(event: MessageEvent) {
      // The document can post its own messages. Never open a link on its behalf.
      if (
        event.origin !== "null" ||
        !frame.current ||
        event.source !== frame.current.contentWindow ||
        document.activeElement !== frame.current ||
        event.data?.type !== "visualLink" ||
        !canOpenWebLinks()
      )
        return;
      const target = event.data.url;
      setLink(typeof target === "string" && target.length <= 16384 ? webLink(target) : undefined);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  return (
    <>
      {link && (
        <div className="code-header visual-link">
          Open link
          <WebLink href={link}>{link}</WebLink>
          <button className="icon" aria-label="Dismiss link" onClick={() => setLink(undefined)}>
            <X />
          </button>
        </div>
      )}
      <iframe
        ref={frame}
        loading="lazy"
        title={title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        src={url}
      />
    </>
  );
}

// ACP details can mix compact JSON, terminal output, diffs and locations.
// Format only complete objects and arrays. Leave arbitrary text and large logs alone.
function toolOutput(text: string) {
  if (text.length > 32 * 1024 || (text.match(/[[{]/g)?.length ?? 0) > 256)
    return { text, label: "Output" };
  function pretty(part: string) {
    try {
      // Some agents send a JSON string as rawOutput instead of an object.
      const source: unknown = /^\s*"\s*[[{]/.test(part) ? JSON.parse(part) : part;
      if (typeof source !== "string" || !/^\s*[[{]/.test(source)) return;
      if ((source.match(/[[{,]/g)?.length ?? 0) > 1024) return;
      const value = JSON.parse(source, (_, v: unknown) => {
        // Keep identifiers that can't be represented by a JS number intact.
        if (
          typeof v === "number" &&
          (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))
        )
          throw new Error();
        return v;
      });
      const rendered = JSON.stringify(value, null, 2);
      return rendered.length <= 96 * 1024 ? rendered : undefined;
    } catch {
      return;
    }
  }
  const json = pretty(text);
  if (json) return { text: json, label: "JSON" };
  return {
    text: text
      .split("\n")
      .map((line) => pretty(line) ?? line)
      .join("\n"),
    label: "Output",
  };
}

function ToolOutput({ text, label }: { text: string; label?: string }) {
  const output = useMemo(() => toolOutput(stripAnsi(text)), [text]);
  return (
    <section className="code-block">
      <div className="code-header">
        <span>{label ?? output.label}</span>
        <CopyButton getText={() => output.text} />
      </div>
      <pre tabIndex={0}>
        <code>{output.text}</code>
      </pre>
    </section>
  );
}

export function ToolStatus({ status }: { status: string }) {
  switch (status) {
    case "completed":
      return <CheckCircle2 className="tool-done" />;
    case "failed":
      return <XCircle className="danger" />;
    case "pending":
      return <Clock />;
    case "cancelled":
    case "interrupted":
    case "exited":
      return <CircleSlash />;
    case "in_progress":
    case "running":
      return <LoaderCircle className="spin" />;
    default:
      return <Wrench />;
  }
}

type Work = Extract<Entry, { type: "work" }>;

function toolTitle(title: string, workspace?: string) {
  if (!workspace) return title;
  const root = workspace.replace(/[\\/]+$/, "");
  if (!root) return title;
  for (const path of new Set([root, root.replaceAll("\\", "/")])) {
    for (const cwd of [path, '"' + path + '"', "'" + path + "'"]) {
      const prefix = "cd " + cwd + " && ";
      if (title.startsWith(prefix)) title = title.slice(prefix.length);
    }
    for (const separator of ["/", "\\"]) {
      title = title.replaceAll(path + separator, (match, offset: number, source: string) =>
        !offset || /[\s"'(=]/.test(source[offset - 1]!) ? "" : match,
      );
    }
  }
  return title;
}

function patchHeaders(text: string, workspace?: string) {
  if (!workspace) return text;
  // Keep context and edited lines byte-for-byte, including absolute paths.
  return text.replace(
    /^(?:--- .*\r?\n\+\+\+ .*(?=\r?\n@@ )|(?:diff --git |modify |add |delete |move |copy ).*)$/gm,
    (line) => toolTitle(line, workspace),
  );
}

function AgentReport({ text, onFile }: { text: string; onFile?: (path: string) => void }) {
  const footer = text.match(/(?:^|\n)agentId:\s*\S+\s*\(use SendMessage[^\n]*\)\s*$/i);
  const body = footer ? text.slice(0, footer.index) : text;
  return (
    <>
      <Suspense fallback={<div className="plain-text">{body}</div>}>
        <Answer text={body} onFile={onFile} />
      </Suspense>
      {footer && (
        <details>
          <summary>Agent details</summary>
          <code>{footer[0]}</code>
        </details>
      )}
    </>
  );
}

function DeniedAction({ entry }: { entry: Extract<Entry, { type: "tool" | "work" }> }) {
  const host = useHost();
  const { send, notice, disabled } = useReply();
  const available = useChats(
    (s) =>
      !!s.threads[entry.threadId] &&
      !s.threads[entry.threadId]?.archived &&
      s.threads[entry.threadId]?.draftGeneration !== undefined,
  );
  const [added, setAdded] = useState(false);
  async function prepare() {
    await host.platform.remote.syncDraft(entry.threadId);
    const thread = host.chats.getState().threads[entry.threadId];
    if (!thread || thread.archived || thread.draftGeneration === undefined)
      throw new Error("Return to the original thread.");
    await requestThread(host, thread, {
      type: "insertDraftText",
      insertion: { draft: thread.draft, at: thread.draft.length },
      draftGeneration: thread.draftGeneration,
      draftFiles: thread.draftFiles ?? [],
      text:
        (thread.draft ? "\n" : "") +
        "Please review the blocked action " +
        JSON.stringify(entry.title) +
        " and ask me before trying it again.",
    });
    setAdded(true);
  }
  return (
    <>
      <p>{entry.reviewDenial}</p>
      {available && !added && (
        <button className="soft-btn" disabled={disabled} onClick={() => void send(prepare)}>
          Ask again
        </button>
      )}
      {available && (
        <small role="status">
          {notice ||
            (added ? "Added to draft." : "Review the follow-up in your draft before sending.")}
        </small>
      )}
    </>
  );
}

export function ToolCall({
  entry,
  linked,
  onFile,
}: {
  entry: Extract<Entry, { type: "tool" | "work" }>;
  linked?: Work;
  onFile?: (path: string) => void;
}) {
  const workspace = useChats((state) => state.threads[entry.threadId]?.workspace);
  const [expanded, setExpanded] = useState(false);
  const job = useLiveJob(
    entry.threadId,
    entry.position,
    entry.type === "tool" ? "hosted" : entry.kind === "terminal" ? "terminal" : "tool",
  );
  const toolStatus = linked && linked.status !== "completed" ? linked.status : undefined;
  const denied = linked?.reviewDenial ? linked : entry.reviewDenial ? entry : undefined;
  const outcome = commandOutcome(entry.status, entry.type === "work" && entry.kind === "terminal");
  const status =
    entry.status.replaceAll("_", " ") +
    (toolStatus ? " · Tool " + toolStatus.replaceAll("_", " ") : "");
  const tool = linked ?? (entry.type === "work" ? entry : undefined);
  const text = tool?.text ?? (entry.type === "tool" ? entry.detail : "");
  const split = tool?.hasInput ? text.indexOf("\n") : -1;
  const input = tool?.hasInput ? text.slice(0, split < 0 ? undefined : split) : "";
  const output = tool?.hasInput ? (split < 0 ? "" : text.slice(split + 1)) : text;
  const detail =
    linked && output === "Terminal " + entry.id ? "" : job && !linked ? job.output : output;
  const title = toolTitle(entry.title, workspace);
  const patch = tool?.hasDiff || /^@@ -\d+/m.test(detail);
  const report = /^agentId:.*SendMessage/im.test(detail);
  const running = ["in_progress", "running"].includes(entry.status);
  return (
    <details className="tool" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <span role="img" aria-label={status} title={status}>
          <ToolStatus
            status={toolStatus && outcome === "completed" ? toolStatus : (outcome ?? entry.status)}
          />
        </span>
        <span dir="auto" className="tool-title" title={entry.title}>
          {title}
        </span>
        {denied ? (
          <strong className="danger">Blocked by automatic review</strong>
        ) : (
          (outcome === "failed" || toolStatus === "failed") && (
            <strong className="danger" aria-hidden="true">
              Failed
            </strong>
          )
        )}
        {running && <Elapsed start={entry.time} />}
        <ChevronRight />
      </summary>
      {expanded && (
        <>
          {denied && <DeniedAction entry={denied} />}
          {!denied && entry.type === "work" && <small>{status}</small>}
          {entry.type === "work" && entry.kind === "terminal" && (
            <ToolOutput text={entry.title} label="Command" />
          )}
          {job?.truncated && <small>Showing latest output</small>}
          {linked && entry.type === "work" && (
            <ToolOutput text={job?.output ?? entry.text} label="Output" />
          )}
          {detail &&
            (patch ? (
              <PatchExcerpt label="Changes" text={patchHeaders(detail, workspace)} />
            ) : report ? (
              <AgentReport text={detail} onFile={onFile} />
            ) : (
              <ToolOutput text={detail} />
            ))}
          {input && (
            <details>
              <summary>Input</summary>
              <ToolOutput text={input} label="Input" />
            </details>
          )}
          {!denied && !text && !job?.output && !entry.attachments?.length && !linked && (
            <small>No additional output.</small>
          )}
          {linked?.attachments.map((file, i) => (
            <Attachment key={"tool" + i} file={file} group={linked?.attachments} />
          ))}
          {entry.attachments?.map((file, i) => (
            <Attachment key={i} file={file} group={entry.attachments} />
          ))}
        </>
      )}
    </details>
  );
}

function TaskLink({ id, parent = false }: { id: string; parent?: boolean }) {
  const { selectThread } = useChatActions();
  const target = useChats((s) => s.threads[id]);
  if (!target) return <span>{parent ? "Parent unavailable" : "Task unavailable"}</span>;
  const title = <bdi>{target.title}</bdi>;
  if (target.archived) return <span>{title} (unavailable)</span>;
  return (
    <button className="text-action" onClick={() => void selectThread(id)}>
      {title}
      <ArrowUpRight aria-hidden="true" />
    </button>
  );
}

function DelegatedThread({ entry }: { entry: Extract<Entry, { type: "delegation" }> }) {
  const { selectThread } = useChatActions();
  const child = useChats((s) => s.threads[entry.childId]);
  const status = useChats((s) =>
    entry.taskId
      ? s.chats[entry.threadId]?.delegatedTasks?.find((t) => t.taskId === entry.taskId)?.status
      : undefined,
  );
  if (!child) return <small>Subthread deleted</small>;
  const state =
    status ??
    (child.waiting
      ? "waiting"
      : child.busy || child.running
        ? "running"
        : !child.sessionId && child.draft
          ? "draft"
          : "open");
  const [label, Icon] = taskIcons[state];
  return (
    <button
      className="soft-btn task-chip"
      disabled={child.archived || state === "unavailable"}
      title={label}
      aria-label={child.title + ", " + label}
      onClick={() => void selectThread(entry.childId)}
    >
      <Icon aria-hidden="true" />
      <bdi>{child.title}</bdi>
      {(state === "waiting" ||
        state === "failed" ||
        state === "draft" ||
        state === "interrupted") && <small>{label}</small>}
    </button>
  );
}
const taskIcons = {
  starting: ["Starting", Clock],
  running: ["Running", LoaderCircle],
  stopping: ["Stopping", Clock],
  waiting: ["Needs attention", ShieldQuestion],
  completed: ["Completed", CheckCircle2],
  failed: ["Failed", XCircle],
  cancelled: ["Cancelled", CircleSlash],
  interrupted: ["Interrupted", TriangleAlert],
  unavailable: ["Unavailable", CircleSlash],
  draft: ["Review draft", GitBranch],
  open: ["Open subthread", ArrowUpRight],
} as const;

function RemoteThreadLink({ host, threadId }: { host: string; threadId: string }) {
  const current = useHost();
  const switcher = useSwitcher();
  const worker =
    current === switcher?.home && !switcher.hidden.has(host)
      ? switcher.directory?.linked.get(host)
      : undefined;
  const thread = worker?.threads.get(threadId);
  if (!thread || thread.archived || worker?.status !== "connected" || !worker.control)
    return <small>Remote thread unavailable</small>;
  return (
    <button
      className="text-action remote-thread-link"
      onClick={() => switcher?.open(host, threadId)}
    >
      <Laptop aria-hidden="true" />
      <bdi>{worker.name}</bdi> / <bdi>{thread.title || "Open remote thread"}</bdi>
      <ArrowUpRight aria-hidden="true" />
    </button>
  );
}

function Attachment({
  file,
  group,
}: {
  file: import("@tuki/protocol").PromptImage;
  group?: readonly import("@tuki/protocol").PromptImage[];
}) {
  const host = useHost();
  if (file.stored) return <span>{file.name || file.mimeType}</span>;
  if (playable(file))
    return (
      <Media
        file={file}
        group={group}
        alt={file.name || (file.mimeType.startsWith("video/") ? "Agent video" : "Agent attachment")}
      />
    );
  if (/^audio\/(wav|mpeg|ogg|webm|mp4)$/.test(file.mimeType))
    return <audio controls src={imageUrl(file)} />;
  if (
    ["text/plain", "text/csv", "text/markdown", "application/json", "application/pdf"].includes(
      file.mimeType,
    )
  ) {
    const extension =
      file.mimeType === "application/pdf" ? "pdf" : file.mimeType === "text/csv" ? "csv" : "txt";
    return (
      <>
        <DocumentAttachment file={file} />
        <a
          download={"attachment." + extension}
          href={imageUrl(file)}
          onClick={(event) => {
            if (!host.platform.saveAttachment) return;
            event.preventDefault();
            void host.platform
              .saveAttachment(extension, file.data)
              .catch((error) => host.report(error));
          }}
        >
          Download {file.mimeType}
        </a>
      </>
    );
  }
  return <small>Unsupported attachment ({file.mimeType})</small>;
}
function StopWork({ entry }: { entry: Work }) {
  const job = useLiveJob(
    entry.threadId,
    entry.position,
    entry.kind === "terminal" ? "terminal" : "tool",
  );
  return job && !job.background ? (
    <StopJob key={job.run} job={job} threadId={entry.threadId} inline />
  ) : null;
}
function ChildActivity({
  entry,
  onFile,
}: {
  entry: Extract<Entry, { type: "subagent" }>;
  onFile?: (path: string) => void;
}) {
  const job = useLiveJob(entry.threadId, entry.position, "subagent");
  return (
    <details className="agent-detail">
      <summary>
        Subagent · <bdi>{entry.title || entry.description || "Untitled task"}</bdi>
        {entry.state && " · " + entry.state}
      </summary>
      {entry.title && entry.description && <p dir="auto">{entry.description}</p>}
      {!!entry.background?.length && <p>Background work / {entry.background.join(", ")}</p>}
      {entry.options?.map((option) => (
        <div key={option.id}>
          {option.name} /{" "}
          {option.choices.find((choice) => choice.id === option.value)?.name ?? option.value}
        </div>
      ))}
      {!!entry.commands?.length && (
        <p>
          Commands include{" "}
          {entry.commands
            .map(({ name, hint }) => "/" + name + (hint ? " (" + hint + ")" : ""))
            .join(", ")}
        </p>
      )}
      {entry.transcript && <AgentReport text={entry.transcript} onFile={onFile} />}
      {entry.attachments?.map((file, i) => (
        <Attachment key={i} file={file} group={entry.attachments} />
      ))}
      {childMessages(entry).map(({ key, label, text, attachments }) => (
        <div key={key}>
          {label && <strong>{label}</strong>}
          {label && !text && !!attachments.length && " "}
          {text && <AgentReport text={text} onFile={onFile} />}
          {attachments.map((file, i) => (
            <Attachment key={i} file={file} group={attachments} />
          ))}
        </div>
      ))}
      {job && !job.background && (
        <StopJob key={job.run} job={job} threadId={entry.threadId} inline />
      )}
    </details>
  );
}
function ResumeButton({ threadId, resumeId }: { threadId: string; resumeId: string }) {
  const { resumeInterrupted } = useChatActions();
  const thread = useChats((s) => s.threads[threadId]);
  if (thread?.resumeId !== resumeId || thread.archived) return null;
  return (
    <button
      className="icon"
      title="Resume interrupted turn"
      aria-label="Resume interrupted turn"
      disabled={thread.busy}
      onClick={() => void resumeInterrupted(threadId, resumeId)}
    >
      <Play />
    </button>
  );
}

function NewThreadButton({ threadId }: { threadId: string }) {
  const { newScratch, newThread } = useChatActions();
  const thread = useChats((s) => s.threads[threadId]);
  const scratch = useFolder(thread?.workspace)?.kind === "scratch";
  if (!thread) return null;
  return (
    <button
      className="soft-btn"
      onClick={() => (scratch ? newScratch() : newThread(thread.workspace, thread.provider))}
    >
      New thread
    </button>
  );
}

function ChatMessage({
  type,
  text,
  time,
  position,
  match,
  actions,
  children,
}: {
  type: "agent" | "user";
  text: string;
  time?: number;
  position: number;
  match?: SearchHit;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <article
      data-position={position}
      data-search-match={match ? true : undefined}
      className={"message " + type}
    >
      {children}
      <div className="message-meta">
        {time !== undefined && (
          <time>
            {new Date(time).toLocaleString([], {
              ...(new Date(time).toDateString() === new Date().toDateString()
                ? {}
                : { month: "short", day: "numeric", year: "numeric" }),
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        )}

        <CopyButton getText={() => text} />
        {actions}
      </div>
    </article>
  );
}

export const Message = memo(function Message({
  route,
  entry,
  onSuggestions,
  onComment,
  linked,
  onFile,
  reuse,
  checkpoint,
  reviewCheckpoint,
  match,
  streaming,
}: {
  entry: Entry;
  route?: string;
  onSuggestions?: (list: ReplyList) => void;
  onComment?: (step: Step) => void;
  linked?: Work;
  onFile?: (path: string) => void;
  reuse?: (entry: UserPrompt) => void;
  checkpoint?: MessagePoint;
  reviewCheckpoint?: (review: CheckpointReview) => void;
  match?: SearchHit;
  streaming?: boolean;
}) {
  const host = useHost();
  const providerName = useProviderName();
  const choose = useCallback(
    (items: ReplyList["items"]) => {
      if (entry.type === "agent") onSuggestions?.({ entry, items });
    },
    [entry, onSuggestions],
  );
  if (
    entry.type === "plan" ||
    (entry.type === "activity" && entry.planEntries?.length && !entry.owner)
  ) {
    const items = steps(entry);
    if (!items.length) return null;
    return (
      <ol className="plan" aria-label="Agent plan">
        {items.map((step, index) => (
          <li key={index + ":" + step.content} data-status={step.status}>
            {step.status === "completed" ? (
              <CheckCircle2 />
            ) : step.status === "pending" ? (
              <Circle />
            ) : step.status === "in_progress" || step.status === "inProgress" ? (
              <LoaderCircle className="spin" />
            ) : (
              <CircleSlash />
            )}
            <div>
              <bdi>{step.content}</bdi>
              {entry.type === "activity" && (
                <small>
                  {step.priority} / {step.status.replaceAll("_", " ")}
                </small>
              )}
            </div>
            {onComment && (
              <button
                className="icon"
                aria-label={`Comment on step ${index + 1}`}
                data-tooltip={`Comment on step ${index + 1}`}
                onClick={() => onComment({ plan: entry, index })}
              >
                <MessageSquarePlus />
              </button>
            )}
          </li>
        ))}
      </ol>
    );
  }
  switch (entry.type) {
    case "work": {
      if (entry.declinedPlan)
        return (
          <section className="declined-plan">
            <strong>{entry.childPlan ? "Subagent plan declined" : "Plan declined"}</strong>
            <Suspense fallback={<pre>{entry.declinedPlan}</pre>}>
              <Answer
                text={entry.declinedPlan}
                onComment={entry.childPlan ? undefined : onComment}
                planSource={entry}
              />
            </Suspense>
            {(entry.text || entry.attachments.length > 0) && (
              <details>
                <summary>Agent details</summary>
                <ToolOutput text={entry.text} />
                {entry.attachments.map((file, i) => (
                  <Attachment key={i} file={file} group={entry.attachments} />
                ))}
              </details>
            )}
          </section>
        );
      const terminal = linked?.kind === "terminal" ? linked : entry;
      const tool = terminal === entry ? linked : entry;
      return (
        <div className="tool-row">
          <ToolCall entry={terminal} linked={tool} onFile={onFile} />
          <StopWork entry={terminal} />
          {tool && <StopWork entry={tool} />}
        </div>
      );
    }
    case "delegation":
      return <DelegatedThread entry={entry} />;
    case "thought":
    case "activity":
      return (
        <details className="agent-detail">
          <summary>
            {entry.type === "thought"
              ? "Reasoning"
              : (route ?? [entry.owner, entry.title].filter(Boolean).join(" / "))}
          </summary>
          {entry.type === "activity" &&
            entry.attachments?.map((file, i) => (
              <Attachment key={i} file={file} group={entry.attachments} />
            ))}
          {route && entry.type === "activity" ? (
            <>
              <AgentReport text={entry.text} onFile={onFile} />
              <details>
                <summary>Message details</summary>
                <code>{entry.title}</code>
              </details>
            </>
          ) : (
            <bdi className="plain-text">{entry.text}</bdi>
          )}
          {entry.type === "thought" &&
            entry.images?.map((file, i) => <Attachment key={i} file={file} group={entry.images} />)}
        </details>
      );
    case "extension":
      return (
        <details className="agent-detail">
          <summary>
            Agent extension / {entry.name} / {entry.owner}
          </summary>
          <pre>
            {JSON.stringify(entry.fields, (key, value) => (key === "_meta" ? undefined : value), 2)}
          </pre>
        </details>
      );
    case "media":
      return <Attachment file={entry} />;
    case "subagent":
      return <ChildActivity entry={entry} onFile={onFile} />;
    case "handoff":
      return (
        <div className="message-meta handoff">
          <ArrowRightLeft />
          {providerName(entry.from)} → {providerName(entry.to)}
        </div>
      );
    case "notice":
      // Directions contain user text, even when it matches an older system notice.
      if (!entry.steered) {
        if (entry.linkedTask || entry.text === "Task from a linked computer")
          return <div className="task-origin">Delegated from a linked computer</div>;
        if (entry.taskParent || entry.text.startsWith("Task from thread "))
          return (
            <div className="task-origin">
              <span>Delegated by</span>
              <TaskLink
                parent
                id={entry.taskParent ?? entry.text.slice("Task from thread ".length)}
              />
            </div>
          );
        if (entry.remoteThread) return <RemoteThreadLink {...entry.remoteThread} />;
        if (entry.text === "Stopped" && !entry.resumeId)
          return <small className="stopped">Stopped</small>;
      }
      return (
        <div className="notice">
          {entry.steered ? <CheckCircle2 /> : <TriangleAlert />}
          <div className="plain-text" dir="auto">
            {entry.steered ? (
              <>
                <strong>Direction accepted </strong>
                {entry.text}
              </>
            ) : (
              <SettingsText text={entry.text} />
            )}
          </div>
          {entry.newThread && <NewThreadButton threadId={entry.threadId} />}
          {host.platform.capabilities.controlSessions && entry.resumeId && (
            <ResumeButton threadId={entry.threadId} resumeId={entry.resumeId} />
          )}
        </div>
      );
    case "tool":
      return <ToolCall entry={entry} onFile={onFile} />;
    case "visual":
      return <InlineVisual {...entry} />;
    default:
      if (entry.type === "user" && delegationNotice(entry))
        return (
          <div className="task-wake">
            <span>{wakeLabel(entry)}</span>
            {entry.wakeChildren?.map((id) =>
              entry.wakeHost != null ? (
                <RemoteThreadLink key={id} host={entry.wakeHost} threadId={id} />
              ) : (
                <TaskLink key={id} id={id} />
              ),
            )}
          </div>
        );
      if (streaming && !entry.text && !entry.images?.length) return null;
      return (
        <ChatMessage
          type={entry.type}
          text={entry.text}
          time={entry.timeUnknown ? undefined : entry.time}
          position={entry.position}
          match={match}
          actions={
            <>
              {reuse && entry.type === "user" && !!entry.text.trim() && (
                <button
                  className="icon"
                  aria-label="Reuse prompt"
                  title="Reuse prompt"
                  onClick={() => reuse(entry)}
                >
                  <CornerUpLeft />
                </button>
              )}
              {checkpoint &&
                reviewCheckpoint &&
                (entry.type === "agent" ||
                  (!entry.continuation &&
                    !entry.automated &&
                    !entry.taskId &&
                    !entry.promptChanged)) && (
                  <>
                    {checkpoint.edit && (
                      <button
                        className="icon"
                        aria-label="Edit from here"
                        title="Edit from here"
                        onClick={(event) =>
                          reviewCheckpoint({
                            entry,
                            point: checkpoint,
                            edit: true,
                            opener: event.currentTarget,
                          })
                        }
                      >
                        <Pencil />
                      </button>
                    )}
                    {checkpoint.fork && (
                      <button
                        className="icon"
                        aria-label="Fork from here"
                        title="Fork from here"
                        onClick={(event) =>
                          reviewCheckpoint({
                            entry,
                            point: checkpoint,
                            edit: false,
                            opener: event.currentTarget,
                          })
                        }
                      >
                        <GitBranch />
                      </button>
                    )}
                  </>
                )}
            </>
          }
        >
          {entry.type === "agent" &&
            entry.images?.map((file, i) => <Attachment key={i} file={file} group={entry.images} />)}
          {entry.type === "agent" ? (
            <Suspense
              fallback={
                <div className="prose plain-text" dir="auto">
                  {entry.text}
                </div>
              }
            >
              <Answer
                text={entry.text}
                onSuggestions={
                  onSuggestions && !streaming && !entry.suggestionsChanged ? choose : undefined
                }
                onFile={onFile}
                streaming={streaming}
                match={match}
              />
            </Suspense>
          ) : entry.continuation ? (
            <details className="agent-detail" open={match ? true : undefined}>
              <summary>Tuki requested a continuation</summary>
              <div className="plain-text" dir="auto" ref={match ? revealMatch(match) : undefined}>
                {entry.text}
              </div>
            </details>
          ) : (
            <div
              className="bubble plain-text"
              dir="auto"
              ref={match ? revealMatch(match) : undefined}
            >
              {promptParts(entry, 0).map((part, i, parts) =>
                typeof part === "string" ? (
                  <Fragment key={i}>{linkedText(part)}</Fragment>
                ) : playable(part) ? (
                  <Media
                    key={i}
                    file={part}
                    group={entry.images}
                    alt={part.name || "Attachment " + (i + 1)}
                  />
                ) : (
                  <Fragment key={i}>
                    <bdi>{documentLabel(part, parts[i + 1])}</bdi>
                    <DocumentAttachment file={part} />
                  </Fragment>
                ),
              )}
            </div>
          )}
          {entry.type === "agent" && !!entry.startedSuggestions?.length && (
            <div className="reply-created">
              Started here{" "}
              {entry.startedSuggestions.map((s) => (
                <TaskLink key={s.threadId} id={s.threadId} />
              ))}
            </div>
          )}
        </ChatMessage>
      );
  }
});
