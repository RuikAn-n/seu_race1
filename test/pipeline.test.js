import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PARAMS } from '../src/config/project.js';
import { createFeatureExtractor } from '../src/features/handFeatures.js';
import { createSideStabiliser } from '../src/features/handSides.js';
import { clamp } from '../src/lib/math.js';
import { createRuleEngine, validateRules } from '../src/rules/ruleEngine.js';
import { BAND_PRESET, CUE_PRESET, DEFAULT_PRESET } from '../src/rules/presets.js';
import { conductingFrames, makeHand, patternFrames, rng } from './helpers/hands.js';
import { createLegacyConductor } from './helpers/legacy.js';

/** Same per-frame flow as ConductorSession.handleHandFrame, minus I/O. */
const createPipeline = (rules) => {
  const features = createFeatureExtractor();
  const engine = createRuleEngine(validateRules(rules, { params: PARAMS }));
  const params = Object.fromEntries(Object.entries(PARAMS).map(([name, spec]) => [name, spec.initial]));
  let latest = null;
  const step = (input) => {
    const frame = features.update(input);
    const result = engine.evaluate(frame, params);
    Object.entries(result.params).forEach(([name, value]) => {
      params[name] = clamp(value, PARAMS[name].min, PARAMS[name].max);
    });
    latest = { frame, params: { ...params }, intents: result.intents, arming: result.arming };
    return latest;
  };
  return { step, last: () => latest };
};

/** Random walk of both hands appearing, disappearing and moving. */
const randomSession = (seed, { length = 600, rightStep = 0.12 } = {}) => {
  const random = rng(seed);
  const frames = [];
  let time = 1000;
  let rightY = 0.5;
  let leftY = 0.5;
  let rightOn = true;
  let leftOn = true;
  for (let i = 0; i < length; i += 1) {
    time += 10 + random() * 40; // irregular frame spacing incl. < 16 ms
    if (random() < 0.03) rightOn = !rightOn;
    if (random() < 0.03) leftOn = !leftOn;
    rightY = clamp(rightY + (random() - 0.5) * rightStep, 0, 1);
    leftY = clamp(leftY + (random() - 0.5) * 0.06, 0, 1);
    const hands = [];
    if (rightOn) hands.push({ side: 'right', landmarks: makeHand({ y: rightY }) });
    if (leftOn) hands.push({ side: 'left', landmarks: makeHand({ y: leftY }) });
    frames.push({ timestamp: time, hands });
  }
  return frames;
};

describe('DEFAULT_PRESET reproduces the original hard-coded behaviour', () => {
  // rightStep 0.004 keeps the right hand slow, so normalized motion hovers
  // around the 0.055 deadzone and exercises that branch boundary.
  const scenarios = [1, 2, 3, 42].flatMap((seed) => [
    { seed, rightStep: 0.12 },
    { seed, rightStep: 0.004 },
  ]);
  for (const { seed, rightStep } of scenarios) {
    it(`matches the legacy tempo/volume sequence exactly (seed ${seed}, step ${rightStep})`, () => {
      const legacy = createLegacyConductor();
      const pipeline = createPipeline(DEFAULT_PRESET.rules);
      randomSession(seed, { rightStep }).forEach((input, index) => {
        const expected = legacy.step(input);
        const { params } = pipeline.step(input);
        assert.ok(Math.abs(params.tempo - expected.tempo) < 1e-12, `tempo differs at frame ${index}`);
        assert.ok(Math.abs(params.volume - expected.volume) < 1e-12, `volume differs at frame ${index}`);
      });
    });
  }
});

