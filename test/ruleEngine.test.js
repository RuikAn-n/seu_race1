import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PARAMS } from '../src/config/project.js';
import { applyMap, createRuleEngine, evaluateCondition, validateRules } from '../src/rules/ruleEngine.js';

const hand = (present, pose = 'open') => ({ present, pose, landmarks: null });
const frame = (timestamp, { left = hand(false), right = hand(false), features = {}, events = {} } = {}) => ({
  timestamp,
  count: Number(left.present) + Number(right.present),
  hands: { left, right },
  features: { rightMotion: 0, leftHeight: null, leftHeightSmoothed: 0.5, beatBpm: null, ...features },
  events: { ictus: false, ...events },
});

const trigger = (overrides = {}) => ({
  id: 'fist',
  type: 'trigger',
  when: { hand: 'left', pose: 'fist' },
  actions: [{ type: 'disableTrack', track: 'piano' }],
  ...overrides,
});

const fistFrame = (t) => frame(t, { left: hand(true, 'fist') });
const openFrame = (t) => frame(t, { left: hand(true, 'open') });

describe('validateRules', () => {
  const opts = { params: PARAMS, tracks: ['piano', 'soul'] };
  const cases = [
    [[{ type: 'trigger' }], /missing id/],
    [[trigger(), trigger()], /duplicate id/],
    [[trigger({ when: { hand: 'middle' } })], /unknown hand/],
    [[trigger({ when: { hand: 'left', pose: 'peace' } })], /unknown pose/],
    [[trigger({ when: { feature: 'nope', gt: 1 } })], /unknown feature/],
    [[trigger({ when: { feature: 'rightMotion' } })], /needs one of/],
    [[trigger({ actions: [{ type: 'explode' }] })], /unknown action/],
    [[trigger({ actions: [{ type: 'enableTrack', track: 'tuba' }] })], /unknown track/],
    [[trigger({ quantize: 'chorus' })], /quantize/],
    [[{ id: 'c', type: 'continuous', target: 'pan', when: { hand: 'left' }, input: 'leftHeight' }], /unknown target/],
    [[{ id: 'c', type: 'continuous', target: 'volume', when: { hand: 'left' }, input: 'x' }], /unknown input/],
    [[{ id: 'c', type: 'magic', when: { hand: 'left' } }], /unknown type/],
  ];
  cases.forEach(([rules, pattern], index) => {
    it(`rejects invalid rule set #${index + 1} (${pattern})`, () => {
      assert.throws(() => validateRules(rules, opts), pattern);
    });
  });

  it('error messages name the rule', () => {
    assert.throws(() => validateRules([trigger({ id: 'my-rule', quantize: 'x' })], opts), /Rule "my-rule"/);
  });
});

describe('conditions and mapping', () => {
  it('evaluates all/any/not, poses, features and events', () => {
    const f = frame(0, {
      left: hand(true, 'point'),
      features: { rightMotion: 0.4 },
      events: { ictus: true },
    });
    assert.equal(evaluateCondition({ hand: 'left', pose: 'point' }, f), true);
    assert.equal(evaluateCondition({ hand: 'right' }, f), false);
    assert.equal(evaluateCondition({ hand: 'right', present: false }, f), true);
    assert.equal(evaluateCondition({ feature: 'rightMotion', gt: 0.3, lte: 0.4 }, f), true);
    assert.equal(evaluateCondition({ feature: 'leftHeight', gt: 0 }, f), false); // null feature
    assert.equal(evaluateCondition({ event: 'ictus' }, f), true);
    assert.equal(
      evaluateCondition({ all: [{ hand: 'left' }, { not: { hand: 'right' } }, { any: [{ event: 'ictus' }, { hand: 'right' }] }] }, f),
      true,
    );
  });

  it('applyMap handles ranges, deadzone and clamping', () => {
    const map = { inRange: [0, 1], outRange: [0.78, 1.62], deadzone: 0.055, rest: 1 };
    assert.equal(applyMap(0.055, map), 1);
    assert.ok(Math.abs(applyMap(0.5, map) - 1.2) < 1e-12);
    assert.equal(applyMap(2, map), 1.62);
    assert.equal(applyMap(0.3, undefined), 0.3);
    assert.equal(applyMap(5, { inRange: [0, 10], outRange: [1, 0] }), 0.5);
  });
});

