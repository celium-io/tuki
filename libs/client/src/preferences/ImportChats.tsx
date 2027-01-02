import { useEffect, useRef, useState } from "react";
import type { ChatImportList } from "@tuki/protocol";
import { useAgents } from "../agents/agents";
import { useChats } from "../chat/store";
import { useHost } from "../host/host";
import { useProjectChoices, useProjectLabel } from "./store";
import "./importChats.css";

type Source = ChatImportList & { root: string; provider: string; name: string };
type Progress = { total: number; done: number; failed: number; cancelled: boolean };
const key = (list: Source, id: string) => JSON.stringify([list.listingId, id]);

export function ImportChats() {
  const host = useHost();
  const projects = useProjectChoices();
  const label = useProjectLabel("name");
  const unavailable = useChats((s) => s.unavailableFolders);
  const disconnected = useChats((s) => s.disconnected);
  const agents = useAgents((s) => s.all).filter(
    (agent) => agent.enabled && !agent.account?.unavailable,
  );
  const [project, setProject] = useState("");
  const [provider, setProvider] = useState("");
  const [sources, setSources] = useState<Source[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  const [failures, setFailures] = useState(new Map<string, string>());
  const [progress, setProgress] = useState<Progress>();
  const [busy, setBusy] = useState<"listing" | "running" | "stopping">();
  const [error, setError] = useState("");
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);
  useEffect(() => {
    if (!disconnected) return;
    run.current?.abort();
    setSources([]);
    setSelected(new Set());
    setFailures(new Map());
    setProgress(undefined);
    setError(
      "Connection lost. Find chats again after reconnecting to check which chats were saved.",
    );
  }, [disconnected]);
  const root = project || projects[0];
  const agent = agents.find((a) => a.id === (provider || agents[0]?.id));
  const active = sources.find((source) => source.root === root && source.provider === agent?.id);
  const atListLimit = !active && sources.length >= 16;
  const choices = sources.flatMap((source) =>
    source.chats
      .filter((row) => !row.saved && selected.has(key(source, row.sessionId)))
      .map((row) => ({ source, row })),
  );
  function choose(list: Source, ids: string[], checked: boolean) {
    const next = new Set(selected);
    for (const id of ids) {
      if (checked) next.add(key(list, id));
      else next.delete(key(list, id));
    }
    setSelected(next);
    setProgress(undefined);
  }
  async function load() {
    if (!root || !agent || busy) return;
    const controller = new AbortController();
    run.current = controller;
    setBusy("listing");
    setError("");
    setProgress(undefined);
    try {
      const result = await host.platform.remote.request({
        type: "listChatImports",
        root,
        provider: agent.id,
      });
      if (controller.signal.aborted) return;
      setSources([
        ...sources.filter((s) => s !== active),
        { ...result, root, provider: agent.id, name: agent.name },
      ]);
      if (active)
        choose(
          active,
          active.chats.map((c) => c.sessionId),
          false,
        );
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : "Could not list chats.");
    } finally {
      setBusy(undefined);
      run.current = null;
    }
  }
  async function start() {
    if (busy || !choices.length) return;
    const controller = new AbortController();
    run.current = controller;
    setBusy("running");
    setError("");
    const state = { done: 0, total: choices.length, failed: 0, cancelled: false };
    setProgress({ ...state });
    const failed = new Map<string, string>();
    setFailures(failed);
    for (const { source, row } of choices) {
      if (controller.signal.aborted) break;
      try {
        await host.platform.remote.request({
          type: "importChat",
          listingId: source.listingId,
          sessionId: row.sessionId,
        });
        setSources((prev) =>
          prev.map((s) =>
            s.listingId !== source.listingId
              ? s
              : {
                  ...s,
                  chats: s.chats.map((item) =>
                    item.sessionId === row.sessionId ? { ...item, saved: true } : item,
                  ),
                },
          ),
        );
      } catch (e) {
        if (host.chats.getState().disconnected) {
          controller.abort();
          break;
        }
        failed.set(
          key(source, row.sessionId),
          e instanceof Error ? e.message : "Could not import this chat.",
        );
        setFailures(new Map(failed));
        state.failed++;
        // Keep the remaining choices for explicit retry, including failures
        // shared by the whole list (for example a sign-in that expired).
        controller.abort();
      }
      state.done++;
      setProgress({ ...state });
    }
    if (!host.chats.getState().disconnected)
      setProgress({ ...state, cancelled: state.done < state.total });
    setBusy(undefined);
    run.current = null;
  }
  const disabled = !!busy || disconnected;
  return (
    <section className="prefs-section import-chats">
      <h2>Import chats</h2>
      {!agents.length || !projects.length ? (
        <p>Enable an agent and open a folder to find saved chats.</p>
      ) : (
        <>
          <p>
            Choose an account and project to list saved chats. Select chats from several lists
            before importing. Only user and agent text is copied. Anyone with access to these chats
            in Tuki can read the imported messages.
          </p>
          <div className="prefs-field">
            <label htmlFor="import-agent">Agent account</label>
            <select
              id="import-agent"
              disabled={disabled}
              value={agent?.id ?? ""}
              onChange={(e) => setProvider(e.target.value)}
            >
              {!agent && <option value="">Choose an account</option>}
              {agents.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="prefs-field">
            <label htmlFor="import-project">Project folder</label>
            <select
              id="import-project"
              disabled={disabled}
              value={root}
              onChange={(e) => setProject(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p} value={p}>
                  {label(p)} · {p}
                </option>
              ))}
            </select>
          </div>
          <button
            className="soft-btn"
            disabled={
              disabled ||
              !agent ||
              !root ||
              !projects.includes(root) ||
              unavailable?.has(root) ||
              atListLimit
            }
            onClick={load}
          >
            {busy === "listing" ? "Finding chats…" : active ? "Refresh chats" : "Find chats"}
          </button>
          {atListLimit && (
            <p role="status">
              You can open 16 chat lists at once. Import your selections, then close and reopen Get
              started to find more chats.
            </p>
          )}
          {sources.map((source) => {
            const available = source.chats.filter((row) => !row.saved);
            const all =
              available.length > 0 &&
              available.every((row) => selected.has(key(source, row.sessionId)));
            return (
              <fieldset key={source.listingId} disabled={disabled}>
                <legend>
                  {source.name} · <bdi>{source.root}</bdi>
                </legend>
                {!source.chats.length && <p>No supported chats in this folder.</p>}
                {source.truncated && <p>Showing the first {source.chats.length} chats.</p>}
                {available.length > 0 && (
                  <label>
                    <input
                      type="checkbox"
                      checked={all}
                      onChange={(e) =>
                        choose(
                          source,
                          available.map((row) => row.sessionId),
                          e.target.checked,
                        )
                      }
                    />{" "}
                    Select all ({available.length})
                  </label>
                )}
                <div className="import-list">
                  {source.chats.map((row) => {
                    const id = key(source, row.sessionId);
                    return (
                      <label key={id}>
                        <input
                          type="checkbox"
                          disabled={row.saved}
                          checked={!row.saved && selected.has(id)}
                          onChange={(e) => choose(source, [row.sessionId], e.target.checked)}
                        />
                        <span>
                          <bdi>{row.title}</bdi>
                          {row.saved && " · Already in Tuki"}
                          {!row.saved && failures.has(id) && (
                            <small className="danger">{failures.get(id)}</small>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
          {choices.some(({ source }) => !source.readOnly) && (
            <p>
              Some agents open a session to replay history. Finish any work in those chats before
              importing.
            </p>
          )}
          {progress && (
            <p role="status">
              {progress.cancelled ? "Stopped. " : ""}
              {progress.done - progress.failed} of {progress.total} saved
              {progress.failed > 0 && ` · ${progress.failed} failed`}
            </p>
          )}
          {error && (
            <p role="alert" className="danger">
              {error}
            </p>
          )}
          {busy === "running" || busy === "stopping" ? (
            <button
              className="soft-btn"
              disabled={busy === "stopping"}
              onClick={() => {
                run.current?.abort();
                setBusy("stopping");
              }}
            >
              {busy === "stopping" ? "Stopping after this chat…" : "Cancel import"}
            </button>
          ) : (
            sources.length > 0 && (
              <button className="soft-btn" disabled={disabled || !choices.length} onClick={start}>
                Import selected ({choices.length})
              </button>
            )
          )}
        </>
      )}
    </section>
  );
}
