import { BIG_BAND_SECTIONS } from '../config/bigBand.js';

/**
 * Rule presets. `DEFAULT_PRESET` reproduces the original hard-coded mapping
 * exactly:
 *   right hand: tempo = 0.78 + motion * 0.84 above a 0.055 deadzone (else 1),
 *               smoothed 0.18 per frame; drifts back to 1 at 0.08 when absent
 *   left hand:  volume follows palm height, smoothed 0.16; held when absent
 *
 * `CUE_PRESET` (active) adds beat-following tempo and bar-quantized cues.
 *
 * The optional `ui` field on a rule is display-only (telemetry rule list);
 * the engine ignores it.
 */

const RIGHT_HAND_TEMPO = {
  id: 'right-hand-tempo',
  type: 'continuous',
  target: 'tempo',
  when: { hand: 'right' },
  input: 'rightMotion',
  map: { inRange: [0, 1], outRange: [0.78, 1.62], deadzone: 0.055, rest: 1 },
  smoothing: 0.18,
  otherwise: { value: 1, smoothing: 0.08 },
  ui: { text: '右手上下摆动越快，播放越快', chip: 'BPM', tone: 'amber' },
};

/**
 * Once the beat detector has a stable estimate (>= 3 ictus), tempo follows
 * the conducted beat: tempo = beatBpm / base BPM (90). The range maps
 * 64.8..145.8 BPM onto the tempo clamp 0.72..1.62. Higher priority than the
 * motion rule, which remains the fallback before the first beats and after
 * the conductor stops beating for 2 s.
 */
const RIGHT_HAND_BEAT_TEMPO = {
  id: 'right-hand-beat-tempo',
  type: 'continuous',
  target: 'tempo',
  priority: 10,
  when: { all: [{ hand: 'right' }, { feature: 'beatBpm', gt: 0 }] },
  input: 'beatBpm',
  map: { inRange: [64.8, 145.8], outRange: [0.72, 1.62] },
  smoothing: 0.12,
  ui: { text: '右手稳定打拍后，速度跟随拍点间隔', chip: 'BEAT', tone: 'amber' },
};

const LEFT_HAND_VOLUME = {
  id: 'left-hand-volume',
  type: 'continuous',
  target: 'volume',
  when: { hand: 'left' },
  input: 'leftHeight',
  smoothing: 0.16,
  ui: { text: '左手抬高，整体音量升高', chip: 'VOL', tone: 'teal' },
};

export const DEFAULT_PRESET = {
  id: 'default',
  label: '基础：右手速度 · 左手音量',
  rules: [RIGHT_HAND_TEMPO, LEFT_HAND_VOLUME],
};

export const CUE_PRESET = {
  id: 'cues',
  label: '拍点跟随 · 左手手势撤出或召回钢琴',
  rules: [
    RIGHT_HAND_BEAT_TEMPO,
    RIGHT_HAND_TEMPO,
    // While the left hand is busy cueing, volume must not follow it.
    {
      ...LEFT_HAND_VOLUME,
      when: { hand: 'left', pose: 'open' },
      ui: { text: '左手张开并抬高，整体音量升高', chip: 'VOL', tone: 'teal' },
    },
    {
      id: 'fist-cuts-piano',
      type: 'trigger',
      when: { hand: 'left', pose: 'fist' },
      holdMs: 180,
      graceMs: 200,
      cooldownMs: 800,
      group: 'left-cues',
      // A cut on the next beat reads as an immediate response; a bar line can be 2.7 s away.
      quantize: 'beat',
      actions: [{ type: 'disableTrack', track: 'piano' }],
      ui: { text: '左手握拳：下一拍撤出钢琴', chip: 'CUT', tone: 'coral' },
    },
    {
      id: 'point-cues-piano',
      type: 'trigger',
      when: { hand: 'left', pose: 'point' },
      holdMs: 200,
      graceMs: 200,
      cooldownMs: 800,
      group: 'left-cues',
      quantize: 'bar',
      actions: [{ type: 'enableTrack', track: 'piano' }],
      ui: { text: '左手食指指向：下一小节进入钢琴', chip: 'CUE', tone: 'coral' },
    },
  ],
};

/**
 * Conducting the big band (MIDI engine).
 *
 * Right hand: beats time. Tempo is the interval between the ictus points of
 * the beat pattern (features/beatPattern.js), not the speed of the hand, and
 * it holds when the conductor stops beating. The height of the pattern sets
 * the dynamic level while the left hand is busy or down.
 *
 * Left hand, open: its height is how much is asked of the whole band. It
 * swells the dynamics at once and moves the band through its tiers (who plays
 * which passage, config/bigBand.js) on the next beat.
 *
 * Left hand, shaped, held still over a section on the stage plan: a cue to
 * that section. One, two or three fingers call for its first, second or third
 * passage on the next swung eighth; a fist cuts it off on that same grid.
 *
 * Both hands, held still in the same shape: a word to everyone.
 *   open     the band plays as one again (sections cued apart come back)
 *   one / two fingers   chorus A / chorus B, at the next four-bar phrase
 *   three fingers   up a half step at the next phrase (again: back to the written key)
 *   fists    final cut-off at the end of the bar
 *
 * A cue is a deliberate act, so every one of them needs the hand to stop and
 * stay (STILL, holdMs). A hand in motion, such as the right hand beating or
 * the left hand travelling across the stage to another section, never cues,
 * whatever shape it happens to pass through.
 */
