import { useFormDiscard } from "../host/editorDrafts";
import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import type { RemoteChoices } from "@tuki/protocol";
import { providerName } from "../agents/agents";
import { basename, type Thread } from "../chat/history";
import { useHost } from "./host";
import { useSwitcher } from "./HostSwitcher";
import "./remote-thread.css";

export function RemoteThread({ thread, close }: { thread: Thread; close: () => void }) {
  const host = useHost();
  const switcher = useSwitcher();
  const computers = [...(switcher?.directory?.linked ?? [])].filter(([, row]) => row.control);
  const [target, choose] = useState("");
  const guard = useFormDiscard();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [receipt, show] = useState<{
    host: string;
    threadId: string;
    branch: string;
    commit: string;
    status: string;
    linkNotSaved?: boolean;
  }>();
  const connected = computers.some(
    ([id, row]) => row.status === "connected" && (target === "auto" || target === id),
  );
  const revision = JSON.stringify(
    computers
      .filter(([id, row]) => row.status === "connected" && (target === "auto" || target === id))
      .map(([id, row]) => [id, row.control]),
  );
  const [report, setReport] = useState<{ revision: string; choices?: RemoteChoices }>();
  const [manual, setManual] = useState(false);
  const [agent, setAgent] = useState("");
  const [model, setModel] = useState("");
  const [tools, setTools] = useState("");
  const required = [...new Set(tools.trim().split(/[, ]+/).filter(Boolean))];
  const lookup = useRef(Promise.resolve());
  const loading = connected && report?.revision !== revision;
  const choices = connected && !loading ? report?.choices : undefined;
  const suggested = choices && !manual;
  const models =
    suggested && Object.hasOwn(choices.agents, agent) ? choices.agents[agent] : undefined;
  const missingModel = !!model && !models?.includes(model);
  const unavailable =
    !!suggested && (!models || missingModel || required.some((id) => !choices.tools.includes(id)));
  useEffect(() => {
    if (!connected || receipt) return;
    let current = true;
    // Only one remote operation can be in flight on a viewer. Skip superseded selections.
    lookup.current = lookup.current.then(async () => {
      if (!current) return;
      try {
        const result = await host.platform.remote.request<RemoteChoices>({
          type: "remoteChoices",
          threadId: thread.id,
          host: target,
        });
        if (!current) return;
        const preferred = thread.provider.split("~")[0]!;
        setAgent(
          (previous) =>
            previous ||
            (Object.hasOwn(result.agents, preferred)
              ? preferred
              : (Object.keys(result.agents)[0] ?? "")),
        );
        setReport({ revision, choices: result });
      } catch {
        if (current) {
          setAgent((previous) => previous || thread.provider.split("~")[0]!);
          setReport({ revision });
        }
      }
    });
    return () => {
      current = false;
    };
  }, [connected, host, receipt, revision, target, thread.id, thread.provider]);
  const worker = receipt && switcher?.directory?.linked.get(receipt.host);
  async function launch(form: HTMLFormElement) {
    if (pending || loading || !connected || unavailable) return;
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
            tools: target === "auto" && required.length ? required : undefined,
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
        if (!open) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        {guard.dialog}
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
              {receipt.linkNotSaved && (
                <p role="alert">
                  Couldn’t save the link in this thread. Open the remote thread now.
                </p>
              )}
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
              {...guard.form}
              onSubmit={(event) => {
                event.preventDefault();
                void launch(event.currentTarget);
              }}
            >
              <fieldset disabled={pending}>
                <label>
                  Run on
                  <select
                    required
                    value={target}
                    onChange={(event) => {
                      choose(event.target.value);
                      setReport(undefined);
                      setAgent("");
                      setModel("");
                      setTools("");
                      setError("");
                      setManual(false);
                    }}
                  >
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
                  </>
                )}
                {loading ? (
                  <small role="status">Checking available agents and tools…</small>
                ) : (
                  connected && (
                    <>
                      {suggested ? (
                        <>
                          <div className="remote-pair">
                            <label>
                              Agent
                              <select
                                name="provider"
                                required
                                value={agent}
                                onChange={(event) => {
                                  setAgent(event.target.value);
                                  setModel("");
                                }}
                              >
                                {!models && (
                                  <option disabled value={agent}>
                                    {agent} (unavailable)
                                  </option>
                                )}
                                {Object.keys(choices.agents).map((id) => (
                                  <option key={id} value={id}>
                                    {providerName(id, [])}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label>
                              Model
                              <select
                                name="model"
                                value={model}
                                onChange={(event) => setModel(event.target.value)}
                              >
                                {missingModel && (
                                  <option value={model} disabled>
                                    {model} (unavailable)
                                  </option>
                                )}
                                <option value="">Agent default</option>
                                {models?.map((id) => (
                                  <option key={id}>{id}</option>
                                ))}
                              </select>
                            </label>
                          </div>
                          {target === "auto" && (
                            <fieldset>
                              <legend>Required tools</legend>
                              <div className="remote-tools">
                                {[...new Set([...choices.tools, ...required])].map((tool) => (
                                  <label key={tool}>
                                    <input
                                      type="checkbox"
                                      name="tools"
                                      value={tool}
                                      checked={required.includes(tool)}
                                      onChange={(event) =>
                                        setTools(
                                          (event.target.checked
                                            ? [...required, tool]
                                            : required.filter((id) => id !== tool)
                                          ).join(", "),
                                        )
                                      }
                                    />
                                    {tool}
                                    {!choices.tools.includes(tool) && " (unavailable)"}
                                  </label>
                                ))}
                              </div>
                              <small>
                                One computer must meet all requirements. Tuki prefers idle
                                computers.
                              </small>
                            </fieldset>
                          )}
                        </>
                      ) : (
                        <>
                          {!choices && (
                            <small>Couldn’t load choices. Enter IDs from the other computer.</small>
                          )}
                          <div className="remote-pair">
                            <label>
                              Agent ID
                              <input
                                name="provider"
                                required
                                value={agent}
                                onChange={(event) => setAgent(event.target.value)}
                              />
                            </label>
                            <label>
                              Model ID
                              <input
                                name="model"
                                placeholder="Agent default"
                                value={model}
                                onChange={(event) => setModel(event.target.value)}
                              />
                            </label>
                          </div>
                          {target === "auto" && (
                            <label>
                              Required tools
                              <input
                                name="tools"
                                placeholder="git, cargo, node"
                                value={tools}
                                onChange={(event) => setTools(event.target.value)}
                              />
                            </label>
                          )}
                        </>
                      )}
                      {unavailable && (
                        <small role="alert">
                          Some choices are no longer available. Review them or enter IDs manually.
                        </small>
                      )}
                      {choices && (
                        <button
                          type="button"
                          className="text-action"
                          onClick={() => setManual(!manual)}
                        >
                          {manual ? "Use available choices" : "Enter IDs manually"}
                        </button>
                      )}
                    </>
                  )
                )}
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
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={!connected || pending || loading || unavailable}
                >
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