describe('continuous rules', () => {
  it('highest-priority matching rule wins per target; otherwise applies when none match', () => {
    const engine = createRuleEngine([
      { id: 'low', type: 'continuous', target: 'volume', when: { hand: 'left' }, input: 'leftHeight' },
      {
        id: 'high',
        type: 'continuous',
        target: 'volume',
        priority: 5,
        when: { hand: 'left', pose: 'fist' },
        input: 'leftHeight',
        map: { outRange: [0, 0] },
        otherwise: { value: 0.3 },
      },
    ]);
    const params = { volume: 0.7 };
    const open = frame(0, { left: hand(true, 'open'), features: { leftHeight: 0.9 } });
    const fist = frame(0, { left: hand(true, 'fist'), features: { leftHeight: 0.9 } });
    assert.deepEqual(engine.evaluate(open, params).params, { volume: 0.9 });
    assert.deepEqual(engine.evaluate(fist, params).params, { volume: 0 });
    assert.deepEqual(engine.evaluate(frame(0), params).params, { volume: 0.3 });
  });

  it('holds the value when no rule matches and there is no otherwise', () => {
    const engine = createRuleEngine([
      { id: 'v', type: 'continuous', target: 'volume', when: { hand: 'left' }, input: 'leftHeight' },
    ]);
    assert.deepEqual(engine.evaluate(frame(0), { volume: 0.4 }).params, {});
  });
});

describe('trigger rules', () => {
  it('fires once per gesture (edge-triggered) and re-arms after release', () => {
    const engine = createRuleEngine([trigger()]);
    const fired = [0, 33, 66, 99].map((t) => engine.evaluate(fistFrame(t), {}).intents.length);
    assert.deepEqual(fired, [1, 0, 0, 0]);
    engine.evaluate(openFrame(130), {});
    assert.equal(engine.evaluate(fistFrame(160), {}).intents.length, 1);
  });

  const heldFist = (engine, poses) => poses.reduce((count, [time, pose]) =>
    count + engine.evaluate(frame(time, pose ? { left: hand(true, pose) } : {}), {}).intents.length, 0);

  it('graceMs keeps the hold alive through tracking dropouts', () => {
    const rule = { when: { hand: 'left', pose: 'fist' }, holdMs: 180, graceMs: 200 };
    const flicker = [[0, 'fist'], [60, 'unknown'], [120, 'fist'], [180, null], [240, 'fist']];
    assert.equal(heldFist(createRuleEngine([trigger(rule)]), flicker), 1);
    assert.equal(heldFist(createRuleEngine([trigger({ ...rule, graceMs: 0 })]), flicker), 0);
  });

  it('a gap longer than graceMs restarts the hold, and a false frame never fires', () => {
    const rule = { when: { hand: 'left', pose: 'fist' }, holdMs: 180, graceMs: 200 };
    assert.equal(heldFist(createRuleEngine([trigger(rule)]), [[0, 'fist'], [300, 'open'], [310, 'fist'], [400, 'fist']]), 0);
    assert.equal(heldFist(createRuleEngine([trigger(rule)]), [[0, 'fist'], [190, 'open']]), 0);
  });

  it('requires the condition to hold for holdMs', () => {
    const engine = createRuleEngine([trigger({ holdMs: 100 })]);
    assert.equal(engine.evaluate(fistFrame(0), {}).intents.length, 0);
    assert.equal(engine.evaluate(fistFrame(66), {}).intents.length, 0);
    assert.equal(engine.evaluate(fistFrame(100), {}).intents.length, 1);
    // A brief flicker resets the hold timer.
    engine.evaluate(openFrame(130), {});
    assert.equal(engine.evaluate(fistFrame(160), {}).intents.length, 0);
  });

  it('respects cooldownMs across separate gestures', () => {
    const engine = createRuleEngine([trigger({ cooldownMs: 1000 })]);
    assert.equal(engine.evaluate(fistFrame(0), {}).intents.length, 1);
    engine.evaluate(openFrame(100), {});
    assert.equal(engine.evaluate(fistFrame(500), {}).intents.length, 0);
    assert.equal(engine.evaluate(fistFrame(1000), {}).intents.length, 1);
  });

  it('only the highest-priority rule of a group fires; the gesture is consumed', () => {
    const engine = createRuleEngine([
      trigger({ id: 'a', group: 'g', priority: 1, when: { hand: 'left' } }),
      trigger({ id: 'b', group: 'g', priority: 9, when: { hand: 'left', pose: 'fist' } }),
      trigger({ id: 'c', when: { hand: 'left' } }), // no group: independent
    ]);
    const first = engine.evaluate(fistFrame(0), {}).intents.map((intent) => intent.ruleId);
    assert.deepEqual(first.sort(), ['b', 'c']);
    // 'a' must not fire on the next frame just because 'b' is latched.
    assert.deepEqual(engine.evaluate(fistFrame(33), {}).intents, []);
  });

  it('carries quantize and actions into the intent', () => {
    const engine = createRuleEngine([trigger({ quantize: 'bar' })]);
    const [intent] = engine.evaluate(fistFrame(42), {}).intents;
    assert.deepEqual(intent, {
      ruleId: 'fist',
      actions: [{ type: 'disableTrack', track: 'piano' }],
      quantize: 'bar',
      time: 42,
    });
  });

  it('reset() clears latches', () => {
    const engine = createRuleEngine([trigger()]);
    engine.evaluate(fistFrame(0), {});
    engine.reset();
    assert.equal(engine.evaluate(fistFrame(10), {}).intents.length, 1);
  });
});
