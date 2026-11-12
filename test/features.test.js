import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createBeatDetector } from '../src/features/beatDetector.js';
import { STAGE_ZONES, zoneAt } from '../src/config/stage.js';
import { createFeatureExtractor } from '../src/features/handFeatures.js';
import { classifyPose } from '../src/features/handPose.js';
import { conductingFrames, makeHand } from './helpers/hands.js';

const detectBpm = (frames) => {
  const detector = createBeatDetector();
  let ictusCount = 0;
  let last = null;
  frames.forEach(({ timestamp, hands }) => {
    const right = hands.find((hand) => hand.side === 'right');
    last = detector.update(right ? right.landmarks[0].y : null, timestamp);
    if (last.ictus) ictusCount += 1;
  });
  return { bpm: last.bpm, ictusCount };
};

describe('classifyPose', () => {
  for (const pose of ['open', 'fist', 'point', 'two', 'three']) {
    it(`recognises ${pose} at different scales and positions`, () => {
      for (const scale of [0.6, 1, 1.5]) {
        for (const [x, y] of [[0.2, 0.8], [0.5, 0.5], [0.8, 0.4]]) {
          assert.equal(classifyPose(makeHand({ x, y, pose, scale })), pose);
        }
      }
    });
  }

  it('keeps a fist when foreshortening pushes a fingertip past its PIP joint (regression)', () => {
    const hand = makeHand({ pose: 'fist' });
    // A fist turned towards the camera: the tip reads farther from the wrist
    // than the PIP, which used to make the finger "extended", but stays on the palm.
    hand[20] = { x: hand[17].x, y: hand[0].y - 0.125, z: 0 };
    assert.equal(classifyPose(hand), 'fist');
    hand[8] = { x: hand[5].x, y: hand[0].y - 0.125, z: 0 };
    assert.equal(classifyPose(hand), 'fist');
  });

  it('treats one loose ring or pinky finger as a fist, but a loose index as a point', () => {
    const hand = makeHand({ pose: 'fist' });
    const open = makeHand({ pose: 'open' });
    for (const joint of [17, 18, 19, 20]) hand[joint] = open[joint];
    assert.equal(classifyPose(hand), 'fist');
    assert.equal(classifyPose(makeHand({ pose: 'point' })), 'point');
  });

  it('returns unknown for missing landmarks', () => {
    assert.equal(classifyPose(null), 'unknown');
    assert.equal(classifyPose([]), 'unknown');
  });
});

describe('beat detector', () => {
  for (const bpm of [60, 90, 120, 150]) {
    it(`estimates ${bpm} BPM from a clean 30 fps stroke`, () => {
      const { bpm: estimate } = detectBpm(conductingFrames({ bpm, seconds: 8 }));
      assert.ok(Math.abs(estimate - bpm) < bpm * 0.05, `got ${estimate}`);
    });
  }

  it('is robust to landmark jitter', () => {
    const { bpm, ictusCount } = detectBpm(conductingFrames({ bpm: 90, seconds: 8, noise: 0.015 }));
    assert.ok(Math.abs(bpm - 90) < 5, `got ${bpm}`);
    // 8 s at 90 BPM = 12 beats; jitter must not create extra ictus events.
    assert.ok(ictusCount >= 10 && ictusCount <= 13, `got ${ictusCount} ictus events`);
  });

  it('ignores a still hand with jitter', () => {
    const detector = createBeatDetector();
    let ictus = 0;
    for (let i = 0; i < 300; i += 1) {
      const y = 0.5 + (i % 2 ? 0.01 : -0.01);
      if (detector.update(y, i * 33).ictus) ictus += 1;
    }
    assert.equal(ictus, 0);
  });

  it('resets when the hand disappears', () => {
    const detector = createBeatDetector();
    conductingFrames({ bpm: 90, seconds: 4 }).forEach(({ timestamp, hands }) =>
      detector.update(hands[0].landmarks[0].y, timestamp),
    );
    assert.equal(detector.update(null, 99999).bpm, null);
  });
});

describe('stage zones', () => {
  it('cover the whole picture without overlapping', () => {
    for (let x = 0.01; x < 1; x += 0.049) {
      for (let y = 0.01; y < 1; y += 0.049) {
        const hits = STAGE_ZONES.filter(({ rect: [left, top, right, bottom] }) => x >= left && x < right && y >= top && y < bottom);
        assert.equal(hits.length, 1, `(${x.toFixed(2)}, ${y.toFixed(2)})`);
      }
    }
  });

  it('seat the band as the conductor sees it', () => {
    assert.equal(zoneAt(0.7, 0.85), 'saxes'); // front row, right
    assert.equal(zoneAt(0.7, 0.5), 'trombones');
    assert.equal(zoneAt(0.7, 0.1), 'trumpets'); // back row
    assert.equal(zoneAt(0.2, 0.85), 'piano'); // rhythm section on the left
    assert.equal(zoneAt(0.2, 0.1), 'drums');
    assert.equal(zoneAt(0.03, 0.2), 'form:B');
    assert.equal(zoneAt(1.2, -0.3), 'trumpets', 'a hand just outside the picture still counts');
  });

  it('holds the current zone until the hand has clearly left it', () => {
    assert.equal(zoneAt(0.7, 0.67, 'trombones'), 'trombones');
    assert.equal(zoneAt(0.7, 0.67, 'saxes'), 'saxes');
    assert.equal(zoneAt(0.7, 0.72, 'trombones'), 'saxes');
  });

  it('reports the left hand in the mirrored picture the conductor sees', () => {
    const features = createFeatureExtractor();
    // Camera x 0.25 is the conductor's right-hand side of the screen.
    const frame = features.update({ timestamp: 0, hands: [{ side: 'left', landmarks: makeHand({ x: 0.25, y: 0.2, pose: 'two' }) }] });
    assert.equal(frame.hands.left.pose, 'two');
    assert.ok(Math.abs(frame.hands.left.x - 0.76) < 0.02);
    assert.equal(frame.hands.left.zone, 'trumpets');
  });
});
