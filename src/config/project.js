import { loopSeconds } from '../transport/musicalTime.js';

/**
 * Static description of the piece being conducted. Everything that used to be
 * a hard-coded constant (BPM, loop length, key, track list) lives here so a
 * different arrangement can be dropped in without touching engine code.
 *
 * Loop assets are produced by scripts/prepare_loops.py and are exactly
 * `loopBars` bars long, so the transport loop length is derived from the
 * musical grid instead of from whichever audio file happened to decode last.
 */
export const PROJECT = {
  bpm: 90,
  beatsPerBar: 4,
  loopBars: 8,
  /** Length of a musical phrase; a change of chorus waits for the next one. */
  phraseBars: 4,
  keyLabel: 'D 大调',
  keyLabelEn: 'D MAJOR',
};

export const LOOP_SECONDS = loopSeconds(PROJECT);

export const TRACKS = [
  {
    id: 'piano',
    index: '01',
    name: '工作室大钢琴',
    english: 'Studio Grand',
    src: '/audio/工作室大钢琴.flac',
    gain: 0.78,
    color: '#f0b84d',
    role: 'HARMONY',
  },
  {
    id: 'soul',
    index: '02',
    name: '新灵魂乐',
    english: 'New Soul',
    src: '/audio/新灵魂乐.flac',
    gain: 0.72,
    color: '#78d7c7',
    role: 'GROOVE',
  },
  {
    id: 'upright',
    index: '03',
    name: '根源直立',
    english: 'Root Upright',
    src: '/audio/根源直立.flac',
    gain: 0.78,
    color: '#ff8e76',
    role: 'LOW END',
  },
];

/**
 * Conductor parameters that rules may drive. `min`/`max` are hard clamps that
 * apply no matter which rule (or the manual slider) writes the value.
 */
export const PARAMS = {
  tempo: { initial: 1, min: 0.72, max: 1.62 },
  volume: { initial: 0.72, min: 0.05, max: 1 },
  /** How much the conductor is asking of the big band; picks its tier (config/bigBand.js). */
  energy: { initial: 0.4, min: 0, max: 1 },
};

export const CONDUCTING = {
  /**
   * Time from a real hand movement to the timestamp of the camera frame that
   * shows it. The band is aligned to where the hand actually was.
   */
  gestureLatencyMs: 70,
  /** Share of the timing error between band and baton corrected at each beat. */
  phaseGain: 0.4,
  /** Beats of preparation before the band enters on a conducted count-in. */
  countInBeats: 4,
};

export const HAND_TRACKING = {
  wasmPath: '/wasm',
  modelPath: '/models/hand_landmarker.task',
  /** Two people: the conductor and a guest beside them (features/participants.js). */
  numHands: 4,
  /**
   * On the CPU one frame takes about 60 ms, which is 15 frames a second: too
   * few to see a beating hand turn. The GPU is several times faster. If it
   * cannot be used the tracker falls back to the CPU by itself; set 'CPU' here
   * to force that.
   */
  delegate: 'GPU',
  minHandDetectionConfidence: 0.5,
  // A hand in a fast stroke is a blur. Keep following it on weaker evidence
  // rather than dropping it and finding it again a third of a second later.
  minHandPresenceConfidence: 0.3,
  minTrackingConfidence: 0.3,
  /**
   * MediaPipe labels handedness assuming a mirrored (selfie) input image,
   * while getUserMedia frames are not mirrored. Verified on real hardware
   * (2026-11-04): labels come out correct as-is, so no swap is needed.
   * Flip this only if a different camera/driver reports them swapped.
   */
  swapHandedness: false,
};
