import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import type { ConfigOption } from "@tuki/protocol";
import { usePreferences } from "../preferences/store";
import { useAgents } from "../agents/agents";
import { useHost } from "../host/host";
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

function AccessDefault({
  thread,
  option,
  revision,
  pending,
}: {
  thread: Thread;
  option: ConfigOption;
  revision: string;
  pending?: boolean;
}) {
  const host = useHost();
  const { setAccessDefault } = useChatActions();
  const agent = useAgents((s) => s.all.find((a) => a.id === thread.provider));
  const saved = usePreferences((s) => s.accessDefaults[thread.provider]);
  const [review, setReview] = useState<{
    revision: string;
    expected: string | null;
    value: string;
  }>();
  const [saving, setSaving] = useState(false);
  const expected = saved?.revision ?? null;
  const active = saved?.installation === (agent?.revision ?? null) && saved?.value === option.value;
  const full = isFullAccess(option.value);
  const supported = full || ["default", "read-only", "plan"].includes(option.value);
  const changed =
    review &&
    (review.revision !== revision || review.expected !== expected || review.value !== option.value);
  if (!agent?.enabled || !host.platform.capabilities.configureAgents) return null;
  function save(value: string | null) {
    setSaving(true);
    const request =
      value === null && saved
        ? host.platform.remote.request({
            type: "clearAccessDefault",
            provider: thread.provider,
            revision: saved.revision,
          })
        : setAccessDefault(thread, revision, expected, option.value);
    void request.catch(host.report).finally(() => setSaving(false));
    setReview(undefined);
  }
  return (
    <>
      {saved && (
        <button
          type="button"
          className="text-action"
          disabled={pending || saving}
          onClick={() => save(null)}
        >
          Clear default
        </button>
      )}
      {!active && supported && (
        <button
          type="button"
          className="text-action"
          disabled={pending || saving}
          onClick={() => setReview({ revision, expected, value: option.value })}
        >
          Set as default
        </button>
      )}
      {review && (
        <Dialog.Root open onOpenChange={() => setReview(undefined)}>
          <Dialog.Portal>
            <Dialog.Overlay className="shade approval-shade" />
            <Dialog.Content className="dialog approval-review">
              <Dialog.Title>
                Use {approvalName({ ...option, value: review.value })} by default?
              </Dialog.Title>
              <Dialog.Description>
                New main threads on this computer using {agent.name} will request this mode
                automatically. Explicit thread and project settings take priority. Existing
                conversations stay unchanged.
                {isFullAccess(review.value) &&
                  " The agent may run commands, change files outside your project and use the network without asking. This applies to everyone in those sessions until you change modes or disconnect."}
              </Dialog.Description>
              {changed && <p role="alert">Settings changed. Review this choice again.</p>}
              <div className="row">
                <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
                <button
                  type="button"
                  className={full ? "soft-btn danger" : "soft-btn"}
                  disabled={pending || saving || changed}
                  onClick={() => save(review.value)}
                >
                  Save default
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </>
  );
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
      {mode && revision && current && (
        <AccessDefault thread={thread} option={option} revision={revision} pending={pending} />
      )}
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
