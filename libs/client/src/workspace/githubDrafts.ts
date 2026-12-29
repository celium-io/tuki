import { useState } from "react";
import type { GithubItem, GithubKind, GithubWrite } from "@tuki/protocol";
import { editorDrafts } from "../host/editorDrafts";
import { type LineDraft, useReviewReplies } from "./ReviewThreads";
import type { useGithubNavigation } from "./githubNavigation";
import { useChats } from "../chat/store";
import { primaryRoot } from "../model/projects";

export type MessageDraft = { body: string; event: string };

function draftKey(repo?: string, kind?: GithubKind, item?: GithubItem) {
  return JSON.stringify([repo, kind, item?.id, item?.head, item?.base, item?.state]);
}
// A changed pull or issue must never receive stale text automatically. Keep the old
// version available to copy, even after the user starts a fresh draft.
function versionedDrafts<T>(describe: (draft: T) => string) {
  const useDraft = editorDrafts<Map<string, T>>();
  return function useVersion(key: string, version: string) {
    const [all, save, read] = useDraft(key);
    function write(next: T | undefined, ...expected: [] | [T | undefined]) {
      const entries = new Map(read());
      if (expected.length && entries.get(version) !== expected[0]) return;
      if (next === undefined) entries.delete(version);
      else entries.set(version, next);
      save(entries.size ? entries : undefined);
    }
    const earlier = Array.from(all ?? []).flatMap(([id, draft]) =>
      id === version
        ? []
        : [
            {
              text: describe(draft),
              discard: () => {
                const entries = new Map(read());
                if (entries.get(id) !== draft) return;
                entries.delete(id);
                save(entries.size ? entries : undefined);
              },
            },
          ],
    );
    return [all?.get(version), write, earlier] as const;
  };
}
const useMessageDraft = versionedDrafts<MessageDraft>((d) => d.body || d.event);
const useLineDraft = versionedDrafts<LineDraft>((d) => d.body);
export type Fields = { title: string; body: string; state: string; base?: string; draft: boolean };
const useFields = versionedDrafts<Fields>((d) => [d.title, d.body].join("\n\n"));
const useIssueDraft = versionedDrafts<{ title: string; description: string }>((d) =>
  [d.title, d.description].join("\n\n"),
);

export function useGithubDrafts(nav: ReturnType<typeof useGithubNavigation>, drafting: boolean) {
  const {
    project,
    selection: { target, tab },
    visit: { threadId, trackedId },
    root,
    result,
  } = nav;
  const repo = project?.repo;
  const detail = result.type === "detail" ? result.detail : undefined;
  const scope = JSON.stringify([threadId, trackedId]);
  const replies = useReviewReplies(repo, scope, detail?.item.base);
  const item = detail?.item;
  const messageKey = draftKey(repo, target?.kind, item);
  const key = JSON.stringify([scope, messageKey]);
  const [emptyLine, selectLine] = useState<{ key: string; line: LineDraft }>();
  const kind = target?.kind ?? tab;
  const identity = JSON.stringify([
    scope,
    repo,
    kind,
    item?.id,
    !item && kind === "pull" ? project?.branch : undefined,
  ]);
  const [lineDraft, writeLine, lines] = useLineDraft(identity, messageKey);
  const [message, writeMessage, messages] = useMessageDraft(identity, messageKey);
  const [fields, writeFields, edits] = useFields(
    identity,
    JSON.stringify([item?.updatedAt, item?.head, item?.base, item?.state]),
  );

  function setLineDraft(line?: LineDraft) {
    selectLine(line ? { key, line } : undefined);
    writeLine(line?.body ? line : undefined);
  }
  function setMessage(next?: MessageDraft) {
    writeMessage(next && (next.body || next.event !== "comment") ? next : undefined);
  }

  const linked = useChats(({ threads, projectFolders }) => {
    if (!root || !repo || target?.kind !== "issue") return;
    const projectRoot = primaryRoot(projectFolders, root);
    return Object.values(threads).find(
      (t) =>
        !t.sideChat &&
        !t.archived &&
        t.githubLinks?.some(
          (l) =>
            l.kind === "issue" && l.repo.toLowerCase() === repo.toLowerCase() && l.id === target.id,
        ) &&
        primaryRoot(projectFolders, t.workspace) === projectRoot,
    );
  });
  const [issueDraft, writeIssue, issues] = useIssueDraft(
    identity,
    JSON.stringify([detail?.issueRevision, !!linked && !drafting]),
  );
  const earlier = [
    ...lines,
    ...messages,
    ...edits,
    ...issues,
    ...(detail && kind === "pull" ? replies.earlier(detail) : []),
  ];

  function accepted(change: GithubWrite) {
    switch (change.type) {
      case "update":
      case "createIssue":
      case "createPull":
        writeFields(undefined, fields);
        break;
      case "reply":
        replies.set(change);
        break;
      case "startDiscussion":
        selectLine(undefined);
        writeLine(undefined, lineDraft);
        break;
      case "comment":
      case "review":
        writeMessage(undefined, message);
    }
  }
  return {
    messageKey,
    kind,
    fields,
    writeFields,
    earlier,
    issueDraft,
    writeIssue,
    linked,
    replies,
    accepted,
    lineDraft: lineDraft ?? (emptyLine?.key === key ? emptyLine.line : undefined),
    setLineDraft,
    message: message ?? { body: "", event: "comment" },
    setMessage,
  };
}
