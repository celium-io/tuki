import * as Dialog from "@radix-ui/react-dialog";
import { useId, useState } from "react";

export function FolderDialog({
  title,
  submit,
  close,
}: {
  title: "Open project" | "Link folder";
  submit: (root: string) => Promise<void>;
  close: () => void;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const errorId = useId();
  const root = value.trim().replace(/^"(.*)"$/, "$1");
  async function save() {
    if (!root || pending) return;
    setPending(true);
    setError("");
    try {
      await submit(root);
      close();
    } catch (reason) {
      setPending(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !pending && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog" onKeyDown={(event) => event.stopPropagation()}>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description>
            Enter the full path to a folder on the computer running Tuki.
          </Dialog.Description>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label>
              Folder path
              <input
                dir="ltr"
                autoComplete="off"
                spellCheck={false}
                required
                disabled={pending}
                value={value}
                aria-invalid={!!error}
                aria-describedby={error ? errorId : undefined}
                onChange={(event) => {
                  setValue(event.target.value);
                  setError("");
                }}
              />
            </label>
            {error && (
              <p id={errorId} className="danger" role="alert">
                {error}
              </p>
            )}
            <div className="row">
              <Dialog.Close className="soft-btn" type="button" disabled={pending}>
                Cancel
              </Dialog.Close>
              <button className="primary-btn" type="submit" disabled={pending || !root}>
                {pending ? "Checking folder…" : title}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
