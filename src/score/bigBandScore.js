import { BIG_BAND_PARTS, BIG_BAND_SECTIONS, MAX_LEVEL } from '../config/bigBand.js';
import {
  BARS_PER_CHORUS, BRIDGE_LINE, BRIDGE_THEME, CADENZA_SCENES, HEAD_LINE, PIANO_CADENZA_SCENE, SAX_CADENZA_SCENE, SCENES, SHOUT_LINE,
} from './form.js';
import { closeVoicing, n, nearest, parseChord, voiceLead } from './harmony.js';

export { n };

/**
 * Arranger: writes every passage the band can be asked for.
 *
 * For each chorus in form.js and each section there are three passages, from
 * sparse (1) to full cry (3). They are all generated from that chorus's
 * changes: melodies are contours snapped to the sounding chord, pads are
 * voice-led, and bass, piano and drums are built from the chords. That shared
 * source is what lets the conductor combine them freely; whichever passages
 * sound together, they agree on the harmony and on where the phrases breathe.
 *
 * Level 3 is written as one tutti: trumpets lead, trombones punch and saxes
 * double in the same rhythm, so the band locks together when everyone is sent
 * there. Below that the sections stay out of each other's way: the sax soli
 * carries the tune, trumpets answer in its gaps, trombones sing long notes.
 *
 * Every event carries `variant`, "<scene>:<level>", and times in beats from the
 * top of the chorus. Randomness is seeded per passage, so nothing changes
 * between runs. Wind notes carry `keyswitch`, the Studio Horns articulation
 * key (below every playing range) that must be down when the note starts.
 */
export const KEYSWITCH = { sustain: 24, expressive: 26, short: 28, staccato: 29, fall: 33 };
const WIND_SECTIONS = ['saxes', 'trumpets', 'trombones'];
const PARTS = new Map(BIG_BAND_PARTS.map((part) => [part.id, part]));
const WINDS = new Set(BIG_BAND_PARTS.filter(({ sectionId }) => WIND_SECTIONS.includes(sectionId)).map(({ id }) => id));
const SAXES = ['alto1', 'alto2', 'tenor1', 'tenor2'];
const TRUMPETS = ['trumpet1', 'trumpet2', 'trumpet3', 'trumpet4'];
const TROMBONES = ['trombone1', 'trombone2', 'trombone3'];
export const DRUM = {
  kick: 36, sidestick: 37, snare: 38, hatClosed: 42, tomLow: 45, hatFoot: 44, tomMid: 47, tomHigh: 50, crash: 49, ride: 51,
};
const BAR = 4;
export const CHORUS_BEATS = BARS_PER_CHORUS * BAR;
/** How far each chair sits under the section lead; bottom voices stay present to anchor the chord. */
const BLEND = {
  alto1: 0, alto2: -6, tenor1: -7, tenor2: -8, bari: -4,
  trumpet1: 0, trumpet2: -6, trumpet3: -8, trumpet4: -8,
  trombone1: 0, trombone2: -6, trombone3: -7, bassTrombone: -4,
};
/** Eighths at this tempo sit behind the beat but short of a full triplet. */
const SWING = 0.62;
/** The loudest velocity written; leaves room for the conductor's crescendo (see MidiRenderer.velocityScale). */
const CEILING = 116;
/** The shout line is written in Eb; the choruses live around D. */
const SHOUT_TRANSPOSE = -1;

const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const swing = (beat) => {
  const whole = Math.floor(beat);
  return Math.abs(beat - whole - 0.5) < 1e-6 ? whole + SWING : beat;
};

const inRange = (part, note) => {
  const [low, high] = PARTS.get(part).range;
  let pitch = note;
  while (pitch > high) pitch -= 12;
  while (pitch < low) pitch += 12;
  return pitch;
};

const clampTo = (value, limit) => Math.max(-limit, Math.min(limit, value));

