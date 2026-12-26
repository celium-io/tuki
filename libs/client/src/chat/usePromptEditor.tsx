import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { promptText } from "./promptText";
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

export function useEditStart(inputId?: string) {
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
  }, [inputId]);
  return replacing;
}

export function usePromptEditor(thread: Thread, images: Conversation["images"], inputId: string) {
  const { removeImage, setDraft } = useChatActions();
  const { id, draft, draftFiles } = thread;
  const editor = useMemo(() => promptText(draft, draftFiles, images), [draft, draftFiles, images]);
  const mirror = useRef<HTMLDivElement>(null);
  const caret = useRef<{ id: string; draft: string; at: number; before?: string } | null>(null);
  const previous = useRef(editor);
  const replacing = useEditStart(inputId);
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
    previous.current = editor;
    if (!input) return;
    if (changed && input === document.activeElement && saved?.id === id && saved.draft === draft) {
      const pos =
        editor.labels.find((l) => l.id === saved.before)?.start ?? editor.displayed(saved.at);
      if (input.selectionStart !== pos || input.selectionEnd !== pos)
        input.setSelectionRange(pos, pos);
    }
    if (mirror.current) mirror.current.scrollTop = input.scrollTop;
  }, [draft, editor, id, inputId]);

  // Browsers focus an existing draft at its start. Continue it instead.
  useLayoutEffect(() => {
    const input = document.getElementById(inputId) as HTMLTextAreaElement | null;
    if (input && input === document.activeElement)
      input.setSelectionRange(input.value.length, input.value.length);
  }, [id, inputId]);

  function change(input: HTMLTextAreaElement) {
    const selectionStart = replacing.current;
    const next = editor.edit(input.value, input.selectionStart, selectionStart);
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
    projection: editor,
    value: editor.value,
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
