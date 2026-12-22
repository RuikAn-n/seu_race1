import { BARS_PER_CHORUS } from './form.js';
import { n, nearest, parseChord } from './harmony.js';

/**
 * What every cadenza shares, whoever plays it (pianoCadenza.js, saxCadenza.js).
 *
 * A cadenza is eight bars written out for one soloist, played on a clock of
 * its own. Everything else in the band follows the transport, and the
 * transport follows the conductor. The soloist does not: once the cadenza
 * starts, its notes are fixed in time by a tempo map, a rubato that holds
 * back, presses on to a climax and broadens into the turnaround. The
 * conductor's job is the other way round from usual: keep the band under the
 * soloist, by beating the soloist's tempo rather than setting one.
 * createCadenzaScorer measures how well that went.
 *
 * Beats are counted from the top of the cadenza, 0 to CADENZA_BEATS.
 */
export const CADENZA_BARS = BARS_PER_CHORUS;
export const CADENZA_BEATS = CADENZA_BARS * 4;
export const THIRD = 1 / 3;

// ── the soloist's clock ─────────────────────────────────────────────────────

/**
 * A rubato from its tempo map: [beat, BPM] points, linear in between.
 * Returns the soloist's tempo at a beat, the seconds to a beat (the integral
 * of 60 / bpm), its inverse, and the length of the whole cadenza.
 */
export const createRubato = (tempoMap) => {
  const bpmAt = (beat) => {
    if (beat <= tempoMap[0][0]) return tempoMap[0][1];
    for (let index = 1; index < tempoMap.length; index += 1) {
      const [b1, t1] = tempoMap[index];
      if (beat <= b1) {
        const [b0, t0] = tempoMap[index - 1];
        return t0 + ((t1 - t0) * (beat - b0)) / (b1 - b0);
      }
    }
    return tempoMap.at(-1)[1];
  };

  const secondsAt = (beat) => {
    let seconds = 0;
    for (let index = 1; index < tempoMap.length; index += 1) {
      const [b0, t0] = tempoMap[index - 1];
      const [b1, t1] = tempoMap[index];
      if (beat <= b0) break;
      const end = Math.min(beat, b1);
      const slope = (t1 - t0) / (b1 - b0);
      seconds += Math.abs(slope) < 1e-9
        ? (60 * (end - b0)) / t0
        : (60 / slope) * Math.log((t0 + slope * (end - b0)) / t0);
    }
    const [lastBeat, lastBpm] = tempoMap.at(-1);
    if (beat > lastBeat) seconds += (60 * (beat - lastBeat)) / lastBpm;
    return seconds;
  };

  const beatAt = (seconds) => {
    if (seconds <= 0) return 0;
    let low = 0;
    let high = CADENZA_BEATS + 8;
    for (let index = 0; index < 40; index += 1) {
      const middle = (low + high) / 2;
      if (secondsAt(middle) < seconds) low = middle;
      else high = middle;
    }
    return (low + high) / 2;
  };

  return { tempoMap, bpmAt, secondsAt, beatAt, seconds: secondsAt(CADENZA_BEATS) };
};

// ── writing a solo over the changes ─────────────────────────────────────────

/** The chord changes of a scene: one or two per bar, in beats from its top. */
export const changesOf = (scene) => scene.bars.flatMap((bar, index) => {
  const symbols = bar.split(' ');
  return symbols.map((symbol, position) => ({
    start: index * 4 + position * (4 / symbols.length),
    length: 4 / symbols.length,
    chord: parseChord(symbol),
  }));
});

/**
 * The tools a soloist writes with over `changes`, keeping inside `range`
 * ([low, high] MIDI notes):
 *   arp / run  a figure in one bar: `from` to `to` (beats in the bar) in notes
 *              of `unit` beats, walking `direction` through the chord tones
 *              (arpeggio) or the scale (run); starts from the chord member
 *              nearest `start`, or carries on from the note before
 *   tune       melody notes [offset, length, contour]: long notes land on
 *              chord tones, short ones on the scale
 * Each returns a function of the previous pitch, so a plan can be written as
 * one line of figures and tunes (see writeLine).
 */
export const createSoloWriter = (changes, range) => {
  const [low, high] = range;
  const changeAt = (beat) => [...changes].reverse().find(({ start }) => start <= beat + 1e-6);
  const chordAt = (beat) => changeAt(beat).chord;
  const tonesOf = (chord) => [chord.root, ...chord.voicing];
  const fold = (pitch) => {
    let folded = pitch;
    while (folded > high) folded -= 12;
    while (folded < low) folded += 12;
    return folded;
  };

  const step = (pitch, pitchClasses, direction) => {
    for (let next = pitch + direction; Math.abs(next - pitch) <= 12; next += direction) {
      if (pitchClasses.includes(((next % 12) + 12) % 12)) return next;
    }
    return pitch + direction;
  };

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
      pitch = fold(pitch);
      notes.push({ beat, length: unit, pitch });
    }
    return notes;
  };

  const tune = (bar, rows) => () => rows.map(([offset, length, name]) => {
    const beat = bar * 4 + offset;
    const chord = chordAt(beat);
    return { beat, length, pitch: fold(nearest(n(name), length >= 1 || Number.isInteger(offset) ? tonesOf(chord) : chord.scale)) };
  });

  return { arp: figure('arp'), run: figure('run'), tune, chordAt, tonesOf };
};