/**
 * Velocity offset for every note of a melody, the way a player would shape it.
 * A rest of three eighths or more ends a phrase. Each phrase rises to its
 * highest note and falls away from it; high notes carry more air, swung
 * upbeats lean forward, and eighths on the beat stay light.
 */
const phraseShape = (melody) => {
  const offsets = [];
  let first = 0;
  melody.forEach((note, index) => {
    const next = melody[index + 1];
    if (next && next.beat - (note.beat + note.length) < 0.75) return;

    const phrase = melody.slice(first, index + 1);
    const pitches = phrase.map(({ pitch }) => pitch);
    const peak = pitches.indexOf(Math.max(...pitches));
    const mean = pitches.reduce((sum, pitch) => sum + pitch, 0) / pitches.length;
    const last = phrase.length - 1;
    phrase.forEach(({ beat, length, pitch, articulation }, position) => {
      const towardsPeak = position <= peak ? position / (peak || 1) : (last - position) / (last - peak);
      const arch = phrase.length > 1 ? -6 + 12 * towardsPeak : 0;
      const register = clampTo((pitch - mean) * 0.5, 4);
      const metric = beat % 1 ? 2 : length <= 0.5 ? -3 : 0;
      const weight = length >= 1 ? 2 : 0;
      const ending = position < last || phrase.length === 1 ? 0 : articulation === 'fall' ? 4 : -3;
      offsets[first + position] = arch + register + metric + weight + ending;
    });
    first = index + 1;
  });
  return offsets;
};

const articulate = (length, explicit) => explicit ?? (length <= 0.5 ? 'short' : length >= 1.5 ? 'sustain' : 'expressive');

/** The changes of one chorus, and the questions the arranger asks of them. */
const harmonyOf = (scene) => {
  const changes = scene.bars.flatMap((bar, index) => {
    const symbols = bar.split(' ');
    return symbols.map((symbol, position) => ({
      start: index * BAR + position * (BAR / symbols.length),
      length: BAR / symbols.length,
      chord: parseChord(symbol),
    }));
  });
  const changeAt = (beat) => {
    const wrapped = ((beat % CHORUS_BEATS) + CHORUS_BEATS) % CHORUS_BEATS;
    return [...changes].reverse().find(({ start }) => start <= wrapped + 1e-6);
  };
  const chordAt = (beat) => changeAt(beat).chord;
  return {
    changes,
    changeAt,
    chordAt,
    /** A note just ahead of a change belongs to the chord it anticipates. */
    heardChord: (beat) => chordAt(beat % 1 ? beat + 0.5 : beat),
  };
};

const HARMONY = new Map([...SCENES, ...CADENZA_SCENES].map((scene) => [scene.id, harmonyOf(scene)]));

export const chordAt = (sceneId, beat) => HARMONY.get(sceneId).chordAt(beat);

