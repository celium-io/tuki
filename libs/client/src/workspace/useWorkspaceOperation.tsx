import { useLayoutEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useHost } from "../host/host";
import { errorText, type Workspace } from "./useWorkspacePage";

type Operation =
  | { type: "create" | "createFolder" | "initialize"; path: string }
  | { type: "rename" | "delete"; path: string; version: string }
  | { type: "discard"; path: string; version: string; tracked: boolean; deleted: boolean };

export function useWorkspaceOperation(
  workspace: Workspace,
  busy: boolean,
  removeTab?: (path: string) => void,
) {
  const host = useHost();
  const { root, repository, setBusy, setNotice, navigate, reload } = workspace;
  const [operation, setOperation] = useState<Operation>();
  const [name, setName] = useState("");
  const [failure, setFailure] = useState("");
  const current = useRef(workspace.query);
  useLayoutEffect(() => {
    current.current = workspace.query;
  }, [workspace.query]);
  async function prepare(type: Operation["type"], file: string) {
    if (busy) return;
    setFailure("");
    setName(type === "rename" ? file : "");
    setBusy(true);
    try {
      if (type === "discard") {
        const review = await host.platform.remote.request<{
          version: string;
          tracked: boolean;
          deleted: boolean;
        }>({
          type: "git",
          root,
          target: repository,
          action: { type: "reviewDiscard", path: file },
        });
        setOperation({ type, path: file, ...review });
      } else if (type === "delete" || type === "rename") {
        const version = await host.platform.remote.request<string>({
          type: "file",
          root,
          action: { type: "review", path: file },
        });
        if (current.current === workspace.query) setOperation({ type, path: file, version });
      } else setOperation({ type, path: file });
    } catch (e) {
      if (current.current === workspace.query) setNotice({ text: errorText(e), error: true });
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!operation || busy) return;
    const { type, path: file } = operation;
    setBusy(true);
    setFailure("");
    try {
      if (type === "initialize") {
        await host.platform.remote.request({
          type: "repository",
          root,
          target: repository,
          action: { type: "initialize" },
        });
      } else if (type === "discard") {
        await host.platform.remote.request({
          type: "git",
          root,
          target: repository,
          action: { type: "discard", path: file, version: operation.version },
        });
      } else {
        const to = type === "rename" ? name : file ? file + "/" + name : name;
        await host.platform.remote.request({
          type: "file",
          root,
          action:
            type === "delete"
              ? { type, path: file, version: operation.version }
              : type === "rename"
                ? { type, path: file, to, version: operation.version }
                : { type, path: to },
        });
        if (type === "rename" || type === "delete") removeTab?.(file);
        if (type === "createFolder") navigate({ type: "files", path: to });
        else if (type === "delete")
          navigate({ type: "files", path: file.split("/").slice(0, -1).join("/") });
        else navigate({ type: "document", path: to });
      }
      setOperation(undefined);
      setNotice(undefined);
      reload();
    } catch (e) {
      setFailure(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const naming =
    operation &&
    (operation.type === "create" ||
      operation.type === "createFolder" ||
      operation.type === "rename");
  const invalidName =
    !name.trim() ||
    name.includes("\\") ||
    name
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git" ||
          /[. ]$|:/.test(part),
      ) ||
    (operation?.type !== "rename" && name.includes("/"));
  const actionLabel =
    operation &&
    {
      create: "Create file",
      createFolder: "Create folder",
      rename: "Rename file",
      delete: "Move to Trash",
      discard: "Discard changes",
      initialize: "Initialize Git",
    }[operation.type];

  return {
    prepare,
    dialog: operation && (
      <Dialog.Root
        open
        onOpenChange={(value) => {
          if (!busy && !value) setOperation(undefined);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="shade" />
          <Dialog.Content
            className="dialog ws-confirm"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Dialog.Title>{actionLabel}</Dialog.Title>
            <Dialog.Description>{operation.path || root}</Dialog.Description>
            {operation.type === "discard" && (
              <p>
                {operation.deleted
                  ? "Restore the deleted file from the index."
                  : operation.tracked
                    ? "Move the working copy to Trash and restore the staged version. Staged changes stay intact."
                    : "This file is untracked. Move it to Trash."}
              </p>
            )}
            {operation.type === "delete" && (
              <p>
                Recover this file from the host computer’s Trash until it is emptied. Staged changes
                stay intact.
              </p>
            )}
            {operation.type === "initialize" && (
              <p>Create a Git repository here. No files will be staged.</p>
            )}
            {naming && (
              <label>
                {operation.type === "createFolder" ? "Folder name" : "File name"}
                <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            {operation.type === "rename" && (
              <p>
                Use a project-relative path to move the file, for example src/helpers.js. Create the
                destination folder first.
              </p>
            )}
            {naming && name && invalidName && (
              <p role="alert">
                {operation.type === "rename"
                  ? "Use / between valid folder and file names inside this project."
                  : "Use one name without slashes or reserved characters."}
              </p>
            )}
            {failure && <p role="alert">{failure}</p>}
            <div className="row">
              <Dialog.Close className="soft-btn" disabled={busy}>
                Cancel
              </Dialog.Close>
              <button
                className="primary-btn"
                disabled={busy || !!(naming && invalidName)}
                onClick={() => void confirm()}
              >
                {actionLabel}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    ),
  };
}
