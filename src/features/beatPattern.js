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
 * A camera is not a clean sensor, so nothing here trusts a single frame:
 *   - the path is smoothed over a few tens of milliseconds before it is read
 *   - every threshold is relative to the size of the hand in the picture, so
 *     standing nearer or farther does not change what counts as a beat
 *   - a hand that vanishes for a few frames is waited for, not forgotten
 *   - found turns are only candidates. A beat clock locks onto their spacing
 *     and then decides: a candidate near the expected beat corrects the clock,
 *     a stray one between beats is ignored, and a beat the camera missed is
 *     counted anyway. Only a run of candidates that agree with each other at
 *     a new spacing makes the clock change its mind about the tempo.
 *
 * Coordinates are in the conductor's own frame: x grows towards their right,
 * y grows downwards, both normalised to the camera image.
 */

/** Longer than any frame interval of a working camera: the hand was not seen. */
const HOLE_MS = 110;

/** Turning points of one coordinate, ignoring wobble smaller than `hysteresis`. */
const createAxis = (hysteresis) => {
  let direction = 0;
  let extreme = null;
  let extremeTime = 0;
  let afterExtreme = 0; // time of the first sample past the extreme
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
      afterExtreme = 0;
      return null;
    }
    if (!afterExtreme) afterExtreme = time;
    if ((extreme - value) * direction < hysteresis) return null;

    const turn = {
      kind: direction > 0 ? 'max' : 'min',
      value: extreme,
      // A fast hand blurs and goes unseen just when it turns. If the farthest
      // point seen is followed by a hole, the turn itself was inside the hole.
      time: extremeTime + (afterExtreme - extremeTime > HOLE_MS ? Math.min((afterExtreme - extremeTime) / 2, 90) : 0),
      travel: Math.abs(extreme - lastTurn),
    };
    lastTurn = extreme;
    direction = -direction;
    extreme = value;
    extremeTime = time;
    return turn;
  };

  return { update, reset, hysteresis };
};

/**
 * Tempo from the rhythm of the whole movement rather than from single turns.
 *
 * Not every conductor's figure has one clean bounce per beat, and a webcam
 * loses a fast hand for a third of a second at a time, so the turns alone can
 * be too few and too uneven to count. The movement as a whole still repeats:
 * the path of the last few seconds, laid over itself shifted by one cycle,
 * matches. That shift is found by autocorrelation and is steady even when half
 * the frames are missing.
 *
 * A cycle is one, two or four beats (a bounce per beat, a down-up, or a whole
 * bar). Which one is settled by the tempi the band can play: the reading that
 * falls in range, and if two do, the one nearer to where the tempo already is.
 */
