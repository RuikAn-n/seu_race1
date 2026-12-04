import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GUEST_BANDS, PARTICIPANTS, createParticipants, guestLevelFor } from '../src/features/participants.js';
import { makeHand } from './helpers/hands.js';

/** A hand whose palm is at (x, y) in the mirrored picture the conductor sees. */
const at = (x, y = 0.5, pose = 'open', side = 'right') => ({ side, landmarks: makeHand({ x: 1 - x, y: y + 0.04, pose }) });
const CONDUCTOR = [at(0.25, 0.5, 'open', 'left'), at(0.5, 0.5, 'open', 'right')];

/** Feed `hands` every 33 ms from `from` for `ms`; returns every result. */
const feed = (participants, hands, ms, from) => {
  const results = [];
  for (let time = from; time < from + ms; time += 33) results.push(participants.update({ timestamp: time, hands }));
  return results;
};

const palmX = (hand) => 1 - (hand.landmarks[0].x + hand.landmarks[9].x) / 2;
/** Palm positions where the hands were put (the palm centre sits a little off the wrist). */
const near = (actual, expected) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((x, index) => assert.ok(Math.abs(x - expected[index]) < 0.03, `${x} is not near ${expected[index]}`));
};

describe('participants', () => {
  it('two hands are always the conductor, however far apart', () => {
    const participants = createParticipants();
    const results = feed(participants, [at(0.1), at(0.9)], 3000, 0);
    assert.ok(results.every(({ people, frame }) => people === 1 && frame.hands.length === 2));
  });

  it('a second person beside the conductor counts once they stay, and their hands are kept apart', () => {
    const participants = createParticipants();
    feed(participants, CONDUCTOR, 500, 0);
    const guest = [at(0.8, 0.5), at(0.92, 0.5)];
    const results = feed(participants, [...CONDUCTOR, ...guest], 1500, 500);
    const joinedAt = results.findIndex(({ joined }) => joined);
    assert.ok(joinedAt > 0, 'the guest joins');
    assert.equal(results.filter(({ joined }) => joined).length, 1, 'once');
    assert.ok(joinedAt * 33 >= PARTICIPANTS.joinMs - 33, 'not before they have stayed');
    // Before and after joining, the conductor conducts with their own two hands only.
    results.forEach(({ frame }) => {
      assert.equal(frame.hands.length, 2);
      frame.hands.forEach((hand) => assert.ok(palmX(hand) < 0.6));
    });
    const last = results.at(-1);
    assert.equal(last.people, 2);
    assert.equal(last.guest.hands.length, 2);
    assert.ok(Math.abs(last.guest.height - 0.5) < 0.05);
  });

  it('a hand flashing past does not make a second person', () => {
    const participants = createParticipants();
    feed(participants, CONDUCTOR, 500, 0);
    const results = [
      ...feed(participants, [...CONDUCTOR, at(0.85)], 400, 500),
      ...feed(participants, CONDUCTOR, 600, 900),
      ...feed(participants, [...CONDUCTOR, at(0.85)], 400, 1500),
    ];
    assert.ok(results.every(({ people, joined }) => people === 1 && !joined));
  });

  it('a conductor with arms wide keeps both hands; the guest is the one further out', () => {
    const participants = createParticipants();
    const wide = [at(0.15, 0.5, 'open', 'left'), at(0.6, 0.5, 'open', 'right')];
    feed(participants, wide, 500, 0);
    const last = feed(participants, [...wide, at(0.88)], 1200, 500).at(-1);
    assert.equal(last.people, 2);
    near(last.frame.hands.map(palmX), [0.15, 0.6]);
    near([palmX(last.guest.hands[0])], [0.88]);
  });

  it('once in, a guest showing one hand is still the guest, not the conductor\'s other hand', () => {
    const participants = createParticipants();
    feed(participants, CONDUCTOR, 500, 0);
    feed(participants, [...CONDUCTOR, at(0.8), at(0.9)], 1200, 500);
    // The conductor drops a hand and the guest shows one: still two people, one hand each.
    const last = feed(participants, [CONDUCTOR[1], at(0.85, 0.3)], 600, 1700).at(-1);
    assert.equal(last.people, 2);
    assert.equal(last.frame.hands.length, 1);
    near([palmX(last.frame.hands[0])], [0.5]);
    assert.equal(last.guest.hands.length, 1);
    assert.ok(last.guest.height > 0.65);
  });

  it('the guest is let go only after their hands have been gone a while', () => {
    const participants = createParticipants();
    feed(participants, CONDUCTOR, 500, 0);
    feed(participants, [...CONDUCTOR, at(0.8), at(0.9)], 1200, 500);
    const brief = feed(participants, CONDUCTOR, 800, 1700);
    assert.ok(brief.every(({ people, left }) => people === 2 && !left), 'a moment out of the picture changes nothing');
    assert.equal(brief.at(-1).guest.present, false);
    const back = feed(participants, [...CONDUCTOR, at(0.85)], 200, 2500);
    assert.equal(back.at(-1).guest.present, true);
    const gone = feed(participants, CONDUCTOR, PARTICIPANTS.leaveMs + 300, 2700);
    assert.equal(gone.filter(({ left }) => left).length, 1);
    assert.equal(gone.at(-1).people, 1);
    assert.equal(gone.at(-1).guest, null);
  });

  it('reset forgets everyone', () => {
    const participants = createParticipants();
    feed(participants, [...CONDUCTOR, at(0.8), at(0.9)], 1500, 0);
    assert.equal(participants.people, 2);
    participants.reset();
    assert.equal(participants.people, 1);
  });
});

describe('guestLevelFor', () => {
  const { low, high, margin } = GUEST_BANDS;
  it('low, middle and high hands ask for passages 1, 2 and 3; a fist rests the horns', () => {
    assert.equal(guestLevelFor({ height: 0.2, pose: 'open' }), 1);
    assert.equal(guestLevelFor({ height: 0.5, pose: 'open' }), 2);
    assert.equal(guestLevelFor({ height: 0.85, pose: 'point' }), 3);
    assert.equal(guestLevelFor({ height: 0.85, pose: 'fist' }), 0);
  });

  it('a hand on a boundary keeps the passage it had', () => {
    assert.equal(guestLevelFor({ height: high + margin / 2, pose: 'open' }, 2), 2);
    assert.equal(guestLevelFor({ height: high + margin / 2, pose: 'open' }, 3), 3);
    assert.equal(guestLevelFor({ height: low - margin / 2, pose: 'open' }, 2), 2);
    assert.equal(guestLevelFor({ height: low - margin / 2, pose: 'open' }, 1), 1);
  });
});
