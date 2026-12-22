import { BIG_BAND_SECTIONS } from '../config/bigBand.js';
import { nearest } from './harmony.js';
import { BAND_EVENTS, DRUM, KEYSWITCH, SWING, chordAt, chorusBeat, voiceRiff } from './bigBandScore.js';
import { isCadenzaScene } from './form.js';
import { cadenzaForScene, soloPitches } from './cadenzas.js';

const sections = new Map(BIG_BAND_SECTIONS.map((section) => [section.id, section]));
const centres = { saxes: 70, trumpets: 76, trombones: 62, piano: 72 };
const contours = { saxes: [-2, 1, 4], trumpets: [4, 1, -2], trombones: [-3, 2, 0], piano: [3, -1, 2] };
const drumNotes = [DRUM.snare, DRUM.tomHigh, DRUM.tomLow];
const next = (beat) => {
  const whole = Math.floor(beat + 1e-6);
  return whole + (beat - whole < SWING - 1e-6 ? SWING : 1);
};

// The summoned player replaces their written figure. The other players may
// be on any level, so avoid a rub with *any* of their possible voicings.
function neighbours(scene, id, beat, end) {
  const start = chorusBeat(beat);
  const limit = start + end - beat;
  return BAND_EVENTS.filter((e) => e.variant.startsWith(scene) && e.sectionId !== id
    && e.sectionId !== 'drums' && e.start < limit - 0.06 && e.start + e.duration > start + 0.06)
    .map((e) => e.note);
}

function pitchesFor(id, chord, index, level, adjacent) {
  const safe = (pitch) => !adjacent.some((other) => [1, 13].includes(Math.abs(other - pitch)));
  if (id === 'drums') return [drumNotes[index]];
  if (id === 'bass') {
    const pc = [chord.root, chord.fifth, chord.guide[0]][index];
    return [nearest(38, [pc]), nearest(38, [chord.root]), nearest(33, [chord.root])].filter(safe).slice(0, 1);
  }
  const target = centres[id] + contours[id][index];
  const members = [...new Set([...chord.voicing, chord.fifth, chord.root])];
  const leads = members.map((pc) => nearest(target, [pc])).filter(safe)
    .sort((a, b) => Math.abs(a - target) - Math.abs(b - target));
  const lead = leads[0];
  if (lead == null) return [];
  const voices = voiceRiff(id === 'piano' ? 'trumpets' : id, chord, lead, []);
  // Keep the lower voices for the punctuation, leaving the inside of a run light.
  const count = index === level - 1 ? Math.min(voices.length, level + 1) : level === 3 ? 2 : 1;
  return voices.slice(0, count).filter((pitch, i) => safe(pitch)
    && !voices.slice(0, i).some((upper) => [1, 13].includes(upper - pitch)));
}

/**
 * A short new call on a swung subdivision, even if the written section is
 * resting there. Return concert pitches. A soloist has its own reply windows.
 */
export function cueFigure({ scene, sectionId, level, beat, kind = 'call', source = 'conductor' }) {
  if (isCadenzaScene(scene) || !sections.has(sectionId) || level < 1 || level > 3) return [];
  const { parts } = sections.get(sectionId);
  const notes = [];
  let at = beat;
  for (let index = 0; index < level; index++) {
    const end = next(at);
    const chord = chordAt(scene, at);
    const last = index === level - 1;
    const pitches = pitchesFor(sectionId, chord, index, level, neighbours(scene, sectionId, at, end));
    pitches.forEach((note, i) => {
      const { id, channel, range } = parts[i % parts.length];
      if (note < range[0] || note > range[1]) return;
      const velocity = 73 + level * 8 - i * 4 + (last ? 6 : -1) - (kind === 'answer' ? 6 : 0);
      notes.push({
        start: at + i * 0.003, duration: (end - at) * (last ? 0.7 : 0.87),
        channel, note, sectionId, part: id, velocity, kind, source,
        ...(parts.length > 1 ? { keyswitch: last ? KEYSWITCH.short : KEYSWITCH.sustain } : {}),
      });
    });
    at = end;
  }
  return notes;
}

/** Where an answering group may enter after the last played note. */
export const afterFigure = (notes) => next(notes.at(-1).start);

/** Catch a cue under a rubato solo with one restrained attack. Use a
 * single voice under a run, two at most in a gap or on a held note. */
export function soloReply({ scene, sectionId, level, beat, source }) {
  const solo = cadenzaForScene(scene);
  const section = sections.get(sectionId);
  if (!solo || !section || level < 1 || solo.sectionId === sectionId) return [];
  const pos = chorusBeat(beat);
  const duration = Math.min(0.36, (next(beat) - beat) * 0.73);
  const chord = chordAt(scene, beat);
  const nearby = [...soloPitches(scene, pos, pos + duration), ...neighbours(scene, sectionId, beat, beat + duration)];
  const run = solo.notes.some((n) => n.length < 0.5 && n.beat < pos + duration && n.beat + n.length > pos);
  const target = { saxes: 66, trumpets: 69, trombones: 56, piano: 58, bass: 37 }[sectionId];
  const pitches = [];
  if (sectionId === 'drums') pitches.push(level === 3 ? DRUM.snare : DRUM.sidestick);
  else {
    const members = sectionId === 'bass' ? [chord.root, chord.fifth] : [...chord.guide, chord.fifth, chord.root];
    const candidates = members.map((pc) => nearest(target, [pc]))
      .sort((a, b) => Math.abs(a - target) - Math.abs(b - target));
    for (const pitch of candidates) {
      if (nearby.some((other) => [1, 13].includes(Math.abs(pitch - other)))) continue;
      if (pitches.some((other) => Math.abs(other - pitch) < 3)) continue;
      pitches.push(pitch);
      if (run || level === 1 || sectionId === 'bass' || pitches.length === 2) break;
    }
  }
  const notes = pitches.sort((a, b) => b - a).map((note, index) => {
    const part = section.parts[index % section.parts.length];
    return {
      part: part.id, channel: part.channel, sectionId, note, start: beat + 0.003 * index,
      duration, velocity: 42 + level * 6 - index * 4 - (run ? 7 : 0),
      kind: 'answer', source, respondsTo: solo.sectionId,
      ...(section.parts.length > 1 ? { keyswitch: KEYSWITCH.short } : {}),
    };
  });
  return notes;
}