describe('replay of a conducting fixture', () => {
  it('faster beating raises tempo; the beat detector reads the conducted BPM', () => {
    const slow = createPipeline(DEFAULT_PRESET.rules);
    const fast = createPipeline(DEFAULT_PRESET.rules);
    let slowLast;
    let fastLast;
    conductingFrames({ bpm: 60, seconds: 6 }).forEach((frame) => {
      slowLast = slow.step(frame);
    });
    conductingFrames({ bpm: 140, seconds: 6 }).forEach((frame) => {
      fastLast = fast.step(frame);
    });
    assert.ok(fastLast.params.tempo > slowLast.params.tempo);
    assert.ok(Math.abs(slowLast.frame.features.beatBpm - 60) < 3);
    assert.ok(Math.abs(fastLast.frame.features.beatBpm - 140) < 6);
  });

  it('raising the left hand raises volume', () => {
    const pipeline = createPipeline(DEFAULT_PRESET.rules);
    let last;
    conductingFrames({ seconds: 3, left: (t) => 0.9 - t * 0.25 }).forEach((frame) => {
      last = pipeline.step(frame);
    });
    assert.ok(last.params.volume > 0.72);
  });
});

describe('CUE_PRESET', () => {
  for (const bpm of [70, 90, 120]) {
    it(`tempo follows a steadily conducted ${bpm} BPM beat`, () => {
      const pipeline = createPipeline(CUE_PRESET.rules);
      let last;
      conductingFrames({ bpm, seconds: 8 }).forEach((frame) => {
        last = pipeline.step(frame);
      });
      const expected = bpm / 90;
      assert.ok(Math.abs(last.params.tempo - expected) < 0.04, `tempo ${last.params.tempo} vs ${expected}`);
    });
  }

  it('falls back to motion-based tempo before the first beats are detected', () => {
    const pipeline = createPipeline(CUE_PRESET.rules);
    const reference = createPipeline(DEFAULT_PRESET.rules);
    conductingFrames({ bpm: 90, seconds: 0.5 }).forEach((frame) => {
      const result = pipeline.step(frame);
      assert.equal(result.frame.features.beatBpm, null);
      assert.equal(result.params.tempo, reference.step(frame).params.tempo);
    });
  });

  it('validates and turns a held left fist into one beat-quantized intent', () => {
    const pipeline = createPipeline(CUE_PRESET.rules);
    const intents = [];
    for (let i = 0; i < 40; i += 1) {
      const result = pipeline.step({
        timestamp: 1000 + i * 33,
        hands: [{ side: 'left', landmarks: makeHand({ pose: 'fist' }) }],
      });
      intents.push(...result.intents);
    }
    assert.equal(intents.length, 1);
    assert.equal(intents[0].quantize, 'beat');
    assert.deepEqual(intents[0].actions, [{ type: 'disableTrack', track: 'piano' }]);
  });

  it('does not drive volume from a cueing (non-open) left hand', () => {
    const pipeline = createPipeline(CUE_PRESET.rules);
    let last;
    for (let i = 0; i < 30; i += 1) {
      last = pipeline.step({
        timestamp: 1000 + i * 33,
        hands: [{ side: 'left', landmarks: makeHand({ y: 0.1, pose: 'point' }) }],
      });
    }
    assert.equal(last.params.volume, PARAMS.volume.initial);
  });
});

