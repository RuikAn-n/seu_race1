import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createBeatPatternTracker } from '../src/features/beatPattern.js';
import { createFeatureExtractor } from '../src/features/handFeatures.js';
import { createSideStabiliser } from '../src/features/handSides.js';
import { readFileSync } from 'node:fs';
import { conductingFrames, makeHand, patternFrames, realBeating, roughen } from './helpers/hands.js';

const REAL = JSON.parse(readFileSync(new URL('./fixtures/real-beating-90bpm.json', import.meta.url), 'utf8'));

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

  it('follows an abrupt change of tempo within three beats', () => {
    const { frames, ictusTimes } = patternFrames({ bars: 5, tempoAt: (beat) => (beat < 8 ? 80 : 120) });
    const { pulses } = follow(frames);
    const after = pulses.filter(({ time }) => time > ictusTimes[11].time - 50);
    assert.ok(after.length >= 5);
    after.forEach(({ bpm }) => assert.ok(Math.abs(bpm - 120) < 8, `still at ${bpm}`));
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

  it('keeps the tempo through false turns between beats and beats the camera missed', () => {
    const tracker = createBeatPatternTracker();
    const beat = 600; // 100 BPM
    const bounce = (time) => {
      const s = (time % beat) / beat;
      return { x: 0.7, y: 0.7 - 0.2 * Math.sin(Math.PI * s) };
    };
    let last;
    let pulses = 0;
    for (let time = 0; time < 12000; time += 33) {
      const point = bounce(time);
      // A twitch on the way up, once a bar, and one beat in eight hidden from the camera.
      if (Math.floor(time / beat) % 4 === 2 && (time % beat) > 200 && (time % beat) < 300) point.y += 0.05;
      const hiddenBeat = Math.floor((time + 150) / beat) % 8 === 5 && Math.abs(((time + 150) % beat) - 150) < 150;
      last = tracker.update(hiddenBeat ? null : point, time);
      if (last.ictus) pulses += 1;
    }
    assert.ok(Math.abs(last.bpm - 100) < 4, `got ${last.bpm}`);
    assert.ok(pulses <= 20, `${pulses} pulses for 20 beats`);
  });

  it('reads the same pattern the same way whether the conductor stands near or far', () => {
    const run = (zoom) => {
      const tracker = createBeatPatternTracker();
      let last;
      patternFrames({ bpm: 96, bars: 5 }).frames.forEach(({ timestamp, hands }) => {
        const [wrist, , , , , , , , , knuckle] = hands[0].landmarks;
        const x = 0.5 + (1 - (wrist.x + knuckle.x) / 2 - 0.5) * zoom;
        const y = 0.5 + ((wrist.y + knuckle.y) / 2 - 0.5) * zoom;
        last = tracker.update({ x, y, scale: 0.08 * zoom }, timestamp);
      });
      return last;
    };
    const near = run(1.3);
    const far = run(0.45);
    assert.ok(Math.abs(far.bpm - 96) < 4 && Math.abs(near.bpm - 96) < 4, `${far.bpm} / ${near.bpm}`);
    assert.ok(Math.abs(far.size - near.size) < 0.1, `${far.size} vs ${near.size}`);
    assert.ok(far.beatInBar != null);
  });

  for (const seed of [1, 2, 3, 4]) {
    it(`holds up on a rough camera feed: dropped frames, lost hands, wrong labels (seed ${seed})`, () => {
      const { frames, ictusTimes } = patternFrames({ bpm: 92, bars: 8, noise: 0.008 });
      const sides = createSideStabiliser();
      const { pulses, last } = follow(roughen(frames, { seed }).map((frame) => sides.update(frame)));
      const settled = pulses.slice(-8).map(({ bpm }) => bpm).filter(Boolean).sort((a, b) => a - b);
      assert.ok(Math.abs(settled[Math.floor(settled.length / 2)] - 92) < 4, `settled at ${settled}`);
      const second = pulses.filter(({ time }) => time > ictusTimes[8].time);
      // Tempo stays put once found, and no beat is counted twice.
      second.forEach(({ bpm }) => assert.ok(bpm == null || Math.abs(bpm - 92) < 12, `wandered to ${bpm}`));
      assert.ok(second.length <= 24 && second.length >= 17, `${second.length} pulses for 24 beats`);
      const labelled = second.filter(({ beat }) => beat != null);
      const right = labelled.filter(({ time, beat }) => beat === nearestBeat(ictusTimes, time).beat);
      assert.ok(labelled.length >= 12 && right.length / labelled.length > 0.85, `${right.length}/${labelled.length} beats placed right`);
    });
  }
});

