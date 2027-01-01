import { useLayoutEffect, useRef, useState } from "react";
import type {
  GithubAction,
  GithubConversation,
  GithubReviewLines,
  GithubWrite,
} from "@tuki/protocol";
import { useChatActions } from "../chat/store";
import type { useGithubNavigation } from "./githubNavigation";
import type { useGithubDrafts } from "./githubDrafts";

type Output =
  | { type: "text"; text: string }
  | {
      type: "lines";
      lines: GithubReviewLines;
      reload: (path: string, batch: object) => Promise<{ patch: string }>;
    };
export type PanelAction = Extract<
  GithubAction,
  { type: "conversation" | "reviewLines" | "link" | "write" | "logs" | "diff" }
>;

export function useGithubActions(
  nav: ReturnType<typeof useGithubNavigation>,
  drafts: ReturnType<typeof useGithubDrafts>,
  setBusy: (value: boolean) => void,
  close: () => void,
) {
  const { visit, project, navigate, result, root } = nav;
  const { host, trackedId, threadId } = visit;
  const repo = project?.repo;
  const { messageKey, writeIssue, issueDraft } = drafts;
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<typeof visit.selection>();
  const [review, setReview] = useState<GithubWrite>();
  const [output, setOutput] = useState<Output>();
  const [conversation, setConversation] = useState<GithubConversation>();
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState(() => new Set<string>());
  const [uncertain, setUncertain] = useState(() => new Set<string>());
  const detail = result.type === "detail" ? result.detail : undefined;
  const current = useRef<typeof visit>(undefined);
  // A link replacement can arrive while the fieldset is disabled. Invalidate
  // both the approval and pending replies before enabling the new view.
  useLayoutEffect(() => {
    current.current = visit;
    setError("");
    setReview(undefined);
    setOutput(undefined);
    setConversation(undefined);
    return () => {
      current.current = undefined;
      setRunning(false);
    };
  }, [visit]);
  const busy = running || pending.size > 0;
  useLayoutEffect(() => {
    if (!busy) return;
    setBusy(true);
    return () => setBusy(false);
  }, [busy, setBusy]);
  useLayoutEffect(() => setReceipt(undefined), [visit.pullRevision]);
  function active() {
    return current.current === visit && !host.lifetime.signal.aborted;
  }
  const refreshRequired = uncertain.has(messageKey);
  function checkedDiscussion(key: string) {
    setUncertain((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  }

  useLayoutEffect(() => {
    if (detail?.reviewThreads && !detail.moreReviewThreads) checkedDiscussion(messageKey);
  }, [detail, messageKey]);

  async function run(action: PanelAction, repository = repo) {
    if (!repository || running || pending.has(messageKey) || !active()) return;
    if (action.type === "write") setPending((previous) => new Set(previous).add(messageKey));
    setReceipt(undefined);
    setError("");
    setRunning(true);
    try {
      const cmd = { type: "github", trackedId, threadId, repo: repository } as const;
      switch (action.type) {
        case "conversation": {
          const previous = conversation ?? detail?.conversation;
          if (!previous || previous.before !== action.before) return;
          const page = await host.platform.remote.request({ ...cmd, action });
          if (!active()) return;
          const existing = new Set(previous.entries.map((e) => e.id));
          setConversation({
            ...page,
            entries: [...page.entries.filter((e) => !existing.has(e.id)), ...previous.entries],
          });
          break;
        }
        case "reviewLines": {
          const read = (page: number) =>
            host.platform.remote.request({ ...cmd, action: { ...action, page } });
          const pages = new Map<string, number>();
          const batches = new WeakMap<object, Map<number, GithubReviewLines>>();
          async function reload(path: string, batch: object) {
            const page = pages.get(path);
            if (!page || !active()) throw Error();
            const cache = batches.get(batch) ?? new Map<number, GithubReviewLines>();
            batches.set(batch, cache);
            const result = cache.get(page) ?? (await read(page));
            cache.set(page, result);
            const patch = result.files?.find((f) => f.path === path)?.patch;
            if (!active() || patch == null) throw Error();
            return { patch };
          }
          let page: number | undefined = 1;
          let size = 0;
          const lines: GithubReviewLines = { files: [], rows: [], lines: [], partial: false };
          while (page && active()) {
            const part: GithubReviewLines = await read(page);
            if (!active()) return;
            if (!part.files) {
              setOutput({ type: "lines", lines: part, reload });
              return;
            }
            for (const file of part.files) {
              if (pages.has(file.path)) throw Error("Pull request changed. Refresh the diff.");
              pages.set(file.path, page);
              size += file.patch?.length ?? 0;
              if (size > 16 * 1024 * 1024) lines.partial = true;
              lines.files!.push(size > 16 * 1024 * 1024 ? { ...file, patch: null } : file);
            }
            lines.partial ||= part.partial;
            page = part.next;
          }
          if (active()) setOutput({ type: "lines", lines, reload });
          break;
        }
        case "link":
          await host.platform.remote.request({ ...cmd, action });
          break;
        case "write": {
          const { number } = await host.platform.remote.request({ ...cmd, action });
          // Only retire the captured edit, even if its panel has since moved on.
          drafts.accepted(action.change);
          if (!active()) return;
          const kind = action.change.type;
          const next = navigate(
            (kind === "createPull" || kind === "createIssue") && number
              ? { target: { kind: kind === "createPull" ? "pull" : "issue", id: String(number) } }
              : {},
          );
          // A failed follow-up read does not undo a successful write.
          setReceipt(next);
          break;
        }
        case "diff":
        case "logs": {
          const text = await host.platform.remote.request({ ...cmd, action });
          if (active()) setOutput({ type: "text", text });
          break;
        }
      }
    } catch (e) {
      const discussion =
        action.type === "write" &&
        (action.change.type === "startDiscussion" || action.change.type === "resolveDiscussion");
      if (discussion) setUncertain((previous) => new Set(previous).add(messageKey));
      if (!active()) return;
      if (discussion) {
        setError(String(e) + " Refresh and check the discussion before trying again.");
      } else
        setError(
          action.type === "write" && action.change.type === "reply"
            ? String(e) + " Refresh the discussion and check for your reply before trying again."
            : String(e),
        );
      setReview(undefined);
    } finally {
      if (action.type === "write")
        setPending((previous) => {
          const next = new Set(previous);
          next.delete(messageKey);
          return next;
        });
      if (active()) setRunning(false);
    }
  }

  const { draftIssue } = useChatActions();
  const item = detail?.item;
  async function openDraft(title: string, description: string) {
    if (!repo || !root || !item || !detail?.issueRevision || running || !active()) return;
    setReceipt(undefined);
    setRunning(true);
    setError("");
    try {
      await draftIssue({
        threadId,
        trackedId,
        root,
        repo,
        id: item.id,
        revision: detail.issueRevision,
        title,
        description,
      });
      writeIssue(undefined, issueDraft);
      if (!active()) return;
      close();
    } catch (reason) {
      if (active()) setError(String(reason) + " To refresh the issue, cancel this draft first.");
    } finally {
      if (active()) setRunning(false);
    }
  }

  return {
    run,
    running: running || pending.has(messageKey),
    accepted: receipt === visit.selection,
    openDraft,
    review,
    setReview,
    error,
    setError,
    output,
    conversation,
    refreshRequired,
    checkedDiscussion,
  };
}
