import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

/**
 * Shared by the worker and the main-thread fallback so both paths run the
 * exact same model configuration.
 */
export const createLandmarker = async (config, { useModule = false } = {}) => {
  // Absolute URL on purpose: in module mode MediaPipe loads its WASM glue via
  // a runtime `import()`. Vite's dev server rewrites root-relative dynamic
  // imports to `?import` and then refuses to serve /public files that way;
  // fully-qualified URLs are left alone (and behave identically in builds).
  const wasmBase = new URL(config.wasmPath, self.location.href).href;
  const vision = await FilesetResolver.forVisionTasks(wasmBase, useModule);
  const create = (delegate) => HandLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: config.modelPath,
      delegate,
    },
    runningMode: 'VIDEO',
    numHands: config.numHands,
    minHandDetectionConfidence: config.minHandDetectionConfidence,
    minHandPresenceConfidence: config.minHandPresenceConfidence,
    minTrackingConfidence: config.minTrackingConfidence,
  });
  if (config.delegate !== 'GPU') return create('CPU');
  try {
    return await create('GPU');
  } catch (error) {
    console.warn('[HandTracker] GPU delegate unavailable, using CPU:', error);
    return create('CPU');
  }
};

/** Strip a MediaPipe result down to structured-clone-friendly plain data. */
export const serializeResult = (result) => ({
  landmarks: (result.landmarks || []).map((hand) => hand.map(({ x, y, z }) => ({ x, y, z }))),
  handedness: (result.handedness || []).map((categories) => categories?.[0]?.categoryName ?? ''),
});
