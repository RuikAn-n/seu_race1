import { BIG_BAND_PARTS, BIG_BAND_SECTIONS, KEYSWITCH, MAX_LEVEL, TIERS } from '../config/bigBand.js';
import { soloPitches } from './cadenzas.js';
import {
  BARS_PER_CHORUS, CADENZA_SCENES, PIANO_CADENZA_SCENE, SAX_CADENZA_SCENE, SCENES,
} from './form.js';
import { closeVoicing, n, nearest, parseChord, saxVoicing, voiceLead } from './harmony.js';

import { DRIVE, RIFFS, WALK, walkNotes } from './riffs.js';

export { n };

/**
 * Arranger: writes every passage the band can be asked for.
 *
 * For each chorus in form.js and each section there are three passages, from
 * sparse (1) to full cry (3). They are all generated from that chorus's
 * changes. The lead lines in riffs.js trade the foreground, the other chairs
 * join on the destination of a run, and the rhythm section plays through
 * their rests. Every level fits the same beat map, even in a mixed ensemble.
 *
 * Every event carries `variant`, "<scene>:<level>", and times in beats from the
 * top of the chorus. Randomness is seeded per passage, so nothing changes
 * between runs. Wind notes carry `keyswitch`, the Studio Horns articulation
 * key (below every playing range) that must be down when the note starts.
 */
export { KEYSWITCH };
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
/** Resolve floating-point noise at the loop boundary before looking up
 * the harmony and neighbouring voices of an on-the-beat gesture. */
