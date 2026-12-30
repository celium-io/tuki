import { usePhraseDraft } from "../host/UnsavedEdits";
import { useDiscard } from "../host/editorDrafts";
import { useEffect, useId, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import type { PhraseContent, PinnedPhrase, WorkspaceCommand } from "@tuki/protocol";
import { AppIcon } from "../iconPicker/AppIcon";
import { IconPicker } from "../iconPicker/IconPicker";
import { usePreferences } from "../preferences/store";
import { ariaKeys, keyLabel } from "../platform/keys";
import { ShortcutLabel } from "../ShortcutLabel";
import { phraseShortcut } from "./phraseKeys";
import "./pinned-phrases.css";
import { useHost } from "../host/host";

const slots = [1, 2, 3, 4, 5, 6, 7, 8, 9];
// Names and tooltips stay readable when a phrase is a long prompt.
const title = ({ text }: PhraseContent) => {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > 120 ? line.slice(0, 119).trimEnd() + "…" : line;
};

function PhraseForm({
  phrase,
  draft,
  free,
  onDirty,
  confirm,
  onDone,
}: {
  phrase?: PinnedPhrase;
  draft: string;
  free: number[];
  onDirty: (dirty: boolean) => void;
  confirm: (discard: () => void) => void;
  onDone: () => void;
}) {
  const host = useHost();
  const [saved, write] = usePhraseDraft("editor");
  const [initial] = useState<PhraseContent>(
    () =>
      saved?.initial ??
      phrase?.content ?? {
        slot: free[0]!,
        text: draft.trim(),
        icon: "message-square",
        color: "default",
      },
  );
  const content = saved?.content ?? initial;
  // Keep errors for unchanged fields local so Cancel can still close immediately.
  const [attempt, setAttempt] = useState<{ saving?: boolean; error?: string }>({});
  const { saving = false, error } = saved ?? attempt;
  const shortcutHint = useId();
  const taken = !free.includes(content.slot);
  // A live shortcut conflict supersedes a failed save, even if the key becomes free.
  useEffect(() => {
    if (!taken || !error) return;
    if (saved) write({ ...saved, error: undefined }, saved);
    else setAttempt({});
  }, [taken, error, saved, write]);
  function change(edit: Partial<PhraseContent>) {
    const next = { ...content, ...edit };
    const dirty = JSON.stringify(initial) !== JSON.stringify(next);
    if (attempt.error) setAttempt({});
    onDirty(dirty);
    write(dirty ? { phrase, initial, content: next } : undefined);
  }
  async function save() {
    if (saving || taken) return;
    const pending = saved && { phrase, initial, content, saving: true };
    if (pending) write(pending);
    else setAttempt({ saving: true });
    const next = { ...content, text: content.text.trim() };
    try {
      await host.platform.remote.request(
        phrase
          ? { type: "editPhrase", id: phrase.id, revision: phrase.revision, content: next }
          : { type: "pinPhrase", content: next },
      );
      if (pending) write(undefined, pending);
      else onDone();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save this phrase.";
      if (pending) write({ phrase, initial, content, error: message }, pending);
      else setAttempt({ error: message });
    }
  }
  return (
    <form
      inert={saving}
      onSubmit={(event) => {
        event.preventDefault();
        // The composer is an ancestor in React even though this form is in a portal.
        event.stopPropagation();
        void save();
      }}
    >
      <label>
        Phrase
        <textarea
          autoFocus
          required
          dir="auto"
          maxLength={4000}
          placeholder="What have we done so far?"
          value={content.text}
          onChange={(event) => change({ text: event.target.value })}
        />
      </label>
      <div className="phrase-fields">
        <div>
          Icon
          <IconPicker
            icon={content.icon}
            color={content.color}
            onIcon={(icon) => change({ icon })}
            onColor={(color) => change({ color })}
          />
        </div>
        <label>
          Shortcut
          <select
            value={content.slot}
            aria-invalid={taken || undefined}
            aria-describedby={taken ? shortcutHint : undefined}
            onChange={(event) => {
              change({ slot: Number(event.target.value) });
            }}
          >
            {taken && (
              <option value={content.slot} disabled>
                {keyLabel("Alt+" + content.slot)} (in use)
              </option>
            )}
            {free.map((slot) => (
              <option key={slot} value={slot}>
                {keyLabel("Alt+" + slot)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {taken ? (
        <p id={shortcutHint} role="alert">
          {free.length
            ? "Choose another shortcut or wait for this one to become free."
            : "All nine shortcuts are in use. Keep this form open until one is free."}
        </p>
      ) : (
        error && <p role="alert">{error}</p>
      )}
      <div className="row">
        <button className="primary-btn" disabled={saving || taken || !content.text.trim()}>
          {phrase ? "Save phrase" : "Pin phrase"}
        </button>
        <button type="button" className="text-action" onClick={() => confirm(onDone)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function PhraseManager({
  phrases,
  draft,
  confirm,
}: {
  phrases: PinnedPhrase[];
  draft: string;
  confirm: (discard: () => void) => void;
}) {
  const host = useHost();
  // Only a pristine form belongs to this popover. The host keeps the original
  // revision and edits even when navigation replaces the entire composer.
  const [saved, write] = usePhraseDraft("editor");
  const [selection, setEditing] = useState<PinnedPhrase | "new" | undefined>(
    saved || phrases.length ? undefined : "new",
  );
  const editing = saved ? (saved.phrase ?? "new") : selection;
  const [deleting, setDeleting] = useState<PinnedPhrase>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (
    deleting &&
    !phrases.some(({ id, revision }) => id === deleting.id && revision === deleting.revision)
  ) {
    setDeleting(undefined);
    setError("Deletion canceled. The phrase changed or was removed.");
  }
  const current = editing === "new" ? undefined : editing;
  const free = slots.filter(
    (slot) => !phrases.some((phrase) => phrase.id !== current?.id && phrase.content.slot === slot),
  );
  async function unpin({ id, revision }: PinnedPhrase) {
    setDeleting(undefined);
    setBusy(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "unpinPhrase",
        id,
        revision,
      } satisfies WorkspaceCommand);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not delete this phrase.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="row">
        <strong>{editing ? (current ? "Edit phrase" : "New phrase") : "Pinned phrases"}</strong>
        <div className="spacer" />
        <Popover.Close className="icon" aria-label="Close pinned phrases">
          <X />
        </Popover.Close>
      </div>
      {editing ? (
        <PhraseForm
          phrase={current}
          draft={draft}
          free={free}
          onDirty={(dirty) => setEditing(dirty ? undefined : editing)}
          confirm={confirm}
          onDone={() => {
            write(undefined, saved);
            setEditing(undefined);
          }}
        />
      ) : (
        <>
          {phrases.map((phrase) => (
            <div className="row" key={phrase.id}>
              <AppIcon name={phrase.content.icon} color={phrase.content.color} />
              <span className="phrase-title" title={phrase.content.text} dir="auto">
                {title(phrase.content)}
              </span>
              {deleting?.id === phrase.id ? (
                <>
                  <button className="text-action" onClick={() => unpin(deleting)}>
                    Delete
                  </button>
                  <button className="text-action" onClick={() => setDeleting(undefined)}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <ShortcutLabel>{keyLabel("Alt+" + phrase.content.slot)}</ShortcutLabel>
                  <button
                    className="icon"
                    aria-label={"Edit " + title(phrase.content)}
                    onClick={() => setEditing(phrase)}
                  >
                    <Pencil />
                  </button>
                  <button
                    className="icon"
                    aria-label={"Delete " + title(phrase.content)}
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setDeleting(phrase);
                    }}
                  >
                    <Trash2 />
                  </button>
                </>
              )}
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
          <button className="soft-btn" disabled={!free.length} onClick={() => setEditing("new")}>
            New phrase
          </button>
          {!free.length && <small>Delete a phrase to free up a shortcut.</small>}
        </>
      )}
    </>
  );
}

export function PinnedPhrases({
  draft,
  action,
  onUse,
}: {
  draft: string;
  action: (text: string) => "Insert" | "Queue" | "Send";
  onUse: (text: string) => void;
}) {
  const host = useHost();
  const enabled = usePreferences((s) => s.labPinnedPhrases);
  const phrases = usePreferences((s) => s.pinnedPhrases);
  const { editPhrases, browseProject } = host.platform.capabilities;
  if (!enabled || (!phrases.length && !editPhrases)) return null;
  return (
    <div className="pinned-phrases" role="group" aria-label="Pinned phrases">
      {!!phrases.length && (
        <div className="phrase-list">
          {phrases.map(({ id, revision, content }) => {
            const { text, slot, icon, color } = content;
            const label = "Pinned phrase " + slot;
            const duplicate = phrases.some(
              (other) => other.id !== id && other.content.icon === icon,
            );
            const verb = action(text);
            const apply = () => onUse(text);
            // A new revision or a change from Insert to Send needs a fresh review.
            return (
              <Popover.Root key={id + ":" + revision + ":" + verb}>
                <Popover.Trigger
                  ref={(button) => phraseShortcut(button, apply)}
                  data-phrase={slot}
                  aria-label={duplicate ? label + ", " + text : text}
                  aria-description={"Review pinned phrase " + slot}
                  data-tooltip={
                    (duplicate ? label + " · " : "") +
                    title(content) +
                    (browseProject ? " (" + keyLabel("Alt+" + slot) + ")" : "")
                  }
                  aria-keyshortcuts={browseProject && ariaKeys("Alt+" + slot)}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  <AppIcon name={icon} color={color} />
                  {duplicate && <span aria-hidden>{slot}</span>}
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    className="popup phrase-review"
                    aria-label={label}
                    side="top"
                    align="start"
                    sideOffset={8}
                    collisionPadding={10}
                    onCloseAutoFocus={(event) => {
                      // Insertion already returned focus to the draft at the new caret.
                      if (document.activeElement instanceof HTMLTextAreaElement)
                        event.preventDefault();
                    }}
                  >
                    <strong>{label}</strong>
                    <p dir="auto" tabIndex={0}>
                      {text}
                    </p>
                    <footer>
                      <Popover.Close className="soft-btn">Cancel</Popover.Close>
                      <Popover.Close className="primary-btn" onClick={apply}>
                        {verb} phrase
                      </Popover.Close>
                    </footer>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            );
          })}
        </div>
      )}
      {editPhrases && <PhrasePopover phrases={phrases} draft={draft} />}
    </div>
  );
}

function PhrasePopover({ phrases, draft }: { phrases: PinnedPhrase[]; draft: string }) {
  const [open, setOpen] = useState(false);
  const [saved, write] = usePhraseDraft("editor");
  const guard = useDiscard(!!saved && !saved.saving, true);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else
          guard.confirm(() => {
            if (!saved?.saving) write(undefined, saved);
            setOpen(false);
          });
      }}
    >
      <Popover.Trigger
        aria-label={phrases.length ? "Manage pinned phrases" : "Pin a phrase"}
        title={phrases.length ? "Manage pinned phrases" : "Pin a phrase"}
      >
        <Plus aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popup phrase-manager"
          aria-label="Pinned phrases"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={10}
        >
          {guard.dialog}
          <PhraseManager phrases={phrases} draft={draft} confirm={guard.confirm} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
