import { GitSuggest, type GitTarget } from "./GitSuggest";
import * as Dialog from "@radix-ui/react-dialog";
import { GitCommitHorizontal, Minus, Plus } from "lucide-react";
import { useHost } from "../host/host";
import type { Change, GitAction, WorkspacePage } from "../platform/workspace";

interface Actions {
  busy: boolean;
  run: (action: GitAction) => void;
}

export function StageButton({
  path,
  revision,
  version,
  index,
  busy,
  run,
}: { index?: number } & Pick<Change, "path" | "revision" | "version"> & Actions) {
  const staged = revision === "staged";
  const name = (staged ? "Unstage " : "Stage ") + path;
  return (
    <button
      className="ws-action"
      data-index={index}
      title={name}
      aria-label={name}
      disabled={busy || (!staged && !version)}
      onClick={() => {
        if (staged) run({ type: "unstage", path });
        else if (version) run({ type: "stage", path, version });
      }}
    >
      {staged ? <Minus size={15} /> : <Plus size={15} />}
    </button>
  );
}

interface CommitProps extends Actions {
  target?: GitTarget;
  page: Extract<WorkspacePage, { type: "changes" }>;
  message: string;
  setMessage: (text: string) => void;
}

export function Commit({ target, page, message, setMessage, busy, run }: CommitProps) {
  const host = useHost();
  const { snapshot, branch, blocked } = page;
  const tooLong = Array.from(message).length > 8000;
  const staged = page.changes.filter((file) => file.revision === "staged");
  if (blocked)
    return (
      <p className="ws-message" role="status">
        {blocked}
      </p>
    );
  if (!staged.length || !snapshot) return null;
  return (
    <div className="ws-commit">
      {host.id && (
        <p className="ws-message">
          This commit stays on the linked computer. Push the branch from there.
        </p>
      )}
      <label>
        Commit message
        <textarea
          dir="auto"
          rows={2}
          aria-invalid={tooLong}
          value={message}
          disabled={busy}
          placeholder="Describe the staged changes"
          onChange={(event) => setMessage(event.target.value)}
        />
      </label>
      {target && (
        <GitSuggest
          key={JSON.stringify([target, snapshot])}
          target={target}
          kind="commit"
          disabled={busy}
          apply={(value) => {
            if (value.kind === "commit") setMessage(value.message);
          }}
        />
      )}
      {tooLong && <p role="alert">Use at most 8,000 characters.</p>}
      <Dialog.Root key={snapshot}>
        <Dialog.Trigger
          className="primary-btn"
          disabled={!message.trim() || tooLong || busy}
          aria-label="Commit staged"
        >
          <GitCommitHorizontal size={16} />
          Commit staged ({staged.length})
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="shade" />
          <Dialog.Content
            className="dialog ws-confirm"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Dialog.Title>Commit staged changes?</Dialog.Title>
            <Dialog.Description>
              Create a local commit with {staged.length} staged{" "}
              {staged.length === 1 ? "file" : "files"}. Git will run your configured commit hooks.
            </Dialog.Description>
            <div className="ws-commit-details">
              <strong>{branch}</strong>
              <p>{message.trim()}</p>
              <ul>
                {staged.map(({ path }) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            </div>
            <div className="row">
              <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
              <Dialog.Close
                className="primary-btn"
                disabled={busy}
                onClick={() => run({ type: "commit", message, snapshot })}
              >
                Confirm commit
              </Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
