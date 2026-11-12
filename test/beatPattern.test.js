import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createBeatPatternTracker } from '../src/features/beatPattern.js';
import { createFeatureExtractor } from '../src/features/handFeatures.js';
import { conductingFrames, makeHand, patternFrames } from './helpers/hands.js';

/** Run frames through the feature extractor; collect what it said at each ictus. */
const follow = (frames) => {
  const features = createFeatureExtractor();
  const pulses = [];
  let last;
  frames.forEach((frame) => {
    last = features.update(frame);
    if (last.events.pulse) pulses.push({ time: last.events.pulseTime, beat: last.features.beatInBar, bpm: last.features.pulseBpm });
  });
  return { pulses, last };
};

const nearestBeat = (ictusTimes, time) =>
  ictusTimes.reduce((best, item) => (Math.abs(item.time - time) < Math.abs(best.time - time) ? item : best));

describe('beat pattern tracker', () => {
  for (const options of [{ bpm: 60 }, { bpm: 90 }, { bpm: 120 }, { bpm: 144 }, { bpm: 90, fps: 20 }, { bpm: 100, scale: 0.45 }, { bpm: 80, scale: 1.4 }]) {
    it(`reads tempo from the ictus points of a 4/4 pattern (${JSON.stringify(options)})`, () => {
      const { frames, ictusTimes } = patternFrames({ bars: 5, ...options });
      const { pulses, last } = follow(frames);
      assert.ok(Math.abs(last.features.pulseBpm - options.bpm) < options.bpm * 0.05, `got ${last.features.pulseBpm}`);
      // One pulse per beat, each within a frame or two of where the hand touched down.
      assert.ok(pulses.length >= ictusTimes.length - 1 && pulses.length <= ictusTimes.length, `${pulses.length} pulses`);
      pulses.forEach(({ time }) => assert.ok(Math.abs(nearestBeat(ictusTimes, time).time - time) < 70));
    });
  }

  it('tempo does not depend on how large or fast the hand moves', () => {
    const small = follow(patternFrames({ bpm: 100, scale: 0.5 }).frames).last.features;
    const large = follow(patternFrames({ bpm: 100, scale: 1.5 }).frames).last.features;
    assert.ok(Math.abs(small.pulseBpm - large.pulseBpm) < 3);
    assert.ok(large.beatSize > small.beatSize + 0.3, `${small.beatSize} vs ${large.beatSize}`);
  });

  it('recognises which beat of the bar each ictus is, within two bars', () => {
    const { frames, ictusTimes } = patternFrames({ bpm: 96, bars: 6 });
    const { pulses } = follow(frames);
    const late = pulses.filter(({ time }) => time > ictusTimes[7].time + 50);
    assert.ok(late.length >= 12);
    late.forEach(({ time, beat }) => assert.equal(beat, nearestBeat(ictusTimes, time).beat));
  });

  it('finds the downbeat wherever in the bar the conductor starts', () => {
    const { frames, ictusTimes } = patternFrames({ bpm: 110, bars: 5, startBeat: 3 });
    const { pulses } = follow(frames);
    pulses.slice(-8).forEach(({ time, beat }) => assert.equal(beat, nearestBeat(ictusTimes, time).beat));
  });

  it('survives landmark jitter', () => {
    const { frames, ictusTimes } = patternFrames({ bpm: 100, bars: 6, noise: 0.012 });
    const { pulses, last } = follow(frames);
    assert.ok(Math.abs(last.features.pulseBpm - 100) < 6);
    assert.ok(Math.abs(pulses.length - ictusTimes.length) <= 2, `${pulses.length} pulses for ${ictusTimes.length} beats`);
    const labelled = pulses.slice(-8).filter(({ beat }) => beat != null);
    labelled.forEach(({ time, beat }) => assert.equal(beat, nearestBeat(ictusTimes, time).beat));
    assert.ok(labelled.length >= 6);
  });

  it('follows an abrupt change of tempo within two beats', () => {
    const { frames, ictusTimes } = patternFrames({ bars: 5, tempoAt: (beat) => (beat < 8 ? 80 : 120) });
    const { pulses } = follow(frames);
    const after = pulses.filter(({ time }) => time > ictusTimes[10].time - 50);
    assert.ok(after.length >= 6);
    after.forEach(({ bpm }) => assert.ok(Math.abs(bpm - 120) < 6, `still at ${bpm}`));
  });

  it('gives a pulse but claims no pattern for a plain up-and-down bounce', () => {
    const { pulses, last } = follow(conductingFrames({ bpm: 90, seconds: 8 }));
    assert.ok(Math.abs(last.features.pulseBpm - 90) < 4);
    assert.ok(pulses.every(({ beat }) => beat == null));
  });

  it('counts flat sideways strokes as beats too', () => {
    const tracker = createBeatPatternTracker();
    let pulses = 0;
    for (let i = 0; i < 240; i += 1) {
      const time = i * 33;
      // Triangle wave left and right, 600 ms per stroke, no vertical bounce at all.
      const phase = (time / 600) % 2;
      const x = 0.6 + 0.16 * (phase < 1 ? phase : 2 - phase);
      if (tracker.update({ x, y: 0.6 }, time).ictus) pulses += 1;
    }
    assert.ok(pulses >= 11 && pulses <= 14, `${pulses} pulses`);
  });

  it('ignores a hand held still, and forgets the tempo when beating stops', () => {
    const tracker = createBeatPatternTracker();
    let pulses = 0;
    for (let i = 0; i < 300; i += 1) {
      if (tracker.update({ x: 0.7 + (i % 3) * 0.006, y: 0.5 + (i % 2 ? 0.01 : -0.01) }, i * 33).ictus) pulses += 1;
    }
    assert.equal(pulses, 0);

    const features = createFeatureExtractor();
    const { frames } = patternFrames({ bpm: 90, bars: 3 });
    frames.forEach((frame) => features.update(frame));
    const end = frames.at(-1).timestamp;
    let last;
    for (let i = 1; i <= 80; i += 1) {
      last = features.update({ timestamp: end + i * 33, hands: [{ side: 'right', landmarks: makeHand({ x: 0.3, y: 0.6 }) }] });
    }
    assert.equal(last.features.pulseBpm, null);
    assert.equal(last.features.beatInBar, null);
  });
});
