import { BIG_BAND_SECTIONS } from '../config/bigBand.js';
import { PIANO_CADENZA_SCENE } from './form.js';
import { n } from './harmony.js';
import {
  THIRD, abcLength, cadenzaAbc, changesOf, createRubato, createSoloWriter, melodyBar, performNotes, speller, writeLine,
} from './cadenza.js';

/**
 * The piano cadenza: eight bars for both hands. The right hand plays triplet
 * arpeggios, sixteenth-note runs and a singing line; the left hand holds
 * shell voicings under it. The rubato holds back, presses on to the climax in
 * bar 5 and broadens into the turnaround.
 */
const SCENE = PIANO_CADENZA_SCENE;
const CHANGES = changesOf(SCENE);

/** [beat, BPM]: the pianist's tempo, linear in between. */
const TEMPO_MAP = [
  [0, 84], [4, 80], [8, 88], [16, 104], [20, 100], [24, 88], [28, 80], [32, 68],
];

/** Right-hand range: high enough to sing over the band's pads. */
const RH = [60, 93];
const { arp, run, tune } = createSoloWriter(CHANGES, RH);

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

/** How hard the pianist plays each bar: a long arch to the climax in bar 5. */
const BAR_LEVEL = [60, 64, 70, 76, 88, 84, 72, 60];

const writeRightHand = () => {
  const notes = writeLine(PLAN, 64);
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

/** One hand can reach each grip. Leave the altered dominant's root to
 * the bass so the right hand can descend through D#4, D4 and C4. */
const LEFT = {
  Dmaj9: ['D3', 'F#3', 'A3'],
  Bm9: ['B2', 'D3', 'A3'],
  'Gmaj7#11': ['B2', 'F#3', 'A3'],
  'F#m11': ['B2', 'E3', 'A3'],
  B13b9: ['B2', 'D#3', 'A3'],
  Em9: ['B2', 'E3', 'G3'],
  A13: ['C#3', 'G3', 'B3'],
  B7alt: ['D#3', 'G3', 'A3'],
  A7alt: ['A2', 'C#3', 'G3'],
};
const writeLeftHand = () => CHANGES.flatMap(({ start, length, chord }) =>
  LEFT[chord.symbol].map((key, index) => ({
    beat: start, length, pitch: n(key), hand: 'lh', velocity: index === 0 ? 54 : 49,
  })));

const NOTES = [...writeRightHand(), ...writeLeftHand()].sort((a, b) => a.beat - b.beat);
const RIGHT_HAND = NOTES.filter((note) => note.hand === 'rh');

const leftHandBar = (bar) => {
  const spell = speller();
  return CHANGES.filter(({ start }) => Math.floor(start / 4) === bar).map(({ start, length }) => {
    const pitches = NOTES.filter((note) => note.hand === 'lh' && note.beat === start).map(({ pitch }) => pitch).sort((a, b) => a - b);
    return `[${pitches.map(spell).join('')}]${abcLength(length * 2)}`;
  }).join(' ');
};

const rubato = createRubato(TEMPO_MAP);
const channel = BIG_BAND_SECTIONS.find(({ id }) => id === 'piano').parts[0].channel;

export const PIANO_CADENZA = {
  id: 'piano',
  /** Who plays it, as the screen speaks of them. */
  who: '钢琴',
  english: 'PIANO CADENZA',
  /** The section that steps out of the band to play it, and the channel it plays on. */
  sectionId: 'piano',
  channel,
  scene: SCENE,
  changes: CHANGES,
  rubato,
  /** Every note, in beats from the top. */
  notes: NOTES,
  /** The written part: a grand staff, chord symbols over the right hand. */
  abc: (barsPerLine) => cadenzaAbc([
    { id: 'RH', clef: 'treble', bar: (bar) => melodyBar(RIGHT_HAND, CHANGES, bar) },
    { id: 'LH', clef: 'bass', bar: leftHandBar },
  ], barsPerLine),
  /** The notes in context time from `startTime`: the left hand holds legato, the right hand breathes a little. */
  perform: (startTime) => performNotes(NOTES, rubato, startTime, channel, (note) => (note.hand === 'lh' ? 0.98 : 0.92)),
};
