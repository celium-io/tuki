import { HostName } from "../host/HostSwitcher";
import { ExpandedReview } from "./ExpandedReview";
import { Expand } from "lucide-react";
import type { QuestionDraft } from "./questionDrafts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ServerMessage } from "@tuki/protocol";
import { useChatActions } from "./store";
import {
  formAnswer,
  parseSchema,
  precisionError,
  questionProgress,
  type Field,
} from "./questionForm";
import { useReply } from "./useReply";

// Native forms omit empty names. Prefix every key so even an empty schema
// property is submitted and cannot collide with a form method.
function answers(form: HTMLFormElement) {
  const data = new FormData();
  for (const [key, value] of new FormData(form)) data.append(key.slice(1), value);
  return data;
}

function secureHost(address?: string | null) {
  if (!address) return;
  try {
    const url = new URL(address);
    if (url.protocol === "https:") return url.hostname;
  } catch {
    // An invalid address can still be reviewed as plain text.
  }
}

function QuestionField({
  field: f,
  name,
  required,
}: {
  field: Field;
  name: string;
  required: boolean;
}) {
  const source = f.items ?? f;
  const choices =
    source.oneOf ??
    source.anyOf ??
    source.enum?.map((value, i) => ({ const: value, title: source.enumNames?.[i] ?? value }));
  const title = (
    <>
      {f.description && f.title && <small dir="auto">{f.title}</small>}
      <span>
        <bdi dir="auto">{f.description || f.title || name.slice(1) || "Question"}</bdi>
        {required && " *"}
      </span>
    </>
  );
  if (!choices || f.type === "boolean")
    return (
      <label>
        {title}
        <Input field={f} name={name} required={required} />
      </label>
    );
  const multiple = f.type === "array";
  const defaults = Array.isArray(f.default) ? f.default : [f.default];
  return (
    <fieldset>
      <legend>{title}</legend>
      {multiple && <small>Select all that apply</small>}
      {choices.map((choice) => (
        <label key={choice.const} className="question-choice">
          <input
            type={multiple ? "checkbox" : "radio"}
            name={name}
            value={choice.const}
            required={!multiple && required}
            defaultChecked={defaults.includes(choice.const)}
          />
          <bdi>{choice.title}</bdi>
        </label>
      ))}
      {!multiple && !required && (
        <label className="question-choice">
          <input type="radio" name={name} value="" />
          Skip this question
        </label>
      )}
    </fieldset>
  );
}

