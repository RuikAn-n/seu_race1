import { median } from '../lib/math.js';

/**
 * Detects the ictus (the bottom of a conducting stroke) from the vertical
 * wrist trajectory, and estimates tempo from inter-onset intervals.
 *
 * Image y grows downwards, so an ictus is a local *maximum* of y: the wrist
 * was moving down and turns back up. A turn only counts when the stroke that
 * led into it covered at least `minAmplitude` (normalized image units) and
 * enough time has passed since the previous ictus. This rejects jitter and
 * small corrective movements without needing a filter that adds latency.
 *
 * The estimated BPM is the median of the last few intervals, which is robust
 * against a single missed or doubled beat.
 */
export const createBeatDetector = ({
  minAmplitude = 0.04,
  minIntervalMs = 240,
  maxIntervalMs = 2000,
  historySize = 4,
} = {}) => {
  let previousY = null;
  let direction = 0; // +1 moving down, -1 moving up
  let strokeTop = null; // min y since the last upward turn
  let strokeBottom = null; // max y seen in the current downward stroke
  let strokeBottomTime = 0;
  let lastIctusTime = null;
  let intervals = [];

  const reset = () => {
    previousY = null;
    direction = 0;
    strokeTop = null;
    strokeBottom = null;
    lastIctusTime = null;
    intervals = [];
  };

  /**
   * @param {number|null} y wrist y in [0,1], or null when the hand is absent
   * @param {number} time ms
   * @returns {{ ictus: boolean, bpm: number|null, intervalMs: number|null }}
   */
  const update = (y, time) => {
    const result = { ictus: false, bpm: null, intervalMs: null };

    if (y == null) {
      reset();
      return result;
    }

    if (previousY == null) {
      previousY = y;
      strokeTop = y;
      return estimate(result);
    }

    const dy = y - previousY;
    previousY = y;

    if (dy > 0) {
      if (direction !== 1) {
        direction = 1;
        strokeBottom = y;
        strokeBottomTime = time;
      }
      if (y >= strokeBottom) {
        strokeBottom = y;
        strokeBottomTime = time;
      }
    } else if (dy < 0) {
      if (direction === 1 && strokeBottom != null && strokeTop != null) {
        const amplitude = strokeBottom - strokeTop;
        const sinceLast = lastIctusTime == null ? Infinity : strokeBottomTime - lastIctusTime;
        if (amplitude >= minAmplitude && sinceLast >= minIntervalMs) {
          if (lastIctusTime != null && sinceLast <= maxIntervalMs) {
            intervals.push(sinceLast);
            if (intervals.length > historySize) intervals.shift();
          } else {
            intervals = [];
          }
          lastIctusTime = strokeBottomTime;
          result.ictus = true;
          // Start measuring the next stroke's top from this rebound. On an
          // invalid turn (jitter) the previous top is kept on purpose.
          strokeTop = y;
        }
      }
      direction = -1;
      if (strokeTop == null || y < strokeTop) strokeTop = y;
    }

    if (lastIctusTime != null && time - lastIctusTime > maxIntervalMs) intervals = [];
    return estimate(result);
  };

  const estimate = (result) => {
    if (intervals.length >= 2) {
      const intervalMs = median(intervals);
      result.intervalMs = intervalMs;
      result.bpm = 60000 / intervalMs;
    }
    return result;
  };

  return { update, reset };
};
