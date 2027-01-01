import type { Platform } from "../platform/platform";
import type {
  AppBuilderAction,
  AppCommand,
  AppRows,
  AppChat,
  GithubDetail,
  GithubItem,
  WorkspaceCommand,
  WorkspaceReplies,
  WorkspaceQuery,
} from "@tuki/protocol";
import type { usePage } from "./requests";

type SameKeys<A, B> = [Exclude<A, B>, Exclude<B, A>] extends [never, never] ? true : false;
type Exact<T extends true> = T;
type Replies = WorkspaceReplies<never, never, never>;
type Family = "github" | "apps" | "repository" | "codeCheckpoints";
type Actions<K extends Family> = Extract<WorkspaceCommand, { type: K }>["action"]["type"];
export type AllReplies = Exact<SameKeys<WorkspaceCommand["type"], keyof Replies>>;
export type BuilderActions = Exact<
  SameKeys<AppBuilderAction["type"], keyof Replies["apps"]["builder"]>
>;
export type AllActions = Exact<
  {
    [K in Family]: SameKeys<Actions<K>, keyof Replies[K]>;
  }[Family]
>;

function contracts(
  request: Platform["remote"]["request"],
  page: typeof usePage,
  action: AppCommand,
  document: Extract<WorkspaceQuery, { type: "document" }>,
) {
  const draft: Promise<string> = request({
    type: "draftTask",
    threadId: "t",
    ownerId: "t",
    taskId: "a",
    root: "project",
    revision: "1",
  });
  const github = { type: "github", threadId: "t", repo: "org/project" } as const;
  const lookup: Promise<GithubItem | null> = request({
    ...github,
    action: { type: "lookupPull", id: "1" },
  });
  const plain: Promise<{ type: "document" }> = request({
    type: "query",
    root: "project",
    query: { type: "document", path: "file" },
  });
  const folder = request({
    type: "query",
    root: "project",
    query: document,
  });
  // @ts-expect-error The query may explicitly allow folders.
  const fileOnly: Promise<{ type: "document" }> = folder;
  // @ts-expect-error The action decides the reply.
  request<string>({ type: "apps", action: { type: "list", after: null } });
  // @ts-expect-error A reconnect must never publish a draft.
  page({ type: "publish", app: "notes", revision: 1 });
  // @ts-expect-error Reconnecting must never repeat a suggestion or cancel one.
  page({ type: "builder", action: { type: "stop", id: "once" } });
  // @ts-expect-error An unrestricted action could write.
  page(action);
  const target = { app: "notes", published: 1, view: "List" };
  // @ts-expect-error A reconnect cannot consume a source preview or start its schedule.
  page({ type: "source", target, action: { type: "apply", ticket: "once" } });
  const records: Promise<AppRows> = request({
    type: "apps",
    action: { type: "records", target, change: { type: "list", after: null, trash: false } },
  });
  const chat: Promise<AppChat> = request({
    type: "apps",
    action: { type: "chat", target, action: { type: "read", before: null } },
  });
  const write: Promise<null> = request({
    type: "apps",
    action: { type: "records", target, change: { type: "create", fields: {} } },
  });
  // @ts-expect-error Record creation must never run from an effect.
  page({ type: "records", target, change: { type: "create", fields: {} } });
  // @ts-expect-error Stopping a live turn is a write too.
  page({ type: "chat", target, action: { type: "stop", id: "turn" } });
  // @ts-expect-error An app list is not a record page.
  const rows: Promise<AppRows> = request({ type: "apps", action: { type: "list", after: null } });
  // @ts-expect-error Project metadata is not issue detail.
  const detail: Promise<GithubDetail> = request({
    type: "github",
    threadId: "t",
    repo: "org/project",
    action: { type: "project" },
  });
  return { rows, detail, draft, lookup, plain, fileOnly, records, chat, write };
}
export type RequestContracts = typeof contracts;
