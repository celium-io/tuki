import { HostName } from "../host/HostSwitcher";
import { useState } from "react";
import type { ServerMessage } from "@tuki/protocol";
import { useChatActions } from "./store";
import { formAnswer, parseSchema, precisionError, type Field } from "./questionForm";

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
        <bdi dir="auto">{f.description || f.title || name}</bdi>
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
}: {
  id: string;
  onAnswer?: (action: string, content: string | null) => void;
  request: Extract<ServerMessage, { type: "question" }>;
}) {
  const { answer } = useChatActions();
  const schema = request.schema ? parseSchema(request.schema) : { properties: {} };
  const host = secureHost(request.url);
  const fields = Object.entries(schema?.properties ?? {});
  const [error, setError] = useState("");
  const respond = (action: string, content: string | null = null) =>
    onAnswer ? onAnswer(action, content) : answer(id, request.requestId, action, content);
  return (
    <form
      className="approval question"
      onInput={() => setError("")}
      onSubmit={(e) => {
        e.preventDefault();
        if (!schema) return;
        if (request.url) return respond("accept");
        const data = new FormData(e.currentTarget);
        const result = formAnswer(schema, data);
        if ("error" in result) setError(result.error);
        else if (fields.length && !Array.from(data.values()).some((value) => String(value).trim()))
          setError("Answer at least one question or choose Decline.");
        else respond("accept", result.content);
      }}
    >
      <div className="request-body">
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
            name={name}
            field={f}
            required={!!schema?.required?.includes(name)}
          />
        ))}
      </div>
      {!schema && <p role="alert">{precisionError}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="soft-btn" onClick={() => respond("cancel")}>
          Cancel
        </button>
        <button type="button" className="soft-btn" onClick={() => respond("decline")}>
          Decline
        </button>
        <button className="soft-btn approve" disabled={!schema}>
          {request.url ? "Accept" : "Send answers"}
        </button>
      </div>
    </form>
  );
}