/** The pen for one passage: collects its notes and knows its chorus. */
const passage = (scene, seed) => {
  const { changes, changeAt, chordAt: chord, heardChord } = HARMONY.get(scene.id);
  const events = [];
  const roll = random(seed);
  const jitter = (spread) => (roll() - 0.5) * 2 * spread;

  const add = (part, beat, length, note, velocity, articulation = 'expressive') => {
    if (beat < 0 || beat >= CHORUS_BEATS) return;
    const start = Math.max(0, swing(beat) + (roll() - 0.5) * 0.012);
    const isWind = WINDS.has(part);
    const end = Math.min(swing(beat + length) - 0.05, CHORUS_BEATS - 0.02);
    events.push({
      part,
      start,
      duration: Math.max(0.08, end - start),
      note: part === 'drums' ? note : inRange(part, note),
      // A section breathes together, so winds differ by chair rather than by chance.
      velocity: Math.max(1, Math.min(CEILING, Math.round(velocity + (BLEND[part] ?? 0) + jitter(isWind ? 1 : 3)))),
      articulation: isWind ? articulation : undefined,
    });
  };

  const contour = (beat, length, pitch) => {
    const sounding = heardChord(beat);
    const strong = length >= 0.75 || Number.isInteger(beat);
    return nearest(pitch, strong ? sounding.voicing : sounding.scale);
  };

  /** A melody in close harmony. `under` adds an independent bottom voice: [part, (chord) => note]. */
  const soli = (melody, parts, level, { transpose = 0, under } = {}) => {
    const shape = phraseShape(melody);
    melody.forEach(({ beat, length, pitch, articulation }, index) => {
      const sounding = heardChord(beat);
      const art = articulate(length, articulation);
      const velocity = level + shape[index] + jitter(1);
      const voices = closeVoicing(contour(beat, length, pitch + transpose), sounding, parts.length);
      parts.forEach((part, voice) => add(part, beat, length, voices[voice], velocity, art));
      if (under) add(under[0], beat, length, under[1](sounding), velocity, art);
    });
  };

  /** Held chords, each voice moving as little as it can to the next. */
  const pad = (parts, range, level) => {
    let voices = [];
    changes.forEach(({ start, length, chord: sounding }) => {
      voices = voiceLead(voices, sounding.voicing.slice(0, parts.length), range);
      // A held pad swells across the phrase instead of sitting at one level.
      const swell = 4 * Math.sin(Math.PI * ((start % 16) / 16)) - 2;
      voices.forEach((note, index) => add(parts[index], start, length, note, level + swell, 'sustain'));
    });
  };

  const roots = (part, around, level) => changes.forEach(({ start, length, chord: sounding }) =>
    add(part, start, length, nearest(around, [sounding.root]), level, 'sustain'));

  return { events, add, roll, jitter, soli, pad, roots, changes, changeAt, chord, heardChord };
};

const SHOUT = SHOUT_LINE.map((note) => ({ ...note, pitch: note.pitch + SHOUT_TRANSPOSE }));
const SHOUT_SHAPE = phraseShape(SHOUT);
/** The note the lead trumpet plays at each point of the shout; the whole band hangs from it. */
const shoutLead = (pen, note) => nearest(note.pitch, pen.heardChord(note.beat).voicing);

const hitRow = (bar, beat, length, pitch, articulation) => ({ beat: bar * BAR + beat, length, pitch: n(pitch), articulation });
const STABS = [
  hitRow(1, 3.5, 0.5, 'A5', 'staccato'), hitRow(3, 3.5, 0.5, 'B5', 'staccato'),
  hitRow(5, 3.5, 0.5, 'B5', 'staccato'), hitRow(7, 1.5, 0.75, 'A5'),
];
/** Answers placed where the sax tune breathes. */
const RIFFS = [
  hitRow(0, 3.5, 0.5, 'A5', 'staccato'), hitRow(1, 2.5, 0.75, 'B5'),
  hitRow(2, 3.5, 0.5, 'A5', 'staccato'), hitRow(3, 2.5, 1.25, 'B5', 'fall'),
  hitRow(4, 0.5, 0.5, 'A5', 'staccato'), hitRow(4, 3.5, 0.5, 'A5', 'staccato'), hitRow(5, 2.5, 0.75, 'B5'),
  hitRow(6, 0, 0.5, 'C6', 'staccato'), hitRow(6, 2.5, 0.5, 'C6', 'staccato'), hitRow(7, 2.5, 1.25, 'D6', 'fall'),
];

const trumpetHits = (pen, rows, level) => rows.forEach(({ beat, length, pitch, articulation }) => {
  const sounding = pen.heardChord(beat);
  const art = articulate(length, articulation);
  const velocity = level + (art === 'staccato' ? -4 : 0) + pen.jitter(1);
  closeVoicing(nearest(pitch, sounding.voicing), sounding, 4)
    .forEach((note, index) => pen.add(TRUMPETS[index], beat, length, note, velocity, art));
});

