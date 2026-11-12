import { createLandmarker, serializeResult } from './createLandmarker.js';

/**
 * Runs MediaPipe hand landmark inference off the main thread.
 *
 * Protocol:
 *   in : { type: 'init', config }
 *        { type: 'frame', bitmap: ImageBitmap, timestamp: number }
 *   out: { type: 'ready' } | { type: 'error', message }       (init)
 *        { type: 'result', timestamp, landmarks, handedness, inferenceMs }
 *        { type: 'frame-error', timestamp, message }
 */

let landmarker = null;

self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    try {
      landmarker = await createLandmarker(data.config, { useModule: true });
      self.postMessage({ type: 'ready' });
    } catch (error) {
      self.postMessage({ type: 'error', message: error?.message || String(error) });
    }
    return;
  }

  if (data.type === 'frame') {
    const { bitmap, timestamp } = data;
    try {
      if (!landmarker) throw new Error('landmarker not ready');
      const started = performance.now();
      const result = landmarker.detectForVideo(bitmap, timestamp);
      self.postMessage({
        type: 'result',
        timestamp,
        inferenceMs: performance.now() - started,
        ...serializeResult(result),
      });
    } catch (error) {
      self.postMessage({ type: 'frame-error', timestamp, message: error?.message || String(error) });
    } finally {
      bitmap.close();
    }
  }
};
