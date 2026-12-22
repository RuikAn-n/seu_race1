/**
 * Chord vocabulary for the big band chart. Every line and voicing in the
 * arrangement is derived from these tables, so changing a chord symbol in
 * form.js re-harmonises all sixteen parts.
 *
 * Intervals are semitones above the root:
 *   guide    3rd and 7th, the notes that define the chord
 *   colours  the extensions a voicing adds to the guide tones
 *   scale    what passing notes may use (avoid notes left out)
 *   fifth    what the bass uses as its fifth
 */
const QUALITIES = {
  maj9: { guide: [4, 11], colours: [2, 7], scale: [0, 2, 4, 7, 9, 11], fifth: 7 },
  'maj7#11': { guide: [4, 11], colours: [2, 6], scale: [0, 2, 4, 6, 7, 9, 11], fifth: 7 },
  m9: { guide: [3, 10], colours: [2, 7], scale: [0, 2, 3, 5, 7, 9, 10], fifth: 7 },
  m11: { guide: [3, 10], colours: [5, 2], scale: [0, 2, 3, 5, 7, 9, 10], fifth: 7 },
  m7b5: { guide: [3, 10], colours: [6, 5], scale: [0, 1, 3, 5, 6, 8, 10], fifth: 6 },
  13: { guide: [4, 10], colours: [2, 9], scale: [0, 2, 4, 7, 9, 10], fifth: 7 },
  '13#11': { guide: [4, 10], colours: [6, 9], scale: [0, 2, 4, 6, 7, 9, 10], fifth: 7 },
  '13b9': { guide: [4, 10], colours: [1, 9], scale: [0, 1, 3, 4, 6, 7, 9, 10], fifth: 7 },
  '7alt': { guide: [4, 10], colours: [3, 8], scale: [0, 1, 3, 4, 6, 8, 10], fifth: 8 },
};

const ROOTS = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

