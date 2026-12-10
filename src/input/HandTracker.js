import { createLandmarker, serializeResult } from './createLandmarker.js';

export const MAX_GESTURE_RECORDING_MS = 60_000;
const MAX_GESTURE_FRAMES = 1800;

const handSide = (label, swap) => {
  const isLeft = label.toLowerCase().includes('left');
  return isLeft !== swap ? 'left' : 'right';
};

/**
 * Pumps video frames into hand-landmark inference and reports normalized
 * results: { timestamp, hands: [{ side, landmarks }], inferenceMs, backend }.
 *
 * Inference runs in a Web Worker so the main thread (UI, transport and the
 * future note scheduler) is not blocked for tens of milliseconds per frame.
 * If the worker cannot start, it falls back to main-thread inference.
 *
 * Frames are pulled with requestVideoFrameCallback when available (one call
 * per decoded camera frame) and dropped while a previous frame is still in
 * flight, so latency never accumulates.
 */
export class HandTracker {
  constructor(config) {
    this.config = config;
    this.worker = null;
    this.landmarker = null;
    this.backend = null;
    this.video = null;
    this.onResult = null;
    this.running = false;
    this.inFlight = null;
    this.lastTimestamp = -1;
    this.frameHandle = 0;
    this.recording = null;
    this.recordingStartedAt = 0;
    this.onRecordingLimit = null;
  }

  /** Load the model. Resolves to the backend in use: 'worker' | 'main-thread'. */
  async init(signal) {
    signal.throwIfAborted();
    if (this.backend) return this.backend;
    try {
      await this.initWorker(signal);
      signal.throwIfAborted();
      this.backend = 'worker';
    } catch (error) {
      signal.throwIfAborted();
      console.warn('[HandTracker] worker unavailable, using main thread:', error);
      const landmarker = await createLandmarker(this.config);
      if (signal.aborted) {
        landmarker.close();
        signal.throwIfAborted();
      }
      this.landmarker = landmarker;
      this.backend = 'main-thread';
    }
    return this.backend;
  }

  initWorker(signal) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./handTracker.worker.js', import.meta.url), { type: 'module' });
      this.worker = worker;
      const fail = (error) => {
        signal.removeEventListener('abort', cancel);
        worker.terminate();
        if (this.worker === worker) this.worker = null;
        reject(error instanceof Error ? error : new Error(error?.message || 'worker error'));
      };
      const cancel = () => fail(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      worker.onerror = fail;
      worker.onmessage = ({ data }) => {
        if (data.type === 'ready') {
          signal.removeEventListener('abort', cancel);
          worker.onerror = (event) => console.error('[HandTracker] worker error', event);
          worker.onmessage = ({ data: message }) => this.handleWorkerMessage(message);
          resolve();
        } else if (data.type === 'error') {
          fail(new Error(data.message));
        }
      };
      try {
        worker.postMessage({ type: 'init', config: this.config });
      } catch (error) {
        fail(error);
      }
    });
  }

  handleWorkerMessage(message) {
    if (message.timestamp !== this.inFlight) return;
    this.inFlight = null;
    if (message.type === 'result') {
      this.emit(message, message.inferenceMs);
    } else if (message.type === 'frame-error') {
      console.warn('[HandTracker] frame failed:', message.message);
    }
  }

  start(video, onResult) {
    this.stop();
    this.video = video;
    this.onResult = onResult;
    this.running = true;
    this.scheduleNext();
  }

  stop() {
    this.running = false;
    this.cancelNext();
    this.inFlight = null;
    this.video = null;
    this.onResult = null;
  }

  dispose() {
    this.stop();
    this.stopRecording();
    this.worker?.terminate();
    this.worker = null;
    this.landmarker?.close();
    this.landmarker = null;
    this.backend = null;
  }

  scheduleNext() {
    if (!this.running) return;
    const video = this.video;
    if (video?.requestVideoFrameCallback) {
      this.frameHandle = { video: true, id: video.requestVideoFrameCallback(() => this.pump()) };
    } else {
      this.frameHandle = { video: false, id: requestAnimationFrame(() => this.pump()) };
    }
  }

  cancelNext() {
    if (!this.frameHandle) return;
    if (this.frameHandle.video) this.video?.cancelVideoFrameCallback?.(this.frameHandle.id);
    else cancelAnimationFrame(this.frameHandle.id);
    this.frameHandle = 0;
  }

  async pump() {
    this.frameHandle = 0;
    if (!this.running) return;
    const video = this.video;

    if (this.inFlight == null && video && video.readyState >= 2 && video.videoWidth) {
      // MediaPipe requires strictly increasing timestamps in VIDEO mode.
      const timestamp = Math.max(performance.now(), this.lastTimestamp + 0.001);
      this.lastTimestamp = timestamp;

      if (this.backend === 'worker') {
        this.inFlight = timestamp;
        try {
          const bitmap = await createImageBitmap(video);
          // A capture may finish after this camera has been closed or reopened.
          if (this.inFlight !== timestamp) {
            bitmap.close();
            return;
          }
          this.worker.postMessage({ type: 'frame', bitmap, timestamp }, [bitmap]);
        } catch (error) {
          if (this.inFlight !== timestamp) return;
          this.inFlight = null;
          console.warn('[HandTracker] could not capture frame:', error);
        }
      } else if (this.landmarker) {
        const started = performance.now();
        const result = serializeResult(this.landmarker.detectForVideo(video, timestamp));
        this.emit({ timestamp, ...result }, performance.now() - started);
      }
    }

    this.scheduleNext();
  }

  emit({ timestamp, landmarks, handedness }, inferenceMs) {
    if (!this.running || !this.onResult) return;
    const hands = landmarks.map((points, index) => ({
      landmarks: points,
      side: handSide(handedness[index] ?? '', this.config.swapHandedness),
    }));
    const frame = { timestamp, hands, inferenceMs, backend: this.backend };
    const frames = this.recording;
    if (frames && timestamp >= this.recordingStartedAt && frames.length < MAX_GESTURE_FRAMES) {
      const withinLimit = timestamp < this.recordingStartedAt + MAX_GESTURE_RECORDING_MS;
      if (withinLimit) frames.push({ timestamp, hands });
      if (!withinLimit || frames.length === MAX_GESTURE_FRAMES) this.onRecordingLimit?.();
    }
    this.onResult(frame);
  }

  /** Debug: capture normalized frames for offline replay in unit tests. */
  startRecording(onLimit = null) {
    this.recording = [];
    this.recordingStartedAt = performance.now();
    this.onRecordingLimit = onLimit;
  }

  stopRecording() {
    const frames = this.recording ?? [];
    this.recording = null;
    this.onRecordingLimit = null;
    return frames;
  }
}