// ── horns ───────────────────────────────────────────────────────────────────

const WRITERS = {
  saxes: [
    (pen) => {
      pen.pad(SAXES, [55, 72], 54);
      pen.roots('bari', 43, 52);
    },
    (pen, scene) => pen.soli(scene.id === 'B' ? BRIDGE_THEME : HEAD_LINE, SAXES, 72, {
      under: ['bari', (chord) => nearest(45, [chord.root, chord.guide[1]])],
    }),
    (pen) => SHOUT.forEach((note, index) => {
      const sounding = pen.heardChord(note.beat);
      const art = articulate(note.length, note.articulation);
      const velocity = 90 + SHOUT_SHAPE[index] + pen.jitter(1);
      closeVoicing(shoutLead(pen, note) - 12, sounding, 4)
        .forEach((pitch, voice) => pen.add(SAXES[voice], note.beat, note.length, pitch, velocity, art));
      pen.add('bari', note.beat, note.length, nearest(45, [sounding.root, sounding.fifth]), velocity + 3, art);
    }),
  ],
  trumpets: [
    (pen) => trumpetHits(pen, STABS, 62),
    (pen) => trumpetHits(pen, RIFFS, 76),
    (pen) => SHOUT.forEach((note, index) => {
      const art = articulate(note.length, note.articulation);
      const velocity = 97 + SHOUT_SHAPE[index] + pen.jitter(1);
      closeVoicing(shoutLead(pen, note), pen.heardChord(note.beat), 4)
        .forEach((pitch, voice) => pen.add(TRUMPETS[voice], note.beat, note.length, pitch, velocity, art));
    }),
  ],
  trombones: [
    (pen) => pen.pad(TROMBONES, [50, 68], 54),
    (pen) => pen.soli(BRIDGE_LINE, TROMBONES, 70, {
      under: ['bassTrombone', (chord) => nearest(43, [chord.root])],
    }),
    (pen) => {
      let voices = [];
      SHOUT.forEach((note, index) => {
        const sounding = pen.heardChord(note.beat);
        const art = articulate(note.length, note.articulation);
        const velocity = 93 + SHOUT_SHAPE[index] + pen.jitter(1);
        voices = voiceLead(voices, sounding.voicing.slice(0, 3), [52, 70]);
        voices.forEach((pitch, voice) => pen.add(TROMBONES[voice], note.beat, note.length, pitch, velocity, art));
        const low = Number.isInteger(note.beat) ? [sounding.root] : [sounding.root, sounding.fifth];
        pen.add('bassTrombone', note.beat, note.length, nearest(43, low), velocity + 3, art);
      });
    },
  ],

  // ── rhythm section ────────────────────────────────────────────────────────

  piano: [
    (pen) => comp(pen, [[1.5], [3.5], [2.5], [0.5, 3]], 46),
    (pen) => {
      comp(pen, [[1.5, 3.5], [0, 1.5], [0.5, 2.5], [2.5], [1.5, 3], [3.5]], 58);
      // A short answering line where the winds breathe at the end of each phrase.
      [3, 7].forEach((bar) => [2, 2.5, 3, 3.5].forEach((offset, index) => {
        const beat = bar * BAR + offset;
        pen.add('piano', beat, 0.5, nearest(84 - index * 2, pen.heardChord(beat).scale), 64 - index * 2);
      }));
    },
    (pen) => comp(pen, [[0, 1.5, 3], [0.5, 2, 3.5], [1, 2.5, 3.5], [0, 1.5, 2.5]], 74, { octave: true }),
  ],
  bass: [
    (pen) => bassLine(pen, { walking: false, level: 66 }),
    (pen) => bassLine(pen, { walking: true, level: 80 }),
    (pen) => bassLine(pen, { walking: true, level: 92, skips: 0.4, top: 55 }),
  ],
  drums: [
    (pen) => drumTime(pen, { cymbal: DRUM.hatClosed, level: 44, comping: DRUM.sidestick, chatter: 0.3 }),
    (pen) => drumTime(pen, { cymbal: DRUM.ride, level: 62, comping: DRUM.snare, chatter: 0.5, fills: [7] }),
    (pen) => {
      drumTime(pen, { cymbal: DRUM.ride, level: 80, comping: DRUM.snare, chatter: 0.75, fills: [3, 7], crashes: [0, 4] });
      // The drummer sets up and catches the figures the band is shouting.
      SHOUT.filter(({ length }) => length >= 0.75).forEach(({ beat }) =>
        pen.add('drums', beat, 0.25, beat % 1 ? DRUM.snare : DRUM.kick, 88));
    },
  ],
};

