import { useEffect, useRef, useState } from "react";
import type { RepositoryTarget, ReviewFinding, ReviewSourceLine } from "@tuki/protocol";
import { useChats } from "../chat/store";
import { editorDrafts } from "../host/editorDrafts";
import { hostKey, useHost } from "../host/host";
import { checkoutDestination } from "./checkoutPath";
import { lineLabel, sameChange, type ChangedLine } from "./diffComments";
import {
  fileKey,
  parsePatch,
  sourceChange,
  sourceLines,
  type DiffSource,
  type ParsedPatch,
  type Row,
} from "./diffRows";

type Result = {
  id: string;
  key: string;
  reviewer: string;
  finding: ReviewFinding;
  anchor: ChangedLine;
  outdated?: boolean;
};
type Models = Record<string, string[]>;
const useFindings = editorDrafts<Result[]>({ warnOnClose: false });
type Action = {
  result: Result;
  fix: boolean;
  provider: string;
  handoffPosition?: number;
  text: string;
};

export function useAgentReview(
  files: DiffSource[],
  allFiles: readonly Pick<DiffSource, "path" | "revision">[],
  loaded: Map<string, { patch: ParsedPatch }>,
  scope: string,
  root: string,
  target: RepositoryTarget | undefined,
  refresh: () => void,
  turnId?: string,
) {
  const host = useHost();
  const threadId = useChats((s) => s.selected);
  const project = useChats((s) => s.threads[threadId]?.workspace);
  const key = hostKey(host, "tuki.review.instructions." + JSON.stringify([project, target?.id]));
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<Models>();
  const [agents, setAgents] = useState<Record<string, string>>({});
  const [focus, setFocus] = useState("");
  const [instructions, setInstructions] = useState("");
  const [side, setSide] = useState(true);
  // A turn can contain untracked files and edits made outside the agent.
  const [mode, setMode] = useState(turnId ? "files" : "all");
  const [selected, setSelected] = useState(new Set<string>());
  const [lines, setLines] = useState(new Map<string, Map<number, ChangedLine>>());
  const [active = [], saveFindings, readFindings] = useFindings(
    JSON.stringify([threadId, root, target?.id, scope, turnId]),
  );
  const [pending, setPending] = useState<Action>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const available = host.platform.capabilities.manageHost && !!project;
  function current() {
    const state = host.chats.getState();
    const thread = state.threads[threadId];
    if (
      !mounted.current ||
      state.disconnected ||
      !thread ||
      thread.archived ||
      state.selected !== threadId ||
      thread.workspace !== project
    )
      throw Error("Return to this conversation and try again.");
    const checkout = checkoutDestination(host, threadId, thread.workspace, root, target);
    if ("error" in checkout) throw Error(checkout.error);
    return { thread, description: checkout.description };
  }
  async function setup() {
    setOpen(true);
    setModels(undefined);
    setAgents({});
    setPending(undefined);
    setMessage("");
    try {
      const { thread } = current();
      setInstructions(localStorage.getItem(key) ?? "");
      const choices = await host.platform.remote.request({ type: "diffReviewers" });
      current();
      setModels(choices);
      const agent = choices[thread.provider] ? thread.provider : Object.keys(choices)[0];
      if (agent) {
        const list = choices[agent]!;
        setAgents({ [agent]: list.find((model) => model === thread.lastModelId) ?? list[0]! });
      }
    } catch {
      setMessage("Could not load project review settings or reviewers.");
    }
  }
  function checked(result: Result, patch?: ParsedPatch) {
    if (!patch) return false;
    const line = sourceChange(patch, result.finding);
    return !!line && sameChange(line, result.anchor);
  }
  async function run() {
    if (busy) return;
    setBusy(true);
    setMessage("Checking selected changes…");
    try {
      const { thread } = current();
      const sources: ReviewSourceLine[] = [];
      const patches = new Map<string, ParsedPatch>();
      const expected = mode === "files" ? [...selected] : mode === "lines" ? [...lines.keys()] : [];
      if (expected.some((id) => !files.some((f) => fileKey(f) === id))) {
        setSelected(new Set());
        setLines(new Map());
        throw Error("A selected file changed. Choose the files again.");
      }
      for (const file of files) {
        if (mode === "all" && file.revision === "untracked") continue;
        const id = fileKey(file);
        if ((mode === "files" && !selected.has(id)) || (mode === "lines" && !lines.get(id)?.size))
          continue;
        const patch = parsePatch((await (file.verify ?? file.load)(patches)).patch);
        current();
        const previous = loaded.get(id);
        if (
          previous &&
          (previous.patch.cells.length !== patch.cells.length ||
            previous.patch.cells.some((cell, i) => cell.text !== patch.cells[i]?.text))
        ) {
          refresh();
          setLines(new Map());
          throw Error("The comparison changed. Check the new lines before reviewing.");
        }
        const chosen = sourceLines(file, patch, mode === "lines" ? lines.get(id) : undefined);
        if (!chosen.some((l) => l.side !== "context"))
          throw Error("Select text changes only. No review was sent.");
        if (sources.length + chosen.length > 4000)
          throw Error("Select fewer files or lines. Review up to 4,000 lines at once.");
        sources.push(...chosen);
        patches.set(id, patch);
      }
      const prompt = [instructions, focus].filter(Boolean).join("\n");
      if (!sources.length) throw Error("Select files or lines to review.");
      if (
        new TextEncoder().encode(JSON.stringify({ instructions: prompt, lines: sources })).length >
        256 * 1024
      )
        throw Error("Select a smaller set of changes. The review is over 256 KiB.");
      const destination = side
        ? await host.platform.remote.request({
            type: "newSideChat",
            parentId: threadId,
            handoffPosition: thread.handoffPosition,
            draft: "",
            command: null,
          })
        : threadId;
      let count = 0;
      for (const [reviewer, model] of Object.entries(agents)) {
        current();
        setMessage("Reviewing with " + reviewer + "…");
        const found = await host.platform.remote.request({
          type: "reviewDiff",
          threadId,
          destination,
          project: thread.workspace,
          reviewer,
          model,
          instructions: prompt,
          lines: sources,
        });
        current();
        const added = found.map((finding) => {
          const key = fileKey({ path: finding.file, revision: finding.revision });
          const anchor = sourceChange(patches.get(key)!, finding);
          if (!anchor) throw Error("Could not match a finding to the selected lines.");
          return {
            id: crypto.randomUUID(),
            key,
            reviewer: reviewer + " · " + model,
            finding,
            anchor,
          };
        });
        count += added.length;
        if (added.length) saveFindings([...(readFindings() ?? []), ...added]);
      }
      setOpen(false);
      setMessage(
        count +
          (count === 1 ? " finding." : " findings.") +
          " Review saved in " +
          (side ? "a side chat." : "this conversation."),
      );
      refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Review interrupted. Check the conversation before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }
  function prepare(result: Result, fix: boolean) {
    try {
      const { thread, description } = current();
      const f = result.finding;
      const text = [
        fix
          ? "Fix only this finding. Check the current code first. Do not commit, push or post to GitHub."
          : "Review finding",
        description && "Repository: " + description,
        f.file + ":" + f.line + " (" + f.revision + ", " + f.side + ", " + f.severity + ")",
        "> " + result.anchor.text,
        "> " + f.finding.replaceAll("\n", "\n> "),
      ]
        .filter(Boolean)
        .join("\n");
      setPending({
        result,
        fix,
        text,
        provider: thread.provider,
        handoffPosition: thread.handoffPosition,
      });
    } catch {
      setMessage("Reopen the selected repository before continuing.");
    }
  }
  async function confirm(action: Action) {
    if (busy) return;
    setBusy(true);
    try {
      const { thread } = current();
      const file = files.find((f) => fileKey(f) === action.result.key);
      const fresh = file && (await (file.verify ?? file.load)({}).catch(() => undefined));
      if (!fresh || !checked(action.result, parsePatch(fresh.patch))) {
        const patch = fresh && parsePatch(fresh.patch);
        saveFindings(
          readFindings()?.map((r) =>
            r.key === action.result.key && !checked(r, patch) ? { ...r, outdated: true } : r,
          ),
        );
        setMessage(
          "Could not verify the original change. Refresh the comparison before continuing.",
        );
        return;
      }
      const latest = current().thread;
      if (latest.provider !== action.provider || latest.handoffPosition !== action.handoffPosition)
        throw Error("The agent changed. Check the destination again.");
      await host.platform.remote.request({
        type: "thread",
        threadId,
        handoffPosition: action.handoffPosition,
        action: action.fix
          ? {
              type: "sendIndependent",
              trackedId: target?.id,
              expectedProvider: action.provider,
              text: action.text,
            }
          : {
              type: "appendDiffComments",
              trackedId: target?.id,
              draft: thread.draft,
              feedback: {
                comments: [
                  {
                    id: action.result.id,
                    revision: thread.diffRevision ?? 0,
                    feedback: action.text,
                  },
                ],
              },
            },
      });
      setMessage(action.fix ? "Sent the selected finding." : "Added to draft without sending.");
    } catch {
      setMessage("Could not confirm the request. Check the diff and conversation before retrying.");
      refresh();
    } finally {
      setBusy(false);
      setPending(undefined);
    }
  }
  function toggleLine(file: DiffSource, line: ChangedLine) {
    const id = fileKey(file);
    const chosen = new Map(lines.get(id));
    const original = chosen.get(line.row);
    if (original && sameChange(original, line)) chosen.delete(line.row);
    else chosen.set(line.row, line);
    const next = new Map(lines);
    if (chosen.size) next.set(id, chosen);
    else next.delete(id);
    setLines(next);
  }
  function dismiss(result: Result) {
    const remaining = readFindings()?.filter((r) => r.id !== result.id);
    saveFindings(remaining?.length ? remaining : undefined);
    if (pending?.result.id === result.id) setPending(undefined);
  }
  const stale = active.filter(
    (r) =>
      r.outdated ||
      !allFiles.some((f) => fileKey(f) === r.key) ||
      (loaded.has(r.key) && !checked(r, loaded.get(r.key)?.patch)),
  );
  return {
    trigger: available && (
      <button
        onClick={() => (open ? setOpen(false) : void setup())}
        disabled={busy}
        aria-expanded={open}
      >
        Review with agent
      </button>
    ),
    count: (key: string) => {
      const count = active.filter((r) => r.key === key).length;
      return count ? (
        <small>
          {count} {count === 1 ? "finding" : "findings"}
        </small>
      ) : null;
    },
    selector: (file: DiffSource, line: ChangedLine) =>
      open &&
      mode === "lines" && (
        <input
          type="checkbox"
          disabled={busy}
          aria-label={"Select " + file.path + " " + lineLabel(line)}
          checked={
            !!lines.get(fileKey(file))?.has(line.row) &&
            sameChange(lines.get(fileKey(file))!.get(line.row)!, line)
          }
          onChange={() => toggleLine(file, line)}
        />
      ),
    panel: (open || message || pending || !!stale.length) && (
      <div className="dv-review">
        {message && <p role="status">{message}</p>}
        {open && (
          <fieldset disabled={busy}>
            <legend>Review with agent</legend>
            <label>
              What to review
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                {!turnId && (
                  <option value="all">
                    All tracked changes ({files.filter((f) => f.revision !== "untracked").length}{" "}
                    files)
                  </option>
                )}
                <option value="files">Selected files</option>
                <option value="lines">Selected lines</option>
              </select>
            </label>
            {mode === "all" && files.some((f) => f.revision === "untracked") && (
              <p>Select untracked files individually to include them.</p>
            )}
            {mode === "files" &&
              files.map((file) => (
                <label key={fileKey(file)}>
                  <input
                    type="checkbox"
                    checked={selected.has(fileKey(file))}
                    onChange={() => {
                      const next = new Set(selected);
                      if (!next.delete(fileKey(file))) next.add(fileKey(file));
                      setSelected(next);
                    }}
                  />
                  {file.path} · {file.revision}
                </label>
              ))}
            {mode === "lines" && (
              <p>
                Choose changed lines below. Only checked lines will be shared.{" "}
                {lines.size > 0 && (
                  <button onClick={() => setLines(new Map())}>Clear selection</button>
                )}
              </p>
            )}
            <label>
              Review focus
              <input
                value={focus}
                maxLength={512}
                onChange={(e) => setFocus(e.target.value)}
                placeholder="General review"
              />
            </label>
            <label>
              Project review instructions
              <textarea
                value={instructions}
                rows={2}
                maxLength={3000}
                onChange={(e) => setInstructions(e.target.value)}
              />
            </label>
            <button
              onClick={() => {
                try {
                  localStorage.setItem(key, instructions);
                  setMessage("Saved for this project on this device.");
                } catch {
                  setMessage("Could not save instructions.");
                }
              }}
            >
              Save instructions
            </button>
            {models && !Object.keys(models).length && (
              <p>No verified isolated reviewer is available. No code has been sent.</p>
            )}
            {models &&
              Object.entries(models).map(([name, list]) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={!!agents[name]}
                    onChange={() => {
                      const next = { ...agents };
                      if (next[name]) delete next[name];
                      else next[name] = list[0]!;
                      setAgents(next);
                    }}
                  />
                  {name}
                  {agents[name] && (
                    <select
                      aria-label={name + " model"}
                      value={agents[name]}
                      onChange={(e) => setAgents({ ...agents, [name]: e.target.value })}
                    >
                      {list.map((model) => (
                        <option key={model}>{model}</option>
                      ))}
                    </select>
                  )}
                </label>
              ))}
            <label>
              <input type="checkbox" checked={side} onChange={() => setSide(!side)} />
              Save review in a new side chat
            </label>
            <p>
              Share the selected changes and instructions with each checked reviewer. Nothing is
              posted to GitHub.
            </p>
            <button
              className="soft-btn"
              disabled={!Object.keys(agents).length}
              onClick={() => void run()}
            >
              Start review
            </button>
          </fieldset>
        )}
        {pending && (
          <div>
            <strong>
              {pending.fix ? "Send to " + pending.provider : "Add to draft"} · {scope}
            </strong>
            <p style={{ whiteSpace: "pre-wrap" }}>{pending.text}</p>
            <button disabled={busy} onClick={() => setPending(undefined)}>
              Cancel
            </button>
            <button disabled={busy} onClick={() => void confirm(pending)}>
              {pending.fix ? "Send fix request" : "Confirm add to draft"}
            </button>
          </div>
        )}
        {stale.map((r) => (
          <p key={r.id}>
            Outdated · {r.finding.file}:{r.finding.line} · {r.finding.finding}
            <button disabled={busy} onClick={() => dismiss(r)}>
              Dismiss
            </button>
          </p>
        ))}
      </div>
    ),
    annotations: (file: DiffSource, row: Row) =>
      active
        .filter(
          (r) =>
            !r.outdated &&
            r.key === fileKey(file) &&
            [row.left?.change, row.right?.change].some(
              (line) => line && sameChange(line, r.anchor),
            ),
        )
        .map((r) => (
          <div className="dv-finding" key={r.id}>
            <strong>
              <span className="dv-severity">{r.finding.severity}</span> · {r.reviewer} ·{" "}
              {lineLabel(r.anchor)}
            </strong>
            <p>{r.finding.finding}</p>
            <div className="dv-actions">
              <button disabled={busy} onClick={() => prepare(r, true)}>
                Fix
              </button>
              <button disabled={busy} onClick={() => prepare(r, false)}>
                Add to draft
              </button>
              <button disabled={busy} onClick={() => dismiss(r)}>
                Dismiss
              </button>
            </div>
          </div>
        )),
  };
}
