import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { spacedText, write } from "./insertText";
import { useHost } from "../host/host";
import { dictationReviews, sameDraft, type Words } from "./dictationReview";
import { moveFile, promptText } from "./promptText";
import { type Conversation, useChatActions } from "./store";
import type { Thread } from "./history";

// Only draw the highlight behind the native text. Selection, wrapping,
// composition and the caret stay in the textarea.
function highlight(text: string) {
  const token =
    /(?:^|\s)(@"(?:[^"\\]|\\.)*"|[$/][\w.:-]+|Thread [\w-]+ \([^\n)]*\)|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)/g;
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(token)) {
    // Each token creates a mark and a text node on every keystroke.
    if (parts.length >= 512) return text;
    const end = match.index + match[0].length;
    const ref = match[1]!;
    parts.push(text.slice(start, end - ref.length), <mark key={end}>{ref}</mark>);
    start = end;
  }
  if (!start) return text;
  parts.push(text.slice(start));
  return parts;
}

export function useEditStart(inputId?: string, inputKey = 0) {
  const replacing = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!inputId) return;
    const input = document.getElementById(inputId) as HTMLTextAreaElement | null;
    if (!input) return;
    // The replacement and the selected text may start with the same characters.
    function capture(this: HTMLTextAreaElement) {
      replacing.current = this.selectionStart;
    }
    input.addEventListener("beforeinput", capture);
    return () => input.removeEventListener("beforeinput", capture);
  }, [inputId, inputKey]);
  return replacing;
}

