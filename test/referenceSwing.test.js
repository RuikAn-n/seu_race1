import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReferenceSwingTracker, referenceSwingPosition } from '../src/features/referenceSwing.js';

function sample(position, duration, { noisy = false } = {}) {
  const tracker = createReferenceSwingTracker();
  const beats = [];
  let i = 0;
  for (let time = 0; time < duration; time += [37, 43, 48, 58][i++ % 4]) {
    const missing = noisy && i % 13 === 0;
    const jitter = noisy ? 0.011 * Math.sin(i * 2.6) + 0.005 * Math.cos(i * 1.9) : 0;
    const result = tracker.update(missing ? null : position(time) + jitter, time);
    if (result.bpm != null) beats.push({ ...result, reportedAt: time });
  }
  return beats;
}

test('a synchronized swing stays at 90 BPM through irregular frames and jitter', () => {
  const beats = sample((time) => 0.3 + 0.4 * referenceSwingPosition(time), 8500, { noisy: true });
  assert.ok(beats.length >= 8);
  assert.ok(beats.slice(2).every(({ bpm }) => bpm === 90), JSON.stringify(beats));
});

test('uneven outgoing and returning strokes have one tempo across a full swing', () => {
  const beats = sample((time) => {
    const phase = time % 1200;
    const angle = phase < 480 ? Math.PI * phase / 480 : Math.PI * (1 + (phase - 480) / 720);
    return 0.5 - 0.2 * Math.cos(angle);
  }, 8500, { noisy: true });
  assert.ok(beats.length >= 8);
  assert.ok(beats.slice(2).every(({ bpm }) => Math.abs(bpm - 100) < 5), JSON.stringify(beats));
});

test('the estimate follows intentional changes in swing speed', () => {
  const beats = sample((time) => {
    const angle = Math.PI * (Math.min(time, 4000) / 800 + Math.max(time - 4000, 0) / 500);
    return 0.5 - 0.22 * Math.cos(angle);
  }, 9000);
  assert.ok(beats.some(({ time, bpm }) => time < 4000 && Math.abs(bpm - 75) < 4));
  assert.ok(beats.slice(-3).every(({ bpm }) => Math.abs(bpm - 120) < 5));
});

test('one late endpoint does not briefly drop the synchronized tempo', () => {
  const endpoints = Array.from({ length: 15 }, (_, i) => i * (60_000 / 90) + (i === 6 ? 175 : 0));
  const beats = sample((time) => {
    const next = endpoints.findIndex((endpoint) => endpoint > time);
    const elapsed = (time - endpoints[next - 1]) / (endpoints[next] - endpoints[next - 1]);
    return 0.5 - 0.23 * Math.cos(Math.PI * (next - 1 + elapsed));
  }, 8500);
  assert.ok(beats.length >= 9);
  assert.ok(beats.slice(2).every(({ bpm }) => bpm === 90), JSON.stringify(beats));
});

test('a small reversal halfway through a stroke does not produce an extra beat', () => {
  const beats = sample((time) => {
    const inset = time % (60_000 / 90);
    const direction = Math.floor(time / (60_000 / 90)) % 2 ? -1 : 1;
    const hesitation = inset >= 340 && inset <= 460 ? 0.095 * Math.sin(Math.PI * (inset - 340) / 120) : 0;
    return 0.27 + 0.46 * referenceSwingPosition(time) - direction * hesitation;
  }, 8500);
  assert.ok(beats.length >= 8 && beats.length <= 12, JSON.stringify(beats));
  assert.ok(beats.slice(2).every(({ bpm }) => bpm === 90), JSON.stringify(beats));
});

test('a swing near 90 BPM snaps to 90 even when it is out of phase with the ball', () => {
  const beats = sample((time) => 0.5 - 0.24 * Math.cos(Math.PI * (time * 88 / 60_000 + 0.5)), 8000, { noisy: true });
  assert.ok(beats.length >= 8);
  assert.ok(beats.slice(2).every(({ bpm }) => bpm === 90), JSON.stringify(beats));
});

for (const target of [120, 72]) {
  test(`a clear change from 90 to ${target} BPM is reflected by the second new interval`, () => {
    const changeAt = 4000;
    const newInterval = 60_000 / target;
    const beats = sample((time) => {
      const angle = Math.PI * (Math.min(time, changeAt) * 90 / 60_000 + Math.max(time - changeAt, 0) / newInterval);
      return 0.5 - 0.23 * Math.cos(angle);
    }, 8500, { noisy: true });
    const change = beats.find(({ time, bpm }) => time > changeAt && Math.abs(bpm - target) <= 6);
    assert.ok(change && change.reportedAt < changeAt + 2 * newInterval + 210, JSON.stringify(beats));
  });
}
