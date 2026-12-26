import { join, peak, quiet, sampleRate } from "./audio.ts";

// The models read a whole recording at once. Show words early by reading the latest speech
// again and again. The final text still comes from the full recording.
export function livePreview(
  read: (samples: Float32Array) => Promise<string> | undefined,
  show: (text: string) => void,
) {
  let settled = "";
  let chunks: Float32Array[] = [];
  let unread = 0;
  let reading = false;

  async function update() {
    const count = chunks.length;
    const samples = join(chunks);
    const text = read(samples);
    unread = 0;
    if (!text) return;
    reading = true;
    const heard = await text.catch(() => undefined);
    reading = false;
    const next = [settled, heard?.trim()].filter(Boolean).join(" ");
    if (next !== settled) show(next);
    // Models guess badly without the words around a sound. Keep a few sentences together,
    // then settle them at a pause. Never let them grow so long that reading falls behind,
    // even when it keeps failing.
    const seconds = samples.length / sampleRate;
    const pause = peak(samples.subarray(-0.6 * sampleRate)) < Math.max(quiet, peak(samples) / 20);
    if (seconds > 25 || (seconds > 8 && pause && heard !== undefined)) {
      settled = next;
      chunks = chunks.slice(count);
    }
  }
  return (chunk: Float32Array) => {
    chunks.push(chunk);
    unread += chunk.length;
    // Keep a little of the silence before the first word.
    if (!chunks.some((heard) => peak(heard) >= quiet)) chunks = chunks.slice(-3);
    else if (!reading && unread >= 0.8 * sampleRate) void update();
  };
}