/** Palm speed (picture widths per second) under which a hand counts as held still. */
export const STILL = 0.22;
const COUNT_POSES = ['point', 'two', 'three'];
const COUNT_WORDS = ['一', '二', '三'];
const SHAPED = ['fist', ...COUNT_POSES];

const leftStill = { feature: 'leftSpeed', lt: STILL };
const rightStill = { feature: 'rightSpeed', lt: STILL };
/** The right hand has stopped beating and is making a shape: this is a two-hand gesture, not a cue. */
const rightJoining = { all: [{ hand: 'right', pose: SHAPED }, rightStill] };

const cue = (section, pose) => ({
  all: [{ hand: 'left', pose, zone: section.id }, leftStill, { not: rightJoining }],
});

const cueRules = BIG_BAND_SECTIONS.flatMap((section) => [
  {
    id: `cut-${section.id}`,
    type: 'trigger',
    when: cue(section, 'fist'),
    holdMs: 190,
    graceMs: 85,
    cooldownMs: 500,
    group: 'cues',
    quantize: 'swing',
    actions: [{ type: 'setLevel', track: section.id, level: 0 }],
    ui: { text: `握拳：${section.name}收住`, zone: section.id },
  },
  ...COUNT_POSES.map((pose, index) => ({
    id: `cue-${section.id}-${index + 1}`,
    type: 'trigger',
    when: cue(section, pose),
    holdMs: 300,
    graceMs: 85,
    cooldownMs: 500,
    group: 'cues',
    quantize: 'swing',
    actions: [{ type: 'setLevel', track: section.id, level: index + 1 }],
    ui: { text: `${COUNT_WORDS[index]}指：${section.name}奏「${section.passages[index].name}」`, zone: section.id },
  })),
]);

const both = (pose) => ({
  all: [{ hand: 'left', pose }, { hand: 'right', pose }, leftStill, rightStill],
});

const ensemble = (id, pose, quantize, action, text) => ({
  id,
  type: 'trigger',
  when: both(pose),
  holdMs: 500,
  graceMs: 120,
  cooldownMs: 1000,
  group: 'cues',
  priority: 20,
  quantize,
  actions: [action],
  ui: { text },
});

const ensembleRules = [
  ensemble('all-together', 'open', 'bar', { type: 'releaseAll' }, '双手张开：全体合奏'),
  ensemble('scene-A', 'point', 'phrase', { type: 'setScene', scene: 'A' }, '双手一指：转入 A 段'),
  ensemble('scene-B', 'two', 'phrase', { type: 'setScene', scene: 'B' }, '双手二指：转入 B 段'),
  ensemble('key-up', 'three', 'phrase', { type: 'nextKey' }, '双手三指：转调（升半音，再做一次回原调）'),
  ensemble('cut-off', 'fist', 'bar', { type: 'stopPlayback' }, '双手握拳：全体收束'),
];

export const BAND_PRESET = {
  id: 'band',
  label: '右手拍型定速 · 左手高度定强度 · 左手停在某组上给提示 · 双手同形指挥全体',
  rules: [
    {
      id: 'beat-pattern-tempo',
      type: 'continuous',
      target: 'tempo',
      when: { all: [{ hand: 'right' }, { feature: 'pulseBpm', gt: 0 }] },
      input: 'pulseBpm',
      map: { inRange: [64.8, 145.8], outRange: [0.72, 1.62] },
      smoothing: 0.21,
      ui: { text: '右手打拍：速度跟随拍点' },
    },
    {
      id: 'left-hand-energy',
      type: 'continuous',
      target: 'energy',
      when: { hand: 'left', pose: 'open' },
      input: 'leftHeight',
      map: { inRange: [0.22, 0.88], outRange: [0, 1] },
      smoothing: 0.18,
      ui: { text: '左手张开抬高：乐队更激昂' },
    },
    {
      id: 'left-hand-dynamics',
      type: 'continuous',
      target: 'volume',
      priority: 10,
      when: { hand: 'left', pose: 'open' },
      input: 'leftHeight',
      map: { inRange: [0.22, 0.88], outRange: [0.3, 1] },
      smoothing: 0.16,
    },
    {
      id: 'beat-size-dynamics',
      type: 'continuous',
      target: 'volume',
      when: { all: [{ hand: 'right' }, { feature: 'beatSize', gte: 0 }] },
      input: 'beatSize',
      map: { inRange: [0, 1], outRange: [0.4, 1] },
      smoothing: 0.04,
      ui: { text: '右手拍幅：力度大小' },
    },
    ...ensembleRules,
    ...cueRules,
  ],
};

export const PRESETS = [DEFAULT_PRESET, CUE_PRESET, BAND_PRESET];
/** Which preset each sound engine is conducted with. */
export const PRESET_BY_ENGINE = { stems: CUE_PRESET, midi: BAND_PRESET };
export const ACTIVE_PRESET = CUE_PRESET;
