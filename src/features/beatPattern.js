import { clamp, median } from '../lib/math.js';

/**
 * Follows a conductor's beat pattern from the 2D path of the beating hand.
 *
 * A conductor does not wave faster to go faster: the hand travels a fixed
 * figure and touches an imaginary plane once per beat (the ictus). In 4/4 the
 * figure is  1 = long fall in the centre, 2 = across the body, 3 = out to the
 * side, 4 = back in and up, with the big preparatory lift before 1.
 *
 * Three things are read from that path:
 *
 *   pulse    every ictus, whichever beat it is. Tempo is the interval between
 *            them, so the speed of the hand itself never matters.
 *   place    which beat of the bar an ictus is. The downbeat is the one with
 *            the longest fall into it; from there beats are counted, and the
 *            sideways direction of each stroke confirms or rejects the count.
 *   size     how tall the figure is, which is how a conductor asks for volume.
 *
 * An ictus is found in two ways, because not everybody bounces every beat:
 *   bounce   the hand was falling and turns upward (the usual case)
 *   sweep    a flat sideways stroke reverses direction (legato beats 2 and 3)
 *
 * Coordinates are in the conductor's own frame: x grows towards their right,
 * y grows downwards, both normalised to the camera image.
 */

/** Turning points of one coordinate, ignoring wobble smaller than `hysteresis`. */
const createAxis = (hysteresis) => {
  let direction = 0;
  let extreme = null;
  let extremeTime = 0;
  let lastTurn = null;

  const reset = () => {
    direction = 0;
    extreme = null;
    lastTurn = null;
  };

  /** @returns {null | { kind: 'max'|'min', value: number, time: number, travel: number }} */
  const update = (value, time) => {
    if (extreme == null) {
      extreme = value;
      extremeTime = time;
      lastTurn = value;
      return null;
    }
    if (direction === 0) {
      if (Math.abs(value - extreme) >= hysteresis) {
        direction = Math.sign(value - extreme);
        extreme = value;
        extremeTime = time;
      }
      return null;
    }
    if ((value - extreme) * direction >= 0) {
      extreme = value;
      extremeTime = time;
      return null;
    }
    if ((extreme - value) * direction < hysteresis) return null;

    const turn = {
      kind: direction > 0 ? 'max' : 'min',
      value: extreme,
      time: extremeTime,
      travel: Math.abs(extreme - lastTurn),
    };
    lastTurn = extreme;
    direction = -direction;
    extreme = value;
    extremeTime = time;
    return turn;
  };

  return { update, reset };
};

