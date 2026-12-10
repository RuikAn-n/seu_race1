import { BIG_BAND_PARTS } from '../config/bigBand.js';
import { KEYSWITCH } from './bigBandScore.js';
import { SAX_CADENZA_SCENE } from './form.js';
import {
  THIRD, cadenzaAbc, changesOf, createRubato, createSoloWriter, melodyBar, performNotes, writeLine,
} from './cadenza.js';

/**
 * The sax cadenza: eight bars for the first alto, one line with room to
 * breathe. It opens on a pickup and a long note, answers itself, climbs in
 * triplets to the top of the horn at bar 5 and sighs back down to the
 * turnaround. Its rubato is wider than the piano's: it starts like a ballad,
 * presses on harder to the climax and ends almost at a standstill, so the
 * conductor has more to follow.
 *
 * Everything else about it (the clock, the score, the checkpoints, the walls,
 * the grades) is the same as the piano's (cadenza.js).
 */
const SCENE = SAX_CADENZA_SCENE;
const CHANGES = changesOf(SCENE);

/** [beat, BPM]: the saxophonist's tempo, linear in between. */
const TEMPO_MAP = [
  [0, 76], [4, 72], [8, 80], [12, 92], [16, 102], [20, 96], [24, 84], [28, 72], [32, 60],
];

const ALTO = BIG_BAND_PARTS.find(({ id }) => id === 'alto1');
/** Kept a step inside the alto's range at both ends: the extremes speak badly. */
const RANGE = [ALTO.range[0] + 2, ALTO.range[1] - 1];
const { arp, run, tune } = createSoloWriter(CHANGES, RANGE);

const PLAN = [
  // A pickup, then a long note to let the band settle under it.
  [tune(0, [[1, 0.5, 'A4'], [1.5, 0.5, 'B4'], [2, 2, 'F#5']])],
  [tune(1, [[0, 0.5, 'G5'], [0.5, 0.5, 'F#5'], [1, 1, 'E5'], [2, 1.5, 'C#5'], [3.5, 0.5, 'E5']])],
  [run(2, 0, 2, 0.25, 'E5', -1), tune(2, [[2, 1, 'D#5'], [3, 1, 'B4']])],
  // Breath on beat 1, then up in triplets.
  [arp(3, 1, 3, THIRD, 'E4', 1), tune(3, [[3, 1, 'B4']])],
  // The climax: a run up to the top of the horn, held.
  [run(4, 0, 1.5, 0.25, 'G4', 1), tune(4, [[1.5, 0.5, 'F#5'], [2, 2, 'G5']])],
  [tune(5, [[0, 1, 'E5'], [1, 0.5, 'C#5'], [1.5, 0.5, 'A4'], [2, 0.5, 'D#5'], [2.5, 0.5, 'C5'], [3, 1, 'A4']])],
  [arp(6, 0, 2, THIRD, 'G5', -1), tune(6, [[2, 0.5, 'F#4'], [2.5, 0.5, 'A4'], [3, 0.5, 'C#5'], [3.5, 0.5, 'E5']])],
  [tune(7, [[0, 1.5, 'D5'], [1.5, 0.5, 'C5'], [2, 2, 'C#5']])],
];

/** How hard the saxophonist blows each bar: soft, an arch to bar 5, then a sigh. */
const BAR_LEVEL = [56, 62, 70, 76, 94, 84, 70, 54];

const writeLineNotes = () => {
  const notes = writeLine(PLAN, 66);
  return notes.map((note, index) => {
    const bar = Math.floor(note.beat / 4);
    const offset = note.beat - bar * 4;
    // A wind player swells into long notes and leans up into the top of the horn.
    const level = BAR_LEVEL[bar] + (note.pitch - 68) * 0.5 + (Math.abs(offset % 1) < 1e-6 ? 3 : 0) + (note.length >= 1.5 ? 4 : 0);
    const next = notes[index + 1];
    const lean = next && next.length === note.length && note.length < 0.5 && next.pitch > note.pitch ? 2 : 0;
    return { ...note, velocity: Math.round(Math.max(36, Math.min(112, level + lean))) };
  });
};

const NOTES = writeLineNotes();
const rubato = createRubato(TEMPO_MAP);
const channel = ALTO.channel;
/** Seconds ahead of the first note that the articulation key is pressed. */
const KEYSWITCH_LEAD = 0.03;

export const SAX_CADENZA = {
  id: 'sax',
  who: '萨克斯',
  english: 'SAX CADENZA',
  sectionId: 'saxes',
  channel,
  scene: SCENE,
  changes: CHANGES,
  rubato,
  notes: NOTES,
  /** One treble staff in concert pitch, chord symbols above it. */
  abc: () => cadenzaAbc([{ id: 'SAX', clef: 'treble', bar: (bar) => melodyBar(NOTES, CHANGES, bar) }]),
  /**
   * The line in context time from `startTime`, legato with a breath between
   * notes. The Studio Horns alto is put on its expressive articulation first,
   * whatever the section was playing before.
   */
  perform: (startTime) => {
    const notes = performNotes(NOTES, rubato, startTime, channel, (note) => (note.length >= 1 ? 0.94 : 0.88));
    const first = notes[0].on;
    return [
      { on: first - KEYSWITCH_LEAD, off: first - KEYSWITCH_LEAD / 3, channel, note: KEYSWITCH.expressive, velocity: 80, keyswitch: true },
      ...notes,
    ];
  },
};