export function chorusBeat(beat) {
  const pos = beat - Math.floor(beat / CHORUS_BEATS) * CHORUS_BEATS;
  return CHORUS_BEATS - pos < 1e-6 ? 0 : pos;
}
/** How far each chair sits under the section lead; bottom voices stay present to anchor the chord. */
const BLEND = {
  alto1: 0, alto2: -6, tenor1: -7, tenor2: -8, bari: -4,
  trumpet1: 0, trumpet2: -6, trumpet3: -8, trumpet4: -8,
  trombone1: 0, trombone2: -6, trombone3: -7, bassTrombone: -4,
};
/** Eighths at this tempo sit behind the beat but short of a full triplet. */
export const SWING = 0.62;
/** The loudest velocity written; leaves room for the conductor's crescendo (see MidiRenderer.velocityScale). */
const CEILING = 116;
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const swing = (beat) => {
  const whole = Math.floor(beat);
  // Map releases too. A dotted eighth must still have room after a swung eighth.
  const phase = beat - whole;
  return whole + (phase <= 0.5 ? phase * 2 * SWING : SWING + (phase - 0.5) * 2 * (1 - SWING));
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

/** The changes of one chorus, and the questions the arranger asks of them. */
const harmonyOf = (scene) => {
  const changes = scene.bars.flatMap((bar, index) => {
    const symbols = bar.split(' ');
    return symbols.map((symbol, position) => {
      const chord = parseChord(symbol);
      // Keep guide tones, avoiding a ninth right against the third.
      if (SCENES.includes(scene) && /m9|m11|m7b5|7alt/.test(symbol)) {
        chord.voicing = [...chord.guide, chord.fifth, chord.root];
      }
      // Where the lead lands on the tonic, spell the major colour as a
      // sixth below it. Elsewhere the written major seventh can ring.
      if (SCENES.includes(scene) && symbol.endsWith('maj9')
          && Object.values(RIFFS[scene.id]).flat().some(({ beat, pitch }) =>
            Math.floor(beat / BAR) === index && pitch % 12 === chord.root)) {
        chord.voicing = [chord.guide[0], (chord.root + 9) % 12, ...chord.colours];
      }
      return {
        start: index * BAR + position * (BAR / symbols.length),
        length: BAR / symbols.length,
        chord,
      };
    });
  });
  const changeAt = (beat) => {
    const wrapped = chorusBeat(beat);
    return [...changes].reverse().find(({ start }) => start <= wrapped + 1e-6);
  };
  const chordAt = (beat) => changeAt(beat).chord;
  return {
    changes,
    changeAt,
    chordAt,
    // Keep the horns on the same change as the held notes below them.
    heardChord: chordAt,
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

  // The kick under a figure and the drummer's accent are one stroke.
  const strokes = new Map();
  const add = (part, beat, length, note, velocity, articulation = 'expressive') => {
    if (beat < 0 || beat >= CHORUS_BEATS) return;
    // A bar-line attack belongs to the incoming variant, even with human timing.
    const start = Math.max(Math.floor(beat), swing(beat) + jitter(0.006));
    const isWind = WINDS.has(part);
    const breathe = isWind && (beat + length) % 16 === 0;
    const gap = part === 'bass' ? (length < 1 ? 0.062 : 0.105 * length)
      : breathe ? 0.12 : isWind && articulation === 'sustain' ? 0.025 : 0.05;
    const end = Math.min(swing(beat + length) - gap, CHORUS_BEATS - 0.02);
    // Ease into each four-bar phrase, then let the rhythm section carry the pickup.
    const phase = beat % 16;
    const lift = isWind && SCENES.includes(scene) ? 3 * Math.sin(Math.PI * phase / 16) - 3 : 0;
    const strength = Math.round(velocity + lift + (BLEND[part] ?? 0) + jitter(isWind ? 1 : 3));
    if (part === 'drums') {
      const key = beat + ':' + note;
      const previous = strokes.get(key);
      if (previous) {
        previous.velocity = Math.min(CEILING, Math.max(previous.velocity, strength));
        return;
      }
    }
    const event = {
      part,
      start,
      duration: Math.max(0.08, end - start),
      note: part === 'drums' ? note : inRange(part, note),
      // A section breathes together, so winds differ by chair rather than by chance.
      velocity: Math.max(1, Math.min(CEILING, strength)),
      articulation: isWind ? articulation : undefined,
    };
    events.push(event);
    if (part === 'drums') strokes.set(beat + ':' + note, event);
  };

  const roots = (part, around, level) => changes.forEach(({ start, length, chord: sounding }) =>
    add(part, start, length, nearest(around, [sounding.root]), level, 'sustain'));

  return { scene, events, add, roll, jitter, roots, changes, changeAt, chord, heardChord };
};

const CHAIRS = {
  saxes: [...SAXES, 'bari'],
  trumpets: TRUMPETS,
  trombones: [...TROMBONES, 'bassTrombone'],
};

// Use the same voicing rules for the written exchanges and the conductor's cues.
// Open the bottom of the brass chord. Never fold a note back over the lead.
export function voiceRiff(sectionId, chord, lead, previous) {
  if (sectionId === 'saxes') return saxVoicing(previous, chord, lead);
  const voices = closeVoicing(lead, chord, 4);
  if (sectionId === 'trombones') {
    const low = nearest(44, [chord.root, chord.fifth]);
    voices[3] = low <= voices[2] - 5 ? low : low - 12;
    if (voices[3] < 35) voices[3] = nearest(38, [chord.root, chord.fifth]);
  }
  return voices;
}

function chairsFor(sectionId, row, level) {
  // Leave space around the passing tones. The lower voices enter on the
  // destination of a run, and leave the pickups to the lead or a pair.
  const sax = sectionId === 'saxes';
  if (level === 1) {
    if (sax) return row.end ? [0, 2] : [0];
    return row.end ? [0, 1, 3] : [0, 2];
  }
  if (row.end || row.length > 0.5 || (level === 3 && row.entry)) {
    return sax ? [0, 1, 2, 3, 4] : [0, 1, 2, 3];
  }
  if (level === 3) return sax ? [0, 1, 2, 4] : [0, 1, 2];
  if (row.entry) return sax ? [0, 2, 4] : [0, 1, 3];
  return row.beat % 1 ? [0, 1] : [0, 2];
}

function writeRiffs(pen, sectionId, level) {
  const rows = RIFFS[pen.scene.id][sectionId].filter((row) => row.level <= level);
  const sax = sectionId === 'saxes';
  const shape = phraseShape(rows);
  const strength = (sax ? [0, 63, 76, 91] : [0, 60, 75, 92])[level];
  let voices = [];
  const last = [];
  rows.forEach((row, i) => {
    const { beat, length, pitch } = row;
    const chord = pen.chord(beat);
    voices = voiceRiff(sectionId, chord, pitch, voices);
    const accent = shape[i] + (row.end ? 4 : row.entry ? 1 : -1);
    for (const chair of chairsFor(sectionId, row, level)) {
      const part = CHAIRS[sectionId][chair];
      const prev = last[chair];
      const tone = voices[chair];
      const start = swing(beat);
      // One soft tongue for common inner notes, but never tie through a rest.
      if (sax && chair > 0 && prev?.note === tone && !row.entry && !row.end
          && start - prev.start < 0.7 && start - (prev.start + prev.duration) < 0.09) {
        prev.duration = swing(beat + length) - prev.start - 0.04;
        prev.articulation = 'sustain';
        continue;
      }
      const art = row.articulation === 'fall' && chair ? 'short'
        : row.articulation ?? (row.end && length < 0.5 ? 'staccato'
          : !row.end && sax ? 'sustain' : length > 0.5 ? 'expressive' : 'short');
      pen.add(part, beat, length, tone, strength + accent, art);
      const event = pen.events.at(-1);
      // The alto is just ahead of the other reeds. Punctuation closes as
      // a section, while a legato run gets nearly the full written length.
      const delay = [0.003, 0.008, 0.006, 0.011, 0.013][chair];
      event.start += delay;
      event.duration -= delay + (row.end ? 0.035 + chair * 0.006 : 0);
      last[chair] = event;
    }
  });
}

const lines = (sectionId) => [1, 2, 3].map((level) => (pen) => writeRiffs(pen, sectionId, level));
const WRITERS = {
  saxes: lines('saxes'),
  trumpets: lines('trumpets'),
  trombones: lines('trombones'),

  // ── rhythm section ────────────────────────────────────────────────────────

  piano: [
    (pen) => {
      comp(pen, [[2.5, 3.5], [2], [2.5], [2], [3], [0.5, 2.5], [2, 3], [1, 2]], 61);
      // A tiny treble reply until the high brass takes this space.
      const right = pen.scene.id === 'A' ? ['D#5', 'C#5', 'B4', 'E5', 'D5', 'C5'] : ['B4', 'D5', 'G5', 'C5', 'A4', 'G4'];
      [6.5, 7, 7.5, 14.5, 15, 15.5].forEach((beat, i) =>
        pen.add('piano', beat, 0.43, n(right[i]), i % 3 === 0 ? 72 : 65));
    },
    (pen) => {
      comp(pen, [[1.5, 3.5], [0, 2.5], [0.5, 2.5], [1], [1, 3], [0, 2.5], [1, 2], [0.5]], 69, { answer: true });
      // A short answering line where the winds breathe at the end of each phrase.
      [3, 7].forEach((bar) => [2, 2.5, 3, 3.5].forEach((offset, index) => {
        const beat = bar * BAR + offset;
        // Land on the common tone D before either head; don't spell D major over D minor.
        const note = beat === CHORUS_BEATS - 0.5 ? n('D5') : nearest(79 - index * 2, pen.chord(beat).voicing);
        pen.add('piano', beat, 0.5, note, 64 - index * 3);
      }));
    },
    (pen) => comp(pen, [[0, 1.5, 3], [0.5, 2, 3.5], [1, 2.5, 3.5], [0, 1.5, 2.5]], 76, { octave: true }),
  ],
  bass: [
    (pen) => bassLine(pen, { walking: false, level: 78 }),
    (pen) => walk(pen, WALK, 88),
    (pen) => walk(pen, DRIVE, 97),
  ],
  drums: [
    (pen) => drumTime(pen, { cymbal: DRUM.hatClosed, level: 60, comping: DRUM.sidestick, chatter: 0.3 }),
    (pen) => drumTime(pen, { cymbal: DRUM.ride, level: 77, comping: DRUM.snare, chatter: 0.5, fills: [7] }),
    (pen) => {
      drumTime(pen, { cymbal: DRUM.ride, level: 90, comping: DRUM.snare, chatter: 0.75, fills: [3, 7], crashes: [0, 4] });
      // Catch the actual replies and then give the eighth bar to the toms.
      for (const section of ['trumpets', 'trombones']) {
        for (const { beat, end } of RIFFS[pen.scene.id][section]) {
          if (end && beat < 30 && beat % 4 >= 2) {
            pen.add('drums', beat, 0.25, beat % 1 ? DRUM.snare : DRUM.kick, 86);
          }
        }
      }
    },
  ],
};

/** Rootless piano voicings on one of the given rhythms per bar. */
function comp(pen, rhythms, level, { octave = false, answer = false } = {}) {
  let notes = [];
  for (let bar = 0; bar < BARS_PER_CHORUS; bar += 1) {
    rhythms[bar % rhythms.length].forEach((offset) => {
      let beat = bar * BAR + offset;
      // Leave the turnaround to the piano answer or the drummer, without
      // anticipating a major third before the conductor can choose D minor.
      if (SCENES.includes(pen.scene) && bar % 4 === 3 && offset >= (answer ? 2 : 3)) return;
      if (offset % 1 && pen.chord(beat) !== pen.chord(beat + 0.5) && SCENES.includes(pen.scene)) {
        beat -= 0.5; // play the beat rather than anticipating a different harmony
      }
      const harmony = pen.heardChord(beat);
      // The brass supplies the thirteenth. Keep a fifth inside the piano
      // chord to leave a whole tone underneath a trumpet's flat seventh.
      const tones = harmony.symbol.endsWith('13')
        ? [...harmony.guide, harmony.colours[0], harmony.fifth]
        : harmony.voicing;
      notes = voiceLead(notes, tones, [52, 74]);
      const touch = level + (offset % 1 ? 2 : -2);
      notes.forEach((note, index) => {
        if (notes.slice(0, index).some((upper) => [1, 13].includes(upper - note))) return;
        // Leave the flattened ninth to the solo line above the upright's B.
        if (pen.scene === SAX_CADENZA_SCENE && harmony.symbol === 'B13b9' && note % 12 === 0) return;
        pen.add('piano', beat, 0.45, note, touch - (index < notes.length - 1 ? 4 : 0));
      });
      if (octave && !notes.some((pitch) => [0, 1, 13].includes(Math.abs(notes[0] + 12 - pitch)))) pen.add('piano', beat, 0.45, notes[0] + 12, level - 4);
    });
  }
}

function walk(pen, chart, level) {
  const notes = walkNotes(chart[pen.scene.id]);
  const pickups = chart === DRIVE ? [3, 11, 17, 25, 29] : [9, 23];
  notes.forEach((pitch, beat) => {
    const skip = pickups.includes(beat);
    const accent = [1, 4, -2, 3][beat % 4];
    pen.add('bass', beat, skip ? 0.5 : 1, pitch, level + accent);
    if (skip) pen.add('bass', beat + 0.5, 0.42, pitch, level - 23);
  });
}

/** Two-feel, plus the softer walking option behind a soloist. */
function bassLine(pen, { walking, level }) {
  let last = 38;
  for (let beat = 0; beat < CHORUS_BEATS; beat += 1) {
    const change = pen.changeAt(beat);
    const { chord } = change;
    const firstOfChord = Math.abs(change.start - beat) < 1e-6;
    const next = pen.chord(beat + 1);
    if (!walking && beat % 2) {
      if (pen.roll() < 0.3) {
        const previous = pen.events.at(-1);
        previous.duration = swing(beat + 0.5) - previous.start - 0.06;
        const pickup = nearest(last, chord.scale.filter((pc) => pc !== last % 12 && pc !== next.root));
        pen.add('bass', beat + 0.5, 0.5, pickup, level - 8);
      }
      continue;
    }
    let note;
    if (firstOfChord) note = nearest(Math.min(last, 43), [chord.root]);
    else if (next !== chord && walking) {
      const target = nearest(last, [next.root]);
      const approaches = [chord.root, ...chord.guide, chord.fifth]
        .filter((pc) => pc !== last % 12 && pc !== next.root && (pc + 1) % 12 !== chord.root);
      note = nearest(target, approaches);
    }
    else {
      const pool = beat % 2 && !SCENES.includes(pen.scene) ? chord.scale : [chord.root, chord.guide[0], chord.fifth];
      const step = last + (pen.roll() < 0.5 ? 2 : -2);
      note = nearest(step, pool.filter((pitchClass) => pitchClass !== last % 12));
    }
    if (note < 33) note += 12;
    if (note > 52) note -= 12;
    last = note;
    pen.add('bass', beat, walking ? 1 : 2, note, level + (beat % 2 ? 3 : -1));
  }
}

/** Swing time on a cymbal, hi-hat on two and four, and a conversation underneath. */
function drumTime(pen, { cymbal, level, comping, chatter, fills = [], crashes = [] }) {
  for (let bar = 0; bar < BARS_PER_CHORUS; bar += 1) {
    const at = bar * BAR;
    const filling = fills.includes(bar);
    const crash = crashes.includes(bar);
    [[0, 0], [1, 6], [1.5, -8], [2, 0], [3, 6], [3.5, -8]]
      .filter(([beat]) => !(crash && beat === 0) && !(filling && beat >= 2))
      .forEach(([beat, accent]) =>
        pen.add('drums', at + beat, 0.25, cymbal, level + accent));
    [1, 3].forEach((beat) => pen.add('drums', at + beat, 0.25, DRUM.hatFoot, level - 4));
    [0, 1, 2, 3].forEach((beat) => pen.add('drums', at + beat, 0.25, DRUM.kick, SCENES.includes(pen.scene) ? 24 + level * 0.52 : 18 + level * 0.18));
    if (!filling && pen.roll() < chatter) pen.add('drums', at + 1.5 + Math.floor(pen.roll() * 2), 0.25, comping, level - 12);
    if (SCENES.includes(pen.scene) && !filling && cymbal === DRUM.ride) {
      // A feathered ghost leads into a cross-stick, then the snare catches
      // the horn's reply. Leave every fourth bar open for the fill.
      const late = (bar + (pen.scene.id === 'B' ? 1 : 0)) % 4;
      if (late < 2) pen.add('drums', at + 0.5, 0.2, DRUM.snare, level - 36);
      if (late !== 3) pen.add('drums', at + (late === 1 ? 1 : 3), 0.23, late ? DRUM.sidestick : DRUM.snare, level - 5);
    }
    if (crash) {
      pen.add('drums', at, 0.75, DRUM.crash, level + 14);
      pen.add('drums', at, 0.25, DRUM.kick, level + 4);
    }
    if (filling) {
      const fill = bar === 3
        ? [[2.5, DRUM.snare], [3, DRUM.tomHigh], [3.5, DRUM.tomMid]]
        : [[2, DRUM.snare], [2.5, DRUM.snare], [3, DRUM.tomMid], [3.5, DRUM.tomLow]];
      fill.forEach(([beat, drum], index) =>
        pen.add('drums', at + beat, 0.25, drum, level + 2 + index * 3));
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
 * The soloist plays on its own clock. Keep that section empty and let the
 * other sections punctuate its breathing points.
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

// Leave long stretches for the soloist. Each reply is a single short attack.
export const CADENZA_REPLIES = {
  C: { saxes: [3, 19, 30.5], trumpets: [23], trombones: [7, 15.5, 27.5] },
  S: { saxes: [], trumpets: [12], trombones: [0, 11.5, 19, 30.5] },
};

function replies(sectionId) {
  return [1, 2, 3].map((level) => (pen) => {
    const slots = CADENZA_REPLIES[pen.scene.id][sectionId];
    if (sectionId === 'trumpets' && level < 2) return;
    slots.forEach((beat, i) => {
      if (level === 1 && i !== 0) return;
      const chord = pen.chord(beat);
      const target = { saxes: 69, trombones: 59, trumpets: 70 }[sectionId];
      const lead = nearest(target, chord.guide);
      const voices = voiceRiff(sectionId, chord, lead, []);
      const chairs = level === 1 ? [0] : level === 2 ? [0, 1] : [0, 1, 2];
      for (const index of chairs) {
        pen.add(CHAIRS[sectionId][index], beat, beat % 1 ? 0.42 : 0.6,
          voices[index], 36 + level * 6, 'short');
      }
    });
  });
}

const tacet = [() => {}, () => {}, () => {}];
const BACKING = {
  [PIANO_CADENZA_SCENE.id]: {
    saxes: replies('saxes'), trumpets: replies('trumpets'), trombones: replies('trombones'),
    piano: tacet, ...BASS_AND_DRUMS,
  },
  [SAX_CADENZA_SCENE.id]: {
    saxes: tacet, trumpets: replies('trumpets'), trombones: replies('trombones'),
    piano: [
      (pen) => comp(pen, [[1.5], [2]], 42),
      (pen) => comp(pen, [[0, 2.5], [1.5], [0, 2]], 48),
      (pen) => comp(pen, [[0, 2], [0, 2.5], [0, 1.5, 3]], 56),
    ],
    ...BASS_AND_DRUMS,
  },
};

const writeBacking = (scene, section, level) => {
  const pen = passage(scene, 7000 + CADENZA_SCENES.indexOf(scene) * 1000 + BIG_BAND_SECTIONS.indexOf(section) * 100 + level);
  BACKING[scene.id][section.id][level - 1](pen);
  // Thin the inner voices where a soloist's passing notes would create
  // seconds or minor ninths. Keep the bass pulse, choosing a chord tone.
  const backing = pen.events.filter((event) => {
    if (section.id === 'drums') return true;
    const line = soloPitches(scene.id, event.start, event.start + event.duration);
    const fits = (pitch) => line.every((n) => ![1, 13].includes(Math.abs(n - pitch)));
    if (fits(event.note)) return true;
    if (section.id !== 'bass') return false;
    const chord = pen.chord(event.start + 0.02);
    const choices = [chord.root, chord.fifth, ...chord.guide].flatMap((pc) => [36 + pc, 24 + pc, 48 + pc]);
    const safe = choices.filter((n) => n >= 28 && n <= 52 && fits(n));
    event.note = safe.sort((a, b) => Math.abs(a - event.note) - Math.abs(b - event.note))[0] ?? event.note;
    return true;
  });
  return monophonic(backing).map(({ articulation, ...event }) => ({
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

/** The arranged and conducted endings share the same short D6/9 hit. */
export const BUTTON_BREATH = 0.47;
export const closingHit = (at) => {
  const notes = [];
  const chord = {
    alto1: [74], alto2: [69], tenor1: [66], tenor2: [59], bari: [50],
    trumpet1: [83], trumpet2: [81], trumpet3: [78], trumpet4: [76],
    trombone1: [66], trombone2: [64], trombone3: [57], bassTrombone: [50],
    piano: [54, 59, 64, 69, 74], bass: [38], drums: [DRUM.kick, DRUM.crash],
  };
  BIG_BAND_PARTS.forEach(({ id, channel, sectionId }, i) => {
    chord[id].forEach((note) => notes.push({
      start: at + (i % 4) * 0.004, duration: id === 'bass' || id === 'piano' ? 0.89 : 0.67,
      part: id, sectionId, channel, note, velocity: (id === 'piano' ? 77 : 98) + (BLEND[id] ?? 0),
      ...(WINDS.has(id) ? { keyswitch: KEYSWITCH.short } : {}),
    }));
  });
  return notes;
};

/**
 * One way through the material, written out end to end: used for the MIDI
 * file that sets up the Logic project, where keyswitches have to be notes.
 * @param {{ scene: string, levels: Record<string, number> }[]} plan one entry per chorus
 */
export const renderArrangement = (plan, { ending = false } = {}) => {
  let notes = plan.flatMap(({ scene, levels }, index) =>
    Object.entries(levels).flatMap(([sectionId, level]) =>
      passageEvents(scene, sectionId, level).map((event) => ({ ...event, start: event.start + index * CHORUS_BEATS }))));
  // Without an ending, A7 turns back to the next chorus.
  if (ending) {
    const at = plan.length * CHORUS_BEATS - 1;
    const release = at - BUTTON_BREATH;
    notes = notes.filter((event) => event.start < release);
    for (const note of notes) note.duration = Math.min(note.duration, release - note.start);
    notes.push(...closingHit(at));
  }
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

export const auditionNotes = () => renderArrangement([
  { scene: 'A', levels: TIERS[1].levels },
  { scene: 'A', levels: TIERS[2].levels },
  { scene: 'B', levels: { ...TIERS[2].levels, trombones: 3, piano: 3 } },
  { scene: 'A', levels: TIERS[3].levels },
], { ending: true });
