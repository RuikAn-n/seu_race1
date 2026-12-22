import { clamp, lerp } from '../lib/math.js';
import { zoneAt } from '../config/stage.js';
import { createBeatDetector } from './beatDetector.js';
import { createBeatPatternTracker } from './beatPattern.js';
import { classifyPose } from './handPose.js';

/**
 * Turns raw hand-tracking results into a "feature frame": the stable,
 * documented vocabulary that rules are written against. Rules never see raw
 * landmarks directly, so tracker changes do not ripple into rule presets.
 *
 * Feature frame shape:
 * {
 *   timestamp,                         // ms (capture time)
 *   count,                             // number of hands detected
 *   hands: { left: Hand, right: Hand } // Hand = { present, pose, landmarks, x, y, zone }
 *   features: {
 *     rightMotion,      // 0..1 smoothed vertical speed of the right wrist
 *     leftHeight,       // 0.08..1 height of the left palm (raw, unsmoothed)
 *     leftHeightSmoothed,
 *     beatBpm,          // tempo from vertical right-wrist turns only, or null
 *     pulseBpm,         // tempo from the conducted beat pattern, or null
 *     beatInBar,        // 1..4 once the pattern's downbeat is recognised, else null
 *     beatSize,         // 0..1 height of the beat pattern, or null
 *     leftSpeed,        // how fast each palm is moving (picture widths per second),
 *     rightSpeed,       //   null until it has been seen for two frames
 *   },
 *   events: { ictus, pulse, pulseTime }   // one-frame impulses
 * }
 *
 * Hand x/y are in the mirrored picture the conductor sees (x = 0 is their
 * left); `zone` is the stage zone the left hand is over (config/stage.js).
 *
 * rightMotion, leftHeight and beatBpm reproduce the original App.jsx behaviour
 * exactly and drive the bundled audio loops. The big band listens to the beat
 * pattern instead: pulseBpm, beatInBar and beatSize (features/beatPattern.js).
 */

const MOTION_FULL_SCALE = 0.72; // normalized-units per second that maps to 1
const MOTION_SMOOTHING = 0.18;
const MOTION_DECAY = 0.08;
const HEIGHT_SMOOTHING = 0.16;
const MIN_FRAME_SECONDS = 0.016;

const emptyHand = () => ({ present: false, pose: 'unknown', landmarks: null, x: null, y: null, zone: null });

/** Centre of the palm in the mirrored picture; steadier than any fingertip. */
const palmPoint = (landmarks) => ({
  x: 1 - (landmarks[0].x + landmarks[9].x) / 2,
  y: (landmarks[0].y + landmarks[9].y) / 2,
});

/** Wrist to middle knuckle: how large the hand is in the picture. */
const handLength = (landmarks) => Math.hypot(landmarks[0].x - landmarks[9].x, landmarks[0].y - landmarks[9].y);

const SPEED_SMOOTHING = 0.35;

/** Smoothed speed of a point, in picture widths per second; null while unseen. */
const createSpeedometer = () => {
  let previous = null;
  let speed = null;
  return {
    reset() {
      previous = null;
      speed = null;
    },
    update(point, time) {
      if (!point) {
        previous = null;
        speed = null;
        return null;
      }
      if (previous && time > previous.time) {
        const now = Math.hypot(point.x - previous.x, point.y - previous.y) / Math.max((time - previous.time) / 1000, MIN_FRAME_SECONDS);
        speed = speed == null ? now : lerp(speed, now, SPEED_SMOOTHING);
      }
      previous = { ...point, time };
      return speed;
    },
  };
};

export const createFeatureExtractor = () => {
  let motion = 0;
  let previousRightWrist = null;
  let leftHeightSmoothed = 0.52;
  let leftZone = null;
  const beatDetector = createBeatDetector();
  const beatPattern = createBeatPatternTracker();
  const speedometers = { left: createSpeedometer(), right: createSpeedometer() };

  const reset = () => {
    motion = 0;
    previousRightWrist = null;
    leftZone = null;
    beatDetector.reset();
    beatPattern.reset();
    speedometers.left.reset();
    speedometers.right.reset();
  };

  /**
   * @param {{ timestamp: number, hands: { side: 'left'|'right', landmarks: object[] }[] }} input
   * @param {{ bandBpm?: number }} [context] the tempo currently being played
   */
  const update = ({ timestamp, hands }, { bandBpm } = {}) => {
    const right = hands.find((hand) => hand.side === 'right');
    const left = hands.find((hand) => hand.side === 'left');

    const frame = {
      timestamp,
      count: hands.length,
      hands: { left: emptyHand(), right: emptyHand() },
      features: {
        rightMotion: 0,
        leftHeight: null,
        leftHeightSmoothed,
        beatBpm: null,
        pulseBpm: null,
        beatInBar: null,
        beatSize: null,
        leftSpeed: speedometers.left.update(left ? palmPoint(left.landmarks) : null, timestamp),
        rightSpeed: speedometers.right.update(right ? palmPoint(right.landmarks) : null, timestamp),
      },
      events: { ictus: false, pulse: false, pulseTime: null },
    };

    if (right) {
      const wrist = right.landmarks[0];
      if (previousRightWrist) {
        const elapsedSeconds = Math.max((timestamp - previousRightWrist.time) / 1000, MIN_FRAME_SECONDS);
        const movementPerSecond = Math.abs(wrist.y - previousRightWrist.y) / elapsedSeconds;
        motion = lerp(motion, movementPerSecond, MOTION_SMOOTHING);
      }
      previousRightWrist = { time: timestamp, y: wrist.y };
      frame.hands.right = { present: true, pose: classifyPose(right.landmarks), landmarks: right.landmarks, ...palmPoint(right.landmarks), zone: null };
    } else {
      previousRightWrist = null;
      motion = lerp(motion, 0, MOTION_DECAY);
    }
    frame.features.rightMotion = clamp(motion / MOTION_FULL_SCALE, 0, 1);

    const beat = beatDetector.update(right ? right.landmarks[0].y : null, timestamp);
    frame.events.ictus = beat.ictus;
    frame.features.beatBpm = beat.bpm;

    const pattern = beatPattern.update(right ? { ...palmPoint(right.landmarks), scale: handLength(right.landmarks) } : null, timestamp, bandBpm);
    frame.events.pulse = pattern.ictus;
    frame.events.pulseTime = pattern.ictusTime;
    frame.features.pulseBpm = pattern.bpm;
    frame.features.beatInBar = pattern.beatInBar;
    frame.features.beatSize = pattern.size;

    if (left) {
      const wrist = left.landmarks[0];
      const palmBase = left.landmarks[9];
      const palmY = (wrist.y + palmBase.y) / 2;
      const height = clamp(1.08 - palmY, 0.08, 1);
      leftHeightSmoothed = lerp(leftHeightSmoothed, height, HEIGHT_SMOOTHING);
      frame.features.leftHeight = height;
      frame.features.leftHeightSmoothed = leftHeightSmoothed;
      const point = palmPoint(left.landmarks);
      leftZone = zoneAt(point.x, point.y, leftZone);
      frame.hands.left = { present: true, pose: classifyPose(left.landmarks), landmarks: left.landmarks, ...point, zone: leftZone };
    } else {
      leftZone = null;
    }

    return frame;
  };

  // After a rubato ending, the last slow beats no longer describe the
  // conductor's pulse. Leave hand ownership, speed and held cues intact.
  return { update, reset, resetPulse: beatPattern.reset };
};
