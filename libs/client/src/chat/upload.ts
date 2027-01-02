import type { PromptImage, ThreadAction } from "@tuki/protocol";

const chunkSize = 1024 * 1024;
export function attachmentLimit(mib = 512) {
  return { bytes: mib * chunkSize, label: mib === 2048 ? "2 GiB" : mib + " MiB" };
}
export const inlineLimit = 9 * chunkSize;
export class PastedText extends File {
  constructor(text: string) {
    super([text], "Pasted text.txt", { type: "text/plain" });
  }
}

const nativeMedia = (file: File) =>
  /^(image\/(png|jpeg|gif|webp)|video\/(mp4|webm)|audio\/(mpeg|wav|webm|ogg|mp4))$/.test(file.type);

function readAttachment(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const url = reader.result;
      if (typeof url === "string") resolve(url.slice(url.indexOf(",") + 1));
      else reject(new Error("Could not read the attachment. Choose the file again."));
    };
    reader.readAsDataURL(file);
  });
}

// Reading a data URL for each slice can retain native strings for the whole
// transfer. Encode one buffer at a time and keep the old small-file reader.
async function readChunk(file: File, offset: number, end: number) {
  if (file.size <= chunkSize) return readAttachment(file);
  try {
    const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    if ("toBase64" in bytes && typeof bytes.toBase64 === "function")
      return bytes.toBase64() as string;
    // Older WebViews have a small argument limit for fromCharCode.
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
  } catch {
    throw new Error("Could not read the attachment. Choose the file again.");
  }
}

// Cancel can arrive while the host's chunk reply is missing. Queue cleanup
// immediately on the same ordered socket, even if that reply never arrives.
async function waitForChunk(reply: Promise<unknown>, signal: AbortSignal) {
  let cancel!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
  });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await Promise.race([reply, aborted]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

// A single acknowledged chunk in flight bounds both memory and queued socket
// writes. A new attempt gets a fresh handle, never a replayed final action.
export async function uploadFiles(
  files: File[],
  send: (
    action: Extract<ThreadAction, { type: "uploadChunk" | "cancelUpload" }>,
  ) => Promise<unknown>,
  finish: (images: PromptImage[]) => Promise<boolean>,
  progress: (file: File, percent: number) => void,
  signal: AbortSignal,
  inlineBytes: number,
  requestId?: string,
) {
  const handles: string[] = [];
  const images: PromptImage[] = [];
  let committed = false;
  try {
    for (const file of files) {
      signal.throwIfAborted();
      const name = file.name.split(/[\\/]/).at(-1)?.trim() || "attachment";
      if (
        !requestId &&
        (nativeMedia(file) || file instanceof PastedText) &&
        file.size <= inlineBytes
      ) {
        inlineBytes -= file.size;
        images.push({ name, mimeType: file.type, data: await readAttachment(file) });
        progress(file, 100);
        continue;
      }
      const uploadId = crypto.randomUUID();
      handles.push(uploadId);
      for (let offset = 0; offset < file.size || offset === 0; offset += chunkSize) {
        signal.throwIfAborted();
        const end = Math.min(file.size, offset + chunkSize);
        const data = await readChunk(file, offset, end);
        signal.throwIfAborted();
        await waitForChunk(
          send({
            type: "uploadChunk",
            uploadId,
            name,
            size: file.size,
            offset,
            data,
            requestId,
          }),
          signal,
        );
        progress(file, file.size ? Math.floor((end / file.size) * 100) : 100);
      }
      images.push({
        name,
        mimeType: file.type || "application/octet-stream",
        data: "",
        stored: { id: uploadId, size: file.size },
      });
    }
    signal.throwIfAborted();
    committed = await finish(images);
    return committed;
  } finally {
    if (!committed)
      for (const uploadId of handles) void send({ type: "cancelUpload", uploadId }).catch(() => {});
  }
}
