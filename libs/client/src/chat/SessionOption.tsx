import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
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
  const mode = option.id === "mode";
  const label = mode ? "Approvals" : option.id === "fast" ? "Speed" : option.name;
  const choices = optionChoices(option).map((choice) =>
    mode && isFullAccess(choice.id)
      ? { id: choice.id, name: "Full access", disabled: !revision }
      : choice,
  );
  const current = choices.find((c) => c.id === option.value);
  const full = review && isFullAccess(review.value);
  const reviewed = choices.find((c) => c.id === review?.value);
  function change(value: string) {
    if (mode && !knownModes.has(value)) setReview({ value, revision });
    else void setOption(thread.id, option.id, value);
  }
  return (
    <div className="session-choice">
      <span>{label}</span>
      {mode || option.boolean || choices.length <= 4 ? (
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
          <ConfigChoices option={option} />
        </select>
      )}
      {review && reviewed && (
        <Dialog.Root open onOpenChange={() => setReview(undefined)}>
          <Dialog.Portal>
            <Dialog.Overlay className="shade approval-shade" />
            <Dialog.Content className="dialog approval-review">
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
