import { BIG_BAND_PARTS, BIG_BAND_SECTIONS, MAX_LEVEL } from '../config/bigBand.js';
import { PROJECT } from '../config/project.js';
import { renderArrangement, variantOf } from './bigBandScore.js';
import { BARS_PER_CHORUS, SCENES } from './form.js';

/**
 * The recording session for the recorded big band (renderers/RecordedBandRenderer.js).
 *
 * Every passage is recorded once in Logic Pro, and played back in the browser
 * as an audio loop. One MIDI file holds all of them, end to end: each take is
 * one chorus with every section on the same level, followed by a bar of
 * silence that catches the release tails (folded back onto the loop start
 * when the stems are prepared). Exporting all tracks from Logic then yields,
 * per part, one file that scripts/prepare-band-stems.js cuts into the takes.
 */

/** Bars left empty after each take for its release tail. */
export const TAIL_BARS = 1;
export const TAKE_BARS = BARS_PER_CHORUS + TAIL_BARS;

/** Chorus A at levels 1–3, then chorus B at levels 1–3. */
export const TAKES = SCENES
  .flatMap((scene) => Array.from({ length: MAX_LEVEL }, (_, index) => ({ scene: scene.id, level: index + 1 })))
  .map((take, index) => ({
    ...take,
    variant: variantOf(take.scene, take.level),
    name: `${take.scene}${take.level}`,
    startBar: index * TAKE_BARS,
  }));

export const TOTAL_BARS = TAKES.length * TAKE_BARS;

/** File stem of one section's take, e.g. "saxes-A2". */
export const stemName = (sectionId, take) => `${sectionId}-${take.name}`;

/** One track per part (named as in logic/bigband-template.mid), all takes laid end to end, in beats. */
export const recordingTracks = () => {
  const events = TAKES.flatMap((take) => {
    const levels = Object.fromEntries(BIG_BAND_SECTIONS.map(({ id }) => [id, take.level]));
    const offset = take.startBar * PROJECT.beatsPerBar;
    return renderArrangement([{ scene: take.scene, levels }]).map((event) => ({ ...event, start: event.start + offset }));
  });
  return BIG_BAND_PARTS.map((part) => ({
    name: part.name,
    channel: part.channel,
    sectionId: part.sectionId,
    notes: events.filter((event) => event.part === part.id),
  }));
};
