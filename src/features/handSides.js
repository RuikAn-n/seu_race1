/**
 * Decides which detected hand is the conductor's left and which the right.
 *
 * The hand tracker labels every hand in every frame on its own, and on a fast
 * moving hand that label flips for a frame or two. Taken at face value, the
 * beating right hand turns into a "left hand" now and then: the beat is lost
 * and whatever shape the hand happened to make is read as a cue.
 *
 * Hands do not swap places between two frames, so identity is kept by where
 * the hands are instead:
 *   two hands   match previous tracks; initialise from camera labels when
 *               they disagree with each other, otherwise use screen position
 *   one hand    it is whichever hand was last seen where it is now. A hand
 *               with no such history takes the tracker's label, and keeps
 *               it through later flips; only if the tracker goes on
 *               disagreeing most of the time was that first label the flip
 *
 * Works on tracker frames ({ hands: [{ side, landmarks }] }) and returns a
 * frame of the same shape with `side` corrected. At most one hand per side.
 */
const MEMORY_MS = 900;
const REACH = 0.3;
/** Share of recent frames in which the tracker must agree with the side a lone hand was given. */
const MIN_AGREEMENT = 0.45;
const other = (side) => (side === 'left' ? 'right' : 'left');

/** Palm centre in the mirrored picture (x = 0 is the conductor's left). */
const palm = (landmarks) => ({
  x: 1 - (landmarks[0].x + landmarks[9].x) / 2,
  y: (landmarks[0].y + landmarks[9].y) / 2,
});

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export const createSideStabiliser = () => {
  let last = { left: null, right: null }; // { x, y, time }
  let agreement = { left: 0.6, right: 0.6 };

  const reset = () => {
    last = { left: null, right: null };
    agreement = { left: 0.6, right: 0.6 };
  };

  const update = (frame) => {
    const { timestamp } = frame;
    const seen = frame.hands.map((hand) => ({ hand, at: palm(hand.landmarks) }));
    const recent = (side) => (last[side] && timestamp - last[side].time <= MEMORY_MS ? last[side] : null);
    const trackDistance = (side, at) => {
      const track = recent(side);
      if (!track) return Infinity;
      const dt = Math.min(65, timestamp - track.time);
      return distance(at, { x: track.x + track.vx * dt, y: track.y + track.vy * dt });
    };
    let assigned = [];

    if (seen.length >= 2) {
      // More than two detections are the same hand seen twice; keep the outer two.
      const ordered = [...seen].sort((a, b) => a.at.x - b.at.x);
      const [a, b] = [ordered[0], ordered.at(-1)];
      const normal = [trackDistance('left', a.at), trackDistance('right', b.at)];
      const crossed = [trackDistance('left', b.at), trackDistance('right', a.at)];
      const cost = (distances) => distances.reduce((sum, value) => sum + Math.min(REACH, value), 0);
      const noHistory = !recent('left') && !recent('right');
      const reverse = noHistory && a.hand.side !== b.hand.side
        ? a.hand.side === 'right'
        : cost(crossed) + 0.01 < cost(normal);
      assigned = reverse
        ? [['left', b], ['right', a]]
        : [['left', a], ['right', b]];
      agreement = { left: 0.6, right: 0.6 };
    } else if (seen.length === 1) {
      const [only] = seen;
      const toLeft = trackDistance('left', only.at);
      const toRight = trackDistance('right', only.at);
      let side;
      if (Math.min(toLeft, toRight) <= REACH) {
        side = toLeft <= toRight ? 'left' : 'right';
        agreement[side] += ((only.hand.side === side ? 1 : 0) - agreement[side]) * 0.04;
        if (!recent(side).paired && agreement[side] < MIN_AGREEMENT) {
          last[side] = null;
          side = other(side);
          agreement[side] = 0.6;
        }
      } else {
        side = only.hand.side === 'left' ? 'left' : 'right';
        agreement[side] = 0.6;
      }
      assigned = [[side, only]];
    }

    assigned.forEach(([side, { at }]) => {
      const previous = recent(side);
      const dt = previous ? timestamp - previous.time : 0;
      const moving = dt > 0 && dt <= 120 && distance(at, previous) <= REACH;
      last[side] = {
        ...at,
        time: timestamp,
        vx: moving ? (at.x - previous.x) / dt : 0,
        vy: moving ? (at.y - previous.y) / dt : 0,
        paired: assigned.length === 2 || previous?.paired === true,
      };
    });
    return { ...frame, hands: assigned.map(([side, { hand }]) => ({ ...hand, side })) };
  };

  return { update, reset };
};
