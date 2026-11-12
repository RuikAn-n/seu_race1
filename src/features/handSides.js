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
 *   two hands   the one further left in the mirrored picture is the left hand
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
    let assigned = [];

    if (seen.length >= 2) {
      // More than two detections are the same hand seen twice; keep the outer two.
      const ordered = [...seen].sort((a, b) => a.at.x - b.at.x);
      assigned = [['left', ordered[0]], ['right', ordered.at(-1)]];
      agreement = { left: 0.6, right: 0.6 };
    } else if (seen.length === 1) {
      const [only] = seen;
      const toLeft = recent('left') ? distance(only.at, recent('left')) : Infinity;
      const toRight = recent('right') ? distance(only.at, recent('right')) : Infinity;
      let side;
      if (Math.min(toLeft, toRight) <= REACH) {
        side = toLeft <= toRight ? 'left' : 'right';
        agreement[side] += ((only.hand.side === side ? 1 : 0) - agreement[side]) * 0.04;
        if (agreement[side] < MIN_AGREEMENT) {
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
      last[side] = { ...at, time: timestamp };
    });
    return { ...frame, hands: assigned.map(([side, { hand }]) => ({ ...hand, side })) };
  };

  return { update, reset };
};
