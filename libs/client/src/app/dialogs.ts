import { useState, useEffect, useCallback } from "react";
import type { Thread } from "../chat/history";
import type { ActionContext } from "../projects/ProjectActions";

export function useSessionDialog(thread: Thread | undefined) {
  const [dialog, setDialog] = useState<{
    kind: "setup" | "account" | "checkpoints";
    thread: Thread;
  }>();
  // Preserve the reviewed settings, but never let a dialog follow a selection or agent change.
  if (
    dialog &&
    (dialog.thread.id !== thread?.id ||
      dialog.thread.workspace !== thread?.workspace ||
      dialog.thread.provider !== thread?.provider ||
      dialog.thread.handoffPosition !== thread?.handoffPosition ||
      (dialog.kind !== "setup" && dialog.thread.sessionId !== thread?.sessionId))
  )
    setDialog(undefined);
  const closeDialog = useCallback(() => setDialog(undefined), []);
  return { dialog, setDialog, closeDialog };
}

export function useProjectDialogs(thread: Thread | undefined) {
  const [projectDialog, setProjectDialog] = useState<"open" | { threadId?: string }>();
  const [worktrees, setWorktrees] = useState(false);
  const [projectActions, setProjectActions] = useState<ActionContext>();
  const [setupFor, setSetupFor] = useState<{ id: string; previous: string }>();
  useEffect(() => {
    setWorktrees(false);
    setProjectActions(undefined);
  }, [thread?.id, thread?.workspace]);
  useEffect(() => {
    if (!thread || setupFor?.id !== thread.id || setupFor.previous === thread.workspace) return;
    setSetupFor(undefined);
    setProjectActions({ threadId: thread.id, root: thread.workspace, hook: "setup" });
  }, [setupFor, thread]);
  return {
    projectDialog,
    setProjectDialog,
    worktrees,
    setWorktrees,
    projectActions,
    setProjectActions,
    setSetupFor,
  };
}
