import { n } from './harmony.js';

/**
 * The tune is not a fixed chart. It is two eight-bar choruses of medium swing,
 * and for each of them every section of the band has three passages written
 * over the same changes. The conductor decides which chorus is playing and
 * which passage each section plays; because everything in a chorus is derived
 * from one set of chords, any combination sounds as one arrangement.
 *
 * Each string is one bar; two chords split it in half. Both choruses end on
 * A7alt, which resolves equally well to the D major of the head and the D
 * minor that opens the bridge, and their fifth bars follow smoothly from each
 * other's fourth, so the band can change chorus on any four-bar phrase.
 */
export const BARS_PER_CHORUS = 8;

export const SCENES = [
  {
    id: 'A',
    name: '主题',
    english: 'HEAD',
    key: 'D 大调',
    bars: ['Dmaj9', 'Cmaj7#11 B7alt', 'Em9', 'Gm9 C13', 'F#m11 B13b9', 'Em9 A7alt', 'Dmaj9 Bm9', 'Bbmaj7#11 A7alt'],
  },
  {
    id: 'B',
    name: '桥段',
    english: 'BRIDGE',
    key: 'D 小调 → C',
    bars: ['Dm9', 'G13', 'Cmaj9', 'Fmaj7#11', 'Bm7b5 E7alt', 'Am9 D13b9', 'Gm9 C13', 'Em7b5 A7alt'],
  },
];

/**
 * Melodies are written as [bar, beat, length, pitch, articulation?]. The pitch
 * is a contour target: the arranger snaps it to the chord sounding at that
 * moment, which is how one line can survive a change of key.
 */
const line = (rows) => rows.map(([bar, beat, length, pitch, articulation]) => ({
  beat: bar * 4 + beat,
  length,
  pitch: n(pitch),
  articulation,
}));

/** Two-bar question, its sequence up a fourth, then a falling answer. */
const HEAD_QUESTION = line([
  [0, 1.5, 0.5, 'A4'], [0, 2, 0.5, 'B4'], [0, 2.5, 1.25, 'C#5'],
  [1, 0.5, 0.5, 'B4'], [1, 1, 0.5, 'A4'], [1, 1.5, 0.75, 'F#4'], [1, 2.5, 0.5, 'G4'], [1, 3, 0.75, 'A4'],
  [2, 1.5, 0.5, 'D5'], [2, 2, 0.5, 'E5'], [2, 2.5, 1.25, 'F#5'],
  [3, 0.5, 0.5, 'E5'], [3, 1, 0.5, 'D5'], [3, 1.5, 0.75, 'Bb4'], [3, 2.5, 0.5, 'C5'], [3, 3, 0.75, 'E5'],
]);

const HEAD_ANSWER = line([
  [4, 0.5, 0.5, 'E5'], [4, 1, 1, 'F#5'], [4, 2.5, 0.5, 'D#5'], [4, 3, 0.75, 'C#5'],
  [5, 0.5, 0.5, 'B4'], [5, 1, 0.5, 'D5'], [5, 1.5, 0.75, 'G4'], [5, 2.5, 0.5, 'C#5'], [5, 3, 0.75, 'Bb4'],
  [6, 0, 1.5, 'A4'], [6, 2, 0.5, 'F#4'], [6, 2.5, 1, 'D4'],
  [7, 0.5, 0.5, 'E4'], [7, 1, 0.5, 'G4'], [7, 1.5, 0.5, 'B4'], [7, 2, 0.5, 'C#5'], [7, 2.5, 1.25, 'E5', 'fall'],
]);

export const HEAD_LINE = [...HEAD_QUESTION, ...HEAD_ANSWER];

/** A climbing answer; the bridge uses it in place of the falling one. */
export const TURN_ANSWER = line([
  [4, 0.5, 0.5, 'A4'], [4, 1, 1, 'C5'], [4, 2.5, 0.5, 'D5'], [4, 3, 0.75, 'F5'],
  [5, 0.5, 0.5, 'E5'], [5, 1, 0.5, 'D5'], [5, 1.5, 0.75, 'C5'], [5, 2.5, 0.5, 'Bb4'], [5, 3, 0.75, 'G5'],
  [6, 0, 1.5, 'E5'], [6, 2, 0.5, 'C5'], [6, 2.5, 1, 'G5'],
  [7, 0.5, 0.5, 'F5'], [7, 1, 0.5, 'D5'], [7, 1.5, 0.75, 'Bb4'], [7, 2.5, 1.25, 'E5'],
]);