const createCycleMeter = ({
  windowMs = 5000,
  shortWindowMs = 3200,
  stepMs = 50,
  minLagMs = 350,
  maxLagMs = 2800,
  bridgeMs = 900,
  everyMs = 200,
  minBpm = 58,
  maxBpm = 165,
  referenceBpm = 90,
  minCorrelation = 0.45,
  /** Movement smaller than this (RMS, in hand lengths) is not beating. */
  minMovementHands = 0.3,
} = {}) => {
  let points = [];
  let lastRun = -Infinity;
  let beatsPerCycle = null;
  let bpm = null;

  const reset = () => {
    points = [];
    lastRun = -Infinity;
    beatsPerCycle = null;
    bpm = null;
  };

  /** The path on an even time grid; null where the hand was unseen for too long. */
  const resample = (end, span) => {
    const grid = [];
    let index = 0;
    for (let time = end - span; time <= end; time += stepMs) {
      while (index < points.length - 1 && points[index + 1].time < time) index += 1;
      const a = points[index];
      const b = points[index + 1];
      if (!a || !b || a.time > time || b.time - a.time > bridgeMs) {
        grid.push(null);
        continue;
      }
      const u = (time - a.time) / (b.time - a.time);
      grid.push([a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u]);
    }
    return grid;
  };

  const measure = (end, hand, span, longestLag) => {
    const grid = resample(end, span);
    const seen = grid.filter(Boolean);
    if (seen.length < grid.length * 0.55) return null;
    const mean = [0, 1].map((axis) => seen.reduce((sum, point) => sum + point[axis], 0) / seen.length);
    const path = grid.map((point) => point && [point[0] - mean[0], point[1] - mean[1]]);
    const energy = seen.reduce((sum, point) => sum + (point[0] - mean[0]) ** 2 + (point[1] - mean[1]) ** 2, 0) / seen.length;
    if (Math.sqrt(energy) < minMovementHands * hand) return null;

    const correlation = (lag) => {
      let sum = 0;
      let pairs = 0;
      for (let i = lag; i < path.length; i += 1) {
        if (!path[i] || !path[i - lag]) continue;
        sum += path[i][0] * path[i - lag][0] + path[i][1] * path[i - lag][1];
        pairs += 1;
      }
      return pairs >= 20 ? sum / pairs / energy : 0;
    };
    const lags = [];
    for (let lag = Math.round(minLagMs / stepMs); lag <= Math.round(longestLag / stepMs); lag += 1) lags.push([lag, correlation(lag)]);
    const peaks = lags.filter(([, value], i) => i > 0 && i < lags.length - 1 && value > lags[i - 1][1] && value >= lags[i + 1][1]);
    const best = Math.max(0, ...peaks.map(([, value]) => value));
    if (best < minCorrelation) return null;
    // The shortest repeat that is nearly as good as the best one is the cycle.
    const [lag, value] = peaks.find(([, candidate]) => candidate >= Math.max(minCorrelation * 0.75, best * 0.55));
    const i = lags.findIndex(([candidate]) => candidate === lag);
    const [before, after] = [lags[i - 1][1], lags[i + 1][1]];
    const offset = (before - after) / (2 * (before - 2 * value + after) || 1);
    return (lag + Math.max(-0.5, Math.min(0.5, offset))) * stepMs;
  };

  const update = (point, time, hand, reference = referenceBpm) => {
    if (point) points.push({ x: point.x, y: point.y, time });
    while (points.length && points[0].time < time - windowMs - bridgeMs) points.shift();
    if (time - lastRun < everyMs) return bpm;
    lastRun = time;

    // The last three seconds answer soonest after the beating starts or changes;
    // a slow figure needs the longer look to show two of its cycles.
    const cycle = measure(time, hand, shortWindowMs, shortWindowMs * 0.5) ?? measure(time, hand, windowMs, maxLagMs);
    if (cycle == null) {
      bpm = null;
      return bpm;
    }
    const reading = (beats) => (60000 * beats) / cycle;
    const playable = (beats) => reading(beats) >= minBpm && reading(beats) <= maxBpm;
    if (beatsPerCycle == null || !playable(beatsPerCycle)) {
      const near = bpm ?? reference;
      const options = [1, 2, 4].filter(playable).sort((a, b) => Math.abs(reading(a) - near) - Math.abs(reading(b) - near));
      beatsPerCycle = options[0] ?? null;
    }
    bpm = beatsPerCycle ? reading(beatsPerCycle) : null;
    return bpm;
  };

  return { update, reset };
};

