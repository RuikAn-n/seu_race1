import { BIG_BAND_PARTS } from '../config/bigBand.js';
import { isCadenzaScene } from './form.js';

// Balance of the sixteen unnormalised Logic stems. The first chair carries
// the outline of a phrase, inner voices lean into its destination and the
// low reeds and brass answer with the bass. Pan is relative to centre.
const chairs = {
  //             dB    pan   shape at the top / middle / cadence
  alto1:        [1.4,   -8,   0.6,  0.2, -0.3],
  alto2:        [-2.1, -18,  -0.5,  0.1,  0.3],
  tenor1:       [-1.9,  12,   0.0,  0.6, -0.2],
  tenor2:       [-1.5,  19,  -0.7,  0.2,  0.4],
  bari:         [-3.2,   5,  -0.4, -0.3,  0.8],
  trumpet1:     [0.1,   -5,   0.4,  0.0,  0.3],
  trumpet2:     [-1.7, -12,  -0.2,  0.5, -0.2],
  trumpet3:     [-2.2,   8,  -0.6,  0.4,  0.1],
  trumpet4:     [-1.1,  14,  -0.3,  0.1,  0.5],
  trombone1:    [-2.1,  -3,   0.6,  0.1, -0.1],
  trombone2:    [-5.6, -14,  -0.2, -0.3,  0.1],
  trombone3:    [-3.1,  11,  -0.6,  0.2,  0.3],
  bassTrombone: [-5.1,   3,   0.2, -0.5,  0.4],
  piano:        [-0.6,   0,   0.6, -0.3,  0.5],
  bass:         [1.5,    0,   0.1,  0.4, -0.1],
  drums:        [3.1,    0,   0.0, -0.4,  0.4],
};

// Beats within an eight-bar chorus. Pull the rhythm section back a little
// at the entrance of each lead, and lift the pickup into the next phrase.
const beats = [0, 3, 7, 10, 14, 15.5, 16, 19, 22, 24, 28, 30.5, 32];
const contours = {
  saxes:     [0, 0.9, -1.6, 0.6, -0.8, -2.0, -0.7, 0.8, -0.5, 0.3, 1.1, -0.5, 0],
  trumpets:  [-1, -0.4, 0.8, -0.7, 1.0, -1.0, -1.3, 0, 1.1, -0.8, 0.7, 1.3, -1],
  trombones: [-0.6, 0.6, -1.1, 0.1, 0.8, -0.9, -1.1, 0.5, 0.2, -0.8, 0.3, 0.8, -0.6],
  piano:     [-0.3, 0.5, 1.1, -0.6, 0.8, 1.2, -0.9, 0.4, 0.7, -0.7, 0.2, 0.7, -0.3],
  bass:      [0, 0.2, 0.6, 0.1, 0.6, -0.3, -0.4, 0.2, 0.6, 0.2, 0.7, 0.4, 0],
  drums:     [-0.3, 0.2, 0.5, 0.1, 0.4, 0.8, -0.4, 0, 0.5, -0.1, 0.4, 0.6, -0.3],
};

export function channelCurve({ id, sectionId }, scene) {
  const [gain, pan, entry, body, cadence] = chairs[id];
  const shape = [entry, body, cadence, body, cadence, 0, entry, body, cadence, entry, body, cadence, entry];
  const rhythm = ['drums', 'bass'].includes(sectionId);
  let curve = contours[sectionId];
  if (scene === 'B' && !rhythm && sectionId !== 'piano') {
    curve = contours[{ saxes: 'trumpets', trumpets: 'trombones', trombones: 'saxes' }[sectionId]];
  }
  const trim = isCadenzaScene(scene) ? (rhythm ? -1.4 : -2.8) : 0;
  return { pan, points: beats.map((beat, i) => [beat, gain + trim + curve[i] + shape[i]]) };
}

export function scoreCurve(part) {
  const { sectionId } = part;
  const lead = sectionId === 'trombones' || sectionId === 'piano';
  const rhythm = sectionId === 'drums' || sectionId === 'bass';
  const lifts = rhythm ? [-0.5, -0.2, -0.3, 0] : [-1.2, -0.25, lead ? 0.7 : -0.9, 0.35];
  const points = ['A', 'A', 'B', 'A'].flatMap((scene, chorus) =>
    channelCurve(part, scene).points.slice(0, -1).map(([beat, db]) => [beat + 32 * chorus, db + lifts[chorus]]));
  const [gain, pan] = chairs[part.id];
  // The stop-time breath and a supported last chord, then let the room ring.
  points.push([126.7, gain - 1.1], [127, gain + (rhythm ? 0.6 : 0)], [128, gain - (rhythm ? 0.7 : 2.5)]);
  return { pan, points };
}

/** CC7 carries broad mix moves. CC11 still carries phrasing and the hand,
 * and CC2 is independent air pressure. Sample the dB curve once per 16th,
 * omitting repeated values to keep the live MIDI queue light. */
export function volumeLane(part, variant) {
  const { points, pan } = variant ? channelCurve(part, variant.split(':')[0]) : scoreCurve(part);
  const info = { part: part.id, sectionId: part.sectionId, channel: part.channel, variant };
  const events = [{ ...info, start: 0, controller: 10, value: 64 + pan }];
  const cc7 = (db) => Math.min(127, 1 + Math.round(89 * 10 ** (db / 40)));
  let previous;
  for (let i = 1; i < points.length; i++) {
    const [start, a] = points[i - 1];
    const [end, b] = points[i];
    const count = Math.ceil((end - start) * 4);
    for (let j = 0; j < count; j++) {
      const f = j / count;
      const gain = a + (b - a) * (0.5 - 0.5 * Math.cos(Math.PI * f));
      // The Logic template's unity point is 90, or 89/126 on its fader.
      const value = cc7(gain);
      if (value === previous) continue;
      previous = value;
      events.push({ ...info, start: start + (end - start) * f, controller: 7, value });
    }
  }
  // Keep the standalone file a full 32 bars. A live loop instead takes
  // the next passage's opening value on this beat.
  if (!variant) {
    const [start, gain] = points.at(-1);
    events.push({ ...info, start, controller: 7, value: cc7(gain) });
  }
  return events;
}

export function liveMix(notes) {
  // A gesture may summon a chair with no written note at this level. It
  // must enter on the current fader curve, not the preceding shout's gain.
  const variants = [...new Set(notes.map(({ variant }) => variant))];
  return BIG_BAND_PARTS.flatMap((part) => variants.flatMap((variant) => volumeLane(part, variant)));
}
