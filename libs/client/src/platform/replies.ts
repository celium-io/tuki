import type {
  AppCommand,
  WorkspaceCommand,
  WorkspaceReplies,
  WorkspacePage,
  WorkspaceQuery,
} from "@tuki/protocol";
import type { Platform } from "./platform";
import type { InstalledAgent } from "./session";
import type { UsageRecord } from "../model/model";

type Replies = WorkspaceReplies<
  InstalledAgent,
  Awaited<ReturnType<Platform["agents"]["account"]>>,
  UsageRecord
>;

type AppResult<A extends AppCommand> = A extends { type: "records" }
  ? ReadResult<A["change"]["type"], "list", Replies["apps"]["records"]>
  : A extends { type: "chat" }
    ? ReadResult<A["action"]["type"], "read", Replies["apps"]["chat"]>
    : A extends { type: "builder" }
      ? Replies["apps"]["builder"][A["action"]["type"]]
      : Replies["apps"][A["type"]];

type ReadResult<Action, Read, Data> = Action extends Read ? NonNullable<Data> : null;
type ProjectActionResult<A> = A extends "run" ? null : Replies["projectActions"];
type FolderFallback<Q extends WorkspaceQuery> = Q extends { type: "document" }
  ? "allowFolder" extends keyof Q
    ? Q extends { revision: string }
      ? never
      : true extends Q["allowFolder"]
        ? "files"
        : never
    : never
  : never;
type Page<Q extends WorkspaceQuery> = Extract<
  WorkspacePage,
  { type: Q["type"] | FolderFallback<Q> }
>;

// Some operations share a command with writes that only acknowledge success.
type OperationResult<C extends WorkspaceCommand> = C extends { type: "projectActions" }
  ? ProjectActionResult<C["operation"]["type"]>
  : C extends { type: "file" }
    ? ReadResult<C["action"]["type"], "review", Replies["file"]>
    : C extends { type: "git" }
      ? ReadResult<C["action"]["type"], "reviewDiscard", Replies["git"]>
      : C extends { type: "phones"; action: "forget" }
        ? null
        : C extends { type: "terminal"; command: { type: "close" | "resume" | "write" | "resize" } }
          ? null
          : Replies[C["type"]];

export type Reply<C extends WorkspaceCommand> = C extends { type: "apps" }
  ? AppResult<C["action"]>
  : C extends { type: "github" }
    ? Replies["github"][C["action"]["type"]]
    : C extends { type: "repository" }
      ? Replies["repository"][C["action"]["type"]]
      : C extends { type: "codeCheckpoints" }
        ? Replies["codeCheckpoints"][C["action"]["type"]]
        : C extends { type: "query" }
          ? Page<C["query"]>
          : OperationResult<C>;
