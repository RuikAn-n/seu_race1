import { CADENZA_SCENE } from './form.js';
import { n, nearest, parseChord, voiceLead } from './harmony.js';

/**
 * The piano cadenza: eight bars written out for the pianist, played on a clock
 * of its own.
 *
 * Everything else in the band follows the transport, and the transport follows
 * the conductor. The soloist does not: once the cadenza starts, its notes are
 * fixed in time by TEMPO_MAP, a rubato that holds back, presses on to the
 * climax in bar 5 and broadens into the turnaround. The conductor's job is the
 * other way round from usual: keep the band under the soloist, by beating the
 * soloist's tempo rather than setting one. createCadenzaScorer measures how
 * well that went.
 *
 * Beats are counted from the top of the cadenza, 0 to CADENZA_BEATS.
 */
export const CADENZA_BARS = CADENZA_SCENE.bars.length;
export const CADENZA_BEATS = CADENZA_BARS * 4;

/** [beat, BPM]: the soloist's tempo, linear in between. */
export const TEMPO_MAP = [
  [0, 84], [4, 80], [8, 88], [16, 104], [20, 100], [24, 88], [28, 80], [32, 68],
];

/** The soloist's tempo at `beat`. */
export const bpmAt = (beat) => {
  if (beat <= TEMPO_MAP[0][0]) return TEMPO_MAP[0][1];
  for (let index = 1; index < TEMPO_MAP.length; index += 1) {
    const [b1, t1] = TEMPO_MAP[index];
    if (beat <= b1) {
      const [b0, t0] = TEMPO_MAP[index - 1];
      return t0 + ((t1 - t0) * (beat - b0)) / (b1 - b0);
    }
  }
  return TEMPO_MAP.at(-1)[1];
};

/** Seconds from the top of the cadenza to `beat`: the integral of 60 / bpm. */
export const secondsAt = (beat) => {
  let seconds = 0;
  for (let index = 1; index < TEMPO_MAP.length; index += 1) {
    const [b0, t0] = TEMPO_MAP[index - 1];
    const [b1, t1] = TEMPO_MAP[index];
    if (beat <= b0) break;
    const end = Math.min(beat, b1);
    const slope = (t1 - t0) / (b1 - b0);
    seconds += Math.abs(slope) < 1e-9
      ? (60 * (end - b0)) / t0
      : (60 / slope) * Math.log((t0 + slope * (end - b0)) / t0);
  }
  const [lastBeat, lastBpm] = TEMPO_MAP.at(-1);
  if (beat > lastBeat) seconds += (60 * (beat - lastBeat)) / lastBpm;
  return seconds;
};

export const CADENZA_SECONDS = secondsAt(CADENZA_BEATS);

