import { AMPLE_BASS } from './ampleBass.js';
import { BIG_BAND_PARTS } from '../config/bigBand.js';
import { performanceControls } from './dynamics.js';
import { volumeLane } from './mix.js';

// Keep all arranging and transposition in concert pitch. The ABU engine
// reads one octave up, including when a conductor cues a single bass note.
export const logicPitch = (sectionId, pitch) =>
  sectionId === 'bass' ? pitch + AMPLE_BASS.offset : pitch;

/** Render ABU's pizzicato switch once per bar so Logic can start mid-piece. */
export function logicNotes(events) {
  let lastBar = -1;
  const result = [];
  for (const event of events) {
    if (event.part !== 'bass' || event.isKeyswitch) {
      result.push(event);
      continue;
    }
    const { part, sectionId, channel, start } = event;
    const bar = Math.floor(start / 4);
    if (bar !== lastBar) {
      lastBar = bar;
      result.push({
        part, channel, sectionId, start: Math.max(0, start - 30 / 480),
        note: AMPLE_BASS.keyswitch, velocity: AMPLE_BASS.velocity, duration: 0.0375, isKeyswitch: true,
      });
    }
    const delay = Math.max(0, 8 / 480 - start);
    result.push({ ...event, note: logicPitch(sectionId, event.note), start: start + delay, duration: event.duration - delay });
  }
  return result.sort((a, b) => a.start - b.start || Number(Boolean(b.isKeyswitch)) - Number(Boolean(a.isKeyswitch)));
}

/** The Logic score uses native volume automation. Standalone MIDI can
 * instead carry a portable copy of that balance as CC7 and CC10. */
export function logicTracks(events, { mix = false, fadersOnly = false } = {}) {
  const notes = fadersOnly ? [] : logicNotes(events);
  const controls = performanceControls(notes);
  return BIG_BAND_PARTS.map((part) => {
    const lane = controls.filter((event) => event.part === part.id);
    if (mix || fadersOnly) lane.push(...volumeLane(part));
    return {
      name: part.name,
      channel: part.channel,
      notes: notes.filter((event) => event.part === part.id),
      controls: lane,
    };
  });
}