/** Rootless piano voicings on one of the given rhythms per bar. */
function comp(pen, rhythms, level, { octave = false } = {}) {
  let notes = [];
  for (let bar = 0; bar < BARS_PER_CHORUS; bar += 1) {
    rhythms[Math.floor(pen.roll() * rhythms.length)].forEach((offset) => {
      const beat = bar * BAR + offset;
      notes = voiceLead(notes, pen.heardChord(beat).voicing, [52, 74]);
      notes.forEach((note) => pen.add('piano', beat, 0.45, note, level));
      if (octave) pen.add('piano', beat, 0.45, notes[0] + 12, level - 4);
    });
  }
}

/** Two-feel, or four to the bar with approach notes into each change. */
function bassLine(pen, { walking, level, skips = 0, top = 52 }) {
  let last = 38;
  for (let beat = 0; beat < CHORUS_BEATS; beat += 1) {
    const change = pen.changeAt(beat);
    const { chord } = change;
    const firstOfChord = Math.abs(change.start - beat) < 1e-6;
    const next = pen.chord(beat + 1);
    if (!walking && beat % 2) {
      if (pen.roll() < 0.3) pen.add('bass', beat + 0.5, 0.5, last + (pen.roll() < 0.5 ? -1 : 1), level - 8);
      continue;
    }
    let note;
    if (firstOfChord) note = nearest(last, [chord.root]);
    else if (next !== chord && walking) note = nearest(last, [(next.root + (pen.roll() < 0.5 ? 1 : 11)) % 12]);
    else {
      const pool = beat % 2 ? chord.scale : [chord.root, chord.guide[0], chord.fifth];
      const step = last + (pen.roll() < 0.5 ? 2 : -2);
      note = nearest(step, pool.filter((pitchClass) => pitchClass !== last % 12));
    }
    if (note < 33) note += 12;
    if (note > top) note -= 12;
    last = note;
    const skip = skips && beat % 2 === 1 && pen.roll() < skips;
    pen.add('bass', beat, walking ? (skip ? 0.5 : 1) : 2, note, level + (beat % 2 ? -5 : 2));
    if (skip) pen.add('bass', beat + 0.5, 0.45, note, level - 16);
  }
}

/** Swing time on a cymbal, hi-hat on two and four, and a conversation underneath. */
function drumTime(pen, { cymbal, level, comping, chatter, fills = [], crashes = [] }) {
  for (let bar = 0; bar < BARS_PER_CHORUS; bar += 1) {
    const at = bar * BAR;
    [[0, 0], [1, 6], [1.5, -8], [2, 0], [3, 6], [3.5, -8]].forEach(([beat, accent]) =>
      pen.add('drums', at + beat, 0.25, cymbal, level + accent));
    [1, 3].forEach((beat) => pen.add('drums', at + beat, 0.25, DRUM.hatFoot, level - 4));
    [0, 1, 2, 3].forEach((beat) => pen.add('drums', at + beat, 0.25, DRUM.kick, 18 + level * 0.18));
    if (pen.roll() < chatter) pen.add('drums', at + 1.5 + Math.floor(pen.roll() * 2), 0.25, comping, level - 12);
    if (crashes.includes(bar)) {
      pen.add('drums', at, 0.75, DRUM.crash, level + 14);
      pen.add('drums', at, 0.25, DRUM.kick, level + 4);
    }
    if (fills.includes(bar)) {
      [[2, DRUM.snare], [2.5, DRUM.snare], [3, DRUM.tomHigh], [3.5, DRUM.tomMid]].forEach(([beat, drum], index) =>
        pen.add('drums', at + beat, 0.25, drum, level + 2 + index * 3));
      pen.add('drums', at + 3.75, 0.2, DRUM.tomLow, level + 14);
    }
  }
}

