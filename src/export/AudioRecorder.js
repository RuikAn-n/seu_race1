/**
 * Records what an AudioNode plays, sample for sample, through an AudioWorklet
 * tap: the audio loops exactly as heard, with every tempo change and every
 * track the conductor brought in or cut. Stop it to get Float32 channels for
 * export/wav.js.
 */

const PROCESSOR = `
class PerformanceRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = new Float32Array(8192);
    this.right = new Float32Array(8192);
    this.fill = 0;
    this.active = true;
    this.port.onmessage = ({ data }) => {
      if (data !== 'stop') return;
      this.post();
      this.active = false;
      this.port.postMessage('stopped');
    };
  }
  post() {
    if (!this.fill) return;
    this.port.postMessage([this.left.slice(0, this.fill), this.right.slice(0, this.fill)]);
    this.fill = 0;
  }
  process(inputs) {
    if (!this.active) return false;
    const input = inputs[0];
    const frames = input && input.length ? input[0].length : 128;
    if (this.fill + frames > this.left.length) this.post();
    if (input && input.length) {
      this.left.set(input[0], this.fill);
      this.right.set(input[1] || input[0], this.fill);
    } else {
      // Nothing connected for a moment: silence, so the take keeps its length.
      this.left.fill(0, this.fill, this.fill + frames);
      this.right.fill(0, this.fill, this.fill + frames);
    }
    this.fill += frames;
    return true;
  }
}
registerProcessor('performance-recorder', PerformanceRecorder);
`;

const modules = new WeakMap();

/**
 * Start recording `source`. Resolves to { seconds, stop() }; stop() resolves
 * to { sampleRate, channels: [left, right] }. Recording ends by itself after
 * `maxSeconds` (onLimit is called), so a forgotten take cannot fill memory.
 */
export const startAudioRecording = async (source, { maxSeconds = 300, onLimit } = {}) => {
  const { context } = source;
  if (!modules.has(context)) {
    const url = URL.createObjectURL(new Blob([PROCESSOR], { type: 'text/javascript' }));
    modules.set(context, context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url)));
  }
  await modules.get(context);

  const node = new AudioWorkletNode(context, 'performance-recorder', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
  });
  const chunks = [];
  const limit = Math.round(maxSeconds * context.sampleRate);
  let frames = 0;
  let resolveStopped;
  const stopped = new Promise((resolve) => { resolveStopped = resolve; });

  node.port.onmessage = ({ data }) => {
    if (data === 'stopped') {
      resolveStopped();
      return;
    }
    if (frames >= limit) return;
    chunks.push(data);
    frames += data[0].length;
    if (frames >= limit) onLimit?.();
  };
  source.connect(node);
  // The node outputs silence; being connected keeps the browser running it.
  node.connect(context.destination);

  return {
    get seconds() {
      return Math.min(frames, limit) / context.sampleRate;
    },
    async stop() {
      node.port.postMessage('stop');
      await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 1000))]);
      try {
        source.disconnect(node);
      } catch {
        // already disconnected
      }
      node.disconnect();
      const total = Math.min(frames, limit);
      const channels = [new Float32Array(total), new Float32Array(total)];
      let at = 0;
      for (const [left, right] of chunks) {
        const n = Math.min(left.length, total - at);
        if (n <= 0) break;
        channels[0].set(left.subarray(0, n), at);
        channels[1].set(right.subarray(0, n), at);
        at += n;
      }
      return { sampleRate: context.sampleRate, channels };
    },
  };
};
