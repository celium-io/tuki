import type { DraftFile } from "@tuki/protocol";
import type { Conversation } from "../model/state";

// Both the textarea and the wire use UTF-16 offsets. Labels exist only in
// the editor. Never parse a filename out of user input to identify a file.
type Label = DraftFile & {
  start: number;
  end: number;
  name: string;
  caption: string;
  remove: string;
};

export function attachmentSize(data: string, bytes?: number) {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const size = bytes ?? Math.floor((data.length * 3) / 4) - padding;
  return size.toLocaleString() + (size === 1 ? " byte" : " bytes");
}

export function promptText(
  draft: string,
  files: DraftFile[] | undefined,
  images: Conversation["images"],
) {
  const labels: Label[] = [];
  let value = "";
  let start = 0;
  for (const file of files?.toSorted((a, b) => a.at - b.at) ?? []) {
    const image = images.find((image) => image.id === file.id);
    if (!image) continue;
    const picture = !image.stored && image.mimeType.startsWith("image/");
    const name = image.name || (picture ? "Pasted image" : image.mimeType);
    value += draft.slice(start, file.at);
    const labelStart = value.length;
    const position = labels.length + 1;
    const size = picture ? "" : attachmentSize(image.data, image.stored?.size);
    // Removing a later file must not shorten a label before the caret.
    const type = image.name ? image.mimeType + " · " : "";
    const caption = picture ? name : `${position}. ${name} · ${type}${size}`;
    const remove = picture
      ? "Remove image, " + name
      : `Remove attachment, ${name}, inline ${position}, ${size}`;
    value += "[" + caption + " ×]";
    labels.push({ ...file, name, caption, remove, start: labelStart, end: value.length });
    start = file.at;
  }
  value += draft.slice(start);
  function plain(offset: number) {
    let at = offset;
    for (const label of labels) at -= Math.max(0, Math.min(offset, label.end) - label.start);
    return at;
  }
  function displayed(at: number) {
    let offset = at;
    for (const label of labels) if (at >= label.at) offset += label.end - label.start;
    return offset;
  }
  function edit(next: string, caret: number, selectionStart?: number) {
    if (!labels.length) return { draft: next, files, removed: [], caret };
    const { start, end, to } = change(value, next, caret, selectionStart);
    const from = plain(start);
    const until = plain(end);
    const inserted = next.slice(start, to);
    const removed = labels.filter((l) => l.start < end && l.end > start && end > start);
    const kept = files?.filter((f) => !removed.some((r) => r.id === f.id));
    const moved = kept?.map((file) => {
      const label = labels.find((l) => l.id === file.id);
      return label && label.start >= end
        ? { ...file, at: file.at + inserted.length - (until - from) }
        : file;
    });
    const inside = labels.find((l) => l.start < start && start < l.end);
    const corrected = inside ? (end === start ? inside.end : inside.start) : start;
    return {
      draft: draft.slice(0, from) + inserted + draft.slice(until),
      files: moved,
      removed,
      caret: corrected + inserted.length,
    };
  }
  return { labels, value, plain, displayed, edit };
}

function change(old: string, next: string, caret?: number, selectionStart?: number) {
  let start = 0;
  let end = old.length;
  let to = next.length;
  const limit = Math.min(selectionStart ?? end, caret ?? next.length);
  while (start < limit && old[start] === next[start]) start++;
  while (end > start && to > (caret ?? start) && old[end - 1] === next[to - 1]) {
    end--;
    to--;
  }
  return { start, end, to };
}

// A file read or a peer's attachment can arrive after a local text edit.
export function moveFile(
  old: string,
  next: string,
  at: number,
  edit?: { caret: number; start?: number },
) {
  const { start, end, to } = change(old, next, edit?.caret, edit?.start);
  const offset = at <= start ? at : Math.max(to, at + to - end);
  // An emoji replacement can have the same trailing surrogate.
  return /[\uDC00-\uDFFF]/.test(next[offset] ?? "") ? offset + 1 : offset;
}
