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
    bars: ['Dmaj9', 'Cmaj9 B13', 'Em9', 'Gm9 C13', 'F#m11 B13', 'Em9 A7alt', 'Dmaj9 Bm9', 'Bbmaj9 A7alt'],
  },
  {
    id: 'B',
    name: '桥段',
    english: 'BRIDGE',
    key: 'D 小调 → C',
    bars: ['Dm9', 'G13', 'Cmaj9', 'Fmaj9', 'Bm7b5 E13', 'Am9 D13', 'Gm9 C13', 'Em7b5 A7alt'],
  },
];

/**
 * The cadenzas: an eight-bar chorus with brief band replies, while one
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
