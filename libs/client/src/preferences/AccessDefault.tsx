import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";
import type { ConfigOption } from "@tuki/protocol";
import { usePreferences } from "./store";
import { useAgents } from "../agents/agents";
import { useHost } from "../host/host";
import { localAgent } from "../platform/agentRegistry";
import type { Thread } from "../chat/history";
import { useChatActions, useChats } from "../chat/store";
import { approvalName, isFullAccess, savedAccessName } from "../chat/SessionOption";

export function AccountAccessDefaults() {
  const host = useHost();
  const agents = useAgents((s) => s.all);
  const defaults = usePreferences((s) => s.accessDefaults);
  const thread = useChats((s) => s.threads[s.selected]);
  const chat = useChats((s) => s.chats[s.selected]);
  const disconnected = useChats((s) => s.disconnected);
  const mode = chat?.options.find((o) => o.id === "mode");
  const revision = chat?.approvalRevision;
  const agent = agents.find((a) => a.enabled && a.id === thread?.provider);
  const saved = agents.filter((a) => defaults[a.id]);
  return (
    <section className="prefs-section" data-setting="account-access" tabIndex={-1}>
      <h2>Account access</h2>
      <p>
        New main threads on this computer use Auto when available. It can approve actions without
        asking. Thread, folder, project and server settings take priority.
      </p>
      {saved.map((a) => {
        const entry = defaults[a.id]!;
        const value = entry.value;
        return (
          <div className="prefs-field" key={a.id}>
            <div>
              {a.name}
              <small>
                {entry.installation !== (a.revision ?? null)
                  ? "Installation changed"
                  : savedAccessName(value)}
              </small>
            </div>
            <button
              type="button"
              className="text-action"
              disabled={disconnected}
              aria-label={"Clear default for " + a.name}
              onClick={() =>
                void host.platform.remote
                  .request({ type: "clearAccessDefault", provider: a.id, revision: entry.revision })
                  .catch(host.report)
              }
            >
              Clear default
            </button>
          </div>
        );
      })}
      {agent && thread && mode && revision && mode.choices.some((c) => c.id === mode.value) ? (
        <AccessDefault
          key={thread.id}
          thread={thread}
          option={mode}
          revision={revision}
          pending={
            disconnected ||
            chat.status !== "ready" ||
            !!chat.pendingMode ||
            !!chat.pendingModel ||
            !!chat.applyingModel
          }
        />
      ) : (
        <small>
          Connect a thread and choose Access in its model picker to save an account default.
        </small>
      )}
    </section>
  );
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
  const button = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<{
    revision: string;
    expected: string | null;
    value: string;
  }>();
  const [saving, setSaving] = useState(false);
  const expected = saved?.revision ?? null;
  const active = saved?.installation === (agent?.revision ?? null) && saved?.value === option.value;
  const full = isFullAccess(option.value);
  const provider = localAgent(thread.provider);
  const supported =
    full ||
    (provider === "codex" &&
      option.value === "agent" &&
      approvalName(option).toLowerCase() === "auto review") ||
    (provider === "claude" &&
      option.value === "auto" &&
      approvalName(option).toLowerCase() === "auto") ||
    ["default", "read-only", "plan"].includes(option.value);
  const changed =
    review &&
    (review.revision !== revision || review.expected !== expected || review.value !== option.value);
  if (!agent?.enabled) return null;
  function save() {
    setSaving(true);
    const request = setAccessDefault(thread, revision, expected, option.value);
    void request.catch(host.report).finally(() => setSaving(false));
    setReview(undefined);
  }
  return (
    <>
      {!active && supported && (
        <div className="prefs-field">
          <div>
            {agent.name}
            <small>Current thread · {approvalName(option)}</small>
          </div>
          <button
            type="button"
            className="text-action"
            ref={button}
            disabled={pending || saving}
            onClick={() => setReview({ revision, expected, value: option.value })}
          >
            Set as default
          </button>
        </div>
      )}
      {review && (
        <Dialog.Root open onOpenChange={() => setReview(undefined)}>
          <Dialog.Portal>
            <Dialog.Overlay className="shade approval-shade" />
            <Dialog.Content
              className="dialog approval-review"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                const control = button.current;
                if (control && !control.disabled) control.focus();
                else
                  document.querySelector<HTMLElement>('[data-setting="account-access"]')?.focus();
              }}
            >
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
                  onClick={save}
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