/** A wind player has one mouth: a note ends before the next one starts. */
const monophonic = (events) => {
  const lastByPart = new Map();
  return [...events]
    .sort((a, b) => a.start - b.start)
    .filter((event) => {
      if (!WINDS.has(event.part)) return true;
      const previous = lastByPart.get(event.part);
      if (previous && previous.start === event.start) return false;
      if (previous && previous.start + previous.duration > event.start - 0.02) {
        previous.duration = event.start - previous.start - 0.02;
      }
      lastByPart.set(event.part, event);
      return true;
    });
};

export const variantOf = (sceneId, level) => `${sceneId}:${level}`;

const writePassage = (scene, section, level) => {
  const seed = 44 + SCENES.indexOf(scene) * 1000 + BIG_BAND_SECTIONS.indexOf(section) * 100 + level;
  const pen = passage(scene, seed);
  WRITERS[section.id][level - 1](pen, scene);
  return monophonic(pen.events).map(({ articulation, ...event }) => ({
    ...event,
    channel: PARTS.get(event.part).channel,
    sectionId: section.id,
    variant: variantOf(scene.id, level),
    ...(articulation ? { keyswitch: KEYSWITCH[articulation] } : {}),
  }));
};

/**
 * Under a cadenza the band only lays a carpet: three levels of it, so the
 * conductor can still thin it out or fill it in, but nobody plays a tune.
 * The soloist's section has nothing here; the soloist is played separately,
 * on a clock of its own (score/cadenza.js).
 */
const BASS_AND_DRUMS = {
  bass: [
    (pen) => pen.roots('bass', 40, 56),
    (pen) => bassLine(pen, { walking: false, level: 60 }),
    (pen) => bassLine(pen, { walking: true, level: 68 }),
  ],
  drums: [
    (pen) => drumTime(pen, { cymbal: DRUM.hatClosed, level: 28, comping: DRUM.sidestick, chatter: 0 }),
    (pen) => drumTime(pen, { cymbal: DRUM.hatClosed, level: 38, comping: DRUM.sidestick, chatter: 0.2 }),
    (pen) => drumTime(pen, { cymbal: DRUM.ride, level: 48, comping: DRUM.snare, chatter: 0.3 }),
  ],
};

const TROMBONE_BED = [
  (pen) => pen.pad(TROMBONES, [50, 66], 44),
  (pen) => {
    pen.pad(TROMBONES, [50, 66], 52);
    pen.roots('bassTrombone', 40, 50);
  },
  (pen) => {
    pen.pad(TROMBONES, [50, 68], 60);
    pen.roots('bassTrombone', 40, 58);
  },
];

/** Piano chords held through each change, kept low so they leave the soloist's register free. */
const pianoBed = (pen, level) => {
  let notes = [];
  pen.changes.forEach(({ start, length, chord: sounding }) => {
    notes = voiceLead(notes, sounding.voicing, [50, 66]);
    notes.forEach((note) => pen.add('piano', start, length, note, level));
  });
};