export const createBeatPatternTracker = ({
  beatsPerBar = 4,
  /** Smallest fall into an ictus, in hand lengths (wrist to middle knuckle). */
  minDropHands = 0.22,
  /** Smallest flat sideways stroke that counts as a beat, in hand lengths. */
  minSweepHands = 1,
  hysteresisHands = 0.1,
  /** A fall this much smaller than the conductor's usual one is a wobble, not a beat. */
  relativeDrop = 0.3,
  smoothingMs = 35,
  /**
   * The hand may go unseen this long and the path is still read as one: on a
   * real camera it vanishes for a few hundred milliseconds in every fast
   * stroke. A longer hole could hide a whole beat, so the path starts over.
   */
  dropoutMs = 450,
  // The tempi the clock will believe. The band follows 65 to 146 BPM, so a
  // reading far outside that is the hand's half or double time, not a tempo.
  minIntervalMs = 353, // 170 BPM
  maxIntervalMs = 1090, // 55 BPM
  /** How far from the expected beat (in beats) a candidate may fall and still be that beat. */
  tolerance = 0.25,
  /** Silence after which the clock lets go of the tempo. */
  releaseMs = 2200,
} = {}) => {
  let vertical;
  let horizontal;
  let smooth = null; // filtered { x, y, time }
  let hand = 0.08; // filtered hand length
  let lastSeen = null;
  let top = null; // highest point (smallest y) since the last candidate
  let sweepLow = null; // y range covered by the current sideways stroke
  let sweepHigh = null;

  let candidates = []; // recent turns, whether or not the clock took them
  let beats = []; // beats the clock accepted: { time, x, y, drop, dx }
  let period = null; // ms per beat once locked
  let lastBeat = null;
  let count = null; // beat of the bar the last beat was, 1-based
  let confidence = 0;
  let steady = 0; // beats accepted in a row since the clock last locked
  const cycles = createCycleMeter();
  let cycleBpm = null;

  const resetPath = () => {
    vertical = createAxis(hysteresisHands * hand);
    horizontal = createAxis(hysteresisHands * hand);
    smooth = null;
    top = null;
    sweepLow = null;
    sweepHigh = null;
  };

  const release = () => {
    candidates = [];
    beats = [];
    period = null;
    lastBeat = null;
    count = null;
    confidence = 0;
    steady = 0;
  };

  const reset = () => {
    cycles.reset();
    cycleBpm = null;
    hand = 0.08;
    lastSeen = null;
    resetPath();
    release();
  };
  reset();

  /** Decide which beat of the bar this beat is; `steps` beats passed since the last one. */
  const place = (record, steps) => {
    const earlier = beats.slice(-(beatsPerBar - 1));
    const predicted = count == null ? null : ((count - 1 + steps) % beatsPerBar) + 1;
    if (earlier.length < 2) {
      count = predicted;
      return;
    }

    const usual = median(earlier.map(({ drop }) => drop));
    const ratio = record.drop / Math.max(usual, 1e-3);
    const xs = [...beats.slice(-(2 * beatsPerBar - 1)), record].map(({ x }) => x);
    const width = Math.max(0.6 * hand, Math.max(...xs) - Math.min(...xs));
    const sideways = record.dx / width;
    const tallest = earlier.every(({ drop }) => drop < record.drop);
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
    if (confidence < 0.2 && beats.length > 2 * beatsPerBar) count = null;
  };

  const acceptBeat = (candidate, steps) => {
    const previous = beats.at(-1);
    const record = { ...candidate, dx: previous ? candidate.x - previous.x : 0 };
    place(record, steps);
    beats.push(record);
    if (beats.length > 4 * beatsPerBar) beats.shift();
    lastBeat = candidate.time;
    steady += 1;
  };

  /**
   * Three candidates, the newest being the last, that are evenly spaced at a
   * plausible tempo: [first, middle, spacing], or null. Candidates in between
   * (twitches, rebounds) are skipped over; of several readings the quickest
   * wins, so every other beat is never mistaken for the beat.
   */
  const evenRun = () => {
    const newest = candidates.at(-1);
    let best = null;
    for (let j = candidates.length - 2; j >= 1; j -= 1) {
      const second = newest.time - candidates[j].time;
      if (second < minIntervalMs) continue;
      if (second > maxIntervalMs) break;
      for (let i = j - 1; i >= 0; i -= 1) {
        const first = candidates[j].time - candidates[i].time;
        if (first > second * 1.2) break;
        if (Math.abs(first - second) / Math.max(first, second) >= 0.15) continue;
        const spacing = (first + second) / 2;
        if (!best || spacing < best[2]) best = [candidates[i], candidates[j], spacing];
      }
    }
    return best;
  };

  /** A turn was found. Is it a beat? Returns true if the clock counts it as one. */
  const offer = (time, x, y) => {
    const last = candidates.at(-1);
    if (last && time - last.time < minIntervalMs * 0.6) return false;
    const candidate = { time, x, y, drop: Math.max(0, y - (top ?? y)) };
    candidates.push(candidate);
    if (candidates.length > 8) candidates.shift();
    top = y;

    if (period != null) {
      const elapsed = time - lastBeat;
      const steps = Math.round(elapsed / period);
      const error = elapsed - steps * period;
      if (steps >= 1 && steps <= 2 && Math.abs(error) <= tolerance * period) {
        // On the grid: the hand is the authority on where the beat is, and
        // partly on how long a beat is.
        period += (error / steps) * 0.4;
        acceptBeat(candidate, steps);
        return true;
      }
    }

    // Not on the grid, or no grid yet. Three evenly spaced turns outvote the
    // clock: the conductor changed tempo, or the clock had drifted off the hand.
    const run = evenRun();
    if (!run) return period == null; // before the first lock every turn is shown as a pulse
    const [first, middle, spacing] = run;
    if (period == null) {
      acceptBeat(first, 1);
      acceptBeat(middle, 1);
    }
    steady = 2;
    period = spacing;
    acceptBeat(candidate, 1);
    return true;
  };

  const report = (ictus, time) => {
    const drops = beats.slice(-beatsPerBar).map(({ drop }) => drop);
    // Two witnesses. The cycle of the movement is slow to answer but hard to
    // fool, and it knows how many beats one cycle of this conductor's figure
    // holds. The clock is quick and exact, but it counts turns, and a figure
    // with one clear turn per two beats makes it count at half speed. So the
    // clock is believed where the cycle bears it out, and alone only when the
    // cycle has nothing to say.
    //
    // When one reads double the other, the faster is right: evenly spaced
    // turns at the quicker rate are beats that were really given, whereas a
    // slow reading only means some beats left no mark.
    const clockBpm = period ? 60000 / period : null;
    const near = (a, b) => Math.abs(a - b) / b < 0.12;
    let bpm = cycleBpm ?? clockBpm;
    if (clockBpm && cycleBpm) {
      if (near(clockBpm, cycleBpm)) bpm = clockBpm;
      else if (near(clockBpm, cycleBpm * 2) || near(clockBpm, cycleBpm * 4) || near(clockBpm * 2, cycleBpm) || near(clockBpm * 4, cycleBpm)) {
        bpm = Math.max(clockBpm, cycleBpm);
      }
    }
    return {
      ictus,
      ictusTime: ictus ? candidates.at(-1).time : null,
      bpm,
      clockBpm,
      cycleBpm,
      intervalMs: bpm ? 60000 / bpm : null,
      beatInBar: period && count != null && confidence >= 0.35 ? count : null,
      confidence,
      // In hand lengths: a pattern one hand tall is small, four hands tall is as big as it gets.
      size: period && drops.length ? clamp((Math.max(...drops) / hand - 0.8) / 3.4, 0, 1) : null,
      sinceIctusMs: lastBeat == null ? null : time - lastBeat,
    };
  };

  /**
   * @param {{ x: number, y: number, scale?: number } | null} point hand position (and
   *   hand length in the same units), or null when the hand is not seen
   * @param {number} time ms
   * @param {number} [bandBpm] the tempo the band is playing at, which settles whether
   *   one cycle of the movement is one, two or four beats
   */
  const update = (point, time, bandBpm) => {
    if (period != null && time - lastBeat > Math.max(releaseMs, 2.6 * period)) release();
    if (period == null && candidates.length && time - candidates.at(-1).time > maxIntervalMs * 1.5) candidates = [];

    cycleBpm = cycles.update(point, time, hand, bandBpm);
    if (!point) return report(false, time);
    // Holes are bridged. After a long one the hand may have been down and up
    // again unseen: joining the two ends would invent a turn in the wrong
    // place, so the path starts over while the clock keeps counting.
    if (lastSeen != null && time - lastSeen > dropoutMs) resetPath();
    lastSeen = time;

    if (point.scale > 0) {
      const next = hand + (point.scale - hand) * 0.1;
      if (Math.abs(next - vertical.hysteresis / hysteresisHands) / hand > 0.25) {
        // The conductor stepped towards or away from the camera.
        hand = next;
        resetPath();
      } else {
        hand = next;
      }
    }

    const blend = smooth ? 1 - Math.exp(-(time - smooth.time) / smoothingMs) : 1;
    smooth = smooth
      ? { x: smooth.x + (point.x - smooth.x) * blend, y: smooth.y + (point.y - smooth.y) * blend, time }
      : { x: point.x, y: point.y, time };
    const { x, y } = smooth;

    if (top == null || y < top) top = y;
    sweepLow = sweepLow == null ? y : Math.min(sweepLow, y);
    sweepHigh = sweepHigh == null ? y : Math.max(sweepHigh, y);

    const usualDrop = beats.length >= 3 ? median(beats.slice(-beatsPerBar).map(({ drop }) => drop)) : 0;
    const minDrop = Math.max(minDropHands * hand, relativeDrop * usualDrop);
    let ictus = false;

    const bottom = vertical.update(y, time);
    if (bottom?.kind === 'max' && bottom.value - top >= minDrop) ictus = offer(bottom.time, x, bottom.value);

    const side = horizontal.update(x, time);
    if (side) {
      const flat = sweepHigh - sweepLow <= side.travel * 0.4;
      if (!ictus && flat && side.travel >= minSweepHands * hand) ictus = offer(side.time, side.value, y);
      sweepLow = y;
      sweepHigh = y;
    }

    return report(ictus, time);
  };

  return { update, reset };
};
