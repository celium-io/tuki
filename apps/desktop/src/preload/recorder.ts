import { ipcRenderer } from "electron";

// Runs in its own hidden page. The chat page never gets microphone access.
const worklet = `registerProcessor("recorder", class extends AudioWorkletProcessor {
  chunk = new Float32Array(1600);
  length = 0;
  process([[samples]]) {
    if (samples) {
      const rest = samples.subarray(0, 1600 - this.length);
      this.chunk.set(rest, this.length);
      this.length += rest.length;
      if (this.length === 1600) {
        this.port.postMessage(this.chunk);
        this.chunk = new Float32Array(1600);
        this.chunk.set(samples.subarray(rest.length));
        this.length = samples.length - rest.length;
      }
    }
    return true;
  }
})`;

async function record() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      // Speech models expect the voice as recorded. Only lift a quiet microphone.
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: true,
    },
  });
  const context = new AudioContext({ sampleRate: 16000 });
  const url = URL.createObjectURL(new Blob([worklet], { type: "text/javascript" }));
  await context.audioWorklet.addModule(url);
  const recorder = new AudioWorkletNode(context, "recorder", { numberOfOutputs: 0 });
  recorder.port.onmessage = ({ data }: MessageEvent<Float32Array>) =>
    ipcRenderer.send("recorder:audio", data);
  // Unplugging the microphone ends the recording and keeps the words.
  stream.getAudioTracks()[0]!.onended = () => ipcRenderer.send("recorder:ended");
  context.createMediaStreamSource(stream).connect(recorder);
}

// A debugger can run this on the blank page that comes before the real one.
if (isSecureContext) record().catch(() => ipcRenderer.send("recorder:failed"));
