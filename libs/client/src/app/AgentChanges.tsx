import { useState } from "react";
import type { WorkspaceCommand } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useProviderName } from "../agents/agents";
import { useChats } from "../chat/state";
import { usePreferences } from "../preferences/store";
import { keyLabel } from "../platform/keys";
import { timingDescription } from "../automation/timing/TimingFields";

const labels = {
  fontSize: "Chat size",
  sendKey: "Send shortcut",
  provider: "Default agent",
  theme: "Theme",
};

function Origin({ threadId, provider }: { threadId: string; provider: string }) {
  const title = useChats((s) => s.threads[threadId]?.title);
  const name = useProviderName();
  return (
    <>
      <bdi>{name(provider)}</bdi> in <bdi>{title || "Unavailable thread"}</bdi>
    </>
  );
}

export function AgentChanges() {
  const changes = usePreferences((s) => s.agentChanges);
  const schedules = useChats((s) => s.schedules);
  const host = useHost();
  const name = useProviderName();
  const [deleting, setDeleting] = useState<string>();
  const [pending, setPending] = useState(false);
  const tasks = schedules.filter((t) => t.createdBy?.pending);
  if (!changes.length && !tasks.length) return null;
  async function send(command: WorkspaceCommand) {
    if (pending) return;
    setPending(true);
    try {
      await host.platform.remote.request(command);
    } catch (error) {
      host.report(error);
    } finally {
      setPending(false);
      setDeleting(undefined);
    }
  }
  return (
    <section className="agent-changes" aria-label="Agent changes" aria-live="polite">
      {tasks.map(({ id, revision, spec, enabled, createdBy }) => (
        <div key={id}>
          <span>
            <Origin {...createdBy!} /> scheduled{" "}
            <strong>
              <bdi>{spec.name}</bdi>
            </strong>{" "}
            · {timingDescription(spec.timing)}
            {!enabled && " · Inactive"}
          </span>
          <div className="agent-change-actions">
            {deleting === revision ? (
              <>
                <button
                  className="soft-btn"
                  disabled={pending}
                  onClick={() => void send({ type: "deleteSchedule", id, revision })}
                >
                  Confirm delete
                </button>
                <button className="soft-btn" onClick={() => setDeleting(undefined)}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                {enabled && (
                  <button
                    className="soft-btn"
                    disabled={pending}
                    onClick={() =>
                      void send({ type: "setScheduleEnabled", id, revision, enabled: false })
                    }
                  >
                    Pause
                  </button>
                )}
                <button
                  className="soft-btn"
                  disabled={pending}
                  onClick={() => setDeleting(revision)}
                >
                  Delete
                </button>
                <button
                  className="soft-btn"
                  disabled={pending}
                  onClick={() => void send({ type: "acknowledgeSchedule", id, revision })}
                >
                  Dismiss
                </button>
              </>
            )}
          </div>
        </div>
      ))}
      {changes.map(({ id, field, before, after, ...source }) => {
        const format = (v: string | number) =>
          field === "fontSize"
            ? v + " px"
            : field === "sendKey"
              ? v === "enter"
                ? "Enter"
                : keyLabel("Ctrl+Enter")
              : field === "provider"
                ? name(String(v))
                : String(v);
        return (
          <div key={id}>
            <span>
              <Origin {...source} /> changed {labels[field]} ·{" "}
              {before === after
                ? "Updated " + format(after)
                : format(before) + " → " + format(after)}
            </span>
            <div className="agent-change-actions">
              {([true, false] as const).map((undo) => {
                const label = undo ? "Undo" : "Dismiss";
                return (
                  <button
                    key={label}
                    className="soft-btn"
                    disabled={pending}
                    aria-label={label + " " + labels[field]}
                    onClick={() => void send({ type: "reviewAgentSetting", id, undo })}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}