/** Long trombone countermelody; the harmony moves underneath it. */
export const BRIDGE_LINE = line([
  [0, 0.5, 3, 'A3'], [1, 0, 1.5, 'Bb3'], [1, 2, 1.75, 'C4'],
  [2, 0, 3, 'F4'], [3, 0, 1, 'E4'], [3, 1, 0.75, 'D4'], [3, 2, 1.75, 'F4'],
  [4, 0, 2, 'Eb4'], [4, 2, 1.75, 'G4'], [5, 0, 3, 'A4'],
  [6, 0, 1.5, 'G4'], [6, 2, 1.75, 'Bb4'], [7, 0, 1.5, 'Ab4'], [7, 2, 1.75, 'G4'],
]);

/** Tutti lead, top trumpet. Syncopated; written a half step high and brought down by the arranger. */
export const SHOUT_LINE = line([
  [0, 0.5, 0.75, 'G5'], [0, 1.5, 0.5, 'Bb5'], [0, 2, 1.5, 'C6'],
  [1, 0.5, 0.5, 'Bb5'], [1, 1, 0.5, 'G5'], [1, 1.5, 0.75, 'E5'], [1, 2.5, 0.5, 'G5'], [1, 3, 0.75, 'Bb5'],
  [2, 0, 0.75, 'Ab5'], [2, 1, 0.5, 'G5'], [2, 1.5, 1.5, 'C6'], [2, 3.5, 0.5, 'D6'],
  [3, 0.5, 0.75, 'Bb5'], [3, 1.5, 0.5, 'Ab5'], [3, 2, 0.5, 'F5'], [3, 2.5, 0.5, 'Ab5'], [3, 3, 0.75, 'Bb5'],
  [4, 0, 0.5, 'D6'], [4, 0.5, 1, 'C6'], [4, 2, 0.5, 'Bb5'], [4, 2.5, 1.25, 'D6'],
  [5, 0.5, 0.5, 'Bb5'], [5, 1, 0.5, 'Ab5'], [5, 1.5, 0.75, 'F5'], [5, 2.5, 0.5, 'G5'], [5, 3, 0.75, 'Ab5'],
  [6, 0, 2, 'G5', 'fall'], [6, 2.5, 0.5, 'G5'], [6, 3, 0.75, 'Bb5'],
  [7, 0.5, 0.75, 'D6'], [7, 2, 0.5, 'B5'], [7, 2.5, 1.25, 'A5', 'fall'],
]);

export const BRIDGE_THEME = [...HEAD_QUESTION, ...TURN_ANSWER];

/**
 * The cadenzas: an eight-bar chorus the band only pads under, while one
 * soloist plays a written-out solo at a tempo of their own (score/cadenza.js).
 * Each starts from D like the choruses and turns around on A7alt, so the band
 * can step out of either chorus into it and back. The harmony moves slowly to
 * leave the soloist room.
 */
export const PIANO_CADENZA_SCENE = {
  id: 'C',
  name: '华彩',
  english: 'CADENZA',
  key: '钢琴独奏',
  bars: ['Dmaj9', 'Bm9', 'Gmaj7#11', 'F#m11 B13b9', 'Em9', 'A13', 'F#m11 B7alt', 'Em9 A7alt'],
};

/** The alto sax sings a ballad over a turnaround that leans on the subdominant. */
export const SAX_CADENZA_SCENE = {
  id: 'S',
  name: '华彩',
  english: 'CADENZA',
  key: '萨克斯独奏',
  bars: ['Dmaj9', 'Em9 A13', 'F#m11 B7alt', 'Em9', 'Gmaj7#11', 'F#m11 B13b9', 'Em9 A13', 'Bbmaj7#11 A7alt'],
};

export const CADENZA_SCENES = [PIANO_CADENZA_SCENE, SAX_CADENZA_SCENE];

export const isCadenzaScene = (sceneId) => CADENZA_SCENES.some(({ id }) => id === sceneId);

/**
 * The keys the band can play in, changed on a four-bar phrase: the written D,
 * and E♭ a half step up, the lift big band charts save for the last chorus.
 * Every part moves together, the cadenza soloist included, and the chords on
 * screen are respelled for the key. One half step is as far as it goes: the
 * sax cadenza already climbs to the top of the alto (G5), and E♭ takes it to
 * A♭5, the last note the part is written to.
 */
export const KEYS = [
  { id: 'D', name: 'D', semitones: 0, label: '原调', flats: false },
  { id: 'Eb', name: 'E♭', semitones: 1, label: '升半音', flats: true },
];

export const keyById = (id) => KEYS.find((key) => key.id === id) ?? KEYS[0];

/** The key one lift up from `id`; from the highest, back to the written key. */
export const nextKey = (id) => KEYS[(KEYS.indexOf(keyById(id)) + 1) % KEYS.length].id;
