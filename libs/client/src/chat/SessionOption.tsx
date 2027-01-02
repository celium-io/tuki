import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";
import type { ConfigOption } from "@tuki/protocol";
import { Choices } from "../Choices";
import { ConfigChoices, optionChoices } from "./ConfigChoices";
import type { Thread } from "./history";
import { useChatActions } from "./store";

const knownModes = new Set([
  "default",
  "read-only",
  "plan",
  "auto",
  "acceptEdits",
  "agent",
  "workspace-write",
]);
export function isFullAccess(value: string) {
  return (
    value === "bypassPermissions" ||
    value === "agent-full-access" ||
    value === "danger-full-access" ||
    value === "full-access"
  );
}

export function savedAccessName(value: string) {
  if (isFullAccess(value)) return "Full access";
  switch (value) {
    case "agent":
      return "Auto review";
    case "auto":
      return "Auto";
    case "default":
      return "Default";
    case "read-only":
      return "Read-only";
    case "plan":
      return "Plan";
    default:
      return value;
  }
}

export function approvalName(mode: { value: string; choices: { id: string; name: string }[] }) {
  return isFullAccess(mode.value)
    ? "Full access"
    : mode.choices.find((c) => c.id === mode.value)?.name || mode.value;
}

export function SessionOption({
  thread,
  option,
  revision,
  pending,
}: {
  thread: Thread;
  option: ConfigOption;
  revision?: string;
  pending?: boolean;
}) {
  const { confirmApproval, setOption } = useChatActions();
  const [review, setReview] = useState<{ value: string; revision?: string }>();
  const access = useRef<HTMLSelectElement>(null);
  const mode = option.id === "mode";
  const label = mode ? "Access" : option.id === "fast" ? "Speed" : option.name;
  const choices = optionChoices(option).map((choice) =>
    mode && isFullAccess(choice.id) ? { id: choice.id, name: "Full access" } : choice,
  );
  const current = choices.find((c) => c.id === option.value);
  const full = review && isFullAccess(review.value);
  const reviewed = choices.find((c) => c.id === review?.value);
  function change(value: string) {
    if (mode && !knownModes.has(value)) setReview({ value, revision });
    else void setOption(thread.id, option.id, value);
  }
  return (
    <div className="session-choice" tabIndex={mode ? -1 : undefined}>
      <span>{label}</span>
      {!mode && (option.boolean || choices.length <= 4) ? (
        <Choices
          label={label}
          value={option.value}
          disabled={pending}
          onChange={change}
          choices={
            current
              ? choices
              : [
                  { id: option.value, name: option.value || "Unavailable", disabled: true },
                  ...choices,
                ]
          }
        />
      ) : (
        <select
          ref={access}
          className={mode && isFullAccess(option.value) ? "full-access" : undefined}
          disabled={pending}
          aria-label={label}
          value={option.value}
          onChange={(e) => change(e.target.value)}
        >
          {!current && (
            <option disabled value={option.value}>
              {option.value || "Unavailable"}
            </option>
          )}
          {mode ? (
            choices.map((choice) => (
              <option
                key={choice.id}
                value={choice.id}
                disabled={!revision && !knownModes.has(choice.id)}
              >
                {choice.name}
              </option>
            ))
          ) : (
            <ConfigChoices option={option} />
          )}
        </select>
      )}
      {review && reviewed && (
        <Dialog.Root open onOpenChange={() => setReview(undefined)}>
          <Dialog.Portal>
            <Dialog.Overlay className="shade approval-shade" />
            <Dialog.Content
              className="dialog approval-review"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                const control = access.current;
                (control?.disabled ? control.parentElement : control)?.focus();
              }}
            >
              <Dialog.Title>{full ? "Allow full access?" : "Change approvals?"}</Dialog.Title>
              <Dialog.Description>
                {full
                  ? "The agent may run commands, change files outside your project and use the network without asking. This applies to everyone in this session until you change modes or disconnect."
                  : "Switch to “" +
                    reviewed.name +
                    "” (" +
                    review.value +
                    ")? This may change which actions require approval."}
              </Dialog.Description>
              {review.revision !== revision && (
                <p role="alert">Settings changed. Review this choice again.</p>
              )}
              <div className="row">
                <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
                <button
                  type="button"
                  className="soft-btn danger"
                  disabled={pending || !review.revision || review.revision !== revision}
                  onClick={() => {
                    if (review.revision)
                      void confirmApproval(thread, review.value, review.revision);
                    setReview(undefined);
                  }}
                >
                  {full ? "Allow full access" : "Change approvals"}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </div>
  );
}