function Input({ field: f, name, required }: { field: Field; name: string; required: boolean }) {
  const initial = f.default == null ? "" : String(f.default);
  if (f.type === "boolean")
    return (
      <select defaultValue={initial} name={name} required={required}>
        <option value="">Choose...</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  if (f.type === "string") {
    const type =
      f.format === "uri" ? "url" : f.format === "email" || f.format === "date" ? f.format : "text";
    return (
      <input
        dir={type === "text" ? "auto" : "ltr"}
        name={name}
        defaultValue={initial}
        required={required}
        autoComplete="off"
        minLength={f.minLength}
        maxLength={f.maxLength}
        type={type}
      />
    );
  }
  // Native number spinners can round 64-bit integers when stepping. Keep
  // decimal digits as text and allow a minus key for signed fields.
  if (f.type === "integer")
    return (
      <input
        name={name}
        defaultValue={initial}
        required={required}
        type="text"
        inputMode={f.minimum != null && BigInt(f.minimum) >= 0n ? "numeric" : "text"}
        autoComplete="off"
      />
    );
  if (f.type === "number")
    return (
      <input
        name={name}
        defaultValue={initial}
        required={required}
        type="number"
        step="any"
        min={f.minimum}
        max={f.maximum}
      />
    );
  return <span>Unsupported question type</span>;
}

export function Question({
  id,
  request,
  onAnswer,
  draft,
}: {
  id: string;
  draft?: QuestionDraft;
  onAnswer?: (action: string, content: string | null) => void;
  request: Extract<ServerMessage, { type: "question" }>;
}) {
  const { answer } = useChatActions();
  const schema = useMemo(
    () => (request.schema ? parseSchema(request.schema) : { properties: {} }),
    [request.schema],
  );
  const host = secureHost(request.url);
  const fields = Object.entries(schema?.properties ?? {});
  const [error, setError] = useState("");
  const { send, notice, disabled, pending } = useReply(undefined, draft?.reply);
  const [expanded, setExpanded] = useState(false);
  const expand = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [progress, setProgress] = useState({ total: 0, remaining: [] as string[] });
  const [confirming, confirm] = useState(false);
  useLayoutEffect(() => {
    if (!form.current || !schema) return;
    if (draft?.answers) {
      for (const control of form.current.elements) {
        if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement))
          continue;
        const name = control.name.slice(1);
        if (control instanceof HTMLInputElement && ["radio", "checkbox"].includes(control.type))
          control.checked = draft.answers.getAll(name).includes(control.value);
        else control.value = String(draft.answers.get(name) ?? "");
      }
    }
    setProgress(questionProgress(schema, answers(form.current)));
  }, [schema, draft, expanded]);
  const respond = (action: string, content: string | null = null) =>
    void send(async () => {
      if (onAnswer) return onAnswer(action, content);
      await answer(id, request.requestId, action, content);
      if (draft) draft.answers = undefined;
    });
  const card = (
    <form
      className="approval question"
      autoComplete="off"
      ref={form}
      onChange={(event) => {
        setError("");
        confirm(false);
        const data = answers(event.currentTarget);
        if (draft) draft.answers = data;
        if (schema) setProgress(questionProgress(schema, data));
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!schema || disabled) return;
        if (request.url) return respond("accept");
        const data = answers(e.currentTarget);
        const result = formAnswer(schema, data);
        if ("error" in result) setError(result.error);
        else if (fields.length && !Array.from(data.values()).some((value) => String(value).trim()))
          setError("Answer at least one question or choose Decline.");
        else {
          const next = questionProgress(schema, data);
          const first = next.remaining[0];
          if (
            first !== undefined &&
            !(confirming && (e.nativeEvent as SubmitEvent).submitter?.hasAttribute("data-skip"))
          ) {
            setProgress(next);
            confirm(true);
            const control = Array.from(e.currentTarget.elements).find(
              (item) => item.getAttribute("name") === ":" + first,
            );
            (control?.closest("fieldset") ?? control?.closest("label") ?? control)?.scrollIntoView({
              block: "start",
            });
            if (control instanceof HTMLElement) control.focus({ preventScroll: true });
            return;
          }
          respond("accept", result.content);
        }
      }}
    >
      {draft && !expanded && (
        <button
          type="button"
          className="approval-expand"
          ref={expand}
          aria-label="Expand questions"
          title="Expand questions"
          onClick={() => setExpanded(true)}
        >
          <Expand size={16} />
        </button>
      )}
      <div className="request-body" ref={body} inert={pending} tabIndex={expanded ? -1 : undefined}>
        <HostName />
        <small>
          {request.owner ? (
            <>
              Subagent <bdi>{request.owner}</bdi>
            </>
          ) : (
            "Main agent"
          )}
        </small>
        <strong dir="auto">{request.message}</strong>
        {request.url ? (
          <>
            <p>Check this address before opening it in your browser.</p>
            <pre>{request.url}</pre>
            {host && <strong>{host}</strong>}
            <button
              type="button"
              className="soft-btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(request.url!);
                  setError("");
                } catch {
                  setError("Could not copy the URL. Select and copy the address above.");
                }
              }}
            >
              Copy URL
            </button>
          </>
        ) : (
          <small>Answers go to the agent. Do not enter passwords or tokens.</small>
        )}
        {fields.map(([name, f]) => (
          <QuestionField
            key={name}
            name={":" + name}
            field={f}
            required={!!schema?.required?.includes(name)}
          />
        ))}
      </div>
      {!schema && <p role="alert">{precisionError}</p>}
      {error && <p role="alert">{error}</p>}
      {progress.total > 1 && (
        <small role="status">
          {progress.total - progress.remaining.length} of {progress.total} answered
        </small>
      )}
      {notice && <small role="status">{notice}</small>}
      <div className="row">
        <button
          type="button"
          disabled={disabled}
          className="soft-btn"
          onClick={() => respond("cancel")}
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={disabled}
          className="soft-btn"
          onClick={() => respond("decline")}
        >
          Decline
        </button>
        <button className="soft-btn approve" disabled={!schema || disabled}>
          {request.url ? "Accept" : confirming ? "Review unanswered" : "Send answers"}
        </button>
        {confirming && (
          <button disabled={disabled} className="soft-btn" data-skip>
            Skip {progress.remaining.length} and send
          </button>
        )}
      </div>
    </form>
  );
  if (!expanded) return card;
  return (
    <ExpandedReview
      title="Answer questions"
      closeLabel="Close questions"
      body={body}
      expand={expand}
      onOpenChange={setExpanded}
    >
      {card}
    </ExpandedReview>
  );
}
