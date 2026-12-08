import { PROJECT } from '../config/project.js';

export const SWING_BEAT_MS = 60_000 / PROJECT.bpm;
export const RIGHT_HAND_TIMEOUT_MS = 300;

const REFERENCE_ENTER_BPM = 4;
const REFERENCE_EXIT_BPM = 6;
const POSITION_FILTER_MS = 19;
const MOTION_DISTANCE = 0.009;
const TURN_DISTANCE = 0.016;
const MIN_SWING_DISTANCE = 0.065;

export function referenceSwingPosition(timestamp) {
  return (1 - Math.cos(Math.PI * timestamp / SWING_BEAT_MS)) / 2;
}

export function createReferenceSwingTracker() {
  let motionAnchor;
  let extreme;
  let origin;
  let direction;
  let lastTurn;
  let lastMotion;
  let filteredX;
  let sampleTime;
  let lastBySide;
  let periods;
  let referenceLocked;
  let lastInterval;
  let trackedPeriod;
  let swingDistance;

  function reset() {
    motionAnchor = extreme = origin = direction = lastTurn = lastMotion = undefined;
    filteredX = sampleTime = undefined;
    lastBySide = {};
    periods = [];
    referenceLocked = false;
    lastInterval = trackedPeriod = undefined;
    swingDistance = MIN_SWING_DISTANCE;
  }

  reset();
  return {
    reset,
    update(x, timestamp) {
      if (!Number.isFinite(x)) return {};
      if (lastMotion != null && timestamp - lastMotion > RIGHT_HAND_TIMEOUT_MS) reset();
      if (motionAnchor == null) {
        motionAnchor = origin = x;
        extreme = { x, timestamp };
        lastMotion = timestamp;
        filteredX = x;
        sampleTime = timestamp;
        return {};
      }

      // Filter positions by elapsed time so a slower camera does not add more lag.
      const elapsed = timestamp - sampleTime;
      filteredX += (x - filteredX) * (1 - Math.exp(-elapsed / POSITION_FILTER_MS));
      sampleTime = timestamp;
      x = filteredX;
      const moving = Math.abs(x - motionAnchor) >= MOTION_DISTANCE;
      if (moving) {
        motionAnchor = x;
        lastMotion = timestamp;
      }
      if (direction == null && Math.abs(x - origin) >= TURN_DISTANCE) direction = Math.sign(x - origin);
      if (direction == null) return { moving };

      const advance = (x - extreme.x) * direction;
      if (advance >= 0) {
        extreme = { x, timestamp };
        return { moving };
      }
      // Wider gestures need a clearer reversal before a new beat is accepted.
      const reversal = Math.max(TURN_DISTANCE, Math.min(0.042, swingDistance * 0.14));
      if (advance > -reversal) return { moving };

      const turn = { time: extreme.timestamp, side: direction };
      const distance = Math.abs(extreme.x - origin);
      if (lastTurn && (distance < MIN_SWING_DISTANCE || turn.side === lastTurn.side
        || turn.time - lastTurn.time < 280)) return { moving };
      origin = extreme.x;
      extreme = { x, timestamp };
      direction = -direction;
      if (distance < MIN_SWING_DISTANCE) {
        return { moving };
      }
      swingDistance += (distance - swingDistance) * 0.35;

      const previous = lastTurn;
      const sameSide = lastBySide[turn.side];
      lastTurn = turn;
      lastBySide[turn.side] = turn;
      if (!previous) return { moving };

      // A complete swing cancels differences between the outgoing and returning stroke.
      const interval = turn.time - previous.time;
      const halfPeriod = sameSide ? (turn.time - sameSide.time) / 2 : interval;
      if (halfPeriod < 320 || halfPeriod > 1150) {
        lastBySide = { [turn.side]: turn };
        periods = [];
        lastInterval = undefined;
        return { moving };
      }
      if (sameSide) {
        periods = [...periods.slice(-2), halfPeriod];
      }
      const sorted = [...periods].sort((a, b) => a - b);
      const median = sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : halfPeriod;
      let estimate = median;
      if (lastInterval != null && trackedPeriod != null) {
        const recentPeriod = (interval + lastInterval) / 2;
        const agree = Math.abs(interval - lastInterval) <= Math.max(55, recentPeriod * 0.10);
        const changedBy = trackedPeriod * 0.08;
        const changedTogether = Math.max(interval, lastInterval) < trackedPeriod - changedBy
          || Math.min(interval, lastInterval) > trackedPeriod + changedBy;
        if (agree && changedTogether) {
          // Commit the new rate without waiting for the older complete swings to expire.
          estimate = recentPeriod;
          periods = [recentPeriod, recentPeriod];
        }
      }
      lastInterval = interval;
      const bpm = 60_000 / estimate;
      const tolerance = referenceLocked ? REFERENCE_EXIT_BPM : REFERENCE_ENTER_BPM;
      referenceLocked = Math.abs(bpm - PROJECT.bpm) <= tolerance;
      trackedPeriod = referenceLocked ? SWING_BEAT_MS : estimate;
      return { moving, time: turn.time, bpm: referenceLocked ? PROJECT.bpm : bpm };
    },
  };
}