describe('real camera recording', () => {
  const tempoOver = (frames) => {
    const sides = createSideStabiliser();
    const features = createFeatureExtractor();
    const readings = [];
    frames.forEach((frame) => {
      const { pulseBpm } = features.update(sides.update(frame)).features;
      if (pulseBpm) readings.push({ time: frame.timestamp, bpm: pulseBpm });
    });
    return readings;
  };

  it('finds the tempo of a hand that is unseen in most downstrokes, within a few seconds', () => {
    const frames = realBeating(REAL);
    const readings = tempoOver(frames);
    assert.ok(readings.length > frames.length * 0.6, `a tempo in only ${readings.length} of ${frames.length} frames`);
    assert.ok(readings[0].time - frames[0].timestamp < 4500, 'first reading came late');
    const settled = readings.filter(({ time }) => time - frames[0].timestamp > 4000);
    settled.forEach(({ bpm }) => assert.ok(Math.abs(bpm - 90) < 9, `read ${bpm.toFixed(1)}`));
  });

  for (const speed of [0.8, 1.25]) {
    it(`reads the same movement played at ${speed}x as ${Math.round(90 * speed)} BPM`, () => {
      const frames = realBeating(REAL, { speed });
      const settled = tempoOver(frames).filter(({ time }) => time - frames[0].timestamp > 5000 / speed);
      assert.ok(settled.length > 20);
      const bpms = settled.map(({ bpm }) => bpm).sort((a, b) => a - b);
      assert.ok(Math.abs(bpms[bpms.length >> 1] - 90 * speed) < 9 * speed, `median ${bpms[bpms.length >> 1].toFixed(1)}`);
    });
  }

  it('follows when the conductor pushes the tempo from 90 to 112', () => {
    const slow = realBeating(REAL);
    const fast = realBeating(REAL, { speed: 1.25 }).map((frame) => ({ ...frame, timestamp: frame.timestamp + slow.at(-1).timestamp }));
    const readings = tempoOver([...slow, ...fast]);
    const late = readings.filter(({ time }) => time > fast[0].timestamp + 6000).map(({ bpm }) => bpm).sort((a, b) => a - b);
    assert.ok(late.length > 10);
    assert.ok(Math.abs(late[late.length >> 1] - 112.5) < 10, `median ${late[late.length >> 1].toFixed(1)}`);
  });
});

describe('hand sides', () => {
  const hand = (side, x, y = 0.5) => ({ side, landmarks: makeHand({ x: 1 - x, y }) });
  const sidesOf = (frame) => frame.hands.map(({ side }) => side).join(',');

  it('with two hands, the one on the conductor\'s left is the left hand, whatever the tracker says', () => {
    const sides = createSideStabiliser();
    const out = sides.update({ timestamp: 0, hands: [hand('left', 0.75), hand('left', 0.25)] });
    assert.deepEqual(out.hands.map(({ side, landmarks }) => [side, landmarks[0].x < 0.5]), [['left', false], ['right', true]]);
  });

  it('a hand keeps its side when the label flips or the other hand leaves', () => {
    const sides = createSideStabiliser();
    sides.update({ timestamp: 0, hands: [hand('left', 0.25), hand('right', 0.75)] });
    assert.equal(sidesOf(sides.update({ timestamp: 33, hands: [hand('left', 0.74)] })), 'right');
    // The right hand beats its way across the middle of the picture, alone.
    let out;
    for (let i = 2; i < 60; i += 1) out = sides.update({ timestamp: i * 33, hands: [hand(i % 3 ? 'right' : 'left', 0.74 - i * 0.005)] });
    assert.equal(sidesOf(out), 'right');
  });

  it('keeps the right hand through a crossing and consecutive wrong labels', () => {
    const sides = createSideStabiliser();
    sides.update({ timestamp: 0, hands: [hand('left', 0.2), hand('right', 0.8)] });
    sides.update({ timestamp: 33, hands: [hand('left', 0.4), hand('right', 0.6)] });
    const crossed = sides.update({ timestamp: 66, hands: [hand('left', 0.4), hand('right', 0.6)] });
    assert.equal(crossed.hands.find(({ side }) => side === 'right').landmarks[0].x, hand('right', 0.4).landmarks[0].x);
    let lone;
    for (let i = 3; i < 25; i += 1) lone = sides.update({ timestamp: i * 33, hands: [hand('left', 0.35)] });
    assert.equal(sidesOf(lone), 'right');
  });

  it('a lone hand with no history takes the tracker\'s label, wherever it is', () => {
    const sides = createSideStabiliser();
    // The left hand reaching across to the horns after the right hand has dropped.
    sides.update({ timestamp: 0, hands: [hand('right', 0.75, 0.7)] });
    assert.equal(sidesOf(sides.update({ timestamp: 2000, hands: [hand('left', 0.7, 0.15)] })), 'left');
  });

  it('a first label that was the flip is corrected once the tracker keeps disagreeing', () => {
    const sides = createSideStabiliser();
    let out = sides.update({ timestamp: 0, hands: [hand('left', 0.7)] }); // really the right hand
    assert.equal(sidesOf(out), 'left');
    for (let i = 1; i < 40; i += 1) out = sides.update({ timestamp: i * 33, hands: [hand(i % 6 ? 'right' : 'left', 0.7)] });
    assert.equal(sidesOf(out), 'right');
  });
});