export const createBeatPatternTracker = ({
  beatsPerBar = 4,
  minDrop = 0.024,
  minSweep = 0.07,
  hysteresis = 0.007,
  minIntervalMs = 220,
  maxIntervalMs = 2000,
  historySize = 4,
} = {}) => {
  const vertical = createAxis(hysteresis);
  const horizontal = createAxis(hysteresis);

  let history = []; // accepted ictus records, newest last
  let intervals = [];
  let top = null; // highest point (smallest y) since the last ictus
  let sweepLow = null; // y range covered by the current sideways stroke
  let sweepHigh = null;
  let count = null; // beat of the bar the last ictus was, 1-based
  let confidence = 0;

  const reset = () => {
    vertical.reset();
    horizontal.reset();
    history = [];
    intervals = [];
    top = null;
    sweepLow = null;
    sweepHigh = null;
    count = null;
    confidence = 0;
  };

  const period = () => {
    if (intervals.length < 2) return null;
    const [a, b] = intervals.slice(-2);
    // Two beats that agree are believed at once, so an accelerando is followed
    // within a beat; otherwise the median shrugs off one missed or doubled beat.
    if (Math.abs(a - b) / Math.max(a, b) < 0.18) return (a + b) / 2;
    return median(intervals);
  };

  /** Decide which beat of the bar this ictus is. */
  const place = (record) => {
    const earlier = history.slice(-(beatsPerBar - 1));
    if (earlier.length < 2) return;

    const usual = median(earlier.map(({ drop }) => drop));
    const ratio = record.drop / Math.max(usual, 1e-3);
    const xs = [...history.slice(-(2 * beatsPerBar - 1)), record].map(({ x }) => x);
    const width = Math.max(0.05, Math.max(...xs) - Math.min(...xs));
    const sideways = record.dx / width;
    const tallest = earlier.every(({ drop }) => drop < record.drop);

    const predicted = count == null ? null : (count % beatsPerBar) + 1;
    const looksLikeDownbeat = tallest && ratio >= 1.3;

    if (looksLikeDownbeat && (predicted == null || predicted === 1 || ratio >= 1.6 || confidence < 0.5)) {
      if (predicted != null && predicted !== 1) confidence *= 0.5;
      count = 1;
    } else if (predicted != null) {
      count = predicted;
    } else {
      return;
    }

    // Does the shape of this stroke fit the beat it was counted as?
    const fits = beatsPerBar !== 4
      ? (count === 1) === (ratio >= 1.15)
      : {
        1: ratio >= 1.15,
        2: sideways < -0.12,
        3: sideways > 0.25,
        4: ratio < 1.15 && sideways < 0.3,
      }[count];
    confidence += ((fits ? 1 : 0) - confidence) * 0.3;
    // Lost the thread: wait for the next clear downbeat instead of guessing.
    if (confidence < 0.2 && history.length > 2 * beatsPerBar) count = null;
  };

  const accept = (time, x, y) => {
    const previous = history.at(-1);
    const interval = previous ? time - previous.time : null;
    const refractory = Math.max(minIntervalMs, (period() ?? 0) * 0.45);
    if (interval != null && interval < refractory) return false;

    const record = { time, x, y, drop: Math.max(0, y - (top ?? y)), dx: previous ? x - previous.x : 0 };
    if (interval != null && interval <= maxIntervalMs) {
      intervals.push(interval);
      if (intervals.length > historySize) intervals.shift();
      place(record);
    } else {
      intervals = [];
      count = null;
      confidence = 0;
      history = [];
    }
    history.push(record);
    if (history.length > 4 * beatsPerBar) history.shift();
    top = y;
    return true;
  };

  const report = (ictus, time) => {
    const beatPeriod = period();
    const drops = history.slice(-beatsPerBar).map(({ drop }) => drop);
    return {
      ictus,
      ictusTime: ictus ? history.at(-1).time : null,
      bpm: beatPeriod ? 60000 / beatPeriod : null,
      intervalMs: beatPeriod,
      beatInBar: beatPeriod && count != null && confidence >= 0.35 ? count : null,
      confidence,
      size: beatPeriod && drops.length ? clamp((Math.max(...drops) - 0.06) / 0.3, 0, 1) : null,
      sinceIctusMs: history.length ? time - history.at(-1).time : null,
    };
  };

  /**
   * @param {{ x: number, y: number } | null} point hand position, or null when absent
   * @param {number} time ms
   */
  const update = (point, time) => {
    if (!point) {
      reset();
      return report(false, time);
    }
    const { x, y } = point;
    if (top == null || y < top) top = y;
    sweepLow = sweepLow == null ? y : Math.min(sweepLow, y);
    sweepHigh = sweepHigh == null ? y : Math.max(sweepHigh, y);

    let ictus = false;

    const bottom = vertical.update(y, time);
    if (bottom?.kind === 'max' && bottom.value - top >= minDrop) {
      ictus = accept(bottom.time, x, bottom.value);
    }

    const side = horizontal.update(x, time);
    if (side) {
      const flat = sweepHigh - sweepLow <= side.travel * 0.45;
      if (!ictus && flat && side.travel >= minSweep) ictus = accept(side.time, side.value, y);
      sweepLow = y;
      sweepHigh = y;
    }

    // The conductor stopped beating: forget the tempo, keep nothing stale.
    if (history.length && time - history.at(-1).time > maxIntervalMs) {
      intervals = [];
      count = null;
      confidence = 0;
      history = history.slice(-1);
    }
    return report(ictus, time);
  };

  return { update, reset };
};