export function usePromptEditor(thread: Thread, images: Conversation["images"], inputId: string) {
  const { removeImage, setDraft } = useChatActions();
  const host = useHost();
  const { id, draft, draftFiles, draftGeneration } = thread;
  const editor = useMemo(() => promptText(draft, draftFiles, images), [draft, draftFiles, images]);
  const mirror = useRef<HTMLDivElement>(null);
  const caret = useRef<{ id: string; draft: string; at: number; before?: string } | null>(null);
  const previous = useRef({ id, draftGeneration, value: editor.value });
  const restoreSelection = useRef<Parameters<HTMLTextAreaElement["setSelectionRange"]> | undefined>(
    undefined,
  );
  const edited = useRef(false);
  const [history, setHistory] = useState({ key: 0, focused: false });
  const replacing = useEditStart(inputId, history.key);
  const applying = useRef(false);
  const pending = useRef<
    | {
        id: string;
        value: string;
        next: string;
        offset: number;
        data: string;
        original: string;
      }
    | undefined
  >(undefined);
  async function addSpeech(words: Words, expected: Thread, current?: () => boolean) {
    const reviews = dictationReviews(host);
    const review = (error?: string) => reviews.show(id, { phase: "review", words, error });
    const input = document.getElementById(inputId);
    const matches = () =>
      (current?.() ?? true) && sameDraft(host.chats.getState().threads[id], expected);
    if (!matches()) return review();
    reviews.show(id, { phase: "saving" });
    try {
      await host.platform.remote.syncDraft(id);
      if (
        !matches() ||
        !(input instanceof HTMLTextAreaElement) ||
        !input.isConnected ||
        input.dataset.thread !== id ||
        input.value !== editor.value ||
        host.chats.getState().disconnected ||
        expected.draftGeneration === undefined
      )
        return review();
      const offset = input.selectionEnd;
      const { before, data } = spacedText(editor.value, offset, words.text);
      const at = editor.plain(offset);
      const beforeFile = editor.labels.find((label) => label.start === offset)?.id;
      const next = editor.value.slice(0, offset) + data + editor.value.slice(offset);
      pending.current = {
        id,
        value: editor.value,
        next,
        offset,
        data,
        original: spacedText(editor.value, offset, words.original).data,
      };
      await host.platform.remote.request({
        type: "thread",
        threadId: id,
        handoffPosition: expected.handoffPosition,
        action: {
          type: "insertDraftText",
          insertion: { draft, at, before: beforeFile },
          draftGeneration: expected.draftGeneration,
          draftFiles: draftFiles ?? [],
          text: data,
        },
      });
      // A new local edit can mask the server patch while the insertion is in flight.
      const saved = host.chats.getState().threads[id];
      if (saved?.draft !== draft.slice(0, at) + data + draft.slice(at))
        return review("The draft changed. Check it before adding these words.");
      reviews.clear(id);
      return offset + before.length;
    } catch {
      review("Could not confirm the change. Check your draft before trying again.");
    } finally {
      if (pending.current?.id === id) pending.current = undefined;
    }
  }
  // Browser undo knows text only. For whole-prompt edits keep the exact file
  // positions on either side of the edit, never infer files from typed labels.
  const layouts = useRef(
    new Map<string, { draft: string; files: NonNullable<Thread["draftFiles"]> }>(),
  );
  const replacingPrompt = useRef(false);
  const reviewed = useRef<
    | { id: string; before: string; text: string; draft: string; files: Thread["draftFiles"] }
    | undefined
  >(undefined);
  function expectReplacement(text: string) {
    const pending = { id, before: editor.value, text, draft, files: draftFiles };
    reviewed.current = pending;
    return () => {
      if (reviewed.current === pending) reviewed.current = undefined;
    };
  }
  function replace(text: string) {
    const input = document.getElementById(inputId);
    if (!(input instanceof HTMLTextAreaElement) || input.value !== editor.value) return;
    let value = text;
    if (draftFiles?.length) {
      const files = draftFiles.map((file) => ({ ...file, at: moveFile(draft, text, file.at) }));
      value = promptText(text, files, images).value;
      layouts.current.set(editor.value, { draft, files: draftFiles });
      layouts.current.set(value, { draft: text, files });
    }
    replacingPrompt.current = true;
    try {
      write(input, 0, input.value.length, value);
    } finally {
      replacingPrompt.current = false;
    }
  }
  function remember(input: HTMLTextAreaElement) {
    const offset = input.selectionStart;
    const at = editor.plain(offset);
    const before = editor.labels.find((label) => label.start === offset)?.id;
    return (caret.current = { id, draft, at, before });
  }
  useLayoutEffect(() => {
    const input = document.getElementById(inputId) as HTMLTextAreaElement | null;
    const saved = caret.current;
    const changed = previous.current.value !== editor.value;
    if (!input) return;
    const speech = pending.current;
    const replacement = reviewed.current;
    if (
      (speech && (changed || speech.id !== id)) ||
      (replacement && (changed || replacement.id !== id))
    ) {
      pending.current = undefined;
      reviewed.current = undefined;
      // Replay only the edit published by the server. Native insertion records
      // Undo without saving a second, unconditional draft.
      applying.current = true;
      try {
        if (speech?.id === id && input.value === speech.value && editor.value === speech.next) {
          write(input, speech.offset, speech.offset, speech.original);
          if (speech.original !== speech.data)
            write(input, speech.offset, speech.offset + speech.original.length, speech.data);
        } else if (
          replacement?.id === id &&
          replacement.text === draft &&
          replacement.before === input.value
        ) {
          if (replacement.files?.length && draftFiles) {
            layouts.current.set(replacement.before, {
              draft: replacement.draft,
              files: replacement.files,
            });
            layouts.current.set(editor.value, { draft, files: draftFiles });
          }
          write(input, 0, input.value.length, editor.value);
        }
      } finally {
        applying.current = false;
        replacing.current = undefined;
      }
    }
    // Chromium can replay an IME replacement even after assigning .value.
    // Retire the edited textarea, but keep it for typing and local echoes.
    const sameThread = previous.current.id === id;
    const advanced = previous.current.draftGeneration !== draftGeneration;
    if (!sameThread || advanced || input.value !== editor.value) {
      layouts.current.clear();
      replacing.current = undefined;
      if (edited.current) {
        edited.current = false;
        const focused = input === document.activeElement;
        // Send can finish while the next draft already occupies the field.
        if (focused && sameThread && input.value === editor.value)
          restoreSelection.current = [
            input.selectionStart,
            input.selectionEnd,
            input.selectionDirection,
          ];
        setHistory({ key: history.key + 1, focused });
        return;
      }
      input.value = editor.value;
    }
    previous.current = { id, draftGeneration, value: editor.value };
    if (restoreSelection.current) {
      input.setSelectionRange(...restoreSelection.current);
      restoreSelection.current = undefined;
    } else if (
      changed &&
      input === document.activeElement &&
      saved?.id === id &&
      saved.draft === draft
    ) {
      const pos =
        editor.labels.find((l) => l.id === saved.before)?.start ?? editor.displayed(saved.at);
      if (input.selectionStart !== pos || input.selectionEnd !== pos)
        input.setSelectionRange(pos, pos);
    }
    if (mirror.current) mirror.current.scrollTop = input.scrollTop;
  }, [draft, draftGeneration, editor, id, inputId, history.key]);

  // Browsers focus an existing draft at its start. Continue it instead.
  useLayoutEffect(() => {
    const input = document.getElementById(inputId) as HTMLTextAreaElement | null;
    if (!input) return;
    const continuation = inputId === "prompt" && input.value.endsWith("\n\nNext task: ");
    if (continuation && document.activeElement === document.body) input.focus();
    if (input !== document.activeElement) return;
    input.setSelectionRange(input.value.length, input.value.length);
    if (continuation) {
      // The composer measures the new draft after the selection is set.
      const frame = requestAnimationFrame(() => {
        if (input === document.activeElement && input.selectionStart === input.value.length)
          input.scrollTop = input.scrollHeight;
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [id, inputId]);

  function change(input: HTMLTextAreaElement, inputType: string) {
    edited.current = true;
    if (applying.current) return;
    const selectionStart = replacing.current;
    const layout =
      replacingPrompt.current || inputType === "historyUndo" || inputType === "historyRedo"
        ? layouts.current.get(input.value)
        : undefined;
    const next =
      layout &&
      layout.files.length === draftFiles?.length &&
      layout.files.every((f, i) => f.id === draftFiles[i]?.id)
        ? { ...layout, removed: [], caret: input.selectionStart }
        : editor.edit(input.value, input.selectionStart, selectionStart);
    replacing.current = undefined;
    for (const label of next.removed) void removeImage(id, label.id);
    const updated = next.files ? promptText(next.draft, next.files, images) : undefined;
    const at = updated?.plain(next.caret) ?? next.caret;
    setDraft(id, next.draft, next.files, {
      caret: at,
      start: selectionStart === undefined ? undefined : editor.plain(selectionStart),
    });
    // An asynchronous paste can resolve after the user has continued typing.
    // Remember even a plain-text caret until the attachment actually arrives.
    caret.current = {
      id,
      draft: next.draft,
      at,
      before: updated?.labels.find((l) => l.start === next.caret)?.id,
    };
    return {
      draft: next.draft,
      value: updated?.value ?? next.draft,
      selectionStart: next.caret,
      selectionEnd: next.caret,
    };
  }
  function selection(input: HTMLTextAreaElement) {
    if (input.selectionStart === input.selectionEnd) {
      const inside = editor.labels.find(
        (l) => input.selectionStart > l.start && input.selectionStart < l.end,
      );
      if (inside) {
        const at = input.selectionStart === inside.end - 1 ? inside.start : inside.end;
        input.setSelectionRange(at, at);
      }
    }
    remember(input);
    return input;
  }
  const decoration = useMemo(() => {
    const parts: ReactNode[] = [];
    let start = 0;
    for (const label of editor.labels) {
      const action = label.picture ? "Remove image" : "Remove attachment";
      parts.push(
        <span aria-hidden key={label.start}>
          {highlight(editor.value.slice(start, label.start))}
        </span>,
        <mark key={label.id} className="prompt-file">
          <span aria-hidden>[{label.name} </span>
          <button
            type="button"
            title={"Remove " + label.name}
            aria-label={action + ", " + label.name}
            onClick={() => {
              const input = document.getElementById(inputId);
              if (input instanceof HTMLTextAreaElement) {
                input.focus();
                input.setSelectionRange(label.start, label.start);
                caret.current = {
                  id,
                  draft,
                  at: label.at,
                  before: editor.labels.find((next) => next.start === label.end)?.id,
                };
              }
              void removeImage(id, label.id);
            }}
          >
            ×
          </button>
          <span aria-hidden>]</span>
        </mark>,
      );
      start = label.end;
    }
    const last = highlight(editor.value.slice(start));
    if (!parts.length && typeof last === "string") return null;
    return (
      <div dir="auto" ref={mirror} className="prompt-decoration">
        {parts}
        <span aria-hidden>
          {last}
          {editor.value.endsWith("\n") && "\u200b"}
        </span>
      </div>
    );
  }, [editor, id, inputId, draft]);
  return {
    addSpeech,
    history,
    projection: editor,
    expectReplacement,
    replace,
    // Native insertion can skip beforeinput. Keep the replaced range for
    // file reads that finish after the command has been completed.
    complete(input: HTMLTextAreaElement, start: number, end: number, text: string) {
      replacing.current = start;
      try {
        write(input, start, end, text);
      } finally {
        replacing.current = undefined;
      }
    },
    decoration,
    change,
    selection,
    remember,
    unplaced: editor.labels.length
      ? images.filter((image) => !editor.labels.some((l) => l.id === image.id))
      : images,
    scroll(input: HTMLTextAreaElement) {
      if (mirror.current) mirror.current.scrollTop = input.scrollTop;
    },
  };
}