const BACKING = {
  [PIANO_CADENZA_SCENE.id]: {
    saxes: [
      (pen) => pen.pad(SAXES, [55, 72], 42),
      (pen) => {
        pen.pad(SAXES, [55, 72], 50);
        pen.roots('bari', 43, 48);
      },
      (pen) => {
        pen.pad(SAXES, [55, 72], 58);
        pen.roots('bari', 43, 56);
      },
    ],
    trumpets: [
      () => {},
      (pen) => pen.pad(TRUMPETS, [62, 77], 42),
      (pen) => pen.pad(TRUMPETS, [62, 79], 52),
    ],
    trombones: TROMBONE_BED,
    piano: [() => {}, () => {}, () => {}],
    ...BASS_AND_DRUMS,
  },
  // Under the alto the piano takes over the saxes' chords, and the trumpets
  // stay below the soloist's top notes.
  [SAX_CADENZA_SCENE.id]: {
    saxes: [() => {}, () => {}, () => {}],
    trumpets: [
      () => {},
      () => {},
      (pen) => pen.pad(TRUMPETS, [60, 74], 46),
    ],
    trombones: TROMBONE_BED,
    piano: [
      (pen) => pianoBed(pen, 40),
      (pen) => pianoBed(pen, 48),
      (pen) => comp(pen, [[0, 2], [0, 2.5], [0, 1.5, 3]], 54),
    ],
    ...BASS_AND_DRUMS,
  },
};

const writeBacking = (scene, section, level) => {
  // The piano cadenza keeps the seeds it always had, so its backing does not change.
  const pen = passage(scene, 7000 + CADENZA_SCENES.indexOf(scene) * 1000 + BIG_BAND_SECTIONS.indexOf(section) * 100 + level);
  BACKING[scene.id][section.id][level - 1](pen);
  return monophonic(pen.events).map(({ articulation, ...event }) => ({
    ...event,
    channel: PARTS.get(event.part).channel,
    sectionId: section.id,
    variant: variantOf(scene.id, level),
    ...(articulation ? { keyswitch: KEYSWITCH[articulation] } : {}),
  }));
};

const LEVELS = Array.from({ length: MAX_LEVEL }, (_, index) => index + 1);

/** Every passage of every section in both choruses and under each cadenza, sorted by time. */
export const BAND_EVENTS = [
  ...SCENES.flatMap((scene) => BIG_BAND_SECTIONS.flatMap((section) =>
    LEVELS.flatMap((level) => writePassage(scene, section, level)))),
  ...CADENZA_SCENES.flatMap((scene) => BIG_BAND_SECTIONS.flatMap((section) =>
    LEVELS.flatMap((level) => writeBacking(scene, section, level)))),
].sort((a, b) => a.start - b.start);

export const passageEvents = (sceneId, sectionId, level) =>
  BAND_EVENTS.filter((event) => event.sectionId === sectionId && event.variant === variantOf(sceneId, level));

/**
 * One way through the material, written out end to end: used for the MIDI
 * file that sets up the Logic project, where keyswitches have to be notes.
 * @param {{ scene: string, levels: Record<string, number> }[]} plan one entry per chorus
 */
export const renderArrangement = (plan) => {
  const notes = plan.flatMap(({ scene, levels }, index) =>
    Object.entries(levels).flatMap(([sectionId, level]) =>
      passageEvents(scene, sectionId, level).map((event) => ({ ...event, start: event.start + index * CHORUS_BEATS }))));
  const held = new Map();
  const switches = notes
    .filter((event) => event.keyswitch != null)
    .sort((a, b) => a.start - b.start)
    .filter((event) => held.get(event.part) !== event.keyswitch && held.set(event.part, event.keyswitch))
    .map((event) => ({
      part: event.part,
      channel: event.channel,
      sectionId: event.sectionId,
      start: Math.max(0, event.start - 0.04),
      duration: 0.03,
      note: event.keyswitch,
      velocity: 80,
      isKeyswitch: true,
    }));
  return [...switches, ...notes].sort((a, b) => a.start - b.start || Number(Boolean(b.isKeyswitch)) - Number(Boolean(a.isKeyswitch)));
};
