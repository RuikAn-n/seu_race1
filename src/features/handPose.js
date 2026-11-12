/**
 * Coarse static hand-pose classifier on MediaPipe's 21 hand landmarks.
 *
 * A finger counts as extended when its tip is clearly farther from the wrist
 * than its PIP joint AND clear of the palm. The ratio alone misreads a fist
 * turned sideways to the camera: foreshortening pushes curled fingertips past
 * the PIP joints, and one such finger used to break the whole pose. Both
 * measures are relative to the hand, so they hold at any size or position.
 *
 * Landmark indices: 0 wrist; index 5-8, middle 9-12, ring 13-16, pinky 17-20
 * (MCP, PIP, DIP, TIP). Thumb is ignored on purpose: it is unreliable from a
 * front-facing camera and none of the poses below depend on it.
 */

const FINGERS = [
  { name: 'index', pip: 6, tip: 8 },
  { name: 'middle', pip: 10, tip: 12 },
  { name: 'ring', pip: 14, tip: 16 },
  { name: 'pinky', pip: 18, tip: 20 },
];

const EXTENDED_RATIO = 1.12;
/** Fingertip must be this many palm lengths from the palm centre to count as extended. */
const CLEAR_OF_PALM = 0.95;
const PALM_POINTS = [0, 5, 9, 13, 17];

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));

export const fingerStates = (landmarks) => {
  const wrist = landmarks[0];
  const palmSize = distance(wrist, landmarks[9]);
  const palmCentre = Object.fromEntries(['x', 'y', 'z'].map((axis) => [
    axis,
    PALM_POINTS.reduce((sum, point) => sum + (landmarks[point][axis] ?? 0), 0) / PALM_POINTS.length,
  ]));
  return Object.fromEntries(
    FINGERS.map(({ name, pip, tip }) => [
      name,
      distance(landmarks[tip], wrist) > distance(landmarks[pip], wrist) * EXTENDED_RATIO
        && distance(landmarks[tip], palmCentre) > palmSize * CLEAR_OF_PALM,
    ]),
  );
};

/**
 * `two` and `three` are finger counts, used to call for a numbered passage.
 * @returns {'open' | 'fist' | 'point' | 'two' | 'three' | 'unknown'}
 */
export const classifyPose = (landmarks) => {
  if (!landmarks || landmarks.length < 21) return 'unknown';
  const { index, middle, ring, pinky } = fingerStates(landmarks);
  const extendedCount = [index, middle, ring, pinky].filter(Boolean).length;

  if (extendedCount === 4) return 'open';
  // One stray ring or pinky finger still reads as a fist; a stray index does not (that is a point).
  if (extendedCount === 0 || (extendedCount === 1 && !index)) return 'fist';
  if (index && !middle && !ring && !pinky) return 'point';
  if (index && middle && !ring && !pinky) return 'two';
  if (extendedCount === 3) return 'three';
  return 'unknown';
};
