/**
 * Where the band sits, as the conductor sees it, laid over the camera picture.
 *
 * A big band puts the rhythm section on the conductor's left (piano nearest,
 * drums at the back) and the horns in three rows on the right: saxes in front,
 * trombones behind them, trumpets standing at the back. A gesture of the left
 * hand addresses whichever group it is made over, exactly as a cue is given
 * towards the players it is meant for.
 *
 * Rectangles are [left, top, right, bottom] in the mirrored picture the
 * conductor sees on screen (x = 0 is their left), each from 0 to 1.
 */
const RHYTHM = 0.38;
const BACK = 0.36;
const MIDDLE = 0.66;

export const STAGE_ZONES = [
  { id: 'drums', kind: 'section', rect: [0, 0, RHYTHM, BACK] },
  { id: 'bass', kind: 'section', rect: [0, BACK, RHYTHM, MIDDLE] },
  { id: 'piano', kind: 'section', rect: [0, MIDDLE, RHYTHM, 1] },
  { id: 'trumpets', kind: 'section', rect: [RHYTHM, 0, 1, BACK] },
  { id: 'trombones', kind: 'section', rect: [RHYTHM, BACK, 1, MIDDLE] },
  { id: 'saxes', kind: 'section', rect: [RHYTHM, MIDDLE, 1, 1] },
];

const inside = ([left, top, right, bottom], x, y, margin = 0) =>
  x >= left - margin && x < right + margin && y >= top - margin && y < bottom + margin;

/**
 * Zone under a point. A hand resting on a border would flicker between two
 * groups, so the zone it is already in keeps it until it has clearly left.
 */
export const zoneAt = (x, y, current = null, zones = STAGE_ZONES, margin = 0.03) => {
  const held = current && zones.find(({ id }) => id === current);
  if (held && inside(held.rect, x, y, margin)) return held.id;
  const cx = Math.min(Math.max(x, 0), 0.9999);
  const cy = Math.min(Math.max(y, 0), 0.9999);
  return zones.find(({ rect }) => inside(rect, cx, cy))?.id ?? null;
};