/** Play a plan (bars of figures and tunes) as one line: each part carries on from the last note. */
export const writeLine = (plan, firstPitch) => {
  const notes = [];
  plan.forEach((parts) => parts.forEach((part) => notes.push(...part(notes.at(-1)?.pitch ?? firstPitch))));
  return notes;
};

/** How a written solo is played in context time from `startTime`: what the MIDI renderer is handed. */
export const performNotes = (notes, rubato, startTime, channel, legato = () => 0.92) => notes.map((note) => ({
  on: startTime + rubato.secondsAt(note.beat),
  off: startTime + rubato.secondsAt(note.beat + note.length * legato(note)),
  channel,
  note: note.pitch,
  velocity: note.velocity,
}));

// ── the score on screen ─────────────────────────────────────────────────────

const LETTERS = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
const SHARP = new Set([1, 3, 6, 8, 10]);
/** D major: F and C are sharp unless marked. Every cadenza is written in D. */
const KEY_SHARPS = new Set(['F', 'C']);

/** One bar's accidentals: written only when they differ from what the bar already says. */
export const speller = () => {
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
export const abcLength = (eighths) => {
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

/** One bar of a single line (`notes` in beats from the top), with rests, triplets and chord symbols above it. */
export const melodyBar = (notes, changes, bar) => {
  const spell = speller();
  const inBar = notes.filter((note) => Math.floor(note.beat / 4 + 1e-6) === bar);
  const chordStarts = new Map(changes.filter(({ start }) => Math.floor(start / 4) === bar).map(({ start, chord }) => [Math.round(start * 12), chord.symbol]));
  const tokens = [];
  let cursor = bar * 4;
  let tuplet = 0;
  const symbolAt = (beat) => {
    const key = Math.round(beat * 12);
    const symbol = chordStarts.get(key);
    chordStarts.delete(key);
    return symbol;
  };
  inBar.forEach((note) => {
    if (note.beat - cursor > 1e-3) {
      // A change that falls in a rest is written over the rest.
      const rests = restsFor(note.beat - cursor);
      const symbol = symbolAt(cursor);
      tokens.push(...rests.map((rest, index) => (index === 0 && symbol ? ` "${symbol}"${rest}` : ` ${rest}`)));
    }
    const symbol = symbolAt(note.beat);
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
  if (bar * 4 + 4 - cursor > 1e-3) tokens.push(...restsFor(bar * 4 + 4 - cursor).map((rest) => ` ${rest}`));
  return tokens.join('').trim();
};

/**
 * A cadenza as ABC notation (rendered on screen with abcjs), two or four bars a line.
 * @param {{ id: string, clef: string, bar: (bar: number) => string }[]} staves top to bottom
 */
export const cadenzaAbc = (staves, barsPerLine = 4) => {
  if (![2, 4].includes(barsPerLine)) throw new RangeError('Expected two or four bars per line');
  const lines = ['X:1', 'M:4/4', 'L:1/8', 'K:D'];
  if (staves.length > 1) lines.push(`%%staves {${staves.map(({ id }) => id).join(' ')}}`);
  staves.forEach(({ id, clef }) => lines.push(`V:${id} clef=${clef}`));
  for (let first = 0; first < CADENZA_BARS; first += barsPerLine) {
    const bars = Array.from({ length: barsPerLine }, (_, offset) => first + offset);
    const end = first + barsPerLine >= CADENZA_BARS ? '|]' : '|';
    staves.forEach(({ id, bar }) => lines.push(`[V:${id}] ${bars.map(bar).join(' | ')} ${end}`));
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
  { min: 85, id: 'perfect', title: 'BRAVISSIMO!', name: '完美的华彩', line: (who) => `乐队和${who}呼吸一致，全场起立。` },
  { min: 65, id: 'great', title: 'BRAVO!', name: '精彩的华彩', line: () => '大部分时候都托住了独奏，再贴近一点就是完美。' },
  { min: 0, id: 'fair', title: 'NOT BAD', name: '一般的华彩', line: (who) => `乐队和${who}有几处走散了，留意速度的起伏。` },
];

/** The grade for a score, its line spoken about the soloist `who`. */
export const gradeFor = (score, who = '独奏') => {
  const { line, ...grade } = GRADES.find(({ min }) => score >= min);
  return { ...grade, line: line(who) };
};

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const clamp01 = (value) => clamp(value, 0, 1);

/** @param {{ rubato: { bpmAt: (beat: number) => number }, who?: string }} cadenza */
export const createCadenzaScorer = ({ rubato, who }) => {
  let together = 0;
  let tempo = 0;
  let count = 0;
  return {
    /** drift: beats the conductor is ahead (+) or behind (-); bpm: the tempo the conductor asks for. */
    add({ soloBeat, drift, bpm }) {
      if (soloBeat < SCORING.graceBeats) return null;
      const target = rubato.bpmAt(soloBeat);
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
        ...gradeFor(score, who),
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
  maxDrift: 0.18,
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
 * @param {{ bpm: number, cadenza: { rubato: object, who?: string } }} options
 *   `bpm` is the written tempo; tempos are factors of it, as in the transport
 */
export const createCadenzaGuide = ({ bpm, cadenza }) => {
  const { bpmAt } = cadenza.rubato;
  const scorer = createCadenzaScorer(cadenza);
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
