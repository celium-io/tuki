import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { basename, type Thread } from "../chat/history";
import { useHost } from "./host";
import { useSwitcher } from "./HostSwitcher";
import "./remote-thread.css";

export function RemoteThread({ thread, close }: { thread: Thread; close: () => void }) {
  const host = useHost();
  const switcher = useSwitcher();
  const computers = [...(switcher?.directory?.linked ?? [])].filter(([, row]) => row.control);
  const [target, choose] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [receipt, show] = useState<{
    host: string;
    threadId: string;
    branch: string;
    commit: string;
    status: string;
  }>();
  const connected = computers.some(
    ([id, row]) => row.status === "connected" && (target === "auto" || target === id),
  );
  const worker = receipt && switcher?.directory?.linked.get(receipt.host);
  async function launch(form: HTMLFormElement) {
    if (pending || !connected) return;
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    setPending(true);
    setError("");
    try {
      show(
        await host.platform.remote.request<NonNullable<typeof receipt>>({
          type: "runRemote",
          threadId: thread.id,
          run: {
            host: target,
            title: field("title"),
            message: field("task"),
            branch: field("branch"),
            provider: field("provider"),
            model: field("model") || undefined,
            os: field("os") || undefined,
            minMemoryMb: Number(field("memory")) || undefined,
            tools: field("tools") ? field("tools").split(/[, ]+/) : undefined,
          },
        }),
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Check the other computer before trying again.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog remote-thread">
          <Dialog.Title>{receipt ? "Remote thread created" : "New remote thread"}</Dialog.Title>
          <Dialog.Description>
            {receipt
              ? (worker?.name ?? "Linked computer") +
                " / " +
                receipt.branch +
                " at " +
                receipt.commit.slice(0, 8)
              : "Push the latest commit in " +
                basename(thread.workspace) +
                " first. The new worktree won\u2019t include local edits."}
          </Dialog.Description>
          {receipt ? (
            <>
              <p role="status">
                {receipt.status === "failed"
                  ? "The agent could not start. Open the thread for details."
                  : "Follow progress and answer approvals on the other computer."}
              </p>
              <div className="row">
                <Dialog.Close className="soft-btn">Close</Dialog.Close>
                <button
                  className="primary-btn"
                  disabled={
                    worker?.status !== "connected" ||
                    !worker.control ||
                    !worker.threads.has(receipt.threadId)
                  }
                  onClick={() => {
                    close();
                    switcher?.open(receipt.host, receipt.threadId);
                  }}
                >
                  Open thread
                </button>
              </div>
            </>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void launch(event.currentTarget);
              }}
            >
              <fieldset disabled={pending}>
                <label>
                  Run on
                  <select required value={target} onChange={(event) => choose(event.target.value)}>
                    <option value="" disabled>
                      Choose a computer
                    </option>
                    {computers.map(([id, row]) => (
                      <option key={id} value={id} disabled={row.status !== "connected"}>
                        {row.name} ({row.origin})
                        {row.status !== "connected" ? " - unavailable" : ""}
                      </option>
                    ))}
                    <option value="auto">Automatic</option>
                  </select>
                </label>
                {target === "auto" && (
                  <>
                    <small>Prefer fewer jobs, lower CPU use and more free memory.</small>
                    <div className="remote-pair">
                      <label>
                        System
                        <select name="os">
                          <option value="">Any system</option>
                          <option value="macos">macOS</option>
                          <option value="windows">Windows</option>
                          <option value="linux">Linux</option>
                        </select>
                      </label>
                      <label>
                        Free memory (MiB)
                        <input
                          name="memory"
                          type="number"
                          min="0"
                          max="4294967295"
                          placeholder="Any"
                        />
                      </label>
                    </div>
                    <label>
                      Required tools
                      <input name="tools" placeholder="git, cargo, node" />
                    </label>
                  </>
                )}
                <div className="remote-pair">
                  <label>
                    Agent ID
                    <input name="provider" required defaultValue={thread.provider.split("~")[0]} />
                  </label>
                  <label>
                    Model ID
                    <input name="model" placeholder="Agent default" />
                  </label>
                </div>
                <label>
                  New branch
                  <input name="branch" required placeholder="review/search" />
                </label>
                <label>
                  Title
                  <input name="title" required />
                </label>
                <label>
                  Task
                  <textarea name="task" rows={2} required />
                </label>
              </fieldset>
              {error && (
                <p
                  role="alert"
                  ref={(node) => {
                    node?.scrollIntoView({ block: "nearest" });
                  }}
                >
                  {error}
                </p>
              )}
              <div className="row">
                <Dialog.Close type="button" className="soft-btn">
                  {pending ? "Close" : "Cancel"}
                </Dialog.Close>
                <button type="submit" className="primary-btn" disabled={!connected || pending}>
                  {pending ? "Starting..." : "Start thread"}
                </button>
              </div>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