/** The beat the soloist is on `seconds` after the top (inverse of secondsAt). */
export const beatAt = (seconds) => {
  if (seconds <= 0) return 0;
  let low = 0;
  let high = CADENZA_BEATS + 8;
  for (let step = 0; step < 40; step += 1) {
    const middle = (low + high) / 2;
    if (secondsAt(middle) < seconds) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
};

// ── the solo ────────────────────────────────────────────────────────────────

const CHANGES = CADENZA_SCENE.bars.flatMap((bar, index) => {
  const symbols = bar.split(' ');
  return symbols.map((symbol, position) => ({
    start: index * 4 + position * (4 / symbols.length),
    length: 4 / symbols.length,
    chord: parseChord(symbol),
  }));
});

const changeAt = (beat) => [...CHANGES].reverse().find(({ start }) => start <= beat + 1e-6);
const chordAt = (beat) => changeAt(beat).chord;
const tonesOf = (chord) => [chord.root, ...chord.voicing];

/** Right-hand range: high enough to sing over the band's pads. */
const RH = [60, 93];

const step = (pitch, pitchClasses, direction) => {
  for (let next = pitch + direction; Math.abs(next - pitch) <= 12; next += direction) {
    if (pitchClasses.includes(((next % 12) + 12) % 12)) return next;
  }
  return pitch + direction;
};

/**
 * A figure in one bar: `from` to `to` (beats in the bar) in notes of `unit`
 * beats, walking `direction` through the chord tones (arpeggio) or the scale
 * (run). Starts from the member of the chord nearest `start`.
 */
const figure = (kind) => (bar, from, to, unit, start, direction) => (previous) => {
  const notes = [];
  let pitch = null;
  for (let offset = from; offset < to - 1e-6; offset += unit) {
    const beat = bar * 4 + offset;
    const chord = chordAt(beat);
    const pool = kind === 'arp' ? tonesOf(chord) : chord.scale;
    pitch = pitch == null
      ? nearest(typeof start === 'string' ? n(start) : previous + direction, tonesOf(chord))
      : step(pitch, pool, direction);
    if (pitch > RH[1]) pitch -= 12;
    if (pitch < RH[0]) pitch += 12;
    notes.push({ beat, length: unit, pitch });
  }
  return notes;
};

const arp = figure('arp');
const run = figure('run');

/** Melody notes [offset, length, contour]: long notes land on chord tones, short ones on the scale. */
const tune = (bar, rows) => () => rows.map(([offset, length, name]) => {
  const beat = bar * 4 + offset;
  const chord = chordAt(beat);
  return { beat, length, pitch: nearest(n(name), length >= 1 || Number.isInteger(offset) ? tonesOf(chord) : chord.scale) };
});

const THIRD = 1 / 3;
const PLAN = [
  [arp(0, 0, 3, THIRD, 'D4', 1), tune(0, [[3, 1, 'C#6']])],
  [tune(1, [[0, 1.5, 'F#5'], [1.5, 0.5, 'E5'], [2, 0.5, 'D5'], [2.5, 0.5, 'C#5'], [3, 1, 'A4']])],
  [run(2, 0, 2, 0.25, 'B5', -1), arp(2, 2, 4, 0.25, null, 1)],
  [arp(3, 0, 2, THIRD, 'F#4', 1), arp(3, 2, 4, THIRD, null, -1)],
  [run(4, 0, 3, 0.25, 'E4', 1), tune(4, [[3, 1, 'E6']])],
  [tune(5, [[0, 1, 'C#6'], [1, 0.5, 'B5'], [1.5, 0.5, 'A5'], [2, 0.5, 'F#5'], [2.5, 0.5, 'E5'], [3, 1, 'G5']])],
  [arp(6, 0, 2, THIRD, 'A5', -1), run(6, 2, 4, 0.25, null, -1)],
  [tune(7, [[0, 1, 'B4'], [1, 1, 'G4'], [2, 2, 'C#5']])],
];

/** How hard the soloist plays each bar: a long arch to the climax in bar 5. */
const BAR_LEVEL = [60, 64, 70, 76, 88, 84, 72, 60];

const writeRightHand = () => {
  const notes = [];
  PLAN.forEach((parts) => parts.forEach((part) => notes.push(...part(notes.at(-1)?.pitch ?? 64))));
  return notes.map((note, index) => {
    const bar = Math.floor(note.beat / 4);
    const offset = note.beat - bar * 4;
    const level = BAR_LEVEL[bar] + (note.pitch - 72) * 0.35 + (Math.abs(offset % 1) < 1e-6 ? 4 : 0) + (note.length >= 1 ? 3 : 0);
    // A run leans into where it is going.
    const next = notes[index + 1];
    const lean = next && next.length === note.length && note.length < 0.5 ? 2 : 0;
    return { ...note, hand: 'rh', velocity: Math.round(Math.max(30, Math.min(112, level + lean))) };
  });
};

/** Shell voicings: a root in the bass, the third and seventh above it, held through each change. */
const writeLeftHand = () => {
  let voices = [];
  return CHANGES.flatMap(({ start, length, chord }) => {
    voices = voiceLead(voices, chord.guide, [52, 65]);
    const root = nearest(43, [chord.root]);
    return [root, ...voices].map((pitch, index) => ({
      beat: start, length, pitch, hand: 'lh', velocity: index === 0 ? 58 : 50,
    }));
  });
};

/** Every note of the cadenza, in beats from its top. */
export const CADENZA_NOTES = [...writeRightHand(), ...writeLeftHand()].sort((a, b) => a.beat - b.beat);

/**
 * The cadenza in context time, starting at `startTime`: what the MIDI renderer
 * is handed. Notes end just short of their written length, as played legato.
 */
export const cadenzaPerformance = (startTime, channel) => CADENZA_NOTES.map((note) => {
  const on = startTime + secondsAt(note.beat);
  const off = startTime + secondsAt(note.beat + note.length * (note.hand === 'lh' ? 0.98 : 0.92));
  return { on, off, channel, note: note.pitch, velocity: note.velocity };
});

// ── the score on screen ─────────────────────────────────────────────────────

const LETTERS = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
const SHARP = new Set([1, 3, 6, 8, 10]);
/** D major: F and C are sharp unless marked. */
const KEY_SHARPS = new Set(['F', 'C']);

/** One bar's accidentals: written only when they differ from what the bar already says. */
const speller = () => {
  const said = new Map();
  return (pitch) => {
    const pitchClass = ((pitch % 12) + 12) % 12;
    const letter = LETTERS[pitchClass];
    const octave = Math.floor(pitch / 12) - 1;
    const wanted = SHARP.has(pitchClass) ? '^' : '=';
    const key = `${letter}${octave}`;
    const current = said.get(key) ?? (KEY_SHARPS.has(letter) ? '^' : '=');
    said.set(key, wanted);
    const accidental = wanted === current ? '' : wanted;
    const name = octave >= 5
      ? letter.toLowerCase() + "'".repeat(octave - 5)
      : letter + ','.repeat(Math.max(0, 4 - octave));
    return accidental + name;
  };
};

/** Length in eighths (L:1/8), as ABC writes it. */
const abcLength = (eighths) => {
  if (Math.abs(eighths - 1) < 1e-6) return '';
  if (Math.abs(eighths - 0.5) < 1e-6) return '/2';
  const whole = Math.round(eighths);
  return Math.abs(eighths - whole) < 1e-6 ? String(whole) : `${Math.round(eighths * 2)}/2`;
};

const restsFor = (beats) => {
  const out = [];
  let left = beats;
  for (const size of [4, 2, 1, 0.5, 0.25]) {
    while (left >= size - 1e-6) {
      out.push(`z${abcLength(size * 2)}`);
      left -= size;
    }
  }
  return out;
};

const rightHandBar = (bar) => {
  const spell = speller();
  const notes = CADENZA_NOTES.filter((note) => note.hand === 'rh' && Math.floor(note.beat / 4 + 1e-6) === bar);
  const chordStarts = new Map(CHANGES.filter(({ start }) => Math.floor(start / 4) === bar).map(({ start, chord }) => [Math.round(start * 12), chord.symbol]));
  const tokens = [];
  let cursor = bar * 4;
  let tuplet = 0;
  notes.forEach((note) => {
    if (note.beat - cursor > 1e-3) tokens.push(...restsFor(note.beat - cursor));
    const symbol = chordStarts.get(Math.round(note.beat * 12));
    const triplet = Math.abs(note.length - THIRD) < 1e-6;
    let token = '';
    if (triplet && tuplet === 0) token += ' (3';
    else if (Math.abs((note.beat - bar * 4) % 1) < 1e-6) token += ' ';
    if (symbol) token += `"${symbol}"`;
    token += spell(note.pitch) + (triplet ? '' : abcLength(note.length * 2));
    tuplet = triplet ? (tuplet + 1) % 3 : 0;
    tokens.push(token);
    cursor = note.beat + note.length;
  });
  if (bar * 4 + 4 - cursor > 1e-3) tokens.push(...restsFor(bar * 4 + 4 - cursor));
  return tokens.join('').trim();
};

const leftHandBar = (bar) => {
  const spell = speller();
  return CHANGES.filter(({ start }) => Math.floor(start / 4) === bar).map(({ start, length }) => {
    const pitches = CADENZA_NOTES.filter((note) => note.hand === 'lh' && note.beat === start).map(({ pitch }) => pitch).sort((a, b) => a - b);
    return `[${pitches.map(spell).join('')}]${abcLength(length * 2)}`;
  }).join(' ');
};

/** The cadenza as ABC notation (rendered on screen with abcjs): grand staff, chord symbols, four bars a line. */
export const cadenzaAbc = () => {
  const lines = ['X:1', 'M:4/4', 'L:1/8', 'K:D', '%%staves {RH LH}', 'V:RH clef=treble', 'V:LH clef=bass'];
  for (let first = 0; first < CADENZA_BARS; first += 4) {
    const bars = [first, first + 1, first + 2, first + 3];
    const end = first + 4 >= CADENZA_BARS ? '|]' : '|';
    lines.push(`[V:RH] ${bars.map(rightHandBar).join(' | ')} ${end}`);
    lines.push(`[V:LH] ${bars.map(leftHandBar).join(' | ')} ${end}`);
  }
  return lines.join('\n');
};

// ── how well the band went with the soloist ─────────────────────────────────

/**
 * Two things are judged, many times a second while the soloist plays:
 *   together  how far, in beats, the conductor's beat has taken the band from
 *             the soloist since the last checkpoint
 *   tempo     how far the conductor's tempo is from the soloist's, as a share
 * Both are measured on what the conductor asked for, not on what the band
 * played: the guide below keeps the band near the soloist whatever happens,
 * and that help must not earn points. Being together matters more. The first
 * beat is left out: nobody can know the soloist's tempo before hearing it.
 */
export const SCORING = {
  graceBeats: 1,
  /** Drift (beats) at which "together" counts for nothing. */
  driftLimit: 1,
  /** Tempo error (share) at which "tempo" counts for nothing. */
  tempoLimit: 0.12,
  togetherWeight: 0.6,
};

export const GRADES = [
  { min: 85, id: 'perfect', title: 'BRAVISSIMO!', name: '完美的华彩', line: '乐队和钢琴呼吸一致，全场起立。' },
  { min: 65, id: 'great', title: 'BRAVO!', name: '精彩的华彩', line: '大部分时候都托住了独奏，再贴近一点就是完美。' },
  { min: 0, id: 'fair', title: 'NOT BAD', name: '一般的华彩', line: '乐队和钢琴有几处走散了，留意速度的起伏。' },
];

export const gradeFor = (score) => GRADES.find(({ min }) => score >= min);

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const clamp01 = (value) => clamp(value, 0, 1);

export const createCadenzaScorer = () => {
  let together = 0;
  let tempo = 0;
  let count = 0;
  return {
    /** drift: beats the conductor is ahead (+) or behind (-); bpm: the tempo the conductor asks for. */
    add({ soloBeat, drift, bpm }) {
      if (soloBeat < SCORING.graceBeats) return null;
      const target = bpmAt(soloBeat);
      const sample = {
        together: clamp01(1 - Math.abs(drift) / SCORING.driftLimit),
        tempo: clamp01(1 - Math.abs(bpm - target) / target / SCORING.tempoLimit),
      };
      together += sample.together;
      tempo += sample.tempo;
      count += 1;
      return sample;
    },
    /** 0..100 so far, or null before anything was judged. */
    get score() {
      if (!count) return null;
      const w = SCORING.togetherWeight;
      return Math.round(100 * ((w * together) / count + ((1 - w) * tempo) / count));
    },
    result() {
      const score = this.score ?? 0;
      return {
        score,
        together: count ? Math.round((100 * together) / count) : 0,
        tempo: count ? Math.round((100 * tempo) / count) : 0,
        ...gradeFor(score),
      };
    },
  };
};

// ── keeping the band with the soloist ───────────────────────────────────────

/**
 * The guide stands between the conductor and the band while the soloist plays.
 *
 * Checkpoints: every two bars it tells the conductor whether they rushed or
 * dragged in those bars, then brings the band back onto the soloist over a
 * beat or so and starts counting afresh. A mistake costs points in its own
 * two bars and is not carried into the next.
 *
 * Walls: the band is never more than `maxDrift` beats from the soloist. The
 * closer it gets to that, the less the conductor may push further away; at
 * the wall the band can only come back. Whatever the conductor does, the
 * music never falls apart.
 */
export const GUIDE = {
  segmentBeats: 8,
  /** Furthest the band may be from the soloist, in beats. */
  maxDrift: 0.4,
  /** How much tempo freedom (share of the soloist's tempo) each beat of distance from the wall leaves. */
  wallGain: 0.4,
  /** Correction per beat of drift while calibrating, and the most it may change the tempo. */
  calibrateGain: 0.6,
  calibrateMax: 0.25,
  /** Calibration ends once the band is this close, or after this many beats. */
  settleDrift: 0.04,
  calibrateBeats: 1.5,
  /** Within this many beats, a stretch counts as steady. */
  steadyDrift: 0.15,
};

/** What a stretch of two bars sounded like: 'rush' | 'drag' | 'steady'. */
export const verdictFor = (drift) =>
  drift > GUIDE.steadyDrift ? 'rush' : drift < -GUIDE.steadyDrift ? 'drag' : 'steady';

/**
 * @param {{ bpm: number }} base the written tempo; tempos are factors of it, as in the transport
 */
export const createCadenzaGuide = ({ bpm }) => {
  const scorer = createCadenzaScorer();
  const verdicts = [];
  let segment = 0;
  let virtual = 0;
  let lastSolo = 0;
  let calibrating = false;
  let calibrateUntil = 0;
  let drift = 0;
  let solo = bpmAt(0) / bpm;

  const close = (soloBeat) => {
    const conducted = virtual - soloBeat;
    const verdict = { segment, fromBar: segment * 2 + 1, toBar: segment * 2 + 2, drift: Math.round(conducted * 100) / 100, kind: verdictFor(conducted) };
    verdicts.push(verdict);
    return verdict;
  };

  return {
    scorer,
    verdicts,
    get calibrating() {
      return calibrating;
    },

    /**
     * Follow the soloist one step. `drift` is where the band really is relative
     * to the soloist (beats); `requested` the tempo the conductor asks for.
     * Returns the checkpoint just passed, if any.
     */
    step({ soloBeat, drift: actual, requested }) {
      const travelled = Math.max(0, soloBeat - lastSolo);
      // Where the conductor's own tempo would have taken the band since the checkpoint.
      virtual += ((requested * bpm) / bpmAt(lastSolo + travelled / 2)) * travelled;
      lastSolo = soloBeat;
      drift = actual;
      solo = bpmAt(soloBeat) / bpm;

      let verdict = null;
      const reached = Math.min(Math.floor(soloBeat / GUIDE.segmentBeats), CADENZA_BEATS / GUIDE.segmentBeats - 1);
      if (reached > segment) {
        verdict = close(soloBeat);
        segment = reached;
        virtual = soloBeat;
        calibrating = true;
        calibrateUntil = soloBeat + GUIDE.calibrateBeats;
      }
      if (calibrating && (Math.abs(actual) < GUIDE.settleDrift || soloBeat >= calibrateUntil)) calibrating = false;

      scorer.add({ soloBeat, drift: virtual - soloBeat, bpm: requested * bpm });
      return verdict;
    },

    /** The tempo the band may play when the conductor asks for `requested`. */
    govern(requested) {
      if (calibrating) return solo * (1 - clamp(drift * GUIDE.calibrateGain, -GUIDE.calibrateMax, GUIDE.calibrateMax));
      const high = solo * (1 + GUIDE.wallGain * (GUIDE.maxDrift - drift));
      const low = solo * (1 - GUIDE.wallGain * (GUIDE.maxDrift + drift));
      return clamp(requested, low, high);
    },

    /** The soloist has finished: judge the last two bars. */
    finish() {
      return close(CADENZA_BEATS);
    },
  };
};