const NOTE_NAME = /^([A-G](?:#|b)?)(-?\d)$/;

/** 'F#4' -> 66 (C4 = 60). */
export const n = (name) => {
  const [, pitch, octave] = name.match(NOTE_NAME);
  return ROOTS[pitch] + (Number(octave) + 1) * 12;
};

const pcs = (root, intervals) => intervals.map((interval) => (root + interval) % 12);

export const parseChord = (symbol) => {
  const [, rootName, qualityName] = symbol.match(/^([A-G][b#]?)(.+)$/);
  const quality = QUALITIES[qualityName];
  if (!quality) throw new Error(`Unknown chord quality in "${symbol}"`);
  const root = ROOTS[rootName];
  const guide = pcs(root, quality.guide);
  const colours = pcs(root, quality.colours);
  return {
    symbol,
    root,
    guide,
    colours,
    voicing: [...guide, ...colours],
    scale: pcs(root, quality.scale),
    fifth: (root + quality.fifth) % 12,
  };
};

/** The pitch class member nearest to `pitch`; ties resolve downwards. */
export const nearest = (pitch, pitchClasses) => {
  for (let distance = 0; distance < 12; distance += 1) {
    if (pitchClasses.includes((pitch - distance + 120) % 12)) return pitch - distance;
    if (pitchClasses.includes((pitch + distance + 120) % 12)) return pitch + distance;
  }
  return pitch;
};

/**
 * Close voicing hanging from `lead`: chord members walking down from the top,
 * no pitch class twice, nothing a semitone from the note above it.
 */
export const closeVoicing = (lead, chord, count) => {
  const voices = [lead];
  const members = chord.symbol.endsWith('maj9') ? chord.voicing : [...chord.voicing, chord.root];
  for (let pitch = lead - 2; voices.length < count && lead - pitch < 24; pitch -= 1) {
    const pitchClass = (pitch + 120) % 12;
    const taken = voices.some((voice) => voice % 12 === pitchClass);
    if (members.includes(pitchClass) && !taken && voices.at(-1) - pitch >= 2) voices.push(pitch);
  }
  while (voices.length < count) voices.push(voices.at(-count + voices.length - 1) - 12);
  return voices;
};

const permutations = (list) => (list.length < 2
  ? [list]
  : list.flatMap((item, index) =>
    permutations([...list.slice(0, index), ...list.slice(index + 1)]).map((rest) => [item, ...rest])));

/** Smallest interval allowed at the bottom of a voicing before it turns to mud. */
const lowIntervalLimit = (lower) => (lower < 52 ? 5 : lower < 58 ? 3 : 2);

/**
 * Pad voicing from `pitchClasses`, chosen for the least total movement from
 * `previous` (descending pitch order). This is what makes a chord change
 * sound like lines moving rather than a block jumping.
 */
export const voiceLead = (previous, pitchClasses, [low, high]) => {
  let best = null;
  let bestCost = Infinity;
  permutations(pitchClasses).forEach((order) => {
    const voices = order.map((pitchClass, index) => {
      const target = previous[index] ?? high - index * 5;
      const candidate = nearest(target, [pitchClass]);
      return candidate > high ? candidate - 12 : candidate < low ? candidate + 12 : candidate;
    });
    const spaced = voices.every((voice, index) =>
      index === 0 || voices[index - 1] - voice >= lowIntervalLimit(voice));
    if (!spaced) return;
    const cost = voices.reduce((sum, voice, index) => sum + Math.abs(voice - (previous[index] ?? voice)), 0);
    if (cost < bestCost) {
      best = voices;
      bestCost = cost;
    }
  });
  if (best) return best;
  // Nothing near the previous voicing fits: restart from a clean open spacing.
  return previous.length ? voiceLead([], pitchClasses, [low, high]) : pitchClasses.map((pitchClass, index) =>
    nearest(high - index * 6, [pitchClass]));
};

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/**
 * A chord symbol moved by `semitones`, the root spelled with flats or sharps
 * as the key asks: transposeSymbol('Bbmaj7#11', 2) -> 'Cmaj7#11'.
 */
export const transposeSymbol = (symbol, semitones, { flats = false } = {}) => {
  if (!semitones) return symbol;
  const [, rootName, quality] = symbol.match(/^([A-G][b#]?)(.*)$/);
  const pitchClass = (((ROOTS[rootName] + semitones) % 12) + 12) % 12;
  return (flats ? FLAT_NAMES : SHARP_NAMES)[pitchClass] + quality;
};

/**
 * Every note name in a line of text moved by `semitones`, flats printed as ♭:
 * transposeText('D 小调 → C', 1, { flats: true }) -> 'E♭ 小调 → D♭'.
 */
export const transposeText = (text, semitones, options = {}) =>
  text.replace(/(?<![A-Za-z])[A-G][b#]?(?![A-Za-z0-9])/g, (name) => transposeSymbol(name, semitones, options).replace('b', '♭'));

/**
 * Five reeds, in sounding order. Keep the inner chairs in their own tessitura
 * instead of folding a low close-position note up an octave through the lead.
 * A sustained chord can choose its top voice too.
 */
export function saxVoicing(previous, chord, lead) {
  const centres = [72, 67, 62, 57, 48];
  const ranges = [[65, 78], [56, 73], [50, 69], [49, 64], [40, 54]];
  const members = new Set([...chord.voicing, chord.root, chord.fifth]);
  let best;
  let cost = Infinity;
  const row = [];
  function choose(chair, score) {
    if (score >= cost) return;
    if (chair === 5) {
      const missing = chord.guide.filter((pc) => !row.some((pitch) => pitch % 12 === pc));
      const total = score + 8 * missing.length;
      if (total < cost) {
        cost = total;
        best = [...row];
      }
      return;
    }
    const [lo, hi] = ranges[chair];
    const fixed = chair === 0 && lead != null;
    for (let pitch = fixed ? lead : lo; pitch <= (fixed ? lead : hi); pitch++) {
      if (!fixed && !members.has(pitch % 12)) continue;
      if (chair === 4 && (pitch + 1) % 12 === chord.root) continue;
      const gap = row.at(-1) - pitch;
      if (chair && gap < lowIntervalLimit(pitch)) continue;
      const step = Math.abs(pitch - (previous[chair] ?? centres[chair]));
      const interval = row.some((other) => [11, 13].includes(other - pitch)) ? 36 : 0;
      const doubled = row.some((other) => (other - pitch) % 12 === 0) ? 4 : 0;
      const spread = chair ? Math.abs(gap - (chair === 4 ? 8 : 4)) : 0;
      row.push(pitch);
      choose(chair + 1, score + step + 3 * Math.max(0, step - 5) + interval + doubled
        + spread + 0.65 * Math.abs(pitch - centres[chair]));
      row.pop();
    }
  }
  choose(0, 0);
  if (!best) throw new Error(`No playable sax voicing for ${chord.symbol} below ${lead}`);
  return best;
}
