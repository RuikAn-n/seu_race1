import { lerp } from '../lib/math.js';
import { classifyPose } from './handPose.js';

/**
 * Who is in front of the camera: the conductor alone, or the conductor and a
 * second player, the guest, standing beside them.
 *
 * Only hands are tracked, so people are told apart by where their hands are.
 * Two hands are always the conductor's (one person may hold them wide apart).
 * Three or four hands are two people side by side: they are split where the
 * gap between neighbouring hands is widest, at most two hands a person. The
 * group nearer to where the conductor's hands have been is the conductor's;
 * whoever came later is the guest.
 *
 * A guest has to stay (joinMs) before they count, and is let go only after
 * their hands have been gone for a while (leaveMs), so a hand dropping out of
 * the picture for a moment changes nothing. While there is a guest, every
 * hand goes to whichever of the two it is nearer, so a guest showing a single
 * hand is not mistaken for the conductor's other hand.
 *
 * update(frame) takes a tracker frame ({ timestamp, hands: [{ side, landmarks }] })
 * and returns
 *   {
 *     frame,     // the same frame with the conductor's hands only (at most two)
 *     people,    // 1 or 2
 *     guest,     // null, or { present, hands, height, pose } of the guest's highest hand
 *     joined,    // true on the frame the guest starts to count
 *     left,      // true on the frame the guest is let go
 *   }
 */
export const PARTICIPANTS = {
  joinMs: 700,
  leaveMs: 1500,
  /** A candidate guest seen again within this many ms is the same one. */
  flickerMs: 300,
  /** A candidate guest further than this (picture widths) from the last one is somebody new. */
  reach: 0.3,
};

const SMOOTHING = 0.3;

/** Palm centre in the mirrored picture (x = 0 is the conductor's left). */
const palm = (landmarks) => ({
  x: 1 - (landmarks[0].x + landmarks[9].x) / 2,
  y: (landmarks[0].y + landmarks[9].y) / 2,
});

const meanX = (seen) => seen.reduce((sum, { at }) => sum + at.x, 0) / seen.length;

/**
 * Split hands ordered by x into two people, at most two hands each, and say
 * which group is the conductor's: the one nearest where the conductor has
 * been, or, with no such memory, the larger one at the widest gap.
 */
const split = (ordered, conductorX) => {
  let best = null;
  for (let cut = 1; cut < ordered.length; cut += 1) {
    if (cut > 2 || ordered.length - cut > 2) continue;
    const groups = [ordered.slice(0, cut), ordered.slice(cut)];
    const gap = ordered[cut].at.x - ordered[cut - 1].at.x;
    const conductor = conductorX == null
      ? (groups[0].length >= groups[1].length ? 0 : 1)
      : (Math.abs(meanX(groups[0]) - conductorX) <= Math.abs(meanX(groups[1]) - conductorX) ? 0 : 1);
    const miss = conductorX == null ? 0 : Math.abs(meanX(groups[conductor]) - conductorX);
    if (!best || miss < best.miss - 0.02 || (Math.abs(miss - best.miss) <= 0.02 && gap > best.gap)) {
      best = { miss, gap, conductor: groups[conductor], guest: groups[1 - conductor] };
    }
  }
  return best;
};

/** Each hand to the nearer of the two people, at most two hands each, nearest pairs first. */
const assign = (seen, conductorX, guestX) => {
  const pairs = seen.flatMap((item) => [
    { item, who: 'conductor', distance: Math.abs(item.at.x - conductorX) },
    { item, who: 'guest', distance: Math.abs(item.at.x - guestX) },
  ]).sort((a, b) => a.distance - b.distance);
  const groups = { conductor: [], guest: [] };
  const placed = new Set();
  pairs.forEach(({ item, who }) => {
    if (placed.has(item) || groups[who].length >= 2) return;
    groups[who].push(item);
    placed.add(item);
  });
  return groups;
};

const describe = (hands) => {
  if (!hands.length) return { present: false, hands: [], height: null, pose: null };
  const highest = hands.reduce((top, item) => (item.at.y < top.at.y ? item : top));
  return {
    present: true,
    hands: hands.map(({ hand }) => hand),
    height: 1 - highest.at.y,
    pose: classifyPose(highest.hand.landmarks),
  };
};

export const createParticipants = (options = {}) => {
  const config = { ...PARTICIPANTS, ...options };
  let conductorX = null;
  let guest = null; // { x, lastSeen }
  let candidate = null; // { x, since, lastSeen }

  const reset = () => {
    conductorX = null;
    guest = null;
    candidate = null;
  };

  const follow = (current, hands) => (hands.length ? (current == null ? meanX(hands) : lerp(current, meanX(hands), SMOOTHING)) : current);

  const update = (frame) => {
    const time = frame.timestamp;
    const seen = frame.hands.map((hand) => ({ hand, at: palm(hand.landmarks) }));
    let conductorHands = seen;
    let guestHands = [];
    let joined = false;
    let left = false;

    if (guest) {
      ({ conductor: conductorHands, guest: guestHands } = assign(seen, conductorX ?? 0.5, guest.x));
      if (guestHands.length) {
        guest.x = follow(guest.x, guestHands);
        guest.lastSeen = time;
      } else if (time - guest.lastSeen > config.leaveMs) {
        guest = null;
        left = true;
      }
    } else if (seen.length >= 3) {
      ({ conductor: conductorHands, guest: guestHands } = split([...seen].sort((a, b) => a.at.x - b.at.x), conductorX));
      const x = meanX(guestHands);
      if (!candidate || time - candidate.lastSeen > config.flickerMs || Math.abs(candidate.x - x) > config.reach) {
        candidate = { x, since: time, lastSeen: time };
      } else {
        candidate.x = x;
        candidate.lastSeen = time;
      }
      if (time - candidate.since >= config.joinMs) {
        guest = { x, lastSeen: time };
        candidate = null;
        joined = true;
      } else {
        // Not a guest yet: their hands are nobody's, rather than the conductor's.
        guestHands = [];
      }
    } else if (candidate && time - candidate.lastSeen > config.flickerMs) {
      candidate = null;
    }

    if (conductorHands.length > 2) conductorHands = [...conductorHands].sort((a, b) => a.at.x - b.at.x).filter((_, index, all) => index === 0 || index === all.length - 1);
    conductorX = follow(conductorX, conductorHands);
    return {
      frame: { ...frame, hands: conductorHands.map(({ hand }) => hand) },
      people: guest ? 2 : 1,
      guest: guest ? describe(guestHands) : null,
      joined,
      left,
    };
  };

  return { update, reset, get people() { return guest ? 2 : 1; } };
};

/**
 * The passage the guest asks the horns for, from the height of their highest
 * hand: low 1, middle 2, high 3, a fist 0 (the horns rest). Hysteresis keeps a
 * hand on a boundary from flipping between two.
 */
export const GUEST_BANDS = { low: 0.4, high: 0.62, margin: 0.04 };

export const guestLevelFor = ({ height, pose }, previous = 2) => {
  if (pose === 'fist') return 0;
  const { low, high, margin } = GUEST_BANDS;
  const lowEdge = low + (previous === 1 ? margin : previous >= 2 ? -margin : 0);
  const highEdge = high + (previous === 3 ? -margin : margin);
  if (height < lowEdge) return 1;
  if (height > highEdge) return 3;
  return 2;
};
