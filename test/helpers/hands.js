/**
 * Synthetic MediaPipe-style hand landmarks for tests. Not anatomically exact,
 * but every property the features read (wrist, palm base #9, finger PIP/TIP
 * distances to the wrist) behaves like a real hand.
 */

const FINGER_BASES = [
  { mcp: 5, dx: -0.03 }, // index
  { mcp: 9, dx: -0.01 }, // middle
  { mcp: 13, dx: 0.01 }, // ring
  { mcp: 17, dx: 0.03 }, // pinky
];

const POSE_EXTENDED = {
  open: [true, true, true, true],
  fist: [false, false, false, false],
  point: [true, false, false, false],
  two: [true, true, false, false],
  three: [true, true, true, false],
};

export const makeHand = ({ x = 0.5, y = 0.6, pose = 'open', scale = 1 } = {}) => {
  const points = Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
  points[0] = { x, y, z: 0 };
  // Thumb (1-4): off to the side, ignored by the classifier.
  for (let i = 1; i <= 4; i += 1) points[i] = { x: x - 0.02 * i * scale, y: y - 0.02 * i * scale, z: 0 };

  const extended = POSE_EXTENDED[pose];
  FINGER_BASES.forEach(({ mcp, dx }, finger) => {
    const fx = x + dx * scale;
    points[mcp] = { x: fx, y: y - 0.08 * scale, z: 0 };
    if (extended[finger]) {
      points[mcp + 1] = { x: fx, y: y - 0.12 * scale, z: 0 }; // PIP
      points[mcp + 2] = { x: fx, y: y - 0.15 * scale, z: 0 }; // DIP
      points[mcp + 3] = { x: fx, y: y - 0.18 * scale, z: 0 }; // TIP
    } else {
      points[mcp + 1] = { x: fx, y: y - 0.11 * scale, z: 0 }; // PIP
      points[mcp + 2] = { x: fx, y: y - 0.08 * scale, z: 0 }; // DIP curls back
      points[mcp + 3] = { x: fx, y: y - 0.06 * scale, z: 0 }; // TIP near palm
    }
  });
  return points;
};

/** Deterministic PRNG (mulberry32) so "noisy" fixtures are reproducible. */
export const rng = (seed = 1) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * Conducting fixture: the right wrist bounces with a sharp ictus at the
 * bottom of every beat (|sin| shape), sampled at `fps`.
 */
export const conductingFrames = ({
  bpm = 90,
  seconds = 6,
  fps = 30,
  amplitude = 0.18,
  noise = 0,
  seed = 7,
  left = null, // (t) => left-hand y, or null for no left hand
}) => {
  const random = rng(seed);
  const beatSeconds = 60 / bpm;
  const frames = [];
  for (let i = 0; i <= seconds * fps; i += 1) {
    const t = i / fps;
    const phase = (t / beatSeconds) % 1;
    // y is largest (lowest on screen) at phase 0 → ictus on the beat.
    const y = 0.7 - amplitude * Math.sin(Math.PI * phase) + (random() - 0.5) * noise;
    const hands = [{ side: 'right', landmarks: makeHand({ x: 0.3, y }) }];
    if (left) hands.push({ side: 'left', landmarks: makeHand({ x: 0.7, y: left(t) }) });
    frames.push({ timestamp: 1000 + t * 1000, hands });
  }
  return frames;
};

/**
 * A 4/4 beat pattern as a conductor draws it: the hand travels from ictus to
 * ictus along an arc, with the long preparatory lift before the downbeat.
 * Points are in the conductor's frame (x towards their right); landmarks are
 * written in camera coordinates, which are not mirrored.
 */
const PATTERN_4 = [
  { x: 0.7, y: 0.72, lift: 0.24 }, // 1: straight down in the centre
  { x: 0.61, y: 0.7, lift: 0.07 }, // 2: across the body
  { x: 0.82, y: 0.7, lift: 0.08 }, // 3: out to the side
  { x: 0.74, y: 0.68, lift: 0.07 }, // 4: back in, then up
];