describe('BAND_PRESET', () => {
  /** Left hand over a point of the mirrored picture (camera x is flipped). */
  const leftAt = (x, y, pose) => ({ side: 'left', landmarks: makeHand({ x: 1 - x, y: y + 0.04, pose }) });
  const hold = (pipeline, hand, frames = 14, from = 1000) => {
    const intents = [];
    for (let i = 0; i < frames; i += 1) intents.push(...pipeline.step({ timestamp: from + i * 33, hands: [hand] }).intents);
    return intents;
  };

  for (const bpm of [72, 90, 126]) {
    it(`tempo follows a ${bpm} BPM beat pattern, and holds when the beating stops`, () => {
      const pipeline = createPipeline(BAND_PRESET.rules);
      let last;
      const { frames } = patternFrames({ bpm, bars: 5 });
      frames.forEach((frame) => {
        last = pipeline.step(frame);
      });
      assert.ok(Math.abs(last.params.tempo - bpm / 90) < 0.05, `tempo ${last.params.tempo}`);
      const end = frames.at(-1).timestamp;
      for (let i = 1; i <= 120; i += 1) last = pipeline.step({ timestamp: end + i * 33, hands: [] });
      assert.ok(Math.abs(last.params.tempo - bpm / 90) < 0.05, 'the band keeps going at the tempo it was given');
    });
  }

  it('the speed of the hand alone does not change the tempo', () => {
    const run = (scale) => {
      const pipeline = createPipeline(BAND_PRESET.rules);
      let last;
      patternFrames({ bpm: 90, bars: 5, scale }).frames.forEach((frame) => {
        last = pipeline.step(frame);
      });
      return last.params;
    };
    const small = run(0.5);
    const large = run(1.5);
    assert.ok(Math.abs(small.tempo - large.tempo) < 0.03);
    assert.ok(large.volume > small.volume + 0.1, 'a bigger pattern asks for more sound');
  });

  it('an open left hand sets intensity by its height; a cueing hand leaves it alone', () => {
    const pipeline = createPipeline(BAND_PRESET.rules);
    let last;
    for (let i = 0; i < 60; i += 1) last = pipeline.step({ timestamp: 1000 + i * 33, hands: [leftAt(0.3, 0.12, 'open')] });
    assert.ok(last.params.energy > 0.9);
    for (let i = 60; i < 120; i += 1) last = pipeline.step({ timestamp: 1000 + i * 33, hands: [leftAt(0.3, 0.85, 'open')] });
    assert.ok(last.params.energy < 0.1);
    const before = last.params.energy;
    for (let i = 120; i < 150; i += 1) last = pipeline.step({ timestamp: 1000 + i * 33, hands: [leftAt(0.3, 0.12, 'two')] });
    assert.equal(last.params.energy, before);
  });

  it('fingers held still over a section call for that passage on the next swung eighth', () => {
    const intents = hold(createPipeline(BAND_PRESET.rules), leftAt(0.7, 0.15, 'two'), 26);
    assert.equal(intents.length, 1);
    assert.equal(intents[0].quantize, 'swing');
    assert.deepEqual(intents[0].actions, [{ type: 'setLevel', track: 'trumpets', level: 2 }]);
  });

  it('a fist held over a section cuts it on the next swung eighth', () => {
    const intents = hold(createPipeline(BAND_PRESET.rules), leftAt(0.2, 0.85, 'fist'), 20);
    assert.equal(intents.length, 1);
    assert.equal(intents[0].quantize, 'swing');
    assert.deepEqual(intents[0].actions, [{ type: 'setLevel', track: 'piano', level: 0 }]);
  });

  it('a cue needs the hand to stay: a short stop does nothing, and progress is reported meanwhile', () => {
    const pipeline = createPipeline(BAND_PRESET.rules);
    assert.equal(hold(pipeline, leftAt(0.7, 0.15, 'two'), 8).length, 0);
    assert.equal(pipeline.last().arming.ruleId, 'cue-trumpets-2');
    assert.ok(pipeline.last().arming.progress > 0.3 && pipeline.last().arming.progress < 1);
  });

  it('a shaped hand travelling across the stage cues nobody on the way', () => {
    const pipeline = createPipeline(BAND_PRESET.rules);
    const intents = [...hold(pipeline, leftAt(0.7, 0.85, 'three'), 26)];
    // Saxes (front) to trumpets (back), through the trombones, in 1.3 s: slow, but moving.
    for (let i = 0; i < 40; i += 1) {
      intents.push(...pipeline.step({ timestamp: 1000 + (26 + i) * 33, hands: [leftAt(0.7, 0.85 - i * 0.0175, 'three')] }).intents);
    }
    intents.push(...hold(pipeline, leftAt(0.7, 0.15, 'three'), 26, 1000 + 66 * 33));
    assert.deepEqual(intents.map(({ actions }) => actions[0].track), ['saxes', 'trumpets']);
  });

  it('the beating right hand never cues, whatever shape it makes and whatever the tracker calls it', () => {
    const pipeline = createPipeline(BAND_PRESET.rules);
    const sides = createSideStabiliser();
    const { frames } = patternFrames({ bpm: 100, bars: 6 });
    const fisted = frames.map((frame, index) => ({
      ...frame,
      hands: frame.hands.map((hand) => ({
        // A fist while beating, labelled "left" every third frame.
        side: index % 3 === 0 ? 'left' : 'right',
        landmarks: makeHand({ x: hand.landmarks[0].x, y: hand.landmarks[0].y, pose: 'fist' }),
      })),
    }));
    const intents = fisted.flatMap((frame) => pipeline.step(sides.update(frame)).intents);
    assert.deepEqual(intents, []);
    assert.ok(Math.abs(pipeline.last().frame.features.pulseBpm - 100) < 5, 'and the beat is still followed');
  });

  it('a pose flickering past on the way to another does not fire', () => {
    const pipeline = createPipeline(BAND_PRESET.rules);
    const intents = [
      ...hold(pipeline, leftAt(0.7, 0.5, 'three'), 3),
      ...hold(pipeline, leftAt(0.7, 0.5, 'open'), 12, 1100),
    ];
    assert.equal(intents.length, 0);
  });

  describe('both hands', () => {
    const rightAt = (x, y, pose) => ({ side: 'right', landmarks: makeHand({ x: 1 - x, y: y + 0.04, pose }) });
    const holdBoth = (pose, frames = 24) => {
      const pipeline = createPipeline(BAND_PRESET.rules);
      const intents = [];
      for (let i = 0; i < frames; i += 1) {
        intents.push(...pipeline.step({ timestamp: 1000 + i * 33, hands: [leftAt(0.3, 0.5, pose), rightAt(0.7, 0.5, pose)] }).intents);
      }
      return intents;
    };

    it('two fingers on both hands change to chorus B at the next phrase, and cue no section', () => {
      const intents = holdBoth('two');
      assert.equal(intents.length, 1);
      assert.equal(intents[0].quantize, 'phrase');
      assert.deepEqual(intents[0].actions, [{ type: 'setScene', scene: 'B' }]);
    });

    it('one finger on both hands goes back to chorus A', () => {
      assert.deepEqual(holdBoth('point').map(({ actions }) => actions[0]), [{ type: 'setScene', scene: 'A' }]);
    });

    it('both hands open bring the whole band back together', () => {
      assert.deepEqual(holdBoth('open').map(({ actions }) => actions[0]), [{ type: 'releaseAll' }]);
    });

    it('three fingers on both hands change key at the next phrase, and cue no section', () => {
      assert.deepEqual(holdBoth('three').map(({ actions, quantize }) => [actions[0], quantize]), [[{ type: 'nextKey' }, 'phrase']]);
    });

    it('both fists are the final cut-off', () => {
      assert.deepEqual(holdBoth('fist').map(({ actions, quantize }) => [actions[0].type, quantize]), [['stopPlayback', 'bar']]);
    });

    it('the right hand joining late still makes it a two-hand gesture, not a cue', () => {
      const pipeline = createPipeline(BAND_PRESET.rules);
      const intents = hold(pipeline, leftAt(0.3, 0.5, 'two'), 10);
      for (let i = 10; i < 40; i += 1) {
        intents.push(...pipeline.step({ timestamp: 1000 + i * 33, hands: [leftAt(0.3, 0.5, 'two'), rightAt(0.7, 0.5, 'two')] }).intents);
      }
      assert.deepEqual(intents.map(({ actions }) => actions[0].type), ['setScene']);
    });
  });
});
