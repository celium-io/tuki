// Dictation and pinned phrases both add text to a draft in progress.
export function insertText(inputId: string, text: string) {
  const input = document.getElementById(inputId);
  if (!(input instanceof HTMLTextAreaElement)) return;
  // Use the current caret and keep anything typed so far, including file markers.
  const offset = input.selectionEnd;
  const before = /\S$/.test(input.value.slice(0, offset)) ? " " : "";
  const after = /^\S/.test(input.value.slice(offset)) ? " " : "";
  const data = before + text + after;
  write(input, offset, offset, data);
  return offset + before.length;
}

// Swap text inserted earlier, unless it was edited since.
export function replaceText(inputId: string, at: number, from: string, to: string) {
  const input = document.getElementById(inputId);
  if (!(input instanceof HTMLTextAreaElement)) return;
  if (input.value.startsWith(from, at)) write(input, at, at + from.length, to);
}

export function write(input: HTMLTextAreaElement, start: number, end: number, data: string) {
  input.focus({ preventScroll: true });
  input.setSelectionRange(start, end);
  // Native insertion preserves the textarea's undo history and emits input.
  if (document.execCommand?.("insertText", false, data)) return;
  input.setRangeText(data, start, end, "end");
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data }));
}