export const patternFrames = ({
  bpm = 90,
  bars = 4,
  fps = 30,
  scale = 1,
  noise = 0,
  seed = 11,
  startBeat = 1,
  tempoAt = null, // (beatIndex) => bpm, for tempo changes
  left = null, // (t) => extra hand entry, or null
} = {}) => {
  const random = rng(seed);
  const centre = PATTERN_4[0];
  const at = (index) => {
    const point = PATTERN_4[((index % 4) + 4) % 4];
    return {
      x: centre.x + (point.x - centre.x) * scale,
      y: centre.y + (point.y - centre.y) * scale,
      lift: point.lift * scale,
    };
  };
  const frames = [];
  const ictusTimes = [];
  let beatStart = 0;
  let time = 0;
  for (let beat = 0; beat < bars * 4; beat += 1) {
    const from = at(startBeat - 2 + beat);
    const to = at(startBeat - 1 + beat);
    const seconds = 60 / (tempoAt ? tempoAt(beat) : bpm);
    for (; time < beatStart + seconds; time += 1 / fps) {
      const s = (time - beatStart) / seconds;
      // The hand leaves an ictus quickly and falls into the next one.
      const eased = s * s * (3 - 2 * s);
      const x = from.x + (to.x - from.x) * eased + (random() - 0.5) * noise;
      const y = from.y + (to.y - from.y) * eased - to.lift * Math.sin(Math.PI * s) ** 1.2 + (random() - 0.5) * noise;
      const hands = [{ side: 'right', landmarks: makeHand({ x: 1 - x, y: y + 0.04 }) }];
      if (left) hands.push(left(time));
      frames.push({ timestamp: 1000 + time * 1000, hands });
    }
    beatStart += seconds;
    ictusTimes.push({ time: 1000 + beatStart * 1000, beat: ((startBeat - 1 + beat) % 4) + 1 });
  }
  return { frames, ictusTimes };
};

/**
 * What a real camera does to a clean recording: frames arrive unevenly, a
 * fast hand goes missing for a few frames, and the tracker calls the right
 * hand "left" now and then.
 */
export const roughen = (frames, { drop = 0.06, vanish = 0.04, mislabel = 0.08, seed = 5 } = {}) => {
  const random = rng(seed);
  let hidden = 0;
  return frames
    .filter(() => random() >= drop)
    .map((frame) => {
      if (hidden === 0 && random() < vanish) hidden = 1 + Math.floor(random() * 3);
      const hide = hidden > 0;
      if (hide) hidden -= 1;
      const hands = frame.hands
        .filter((hand) => !(hide && hand.side === 'right'))
        .map((hand) => (hand.side === 'right' && random() < mislabel ? { ...hand, side: 'left' } : hand));
      return { ...frame, hands };
    });
};

/**
 * A stretch of real conducting, recorded from a laptop camera at 15 frames a
 * second with the hand close to the lens: the right hand beats along with the
 * band at 90 BPM and is lost in most downstrokes. Only wrist and middle
 * knuckle were kept; the rest of each hand is rebuilt around them.
 * `speed` replays it faster or slower.
 */
export const realBeating = (rows, { speed = 1, repeat = 1 } = {}) => {
  const length = rows.at(-1).t + 67;
  return Array.from({ length: repeat }, (_, pass) => rows.map(({ t, hands }) => ({
    timestamp: 1000 + (pass * length + t) / speed,
    hands: hands.map(([side, wx, wy, kx, ky]) => {
      const landmarks = makeHand({ x: wx, y: wy, scale: Math.hypot(kx - wx, ky - wy) / 0.08 });
      landmarks[9] = { x: kx, y: ky, z: 0 };
      return { side: side === 'L' ? 'left' : 'right', landmarks };
    }),
  }))).flat();
};
